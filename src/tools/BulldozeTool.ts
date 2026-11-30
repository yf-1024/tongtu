import { Mesh, MeshBasicMaterial } from 'three';
import { planRemoveRoads, removalGroup } from '../core/network/operations';
import { segmentPath } from '../core/network/segmentPath';
import type { NodeId, SegmentId } from '../core/network/types';
import { junctionOverlayGeometry, segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import type { RoadPick } from '../render/roads/RoadRenderer';
import type { EditorContext, HintText } from './EditorContext';
import { cancelKeys, resetNotice } from './hints';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

const HINT: HintText = (d) => `点击路段拆除，按住拖到另一段可连续选中 · ${cancelKeys(d)} 退出`;
const dragHint =
  (n: number): HintText =>
  (d) =>
    `已选 ${n} 段，松开拆除 · ${cancelKeys(d)} 放弃`;
/** 按下后指针离开按下点这么多像素才算拖动。 */
const DRAG_PX = 5;
const HINT_DRAG_ONE: HintText = (d) => `拖到终点路段，起点到终点之间的路一起选中 · ${cancelKeys(d)} 放弃`;
const JUNCTION_HINT: HintText = (d) => `请点击路段 · ${cancelKeys(d)} 退出`;

/** 删除工具：悬停高亮路段，点击删除，按住左键拖过多段则选中起点到当前路段之间连通的整条路、松开一次删（一个变更集）；出口匝道的逐级限速段和它们降到的那一段一起高亮、一起拆。 */
export class BulldozeTool implements Tool {
  readonly id = 'bulldoze';
  private ctx: ToolContext | null = null;
  private pointer: { x: number; y: number } | null = null;
  private dirty = false;
  private lastRevision = -1;
  private hovered: RoadPick | null = null;
  private highlight: Mesh[] = [];
  private highlightKey = '';
  /** 按住拖动时累积选中的路段（拖过的那一段，不含 removalGroup 的其余段）。null = 没在拖。 */
  private selected: Set<SegmentId> | null = null;
  private startSeg: SegmentId | null = null;
  private endSeg: SegmentId | null = null;
  private downAt: { x: number; y: number } | null = null;
  private readonly material = new MeshBasicMaterial({
    color: 0xff3b30,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });

  constructor(private readonly editor: EditorContext) {}

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.lastRevision = -1;
    this.editor.setHint(HINT);
  }

  deactivate(): void {
    this.selected = null;
    this.setHighlight([]);
    this.pointer = null;
    this.hovered = null;
    this.ctx = null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY };
    this.dirty = true;
    if (!this.selected || this.startSeg === null) return;
    // 手滑几个像素不算拖动：还没离开按下点时只选按下点下的那一段
    if (this.downAt && Math.hypot(e.screenX - this.downAt.x, e.screenY - this.downAt.y) < DRAG_PX) return;
    this.downAt = null;
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    // 指针在路口或空地上时终点不变（沿用上一次）
    if (pick?.kind === 'segment' && pick.id !== this.endSeg) this.setEnd(pick.id);
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    this.pointer = { x: e.screenX, y: e.screenY };
    this.selected = new Set();
    this.downAt = { x: e.screenX, y: e.screenY };
    this.startSeg = null;
    this.endSeg = null;
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (pick?.kind === 'segment') {
      this.startSeg = pick.id;
      this.setEnd(pick.id);
    }
    this.dirty = true;
  }

  onPointerUp(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.selected) return;
    const ids = [...this.selected];
    this.selected = null;
    this.startSeg = this.endSeg = null;
    this.dirty = true;
    this.hovered = null; // 让 update() 按光标下的东西重新定提示
    this.editor.setHint(HINT);
    if (ids.length === 0) return;
    const plan = planRemoveRoads(this.editor.network, ids);
    if (!plan.ok) {
      this.editor.notify(plan.errors.join('；'), 'error');
      return;
    }
    this.editor.execute('删除道路', plan.changeset);
    const reset = resetNotice(plan);
    if (reset) this.editor.notify(reset, 'info');
    this.setHighlight([]);
  }

  onPointerCancel(): void {
    this.selected = null;
    this.dirty = true;
    this.hovered = null;
    this.editor.setHint(HINT);
  }

  /** 拖动中先放弃本次选中（什么都不删）；有选中的车时先取消选中，再按一次才回到浏览。 */
  onCancel(): void {
    if (this.selected) {
      this.selected = null;
      this.dirty = true;
      this.hovered = null;
      this.editor.setHint(HINT);
    } else if (this.editor.vehicles.hasSelection) this.editor.vehicles.clear();
    else this.editor.exitTool();
  }

  /**
   * 终点换成路段 id，重算选中集合：起点到终点沿路网的最短路（segmentPath）；
   * 不连通时只选起点和终点这两段（比累积拖过的路更可预测：选中什么只由两端决定）。
   */
  private setEnd(id: SegmentId): void {
    const start = this.startSeg!;
    this.endSeg = id;
    const path = segmentPath(this.editor.network, start, id) ?? (start === id ? [id] : [start, id]);
    this.selected = new Set(path);
    this.editor.setHint(this.selected.size > 1 ? dragHint(this.selected.size) : HINT_DRAG_ONE);
  }

  update(): void {
    if (!this.ctx) return;
    const revised = this.editor.revision !== this.lastRevision;
    if (!this.dirty && !revised) return;
    this.dirty = false;
    this.lastRevision = this.editor.revision;
    const p = this.pointer;
    const pick = p ? this.editor.pickRoad(p.x, p.y) : null;
    const prev = this.hovered;
    this.hovered = pick;
    if (this.selected) {
      // 拖动中的提示由 onPointerMove 管
    } else if (pick?.kind === 'junction') {
      if (prev?.kind !== 'junction') this.editor.setHint(JUNCTION_HINT);
    } else if (prev?.kind === 'junction') {
      this.editor.setHint(HINT);
    }
    const ids = new Set<SegmentId>();
    for (const id of this.selected ?? []) for (const g of removalGroup(this.editor.network, id)) ids.add(g);
    if (pick?.kind === 'segment') for (const g of removalGroup(this.editor.network, pick.id)) ids.add(g);
    const list = [...ids].sort((x, y) => x - y);
    const key = list.join(',');
    if (key !== this.highlightKey || revised) this.setHighlight(list);
  }

  private setHighlight(ids: readonly SegmentId[]): void {
    for (const m of this.highlight) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    this.highlight = [];
    this.highlightKey = ids.join(',');
    if (ids.length === 0 || !this.ctx) return;
    for (const sid of ids) {
      const g = this.editor.geometry.getSegment(sid);
      if (!g) continue;
      const m = new Mesh(segmentOverlayGeometry(g, this.editor.network.ground), this.material);
      m.renderOrder = 5;
      this.ctx.overlay.add(m);
      this.highlight.push(m);
    }
    // 连着的路段全被拆掉的节点（转角、断头等）一起消失，也标红；还有别的路段连着的路口会留下，不标
    const removed = new Set(ids);
    const nodes = new Set<NodeId>();
    for (const sid of ids) {
      const seg = this.editor.network.getSegment(sid);
      if (seg) for (const nid of [seg.start, seg.end]) nodes.add(nid);
    }
    for (const nid of nodes) {
      const node = this.editor.network.getNode(nid);
      if (!node || !node.segments.every((s) => removed.has(s))) continue;
      const j = this.editor.geometry.getJunction(nid);
      if (!j) continue;
      const m = new Mesh(junctionOverlayGeometry(j, this.editor.network.ground), this.material);
      m.renderOrder = 5;
      this.ctx.overlay.add(m);
      this.highlight.push(m);
    }
  }
}
