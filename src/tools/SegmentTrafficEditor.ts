import { isMotorUse } from '../core/network/crossSections';
import { summarizeComfort } from '../core/geometry/comfortSpeed';
import { climbGradeLimit } from '../core/network/climbGrade';
import { approachShortName } from '../core/geometry/directions';
import { WIDENING_METHOD_NAMES } from '../core/network/approachLayout';
import { TURN_NAMES, approachOf, approachOptions } from '../core/network/approachRules';
import { planApproachWidening } from '../core/network/laneOperations';
import type { Changeset } from '../core/commands/Changeset';
import type { SegmentEnd } from '../core/geometry/types';
import type { ApproachWidening, SegmentId } from '../core/network/types';
import type { ReadonlyRoadSegment } from '../core/network/view';
import { segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import type { EditorContext } from './EditorContext';
import { segmentRevealPoints } from './revealPoints';
import { speedOf } from '../core/network/segmentSpeed';
import { OverlayHighlight } from './OverlayHighlight';
import type { ToolContext, ToolPointerEvent } from './Tool';
import type { SegmentEditInfo, WideningChange, WideningEndInfo } from './trafficEditTypes';

// 交通工具的"展宽"模式（docs/modules/traffic-edit.md"进口道加车道"）：点一段路选中它，在子面板里设进口道加车道。限速、限行、变道在编辑模式的圆盘里改。

export type SegmentMode = 'widen';

export function isSegmentMode(mode: string): mode is SegmentMode {
  return mode === 'widen';
}

export class SegmentTrafficEditor {
  private ctx: ToolContext | null = null;
  private readonly hoverMark = new OverlayHighlight(0x9cc6ff, 0.3);
  // 选中的高亮要淡，路面标线（实线长度）得透得出来
  private readonly selectMark = new OverlayHighlight(0x3d8bf0, 0.2);
  private segmentId: SegmentId | null = null;
  private pointer: { x: number; y: number } | null = null;
  private hoverDirty = false;
  private lastRevision = -1;

  constructor(
    private readonly editor: EditorContext,
    private readonly changed: () => void,
    /** 改完路网后通知：组合路段被加长或缩短会换掉这段的 id，选中的路要跟着换。 */
    private readonly onEdit: (cs: Changeset) => void = () => {},
  ) {}

  enter(ctx: ToolContext): void {
    this.ctx = ctx;
    this.lastRevision = -1;
  }

  leave(): void {
    this.hoverMark.clear();
    this.selectMark.clear();
    this.segmentId = null;
    this.pointer = null;
    this.ctx = null;
  }

  hint(): string {
    return this.segmentId !== null ? '在面板里设定这段路的进口道加车道' : '点路段设定进口道加车道';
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
   * 换转向时做法回到自动、条数回到 1 条新车道且没有出口道展宽。
   */
  setWidening(end: SegmentEnd, turn: ApproachWidening['turn'] | null, change: WideningChange = {}): void {
    const seg = this.segmentId === null ? undefined : this.editor.network.getSegment(this.segmentId);
    if (!seg) return;
    let w: ApproachWidening | null = null;
    if (turn !== null) {
      const o = approachOptions(this.editor.network, seg, end)?.find((x) => x.turn === turn);
      if (!o) return;
      const method = change.method === undefined ? o.method : (change.method ?? undefined);
      w = {
        turn,
        length: change.length ?? o.length,
        taper: change.taper ?? o.taper,
        ...(method ? { method } : {}),
        ...(o.lanes !== 1 ? { lanes: o.lanes } : {}),
        ...(o.exitLanes ? { exitLanes: o.exitLanes } : {}),
      };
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
    this.onEdit(r.changeset);
    if (r.warnings.length > 0) this.editor.notify(r.warnings.join('；'), 'warn');
  }

  /** 编辑模式选中路段后点圆盘的"进口道加车道"：直接选中这一段，不用再在地图上点。 */
  selectSegment(id: SegmentId): void {
    this.select(id);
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
}
