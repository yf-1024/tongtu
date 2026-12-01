import { SOLID_APPROACH_LENGTH } from '../core/geometry/constants';
import { isMotorUse } from '../core/network/crossSections';
import { summarizeComfort } from '../core/geometry/comfortSpeed';
import { climbGradeLimit } from '../core/network/climbGrade';
import { approachShortName } from '../core/geometry/directions';
import { WIDENING_METHOD_NAMES } from '../core/network/approachLayout';
import { TURN_NAMES, approachOf, approachOptions } from '../core/network/approachRules';
import { type SegmentTrafficPatch, planApproachWidening, planSetSegmentTraffic } from '../core/network/laneOperations';
import type { SegmentEnd } from '../core/geometry/types';
import type { ApproachWidening, SegmentId } from '../core/network/types';
import type { ReadonlyRoadSegment } from '../core/network/view';
import { segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import { SegmentSignLabels } from '../render/signs/SegmentSignLabels';
import type { EditorContext } from './EditorContext';
import { segmentRevealPoints } from './revealPoints';
import { speedOf } from '../core/network/segmentSpeed';
import { OverlayHighlight } from './OverlayHighlight';
import type { ToolContext, ToolPointerEvent } from './Tool';
import type { SegmentEditInfo, WideningChange, WideningEndInfo } from './trafficEditTypes';

// 交通工具的"实线""限速""限行""展宽"模式（docs/modules/traffic-edit.md"禁止变道、限速、车型限行、进口道加车道页"）：点一段路选中它，在子面板里改属性。

export type SegmentMode = 'solid' | 'speed' | 'ban' | 'widen';

export function isSegmentMode(mode: string): mode is SegmentMode {
  return mode === 'solid' || mode === 'speed' || mode === 'ban' || mode === 'widen';
}

const MODE_WHAT: Readonly<Record<SegmentMode, string>> = {
  solid: '进口道实线长度、整段禁止变道',
  speed: '限速',
  ban: '限行车型',
  widen: '进口道加车道',
};

export class SegmentTrafficEditor {
  private ctx: ToolContext | null = null;
  private mode: SegmentMode = 'solid';
  private readonly hoverMark = new OverlayHighlight(0x9cc6ff, 0.3);
  // 选中的高亮要淡，路面标线（实线长度）得透得出来
  private readonly selectMark = new OverlayHighlight(0x3d8bf0, 0.2);
  private labels: SegmentSignLabels | null = null;
  private segmentId: SegmentId | null = null;
  private pointer: { x: number; y: number } | null = null;
  private hoverDirty = false;
  private lastRevision = -1;

  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
  ) {}

  enter(ctx: ToolContext, mode: SegmentMode): void {
    this.ctx = ctx;
    this.mode = mode;
    this.lastRevision = -1;
    if (mode === 'speed' || mode === 'ban') this.labels = new SegmentSignLabels(ctx.overlay);
  }

  leave(): void {
    this.labels?.dispose();
    this.labels = null;
    this.hoverMark.clear();
    this.selectMark.clear();
    this.segmentId = null;
    this.pointer = null;
    this.ctx = null;
  }

  hint(): string {
    const what = MODE_WHAT[this.mode];
    if (this.segmentId !== null) return `在面板里设定这段路的${what}`;
    return `点路段设定${what}`;
  }

  onPointerMove(e: ToolPointerEvent): void {
    this.pointer = { x: e.screenX, y: e.screenY };
    this.hoverDirty = true;
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    const pick = this.editor.pickRoad(e.screenX, e.screenY);
    if (pick?.kind === 'segment') {
      const changed = pick.id !== this.segmentId;
      this.select(pick.id);
      if (changed) this.editor.reveal(segmentRevealPoints(this.editor.geometry.getSegment(pick.id), e.ground));
    } else if (pick?.kind === 'junction') this.editor.notify('请点击路段', 'info');
  }

  cancel(): boolean {
    if (this.segmentId === null) return false;
    this.select(null);
    return true;
  }

  update(): void {
    if (!this.ctx) return;
    const revised = this.editor.revision !== this.lastRevision;
    if (revised) {
      this.lastRevision = this.editor.revision;
      if (this.segmentId !== null && !this.editor.network.getSegment(this.segmentId)) this.segmentId = null;
      const id = this.segmentId;
      this.selectMark.set(this.ctx.overlay, id === null ? null : String(id), () => this.segmentMesh(id!), true);
      this.showLabels();
      this.changed();
    }
    if (this.hoverDirty || revised) {
      this.hoverDirty = false;
      const p = this.pointer;
      const pick = p ? this.editor.pickRoad(p.x, p.y) : null;
      const id = pick?.kind === 'segment' && pick.id !== this.segmentId ? pick.id : null;
      this.hoverMark.set(this.ctx.overlay, id === null ? null : String(id), () => this.segmentMesh(id!), revised);
    }
  }

  info(): SegmentEditInfo | null {
    const seg = this.segmentId === null ? undefined : this.editor.network.getSegment(this.segmentId);
    const cs = seg && this.editor.network.getCrossSection(seg.crossSectionId);
    if (!seg || !cs) return null;
    const geom = this.editor.geometry.getSegment(seg.id);
    const centerline = geom?.centerline;
    const motor = (geom?.lanes ?? []).filter((l) => isMotorUse(l.use));
    const directions = { forward: motor.some((l) => l.direction === 'forward'), backward: motor.some((l) => l.direction === 'backward') };
    const comfort = centerline
      ? summarizeComfort(centerline, speedOf(this.editor.network, seg) / 3.6, climbGradeLimit(this.editor.network, seg), directions)
      : { curveKmh: null, gradeKmh: null };
    return {
      segmentId: seg.id,
      roadClass: cs.roadClass,
      crossSectionName: cs.name,
      approachSolidLength: seg.approachSolidLength ?? SOLID_APPROACH_LENGTH,
      approachSolidCustom: seg.approachSolidLength !== undefined,
      noLaneChange: seg.noLaneChange === true,
      speedLimitKmh: seg.speedLimitKmh ?? null,
      defaultSpeedKmh: cs.speedLimitKmh,
      otherSpeedLimitKmh: seg.otherSpeedLimitKmh ?? null,
      bannedVehicleTypes: seg.bannedVehicleTypes ?? 0,
      curveSpeedKmh: comfort.curveKmh,
      gradeSpeedKmh: comfort.gradeKmh,
      widening: (['start', 'end'] as const).flatMap((end) => {
        const w = this.wideningInfo(seg, end);
        return w ? [w] : [];
      }),
    };
  }

  private wideningInfo(seg: ReadonlyRoadSegment, end: SegmentEnd): WideningEndInfo | null {
    const net = this.editor.network;
    const options = approachOptions(net, seg, end);
    if (!options) return null;
    const node = end === 'start' ? seg.start : seg.end;
    const arm = this.editor.geometry.getJunction(node)?.arms.find((a) => a.segmentId === seg.id && a.end === end);
    const current = approachOf(seg, end) ?? null;
    const picked = current && options.find((o) => o.turn === current.turn)!;
    const layout = picked?.layout ?? null;
    return {
      end,
      name: arm ? approachShortName(arm.angle) : end === 'start' ? '起点一端' : '终点一端',
      current,
      options: options.map((o) => ({ turn: o.turn, reasons: o.reasons })),
      method: layout ? WIDENING_METHOD_NAMES[layout.method] : null,
      minLength: picked?.minLength ?? 0,
      maxLength: picked?.maxLength ?? 0,
      minTaper: picked?.minTaper ?? 0,
      maxTaper: picked?.maxTaper ?? 0,
      methods: (picked ?? options[0]!).methods.map((m) => ({ method: m.method, name: WIDENING_METHOD_NAMES[m.method], reasons: m.reasons })),
      chosenMethod: picked?.method ?? null,
      exitNote: layout && layout.exitAfter < layout.exitBefore ? `对向出口道由 ${layout.exitBefore} 条减为 ${layout.exitAfter} 条` : null,
    };
  }

  /**
   * 设定选中路段 end 一端的进口道展宽：turn 为 null 时取消；change 里没写的项，同一转向已有设置时沿用，否则用选项里的默认值。
   * 换转向时做法回到自动。
   */
  setWidening(end: SegmentEnd, turn: ApproachWidening['turn'] | null, change: WideningChange = {}): void {
    const seg = this.segmentId === null ? undefined : this.editor.network.getSegment(this.segmentId);
    if (!seg) return;
    let w: ApproachWidening | null = null;
    if (turn !== null) {
      const o = approachOptions(this.editor.network, seg, end)?.find((x) => x.turn === turn);
      if (!o) return;
      const method = change.method === undefined ? o.method : (change.method ?? undefined);
      w = { turn, length: change.length ?? o.length, taper: change.taper ?? o.taper, ...(method ? { method } : {}) };
    }
    const r = planApproachWidening(this.editor.network, seg.id, end, w);
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    const before = approachOf(seg, end);
    const label = w === null ? '取消进口道加车道' : before?.turn === w.turn ? (change.method !== undefined ? '改进口道展宽做法' : change.taper !== undefined ? '修改渐变段长度' : '修改展宽段长度') : `加${TURN_NAMES[w.turn]}专用车道`;
    this.editor.execute(label, r.changeset);
    // 组合路段加长或缩短后换了 id，面板跟着选中新的一段
    this.segmentId = r.segmentId;
    if (r.warnings.length > 0) this.editor.notify(r.warnings.join('；'), 'warn');
  }

  /**
   * 修改选中路段的属性。等于默认值的设定存成"没有值"：界面上"按默认"和"设成与默认相同的数"看起来一样，
   * 存法也应该只有一种，否则以后默认值变了，两者的表现会悄悄分开。
   */
  apply(patch: SegmentTrafficPatch): void {
    const info = this.info();
    if (!info) return;
    const p: { -readonly [K in keyof SegmentTrafficPatch]: SegmentTrafficPatch[K] } = { ...patch };
    if (p.speedLimitKmh === info.defaultSpeedKmh) p.speedLimitKmh = null;
    if (p.approachSolidLength === SOLID_APPROACH_LENGTH) p.approachSolidLength = null;
    const r = planSetSegmentTraffic(this.editor.network, info.segmentId, p);
    if (!r.ok) {
      this.editor.notify(r.errors.join('；'), 'error');
      return;
    }
    let label = '修改限速';
    if (p.approachSolidLength !== undefined) label = '修改进口道实线长度';
    else if (p.noLaneChange !== undefined) label = p.noLaneChange ? '整段禁止变道' : '取消整段禁止变道';
    else if (p.otherSpeedLimitKmh !== undefined) label = '修改除小客车外的限速';
    else if (p.bannedVehicleTypes !== undefined) label = '修改限行';
    this.editor.execute(label, r.changeset);
  }

  private select(id: SegmentId | null): void {
    this.segmentId = id;
    this.hoverDirty = true;
    if (this.ctx) this.selectMark.set(this.ctx.overlay, id === null ? null : String(id), () => this.segmentMesh(id!), true);
    this.changed();
  }

  private segmentMesh(id: SegmentId) {
    const g = this.editor.geometry.getSegment(id);
    return g ? segmentOverlayGeometry(g, this.editor.network.ground) : null;
  }

  private showLabels(): void {
    if (!this.labels) return;
    const net = this.editor.network;
    const geometry = this.editor.geometry;
    if (this.mode === 'ban') {
      const bans = net.segmentIds().flatMap((id) => {
        const mask = net.getSegment(id)!.bannedVehicleTypes ?? 0;
        return mask === 0 ? [] : [{ segmentId: id, mask }];
      });
      this.labels.showVehicleBans(geometry, bans);
      return;
    }
    const speeds = net.segmentIds().map((id) => {
      const seg = net.getSegment(id)!;
      const kmh = speedOf(net, seg);
      const other = seg.otherSpeedLimitKmh;
      return { segmentId: id, kmh, custom: seg.speedLimitKmh !== undefined || seg.partSpeedsKmh !== undefined, ...(other !== undefined && other < kmh ? { otherKmh: other } : {}) };
    });
    this.labels.showSpeedLimits(geometry, speeds);
  }
}
