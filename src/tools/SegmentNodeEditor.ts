import { type BufferGeometry, MeshBasicMaterial } from 'three';
import type { Changeset } from '../core/commands/Changeset';
import { buildJunctionGeometry } from '../core/geometry/junction';
import { projectOnPolyline } from '../core/math/polyline';
import type { LaneEditResult } from '../core/network/laneOperations';
import { planMoveNode, slideTarget } from '../core/network/moveNode';
import { toPlanBase } from '../core/network/planBase';
import type { NodeId, SegmentId } from '../core/network/types';
import { OverlayView, type ReadonlyRoadNode } from '../core/network/view';
import { junctionOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext, LabelLine } from './EditorContext';
import { OverlayHighlight } from './OverlayHighlight';
import { PreviewMeshes } from './PreviewMeshes';
import type { ToolContext, ToolPointerEvent } from './Tool';

// 路段中间的小节点（路段横道、掉头开口）在交通工具里的编辑流程：点路段放一个，点已有的选中，子面板里改设置或删除。
// 两种节点流程相同，子类只提供：节点上的标志字段、规划函数、文案、子面板数据。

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
}

export abstract class SegmentNodeEditor {
  protected abstract readonly text: SegmentNodeText;
  /** 节点是不是这种小节点（节点上的标志字段有没有）。 */
  protected abstract isMine(node: ReadonlyRoadNode): boolean;
  protected abstract planAdd(segmentId: SegmentId, s: number): LaneEditResult;
  protected abstract planRemove(nodeId: NodeId): LaneEditResult;
  /** 放置标签里附带的提示行。 */
  protected extraLabel(_segmentId: SegmentId): LabelLine[] {
    return [];
  }

  protected ctx: ToolContext | null = null;
  protected nodeId: NodeId | null = null;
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
  private readonly selectMark = new OverlayHighlight(0x3d8bf0, 0.35);
  private pointer: { x: number; y: number; ground: { x: number; y: number } | null } | null = null;
  private hoverDirty = false;
  private lastRevision = -1;
  /** 正在沿路拖的节点和当前落点。 */
  private drag: { id: NodeId; target: { x: number; y: number } } | null = null;

  constructor(
    protected readonly editor: EditorContext,
    private readonly changed: () => void,
  ) {}

  get selected(): NodeId | null {
    return this.nodeId;
  }

  enter(ctx: ToolContext): void {
    this.ctx = ctx;
    this.lastRevision = -1;
  }

  leave(): void {
    this.marks.clear();
    this.hoverMark.clear();
    this.selectMark.clear();
    this.editor.hideLabel();
    this.nodeId = null;
    this.drag = null;
    this.pointer = null;
    this.ctx = null;
  }

  hint(): string {
    return this.nodeId !== null ? this.text.hintSelected : this.text.hintIdle;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY, ground: e.ground };
    this.hoverDirty = true;
    if (this.drag && e.ground) {
      this.drag.target = slideTarget(toPlanBase(this.editor.network), this.drag.id, e.ground);
      const r = planMoveNode(this.editor.network, { nodeId: this.drag.id, position: this.drag.target });
      if (r.ok) this.editor.hideLabel();
      else this.editor.showLabel(e.screenX, e.screenY, [{ text: r.errors.join('；'), tone: 'error' }]);
    }
  }

  onPointerUp(): void {
    const d = this.drag;
    this.drag = null;
    this.editor.hideLabel();
    if (!d) return;
    const node = this.editor.network.getNode(d.id);
    if (!node || Math.hypot(d.target.x - node.position.x, d.target.y - node.position.y) < 0.5) return;
    const r = planMoveNode(this.editor.network, { nodeId: d.id, position: d.target });
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    this.editor.execute(this.text.moveAction, r.changeset);
    if (r.warnings.length > 0) this.editor.notify(r.warnings.join('；'), 'warn');
  }

  onPointerCancel(): void {
    this.drag = null;
    this.editor.hideLabel();
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (pick?.kind === 'junction') {
      if (this.isMineAt(pick.id)) {
        this.select(pick.id);
        this.drag = { id: pick.id, target: this.editor.network.getNode(pick.id)!.position };
      } else this.editor.notify(this.text.notInJunction, 'info');
      return;
    }
    if (pick?.kind !== 'segment' || !e.ground) return;
    const r = this.planAdd(pick.id, this.arcLength(pick.id, e.ground));
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    const added = r.changeset.nodes.added[0]?.id ?? null;
    this.editor.execute(this.text.addAction, r.changeset);
    this.select(added);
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
    return true;
  }

  private isMineAt(id: NodeId): boolean {
    const node = this.editor.network.getNode(id);
    return node !== undefined && this.isMine(node);
  }

  /** 光标在路段上：显示放置位置是否可行；在已有的节点上：高亮它。 */
  private showHover(): void {
    const p = this.pointer;
    const pick = p ? this.editor.pickRoad(p.x, p.y) : null;
    if (pick?.kind === 'junction' && pick.id !== this.nodeId && this.isMineAt(pick.id)) {
      this.hoverMark.set(this.ctx!.overlay, `j${pick.id}`, () => this.junctionMesh(pick.id));
      this.editor.hideLabel();
      return;
    }
    if (pick?.kind !== 'segment' || !p?.ground) {
      this.hoverMark.clear();
      this.editor.hideLabel();
      return;
    }
    const s = this.arcLength(pick.id, p.ground);
    const r = this.planAdd(pick.id, s);
    if (!r.ok) {
      this.hoverMark.clear();
      this.editor.showLabel(p.x, p.y, [{ text: r.errors.join('；'), tone: 'error' }]);
      return;
    }
    // 预览：放下后的范围（规划结果里新节点的路口几何）
    const preview = this.previewGeometry(r.changeset.nodes.added[0]?.id ?? null, r.changeset);
    this.hoverMark.set(this.ctx!.overlay, `s${pick.id}@${s.toFixed(1)}`, () => preview, true);
    this.editor.showLabel(p.x, p.y, [{ text: this.text.hoverOk, tone: 'ok' }, ...this.extraLabel(pick.id)]);
  }

  private previewGeometry(nodeId: NodeId | null, changeset: Changeset): BufferGeometry | null {
    if (nodeId === null) return null;
    const j = buildJunctionGeometry(new OverlayView(this.editor.network, changeset), nodeId);
    return j ? junctionOverlayGeometry(j, this.editor.network.ground) : null;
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

  private junctionMesh(id: NodeId): BufferGeometry | null {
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
