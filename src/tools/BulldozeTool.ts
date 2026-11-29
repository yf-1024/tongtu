import { Mesh, MeshBasicMaterial } from 'three';
import { planRemoveRoads, removalGroup } from '../core/network/operations';
import type { SegmentId } from '../core/network/types';
import { segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import type { RoadPick } from '../render/roads/RoadRenderer';
import type { EditorContext, HintText } from './EditorContext';
import { cancelKeys, resetNotice } from './hints';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

const HINT: HintText = (d) => `点击路段拆除，按住拖过可连续选中 · ${cancelKeys(d)} 退出`;
const dragHint =
  (n: number): HintText =>
  (d) =>
    `已选 ${n} 段，松开拆除 · ${cancelKeys(d)} 放弃`;
/** 拖动时相邻两次指针位置之间每隔这么多像素补一次拾取，快速划过也不漏段。 */
const SAMPLE_PX = 6;
/** 按下后指针离开按下点这么多像素才算拖动。 */
const DRAG_PX = 5;
const JUNCTION_HINT: HintText = (d) => `请点击路段 · ${cancelKeys(d)} 退出`;

/** 删除工具：悬停高亮路段，点击删除，按住左键拖过多段则累积选中、松开一次删（一个变更集）；出口匝道的逐级限速段和它们降到的那一段一起高亮、一起拆。 */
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
    const prev = this.pointer;
    this.pointer = { x: e.screenX, y: e.screenY };
    this.dirty = true;
    if (!this.selected) return;
    // 手滑几个像素不算拖动：还没离开按下点时只保留按下点下的那一段
    if (this.downAt && Math.hypot(e.screenX - this.downAt.x, e.screenY - this.downAt.y) < DRAG_PX) return;
    this.downAt = null;
    const before = this.selected.size;
    if (prev) {
      const n = Math.ceil(Math.hypot(e.screenX - prev.x, e.screenY - prev.y) / SAMPLE_PX);
      for (let i = 1; i < n; i++) this.collect(prev.x + ((e.screenX - prev.x) * i) / n, prev.y + ((e.screenY - prev.y) * i) / n);
    }
    this.collect(e.screenX, e.screenY);
    if (this.selected.size !== before) this.editor.setHint(dragHint(this.selected.size));
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    this.pointer = { x: e.screenX, y: e.screenY };
    this.selected = new Set();
    this.downAt = { x: e.screenX, y: e.screenY };
    this.collect(e.screenX, e.screenY);
    this.dirty = true;
    if (this.selected.size > 0) this.editor.setHint(dragHint(this.selected.size));
  }

  onPointerUp(e: ToolPointerEvent): void {
    if (e.button !== 0 || !this.selected) return;
    const ids = [...this.selected];
    this.selected = null;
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

  /** 拖动中把屏幕点下的路段（路口不算）加进选中。 */
  private collect(x: number, y: number): void {
    const pick = this.editor.pickRoad(x, y);
    if (pick?.kind === 'segment') this.selected!.add(pick.id);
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
  }
}
