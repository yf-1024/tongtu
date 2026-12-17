import type { Vec2 } from '../core/math/types';
import { snapToBoundary, splitLineNear } from '../core/parcels/operations';
import type { Parcel, SplitLineId } from '../core/parcels/types';
import { ParcelOverlay } from '../render/ParcelOverlay';
import type { EditorContext, HintText } from './EditorContext';
import { cancelKeys } from './hints';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

// 区划工具：显示街坊红线和地块边界，画切分线切地块，点地块选中（docs/design/zoning.md"街坊和地块"）。

const HINT: HintText = (d) => `点红线或切分线开始画切分线，点地块选中 · ${cancelKeys(d)} 退出`;
const DRAW_HINT: HintText = (d) => `点街坊内加折点，点红线或切分线结束 · Backspace 退回 · ${cancelKeys(d)} 取消`;
const LINE_HINT: HintText = (d) => `Delete 删除切分线 · ${cancelKeys(d)} 退出`;
/** 吸附半径（屏幕像素），换算成米后不小于 SNAP_MIN。 */
const SNAP_PX = 12;
const SNAP_MIN = 1;
/** 结束点离起点至少这么远（米），免得双击在同一处结束。 */
const MIN_LENGTH = 1;

export class ZoningTool implements Tool {
  readonly id = 'zoning';
  private ctx: ToolContext | null = null;
  private overlay: ParcelOverlay | null = null;
  private draftOverlay: ParcelOverlay | null = null;
  private pointer: { x: number; y: number; ground: Vec2 | null } | null = null;
  /** 正在画的切分线：已放下的点和所在街坊。 */
  private draft: { points: Vec2[]; blockKey: string } | null = null;
  /** 选中地块用点击处记住，路网改了以后按这个点重新找。 */
  private selectedAt: Vec2 | null = null;
  private hoverLine: SplitLineId | null = null;
  private lastRevision = -1;
  private lastZoom = 0;
  private dirty = false;
  private shownKey = '';

  constructor(private readonly editor: EditorContext) {}

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.overlay = new ParcelOverlay(ctx.overlay);
    this.draftOverlay = new ParcelOverlay(ctx.overlay);
    this.lastRevision = -1;
    this.dirty = true;
    this.editor.setHint(HINT);
  }

  deactivate(): void {
    this.overlay?.dispose();
    this.draftOverlay?.dispose();
    this.overlay = this.draftOverlay = null;
    this.draft = null;
    this.selectedAt = null;
    this.pointer = null;
    this.shownKey = '';
    this.editor.setStatusReading(null);
    this.ctx = null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY, ground: e.ground };
    this.dirty = true;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !e.ground) return;
    const p = e.ground;
    const snap = snapToBoundary(this.editor.parcels, p, this.snapRadius(e.screenX, e.screenY));
    this.dirty = true;
    if (!this.draft) {
      if (snap) {
        this.draft = { points: [snap.point], blockKey: snap.block.key };
        this.editor.setHint(DRAW_HINT);
        return;
      }
      this.selectedAt = this.editor.parcels.parcelAt(p) ? p : null;
      return;
    }
    const start = this.draft.points[0]!;
    if (snap && snap.block.key === this.draft.blockKey && Math.hypot(snap.point.x - start.x, snap.point.y - start.y) >= MIN_LENGTH) {
      const r = this.editor.actions.addSplitLine([...this.draft.points, snap.point], '画切分线');
      if (!r.ok) {
        this.editor.notify(r.errors.join('；'), 'error');
        return;
      }
      this.cancelDraft();
      return;
    }
    if (this.editor.parcels.blocks.blockAt(p)?.key !== this.draft.blockKey) {
      this.editor.notify('切分线不能跨出街坊', 'error');
      return;
    }
    this.draft.points.push(p);
  }

  onKeyDown(e: KeyboardEvent): boolean {
    if (e.key === 'Backspace' && this.draft) {
      this.draft.points.pop();
      if (this.draft.points.length === 0) this.cancelDraft();
      this.dirty = true;
      return true;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !this.draft && this.hoverLine !== null) {
      const r = this.editor.actions.removeSplitLine(this.hoverLine, '删除切分线');
      if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
      this.hoverLine = null;
      this.editor.setHint(HINT);
      return true;
    }
    return false;
  }

  /** 画到一半先放弃这条线；有选中的地块先取消选中；都没有时退出。 */
  onCancel(): boolean {
    if (this.draft) this.cancelDraft();
    else if (this.selectedAt) this.selectedAt = null;
    else {
      this.editor.exitTool();
      return false;
    }
    this.dirty = true;
    return true;
  }

  cursor(): 'pointer' | null {
    return this.draft || this.hoverLine !== null ? 'pointer' : null;
  }

  update(): void {
    if (!this.ctx || !this.overlay || !this.draftOverlay) return;
    const revised = this.editor.revision !== this.lastRevision;
    // 缩放变化超过约 40% 才按新线宽重画
    const zoom = Math.round(Math.log2(this.editor.camera.worldPerPixel) * 2);
    if (!this.dirty && !revised && zoom === this.lastZoom) return;
    this.lastZoom = zoom;
    this.dirty = false;
    this.lastRevision = this.editor.revision;
    const parcels = this.editor.parcels;
    const ground = this.editor.network.ground;
    if (this.draft && !parcels.blocks.getBlock(this.draft.blockKey)) this.cancelDraft();

    const p = this.pointer?.ground ?? null;
    const radius = this.pointer ? this.snapRadius(this.pointer.x, this.pointer.y) : SNAP_MIN;
    const snap = p ? snapToBoundary(parcels, p, radius) : null;
    const hovered = p && !this.draft ? (parcels.parcelAt(p) ?? null) : null;
    const prevLine = this.hoverLine;
    this.hoverLine = p && !this.draft ? splitLineNear(parcels, p, radius) : null;
    if (!this.draft && (prevLine === null) !== (this.hoverLine === null)) this.editor.setHint(this.hoverLine !== null ? LINE_HINT : HINT);

    const selected = this.selectedAt ? (parcels.parcelAt(this.selectedAt) ?? null) : null;
    if (this.selectedAt && !selected) this.selectedAt = null;
    const pixel = this.editor.camera.worldPerPixel;
    const key = `${this.editor.revision}|${parcelKey(selected)}|${parcelKey(hovered)}|${zoom}`;
    if (key !== this.shownKey) {
      this.shownKey = key;
      const blocks = parcels.blocks.blocks();
      this.overlay.show(
        {
          blocks,
          cuts: blocks.flatMap((b) => parcels.cutsOf(b)),
          planned: parcels.all().filter((x) => parcels.markersIn(x).length > 0),
          selected,
          hovered,
          pixel,
        },
        ground,
      );
      this.editor.setStatusReading(selected ? parcelReading(selected, parcels.markersIn(selected).length > 0) : null);
    }

    this.draftOverlay.clear();
    if (this.draft) {
      const end = snap && snap.block.key === this.draft.blockKey ? snap.point : p;
      const inside = end !== null && (snap !== null || parcels.blocks.blockAt(end)?.key === this.draft.blockKey);
      this.draftOverlay.showDraft(end ? [...this.draft.points, end] : this.draft.points, snap?.point ?? null, inside, ground, pixel);
    } else if (snap) {
      this.draftOverlay.showDraft([], snap.point, true, ground, pixel);
    }
  }

  private cancelDraft(): void {
    this.draft = null;
    this.dirty = true;
    this.editor.setHint(HINT);
  }

  /** 光标处 SNAP_PX 个像素对应的地面距离（米）。 */
  private snapRadius(x: number, y: number): number {
    const a = this.ctx?.pickAboveGround(x, y, 0);
    const b = this.ctx?.pickAboveGround(x + SNAP_PX, y, 0);
    if (!a || !b) return SNAP_MIN;
    return Math.max(SNAP_MIN, Math.hypot(b.x - a.x, b.y - a.y));
  }
}

function parcelKey(p: Parcel | null): string {
  return p ? `${p.blockKey}#${p.index}` : '';
}

function parcelReading(p: Parcel, planned: boolean): { text: string; tone: 'info'; title: string } {
  const text = `地块 ${areaText(p.area)} · ${planned ? '已规划' : '未规划'}`;
  return { text, tone: 'info', title: text };
}

/** 面积：1 公顷以上写公顷，以下写平方米。 */
function areaText(m2: number): string {
  return m2 >= 10000 ? `${(m2 / 10000).toFixed(2)} 公顷` : `${Math.round(m2)} m²`;
}
