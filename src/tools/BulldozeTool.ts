import { Mesh, MeshBasicMaterial } from 'three';
import { planRemoveRoad, removalGroup } from '../core/network/operations';
import type { SegmentId } from '../core/network/types';
import { segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import type { RoadPick } from '../render/roads/RoadRenderer';
import type { EditorContext, HintText } from './EditorContext';
import { cancelKeys, resetNotice } from './hints';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

const HINT: HintText = (d) => `点击路段拆除 · ${cancelKeys(d)} 退出`;
const JUNCTION_HINT: HintText = (d) => `请点击路段 · ${cancelKeys(d)} 退出`;

/** 删除工具：悬停高亮路段，点击删除；出口匝道的逐级限速段和它们降到的那一段一起高亮、一起拆。 */
export class BulldozeTool implements Tool {
  readonly id = 'bulldoze';
  private ctx: ToolContext | null = null;
  private pointer: { x: number; y: number } | null = null;
  private dirty = false;
  private lastRevision = -1;
  private hovered: RoadPick | null = null;
  private highlight: Mesh[] = [];
  private highlightId: SegmentId | null = null;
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
    this.setHighlight(null);
    this.pointer = null;
    this.hovered = null;
    this.ctx = null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY };
    this.dirty = true;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (!pick) return;
    if (pick.kind === 'junction') {
      this.editor.setHint(JUNCTION_HINT);
      return;
    }
    const plan = planRemoveRoad(this.editor.network, pick.id);
    if (!plan.ok) {
      this.editor.notify(plan.errors.join('；'), 'error');
      return;
    }
    this.editor.execute('删除道路', plan.changeset);
    const reset = resetNotice(plan);
    if (reset) this.editor.notify(reset, 'info');
    this.setHighlight(null);
    this.dirty = true;
  }

  /** 有选中的车时先取消选中，再按一次才回到浏览。 */
  onCancel(): void {
    if (this.editor.vehicles.hasSelection) this.editor.vehicles.clear();
    else this.editor.exitTool();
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
    if (pick?.kind === 'junction') {
      if (prev?.kind !== 'junction') this.editor.setHint(JUNCTION_HINT);
    } else if (prev?.kind === 'junction') {
      this.editor.setHint(HINT);
    }
    const sid = pick?.kind === 'segment' ? pick.id : null;
    if (sid !== this.highlightId || revised) this.setHighlight(sid);
  }

  private setHighlight(id: SegmentId | null): void {
    for (const m of this.highlight) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    this.highlight = [];
    this.highlightId = null;
    if (id === null || !this.ctx) return;
    for (const sid of removalGroup(this.editor.network, id)) {
      const g = this.editor.geometry.getSegment(sid);
      if (!g) continue;
      const m = new Mesh(segmentOverlayGeometry(g, this.editor.network.ground), this.material);
      m.renderOrder = 5;
      this.ctx.overlay.add(m);
      this.highlight.push(m);
    }
    this.highlightId = id;
  }
}
