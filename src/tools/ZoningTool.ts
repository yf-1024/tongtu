import type { Vec2 } from '../core/math/types';
import { facilityName } from '../core/parcels/facilities';
import { FAR_RANGE, floorArea, HEIGHT_RANGE, indicatorWarnings, intensitySpec, LAND_USE_NAMES, SHARE_RANGE, SHOP_USES, zoningOf } from '../core/parcels/landUse';
import { DoorPlanner, doorWarnings } from '../core/parcels/doors';
import { snapToBoundary, splitLineNear } from '../core/parcels/operations';
import type { Intensity, LandUse, Layout, Parcel, ParcelMarker, SplitLineId } from '../core/parcels/types';
import { ParcelOverlay } from '../render/ParcelOverlay';
import { EMPTY_ZONING_PANEL, type ZoningBrush, type ZoningBrushPatch, type ZoningPanelInfo } from './zoningPanel';
import type { EditorContext, HintText } from './EditorContext';
import { DoorDrag } from './doorDrag';
import { cancelKeys } from './hints';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';

// 区划工具：显示街坊红线和地块边界，画切分线切地块，点地块选中；选了用地性质时点或拖过地块刷用地
// （docs/design/zoning.md"街坊和地块""三种放法"）；不拿画笔时指着地块的门按住可沿红线拖动（"门"）。

const HINT: HintText = (d) => `点红线或切分线开始画切分线，点地块选中 · ${cancelKeys(d)} 退出`;
const DRAW_HINT: HintText = (d) => `点街坊内加折点，点红线或切分线结束 · Backspace 退回 · ${cancelKeys(d)} 取消`;
const LINE_HINT: HintText = (d) => `Delete 删除切分线 · ${cancelKeys(d)} 退出`;
const DOOR_HINT: HintText = (d) => `按住沿红线拖门，松开放下 · ${cancelKeys(d)} 取消拖动`;
const FACILITY_HINT: HintText = (d) => `点地块里靠近红线的位置放设施，自动切出子地块 · ${cancelKeys(d)} 放下设施`;
const BRUSH_HINT: HintText = (d) => `点地块或按住拖过几个地块刷用地 · ${cancelKeys(d)} 放下画笔`;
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
  private doorOverlay: ParcelOverlay | null = null;
  private readonly doorDrag: DoorDrag;
  private doorKey = '';
  /** 上一帧光标在门上（状态栏提示用）。 */
  private doorHover = false;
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
  private brush: ZoningBrush = EMPTY_ZONING_PANEL.brush;
  /** 按住左键正在刷：经过的点（每个地块记第一个点）。 */
  private stroke: Vec2[] | null = null;
  private panelKey = '';

  constructor(
    private readonly editor: EditorContext,
    private readonly onPanel: (info: ZoningPanelInfo) => void,
  ) {
    this.doorDrag = new DoorDrag(editor);
  }

  /** 改选中地块的排法；null 按性质和档取默认。 */
  setSelectedLayout(layout: Layout | null): void {
    const m = this.selectedMarker();
    if (!m) return;
    const r = this.editor.actions.setParcelLayout(m.id, layout, '改排法');
    if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
  }

  /** 选中地块的门恢复按规则自动开。 */
  resetSelectedDoors(): void {
    const m = this.selectedMarker();
    if (!m) return;
    const r = this.editor.actions.resetParcelDoors(m.id, '门恢复自动');
    if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
  }

  /** 改画笔；use 设为 null 放下画笔。 */
  setBrush(patch: ZoningBrushPatch): void {
    const { shareDelta, ...rest } = patch;
    const share = this.brush.commercialShare + (shareDelta ?? 0);
    this.brush = { ...this.brush, ...rest, commercialShare: Math.round(Math.min(SHARE_RANGE.max, Math.max(SHARE_RANGE.min, share)) * 100) / 100 };
    // 刷用地和放设施互斥：选了一个就放下另一个
    if (rest.use) this.brush = { ...this.brush, facility: null };
    else if (rest.facility) this.brush = { ...this.brush, use: null };
    this.stroke = null;
    if (this.holding()) this.cancelDraft();
    this.editor.setHint(this.hintForBrush());
    this.dirty = true;
    this.pushPanel(true);
  }

  /** 手里拿着画笔或设施。 */
  private holding(): boolean {
    return this.brush.use !== null || this.brush.facility !== null;
  }

  private hintForBrush(): HintText {
    return this.brush.facility !== null ? FACILITY_HINT : this.brush.use !== null ? BRUSH_HINT : HINT;
  }

  /** 开关选中地块的沿街底商。 */
  setSelectedShops(on: boolean): void {
    const m = this.selectedMarker();
    if (!m) return;
    const r = this.editor.actions.setParcelShops(m.id, on, on ? '开沿街底商' : '关沿街底商');
    if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
  }

  /** 改选中地块的档：性质不变，指标换成新档的默认值。设施地块的指标由规模档定，没有档。 */
  setSelectedIntensity(intensity: Intensity): void {
    const m = this.selectedMarker();
    if (!m || m.use === 'public') return;
    const r = this.editor.actions.zoneParcels([m.position], zoningOf(m.use, intensity, m.commercialShare), '改强度档');
    if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
  }

  /** 选中地块的容积率、限高、商业占比在当前值上加减；超出规范上限只提示。 */
  adjustSelectedIndicators(delta: { readonly far?: number; readonly height?: number; readonly commercialShare?: number }): void {
    const m = this.selectedMarker();
    if (!m) return;
    const round = (x: number) => Math.round(x * 100) / 100;
    const patch = {
      ...(delta.far !== undefined ? { far: round(Math.min(FAR_RANGE.max, Math.max(FAR_RANGE.min, m.far + delta.far))) } : {}),
      ...(delta.height !== undefined ? { height: round(Math.min(HEIGHT_RANGE.max, Math.max(HEIGHT_RANGE.min, m.height + delta.height))) } : {}),
      ...(delta.commercialShare !== undefined && m.commercialShare !== undefined
        ? { commercialShare: round(Math.min(SHARE_RANGE.max, Math.max(SHARE_RANGE.min, m.commercialShare + delta.commercialShare))) }
        : {}),
    };
    const r = this.editor.actions.setParcelIndicators(m.id, patch, '改地块指标');
    if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
  }

  /** 选中地块的性质改成 use（'none' 清除规划），档沿用地块原来的档，未规划时用画笔的档。 */
  setSelectedUse(use: LandUse | 'none'): void {
    if (!this.selectedAt) return;
    const m = this.selectedMarker();
    // 性质没变时保留手改的指标
    if ((m?.use ?? 'none') === use) return;
    const zoning = use === 'none' ? null : zoningOf(use, m?.intensity ?? this.brush.intensity, m?.commercialShare ?? this.brush.commercialShare);
    const r = this.editor.actions.zoneParcels([m?.position ?? this.selectedAt], zoning, use === 'none' ? '清除用地' : '刷用地');
    if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
  }

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.overlay = new ParcelOverlay(ctx.overlay);
    this.draftOverlay = new ParcelOverlay(ctx.overlay);
    this.doorOverlay = new ParcelOverlay(ctx.overlay);
    this.doorKey = '';
    this.lastRevision = -1;
    this.dirty = true;
    this.editor.setHint(this.hintForBrush());
    this.pushPanel(true);
  }

  deactivate(): void {
    this.overlay?.dispose();
    this.draftOverlay?.dispose();
    this.doorOverlay?.dispose();
    this.overlay = this.draftOverlay = this.doorOverlay = null;
    this.doorDrag.cancel();
    this.doorDrag.hover = null;
    this.doorHover = false;
    this.editor.hideLabel();
    this.draft = null;
    this.selectedAt = null;
    this.pointer = null;
    this.stroke = null;
    this.shownKey = '';
    this.pushPanel(true);
    this.editor.setStatusReading(null);
    this.ctx = null;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY, ground: e.ground };
    this.dirty = true;
    if (this.stroke && e.ground) this.addToStroke(e.ground);
    if (this.doorDrag.dragging && e.ground) this.doorDrag.move(e.ground);
  }

  onPointerUp(e: ToolPointerEvent): void {
    if (e.button === 0 && this.doorDrag.dragging) {
      this.doorDrag.finish();
      this.dirty = true;
      return;
    }
    if (e.button !== 0 || !this.stroke) return;
    const points = this.stroke;
    this.stroke = null;
    this.dirty = true;
    const use = this.brush.use;
    if (points.length === 0 || use === null) return;
    const zoning = use === 'none' ? null : zoningOf(use, this.brush.intensity, this.brush.commercialShare);
    const r = this.editor.actions.zoneParcels(points, zoning, use === 'none' ? '清除用地' : `刷用地：${LAND_USE_NAMES[use]}`);
    if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
    // 刷完选中最后一块，面板显示它的指标
    else this.selectedAt = points[points.length - 1]!;
  }

  onPointerLeave(): void {
    this.pointer = null;
    this.dirty = true;
  }

  onPointerCancel(): void {
    this.stroke = null;
    this.doorDrag.cancel();
    this.dirty = true;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0 || !e.ground) return;
    const p = e.ground;
    if (this.brush.facility) {
      const r = this.editor.actions.placeFacility(p, this.brush.facility, `放设施：${facilityName(this.brush.facility)}`);
      if (!r.ok) this.editor.notify(r.errors.join('；'), 'error');
      else {
        // 选中新放的设施地块：id 最大的设施标记点（切开的剩余地块可能复制出更大 id 的普通标记点）
        const last = this.editor.parcels.network.parcelData.markers().filter((m) => m.facility).at(-1);
        this.selectedAt = last!.position;
      }
      this.dirty = true;
      return;
    }
    if (this.brush.use !== null) {
      this.stroke = [];
      this.addToStroke(p);
      this.dirty = true;
      return;
    }
    this.dirty = true;
    // 门在红线上：指着门时按下是拖门，不是开始画切分线
    if (!this.draft) {
      this.doorDrag.pointAt(p, this.snapRadius(e.screenX, e.screenY));
      if (this.doorDrag.start()) return;
    }
    const snap = snapToBoundary(this.editor.parcels, p, this.snapRadius(e.screenX, e.screenY));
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

  /** 画到一半先放弃这条线；拿着画笔先放下；有选中的地块再取消选中；都没有时退出。 */
  onCancel(): boolean {
    if (this.doorDrag.cancel()) this.dirty = true;
    else if (this.draft) this.cancelDraft();
    else if (this.stroke) this.stroke = null;
    else if (this.holding()) this.setBrush({ use: null, facility: null });
    else if (this.selectedAt) this.selectedAt = null;
    else {
      this.editor.exitTool();
      return false;
    }
    this.dirty = true;
    return true;
  }

  cursor(): 'pointer' | null {
    return this.draft || this.hoverLine !== null || this.holding() || this.doorDrag.hover || this.doorDrag.dragging ? 'pointer' : null;
  }

  update(): void {
    if (!this.ctx || !this.overlay || !this.draftOverlay || !this.doorOverlay) return;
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
    const painting = this.holding();
    this.doorDrag.pointAt(p && !painting && !this.draft ? p : null, radius);
    const onDoor = this.doorDrag.hover !== null || this.doorDrag.dragging;
    const snap = p && !painting && !onDoor ? snapToBoundary(parcels, p, radius) : null;
    const hovered = p && !this.draft ? (parcels.parcelAt(p) ?? null) : null;
    const prevHint = this.doorHover ? DOOR_HINT : this.hoverLine !== null ? LINE_HINT : HINT;
    this.hoverLine = p && !this.draft && !painting && !onDoor ? splitLineNear(parcels, p, radius) : null;
    this.doorHover = onDoor;
    const hint = onDoor ? DOOR_HINT : this.hoverLine !== null ? LINE_HINT : HINT;
    if (!this.draft && !painting && hint !== prevHint) this.editor.setHint(hint);

    const selected = this.selectedAt ? (parcels.parcelAt(this.selectedAt) ?? null) : null;
    if (this.selectedAt && !selected) this.selectedAt = null;
    const pixel = this.editor.camera.worldPerPixel;
    const stroked = this.stroke ? this.stroke.map((q) => parcels.parcelAt(q)).filter((x): x is Parcel => x !== undefined) : [];
    const key = `${this.editor.revision}|${parcelKey(selected)}|${parcelKey(hovered)}|${stroked.map(parcelKey).join(',')}|${this.brush.use}|${zoom}`;
    if (key !== this.shownKey) {
      this.shownKey = key;
      const blocks = parcels.blocks.blocks();
      const planned: { parcel: Parcel; use: LandUse }[] = [];
      for (const x of parcels.all()) {
        const m = parcels.markersIn(x)[0];
        if (m) planned.push({ parcel: x, use: m.use });
      }
      const brushUse = this.brush.use;
      this.overlay.show(
        {
          blocks,
          cuts: blocks.flatMap((b) => parcels.cutsOf(b)),
          planned,
          selected,
          hovered,
          brush: brushUse === null ? null : { use: brushUse === 'none' ? null : brushUse, parcels: stroked.length > 0 ? stroked : hovered ? [hovered] : [] },
          pixel,
        },
        ground,
      );
      this.editor.setStatusReading(selected ? parcelReading(selected, parcels.markersIn(selected)[0] ?? null) : null);
    }
    this.pushPanel(false);
    this.showDoors(painting, pixel);

    this.draftOverlay.clear();
    if (this.draft) {
      const end = snap && snap.block.key === this.draft.blockKey ? snap.point : p;
      const inside = end !== null && (snap !== null || parcels.blocks.blockAt(end)?.key === this.draft.blockKey);
      this.draftOverlay.showDraft(end ? [...this.draft.points, end] : this.draft.points, snap?.point ?? null, inside, ground, pixel);
    } else if (snap) {
      this.draftOverlay.showDraft([], snap.point, true, ground, pixel);
    }
  }

  /** 门点和光标旁的门说明；拿着画笔时不画。 */
  private showDoors(painting: boolean, pixel: number): void {
    const marks = painting ? [] : this.doorDrag.marks();
    const key = `${JSON.stringify(marks)}|${this.lastZoom}`;
    if (key !== this.doorKey) {
      this.doorKey = key;
      this.doorOverlay!.clear();
      this.doorOverlay!.showDoors(marks, this.editor.network.ground, pixel);
    }
    const lines = painting ? [] : this.doorDrag.label();
    if (lines.length > 0 && this.pointer) this.editor.showLabel(this.pointer.x, this.pointer.y, lines);
    else this.editor.hideLabel();
  }

  private addToStroke(p: Vec2): void {
    const parcel = this.editor.parcels.parcelAt(p);
    if (!parcel || this.stroke!.some((q) => this.editor.parcels.parcelAt(q) === parcel)) return;
    this.stroke!.push(p);
  }

  private selectedParcel(): Parcel | null {
    return this.selectedAt ? (this.editor.parcels.parcelAt(this.selectedAt) ?? null) : null;
  }

  private selectedMarker(): ParcelMarker | null {
    const parcel = this.selectedParcel();
    return parcel ? (this.editor.parcels.markersIn(parcel)[0] ?? null) : null;
  }

  /** 画笔或选中地块的数据变了才推给面板。 */
  private pushPanel(force: boolean): void {
    const parcel = this.ctx ? this.selectedParcel() : null;
    const marker = parcel ? (this.editor.parcels.markersIn(parcel)[0] ?? null) : null;
    const key = JSON.stringify([this.brush, parcelKey(parcel), parcel?.area, marker, this.editor.revision]);
    if (!force && key === this.panelKey) return;
    this.panelKey = key;
    const planner = new DoorPlanner(this.editor.parcels, this.editor.geometry);
    const doors = parcel && marker ? planner.of(parcel) : null;
    const shopFrontage = parcel && marker && SHOP_USES.has(marker.use) ? planner.shopFrontage(parcel) : 0;
    this.onPanel({
      brush: this.brush,
      selected: parcel
        ? {
            area: parcel.area,
            marker,
            spec: marker ? intensitySpec(marker.use, marker.intensity) : null,
            floorArea: marker ? floorArea(marker, parcel.area, shopFrontage) : null,
            shopFrontage,
            warnings: marker ? indicatorWarnings(marker) : [],
            doors: doors?.doors.map((d) => ({ kind: d.kind, roadClass: d.roadClass, auto: d.auto })) ?? [],
            doorWarnings: doors?.doors.flatMap(doorWarnings) ?? [],
          }
        : null,
    });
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

function parcelReading(p: Parcel, marker: ParcelMarker | null): { text: string; tone: 'info'; title: string } {
  const text = `地块 ${areaText(p.area)} · ${marker ? (marker.facility ? facilityName(marker.facility) : LAND_USE_NAMES[marker.use]) : '未规划'}`;
  return { text, tone: 'info', title: text };
}

/** 建筑面积：1 万平方米以上写万 m²。 */
export function floorAreaText(m2: number): string {
  return m2 >= 10000 ? `${(m2 / 10000).toFixed(2)} 万 m²` : `${Math.round(m2)} m²`;
}

/** 面积：1 公顷以上写公顷，以下写平方米。 */
export function areaText(m2: number): string {
  return m2 >= 10000 ? `${(m2 / 10000).toFixed(2)} 公顷` : `${Math.round(m2)} m²`;
}
