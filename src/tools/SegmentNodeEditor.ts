import { BufferAttribute, BufferGeometry, MeshBasicMaterial, Vector3 } from 'three';
import type { Changeset } from '../core/commands/Changeset';
import { buildJunctionGeometry } from '../core/geometry/junction';
import type { JunctionGeometry } from '../core/geometry/types';
import { pointAtLength, projectOnPolyline } from '../core/math/polyline';
import { totalWidth } from '../core/network/crossSections';
import { toThreeComponents } from '../render/coords';
import type { LaneEditResult } from '../core/network/laneOperations';
import { planMoveNode, slideTarget } from '../core/network/moveNode';
import { toPlanBase } from '../core/network/planBase';
import type { NodeId, SegmentId } from '../core/network/types';
import { OverlayView, type ReadonlyRoadNode } from '../core/network/view';
import { junctionOverlayGeometry } from '../render/roads/overlayGeometry';
import type { RoadPick } from '../render/roads/RoadRenderer';
import type { EditorContext, LabelLine } from './EditorContext';
import { OverlayHighlight } from './OverlayHighlight';
import { BlockerRing } from './BlockerRing';
import { PreviewMeshes } from './PreviewMeshes';
import type { ToolContext, ToolPointerEvent } from './Tool';

/** 按下后移开不超过这么多像素算点击。 */
const CLICK_SLOP_PX = 6;

// 路段中间的小节点（路段横道、掉头开口、主辅路进出口）的编辑流程，几种节点相同，子类只提供：节点上的标志字段、规划函数、文案、子面板数据。
// 选中状态：点已有的选中，子面板里改设置或删除，按住拖动沿路挪。
// 放置状态（编辑模式路段圆盘的"掉头开口""人行横道"，setPlacing）：虚影跟着光标沿路走，放不下时变红并写原因；点路段放下、可连续放，
// 点已有的删除，按住拖动挪位置，不选中。

export interface SegmentNodeText {
  /** 选中后的操作提示。 */
  hintSelected: string;
  /** 没选中时的操作提示。 */
  hintIdle: string;
  /** 点到路口里时的提示。 */
  notInJunction: string;
  /** 放下、删除后的撤销记录名。 */
  addAction: string;
  removeAction: string;
  /** 沿路拖动后的撤销记录名。 */
  moveAction: string;
  /** 光标在可放位置时的标签。 */
  hoverOk: string;
  /** 放置状态下光标在已有节点上时的标签。 */
  hoverExisting: string;
}

/** 放不下时的红色虚影：横跨路面的一道，沿路的宽度（米）。 */
const BAD_GHOST_WIDTH = 4;

/** 横跨路面的一块：中心 at，沿路方向 tangent，沿路 length 米、横向半宽 half 米，高程 z。 */
export function crossBand(at: { x: number; y: number }, tangent: { x: number; y: number }, z: number, half: number, length: number): BufferGeometry {
  const f = tangent;
  const w = length / 2;
  const corner = (a: number, b: number) => toThreeComponents(at.x + f.x * a - f.y * b, at.y + f.y * a + f.x * b, z, new Vector3()).toArray();
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array([...corner(-w, -half), ...corner(w, -half), ...corner(w, half), ...corner(-w, half)]), 3));
  geom.setIndex([0, 1, 2, 0, 2, 3]);
  geom.computeBoundingSphere();
  return geom;
}

export abstract class SegmentNodeEditor {
  protected abstract readonly text: SegmentNodeText;
  /** 节点是不是这种小节点（节点上的标志字段有没有）。 */
  protected abstract isMine(node: ReadonlyRoadNode): boolean;
  /** at 是光标在地面上的位置（进出口按它选分隔带）。 */
  protected abstract planAdd(segmentId: SegmentId, s: number, at: { x: number; y: number }): LaneEditResult;
  protected abstract planRemove(nodeId: NodeId): LaneEditResult;
  /** 放置标签里附带的提示行。 */
  protected extraLabel(_segmentId: SegmentId): LabelLine[] {
    return [];
  }
  /** 放得下时标签里列出的规划建议（照建）。 */
  protected hoverWarnings(_r: LaneEditResult & { ok: true }): LabelLine[] {
    return [];
  }
  /** 放得下但照建的是简化版时，缺的那部分在路上的虚线轮廓。 */
  protected degradeGhost(_segmentId: SegmentId, _s: number, _r: LaneEditResult & { ok: true }): BufferGeometry | null {
    return null;
  }
  /** 放得下时的虚影：放下后新节点的路口范围。 */
  protected ghostGeometry(j: JunctionGeometry): BufferGeometry | null {
    return junctionOverlayGeometry(j, this.editor.network.ground);
  }

  protected ctx: ToolContext | null = null;
  protected nodeId: NodeId | null = null;
  private readonly blockerRing = new BlockerRing();
  private readonly marks = new PreviewMeshes(
    new MeshBasicMaterial({
      color: 0xf39c12,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -8,
    }),
    4,
  );
  private readonly hoverMark = new OverlayHighlight(0x9cc6ff, 0.3);
  private readonly badMark = new OverlayHighlight(0xe04848, 0.45);
  /** 降级预览：缺的那部分（虚线轮廓）。 */
  private readonly degradeMark = new OverlayHighlight(0xf39c12, 0.9);
  /** 放得下时的虚影：用绿色，与选中路段的蓝色高亮区分开。 */
  private readonly ghostMark = new OverlayHighlight(0x3ccf6e, 0.5);
  private readonly selectMark = new OverlayHighlight(0x3d8bf0, 0.35);
  private pointer: { x: number; y: number; ground: { x: number; y: number } | null } | null = null;
  private hoverDirty = false;
  private lastRevision = -1;
  /** 正在沿路拖的节点和当前落点。 */
  /** moved：按下后移开超过 CLICK_SLOP_PX，算拖动不算点击。 */
  private drag: { id: NodeId; target: { x: number; y: number }; screen: { x: number; y: number }; moved: boolean } | null = null;
  /** 放置状态。 */
  private placing = false;

  constructor(
    protected readonly editor: EditorContext,
    private readonly changed: () => void,
    /** 改了路网（放、删、挪会拆合路段）：编辑模式据此让选中的路跟上新路段 id。 */
    private readonly onEdit: (changeset: Changeset) => void = () => {},
  ) {}

  get selected(): NodeId | null {
    return this.nodeId;
  }

  enter(ctx: ToolContext): void {
    this.ctx = ctx;
    this.lastRevision = -1;
  }

  /** 进入或退出放置状态。 */
  setPlacing(on: boolean): void {
    this.placing = on;
    this.hoverDirty = true;
    if (on) this.select(null);
  }

  /** 放置状态下光标的样式：在已有节点上能拖（抓手），在路段上能点（手指）。 */
  cursor(): 'pointer' | 'grab' | null {
    if (!this.placing) return null;
    if (this.drag) return 'grab';
    const p = this.pointer;
    const pick = p ? this.editor.pickRoad(p.x, p.y) : null;
    if (p && this.mineAt(pick, p.ground) !== null) return 'grab';
    return pick?.kind === 'segment' ? 'pointer' : null;
  }

  leave(): void {
    this.blockerRing.hide();
    this.placing = false;
    this.marks.clear();
    this.hoverMark.clear();
    this.badMark.clear();
    this.degradeMark.clear();
    this.ghostMark.clear();
    this.selectMark.clear();
    this.editor.hideLabel();
    this.nodeId = null;
    this.drag = null;
    this.pointer = null;
    this.ctx = null;
  }

  hint(): string {
    if (this.placing) return `${this.text.hoverOk} · 拖动移动，点已有标记删除 · 右键结束`;
    return this.nodeId !== null ? this.text.hintSelected : this.text.hintIdle;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY, ground: e.ground };
    this.hoverDirty = true;
    if (this.drag && !this.drag.moved && Math.hypot(e.screenX - this.drag.screen.x, e.screenY - this.drag.screen.y) > CLICK_SLOP_PX) this.drag.moved = true;
    if (this.drag?.moved && e.ground) {
      this.drag.target = slideTarget(toPlanBase(this.editor.network), this.drag.id, e.ground);
      const r = planMoveNode(this.editor.network, { nodeId: this.drag.id, position: this.drag.target });
      if (r.ok) {
        this.editor.hideLabel();
        this.blockerRing.hide();
      } else {
        this.editor.showLabel(e.screenX, e.screenY, [{ text: r.blocker?.text ?? r.errors.join('；'), tone: 'error', ...(r.blocker?.detail ? { detail: r.blocker.detail } : {}) }]);
        this.blockerRing.show(this.ctx?.overlay ?? null, r.blocker, this.editor.network.ground);
      }
    }
  }

  onPointerUp(): void {
    const d = this.drag;
    this.drag = null;
    this.editor.hideLabel();
    this.blockerRing.hide();
    if (!d) return;
    const node = this.editor.network.getNode(d.id);
    if (!node) return;
    if (!d.moved) {
      // 放置状态下点一下（没拖开）是删除
      if (this.placing) this.apply(this.text.removeAction, this.planRemove(d.id));
      return;
    }
    if (Math.hypot(d.target.x - node.position.x, d.target.y - node.position.y) < 0.5) return;
    const r = planMoveNode(this.editor.network, { nodeId: d.id, position: d.target });
    if (!r.ok) {
      this.editor.notify(r.blocker?.text ?? r.errors.join('；'), 'error', r.blocker?.detail);
      return;
    }
    this.editor.execute(this.text.moveAction, r.changeset);
    this.onEdit(r.changeset);
    if (r.warnings.length > 0) this.editor.notify(r.warnings.join('；'), 'warn');
  }

  onPointerCancel(): void {
    this.drag = null;
    this.editor.hideLabel();
    this.blockerRing.hide();
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    const mine = this.mineAt(pick, e.ground);
    if (mine !== null) {
      if (!this.placing) this.select(mine);
      this.drag = { id: mine, target: this.editor.network.getNode(mine)!.position, screen: { x: e.screenX, y: e.screenY }, moved: false };
      return;
    }
    if (pick?.kind === 'junction') {
      this.editor.notify(this.text.notInJunction, 'info');
      return;
    }
    if (pick?.kind !== 'segment' || !e.ground) return;
    const r = this.planAdd(pick.id, this.arcLength(pick.id, e.ground), e.ground);
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    const added = r.changeset.nodes.added[0]?.id ?? null;
    this.editor.execute(this.text.addAction, r.changeset);
    this.onEdit(r.changeset);
    if (!this.placing) this.select(added);
  }

  cancel(): boolean {
    if (this.nodeId === null) return false;
    this.select(null);
    return true;
  }

  update(): void {
    if (!this.ctx) return;
    const revised = this.editor.revision !== this.lastRevision;
    if (revised) {
      this.lastRevision = this.editor.revision;
      if (this.nodeId !== null && !this.isMineAt(this.nodeId)) this.nodeId = null;
      this.showMarks();
      this.showSelected();
      this.changed();
    }
    if ((this.hoverDirty || revised) && !this.drag) {
      this.hoverDirty = false;
      this.showHover();
    }
  }

  remove(): void {
    if (this.nodeId === null) return;
    if (!this.apply(this.text.removeAction, this.planRemove(this.nodeId))) return;
    this.select(null);
  }

  /** 选中的节点；没选中或节点已不是这种小节点时为 undefined。 */
  protected selectedNode(): ReadonlyRoadNode | undefined {
    const id = this.nodeId;
    const node = id === null ? undefined : this.editor.network.getNode(id);
    return node && this.isMine(node) ? node : undefined;
  }

  /** 执行规划结果；失败时提示原因并返回 false。 */
  protected apply(label: string, r: LaneEditResult): boolean {
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return false;
    }
    this.editor.execute(label, r.changeset);
    this.onEdit(r.changeset);
    return true;
  }

  /** 光标下的本类节点：默认是拾取到的路口（它们有自己的路口几何）；没有路口几何的节点由子类按地面位置找。 */
  protected mineAt(pick: RoadPick | null, _ground: { x: number; y: number } | null): NodeId | null {
    return pick?.kind === 'junction' && this.isMineAt(pick.id) ? pick.id : null;
  }

  private isMineAt(id: NodeId): boolean {
    const node = this.editor.network.getNode(id);
    return node !== undefined && this.isMine(node);
  }

  /** 光标在路段上：显示放置位置是否可行（放不下时画红色虚影并写原因）；在已有的节点上：高亮它。 */
  private showHover(): void {
    const p = this.pointer;
    const pick = p ? this.editor.pickRoad(p.x, p.y) : null;
    const mine = p ? this.mineAt(pick, p.ground) : null;
    if (mine !== null && mine !== this.nodeId) {
      this.badMark.clear();
      this.degradeMark.clear();
      this.ghostMark.clear();
      this.hoverMark.set(this.ctx!.overlay, `j${mine}`, () => this.junctionMesh(mine));
      if (this.placing && p) this.editor.showLabel(p.x, p.y, [{ text: this.text.hoverExisting, tone: 'ok' }]);
      else this.editor.hideLabel();
      return;
    }
    if (pick?.kind !== 'segment' || !p?.ground) {
      this.hoverMark.clear();
      this.badMark.clear();
      this.degradeMark.clear();
      this.ghostMark.clear();
      this.editor.hideLabel();
      return;
    }
    const s = this.arcLength(pick.id, p.ground);
    const r = this.planAdd(pick.id, s, p.ground);
    if (!r.ok) {
      this.hoverMark.clear();
      this.ghostMark.clear();
      this.degradeMark.clear();
      this.badMark.set(this.ctx!.overlay, `s${pick.id}@${s.toFixed(1)}`, () => this.badGhost(pick.id, s), true);
      this.editor.showLabel(p.x, p.y, [{ text: r.errors.join('；'), tone: 'error' }]);
      return;
    }
    this.badMark.clear();
    this.degradeMark.clear();
    this.ghostMark.clear();
    // 预览：放下后的范围（规划结果里新节点的路口几何）
    const preview = this.previewGeometry(r.changeset.nodes.added[0]?.id ?? null, r.changeset);
    this.hoverMark.clear();
    this.ghostMark.set(this.ctx!.overlay, `s${pick.id}@${s.toFixed(1)}`, () => preview, true);
    this.degradeMark.set(this.ctx!.overlay, `s${pick.id}@${s.toFixed(1)}`, () => this.degradeGhost(pick.id, s, r), true);
    this.editor.showLabel(p.x, p.y, [{ text: this.text.hoverOk, tone: 'ok' }, ...this.hoverWarnings(r), ...this.extraLabel(pick.id)]);
  }

  /** 放不下时的虚影：路段弧长 s 处横跨整个路面、沿路 BAD_GHOST_WIDTH 米的一块。 */
  private badGhost(segmentId: SegmentId, s: number): BufferGeometry | null {
    const g = this.editor.geometry.getSegment(segmentId);
    const seg = this.editor.network.getSegment(segmentId);
    const cs = seg && this.editor.network.getCrossSection(seg.crossSectionId);
    if (!g || !cs || g.centerline.points.length < 2) return null;
    const pts = g.centerline.points;
    const at = pointAtLength(pts, g.stations, Math.min(Math.max(s, g.stations[0]!), g.stations[g.stations.length - 1]!));
    const z = Math.max(pts[at.index]!.z, pts[at.index + 1]!.z) + 0.3;
    return crossBand(at.point, at.tangent, z, totalWidth(cs) / 2, BAD_GHOST_WIDTH);
  }

  protected previewGeometry(nodeId: NodeId | null, changeset: Changeset): BufferGeometry | null {
    if (nodeId === null) return null;
    const j = buildJunctionGeometry(new OverlayView(this.editor.network, changeset), nodeId);
    return j ? this.ghostGeometry(j) : null;
  }

  private arcLength(segmentId: SegmentId, p: { x: number; y: number }): number {
    const c = this.editor.network.getCurve(segmentId)!;
    return projectOnPolyline(c.points, c.stations, p).s;
  }

  private select(id: NodeId | null): void {
    this.nodeId = id;
    this.hoverDirty = true;
    if (this.ctx) this.showSelected();
    this.changed();
  }

  private showSelected(): void {
    const id = this.nodeId;
    this.selectMark.set(this.ctx!.overlay, id === null ? null : String(id), () => this.junctionMesh(id!), true);
  }

  protected junctionMesh(id: NodeId): BufferGeometry | null {
    const j = this.editor.geometry.getJunction(id);
    return j ? junctionOverlayGeometry(j, this.editor.network.ground) : null;
  }

  private showMarks(): void {
    const net = this.editor.network;
    const geoms: BufferGeometry[] = [];
    for (const id of net.nodeIds()) {
      if (!this.isMine(net.getNode(id)!)) continue;
      const geom = this.junctionMesh(id);
      if (geom) geoms.push(geom);
    }
    this.marks.set(this.ctx?.overlay ?? null, geoms);
  }
}
