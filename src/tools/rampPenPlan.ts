import type { Changeset } from '../core/commands/Changeset';
import { DECK_THICKNESS } from '../core/geometry/constants';
import type { SegmentGeometry } from '../core/geometry/types';
import { buildSampledCurve } from '../core/math/curve';
import type { Vec2 } from '../core/math/types';
import { normalize, sub } from '../core/math/vec';
import { rampCurveRadius } from '../core/network/alignment';
import { totalWidth } from '../core/network/crossSections';
import type { CrossingMark, WaterChoice } from '../core/network/crossingRoad';
import { computeRoadPreview } from '../core/network/operations';
import { type RampPathPiece, type RampPoint, type RampRadiusSpan, type RampStroke, rampPath, rampRadiusSpans } from '../core/network/rampPath';
import { planRampFork } from '../core/network/rampFork';
import { planRamp } from '../core/network/rampPlan';
import { findInterchanges, interchangeNear, interchangeWith } from '../core/network/interchangeFootprint';
import { OverlayView } from '../core/network/view';
import { type RampLaneStrip, type RampSite, rampDrawStart, rampPreviewGeometry, rampSiteRanges } from '../core/network/rampSite';
import { type RampKind, type RampPlanResult, SINGLE_LANE_RAMP } from '../core/network/rampTypes';
import { type WaterSpan, mergeCurves, pathWaterSpans } from '../core/network/waterCrossing';
import { TUNNEL_BELOW_BED } from '../core/water';
import { MIN_RADIUS_MARGIN } from '../core/network/rules';
import { measureRoad } from '../core/snapping/measure';
import type { RoadCrossing, SnapResult } from '../core/snapping/types';
import { junctionOverlayGeometry, segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import { interchangeReading } from './format';
import { chainStart, checkSite, draftStart, drawSite, drawStart, endDirectionAt, farElevation, path, rampCode, rememberSite, siteKey, solvePath } from './rampPenLine';
import { connectRequest, entryRequest, exitRequest, forkRequest, planConnect, planDraft } from './rampPenRequest';
import { ribbon, sideOf, stripGeometry } from './rampPenShape';
import { RADIUS_SPAN_MARGIN, type RampPenState, SITE_RANGE_REACH, SITE_RANGE_STEP, TONE_COLORS } from './rampPenState';

export function clearLane(pen: RampPenState): void {
  pen.laneFit.clear();
  pen.laneBad.clear();
  pen.rangeFit.clear();
  pen.rangeBad.clear();
}

export function clearPreview(pen: RampPenState): void {
  pen.preview.clear();
  clearRadiusSpans(pen);
}

export function clearRadiusSpans(pen: RampPenState): void {
  pen.radiusSpans = [];
  pen.radiusMeshes.general.clear();
  pen.radiusMeshes.limit.clear();
}

export function refreshReading(pen: RampPenState): void {
  const net = pen.editor.network;
  if (pen.interchanges?.revision !== pen.editor.revision) {
    pen.interchanges = { revision: pen.editor.revision, list: findInterchanges(net, net.segmentIds()) };
  }
  const list = pen.interchanges.list;
  const cs = planChangeset(pen);
  let ic = cs ? interchangeWith(new OverlayView(net, cs), list, cs) : null;
  if (!ic) {
    const p = pen.site?.position ?? pen.fork?.position ?? pen.start?.position ?? pen.hoverSite?.position ?? pen.hoverFork?.position;
    ic = p ? interchangeNear(list, p) : null;
  }
  pen.reading = ic ? interchangeReading(ic) : null;
}

/** 本帧规划通过的变更集；规划失败或没有规划时 null。 */
export function planChangeset(pen: RampPenState): Changeset | null {
  switch (pen.mode) {
    case 'exit':
    case 'entry':
      return pen.plan?.ok ? pen.plan.changeset : null;
    case 'draft':
      return pen.draftPlan?.ok ? pen.draftPlan.changeset : null;
    case 'connect':
      return pen.connectPlan?.ok ? pen.connectPlan.changeset : null;
    case 'fork':
      return pen.forkPlan?.ok ? pen.forkPlan.changeset : null;
    default:
      return null;
  }
}

/** 认领结束或退出：清掉所有预览、标记和标签。 */
export function clearVisuals(pen: RampPenState): void {
  pen.preview.clear();
  clearLane(pen);
  clearRadiusSpans(pen);
  for (const m of Object.values(pen.markers)) m.visible = false;
  for (const m of pen.viaMarkers) m.visible = false;
  pen.crossingList = [];
  pen.clearance = null;
  pen.waterSpans = [];
  pen.waterMarks = [];
  pen.plan = null;
  pen.connectPlan = null;
  pen.forkPlan = null;
  pen.siteCheck = null;
  pen.reading = null;
  pen.editor.hideLabel();
}

export function showRadiusSpans(pen: RampPenState, spans: readonly RampRadiusSpan[]): void {
  pen.radiusSpans = spans;
  const cs = pen.rampSection(pen.fork ? SINGLE_LANE_RAMP : pen.cs());
  const half = (cs ? totalWidth(cs) : 8) / 2 + RADIUS_SPAN_MARGIN;
  const overlay = pen.ctx?.overlay ?? null;
  for (const level of ['general', 'limit'] as const) {
    pen.radiusMeshes[level].set(
      overlay,
      spans.filter((x) => x.level === level).map((x) => stripGeometry(ribbon(x.points, half))),
    );
  }
}

/** 在主线上画出附加车道（加速、减速车道连渐变段）的范围，放不下的部分标红；同时标出光标附近各处的档位。 */
export function runSiteCheck(pen: RampPenState, s: RampSite, kind: RampKind): void {
  const t0 = performance.now();
  pen.siteCheck = checkSite(pen, s, kind);
  rememberSite(pen, siteKey(pen, s, kind), s, pen.siteCheck);
  pen.lastPlanMs = performance.now() - t0;
  const overlay = pen.ctx?.overlay ?? null;
  const by = (strips: readonly RampLaneStrip[], level: RampLaneStrip['level']) => strips.filter((x) => x.level === level).map(stripGeometry);
  const { strips } = pen.siteCheck;
  pen.laneFit.set(overlay, by(strips, 'ok'));
  pen.laneBad.set(overlay, by(strips, 'blocked'));
  const inputs = pen.host.inputs();
  const ranges = rampSiteRanges(pen.editor.network, { kind, segmentId: s.segmentId, s: s.s, crossSectionId: inputs.crossSectionId, junctionLanes: inputs.junctionLanes, side: sideOf(s) }, SITE_RANGE_REACH, SITE_RANGE_STEP);
  pen.rangeFit.set(overlay, by(ranges, 'ok'));
  pen.rangeBad.set(overlay, by(ranges, 'blocked'));
}

export function setTone(pen: RampPenState, tone: keyof typeof TONE_COLORS): void {
  pen.previewMaterial.color.setHex(TONE_COLORS[tone]);
}

export function runPlan(pen: RampPenState): void {
  // 本帧没量交叉点的模式（集散车道、规划失败等）不能留着上一帧的结果
  pen.crossingList = [];
  pen.clearance = null;
  pen.waterSpans = [];
  pen.waterMarks = [];
  switch (pen.mode) {
    case 'none':
      return;
    case 'site':
      pen.plan = null;
      clearPreview(pen);
      if (pen.hoverSite) runSiteCheck(pen, pen.hoverSite, 'exit');
      else {
        pen.siteCheck = null;
        clearLane(pen);
      }
      return;
    case 'entry':
      runEntryPlan(pen);
      return;
    case 'connect':
      runConnectPlan(pen);
      return;
    case 'fork':
      runForkPlan(pen);
      return;
    case 'exit':
      runExitPlan(pen);
      return;
    case 'draft':
      runDraftPlan(pen);
      return;
  }
}

export function runExitPlan(pen: RampPenState): void {
  clearLane(pen);
  const ready = solveToCursor(pen, (failed) => {
    pen.plan = failed;
    if (!failed) pen.solve = null;
  });
  if (!ready) return;
  const { far, z, strokes } = ready;
  const t0 = performance.now();
  pen.plan = planRamp(pen.editor.network, exitRequest(pen, far.target, z, strokes));
  pen.lastPlanMs = performance.now() - t0;
  showRampPlan(pen, pen.plan, 'exit', strokes, far.position, z);
  computeCrossings(pen, pathPieces(pen, strokes, { position: far.position, elevation: z }, 'exit'));
}

/**
 * 三种规划（出口、中间点、分岔）共用的开头：取光标远端和起点，解线形，算远端高程和笔画。
 * 没有光标或起点时清空预览，线形解不出时把失败结果交给 setFailed，都返回 null。
 */
export function solveToCursor(pen: RampPenState, setFailed: (failed: { ok: false; errors: string[]; warnings: [] } | null) => void): { far: SnapResult; z: number; strokes: RampStroke[] } | null {
  const far = pen.hoverFar;
  const from = chainStart(pen);
  if (!far || !from) {
    setFailed(null);
    clearPreview(pen);
    return null;
  }
  const solved = solvePath(pen, from, far.position, endDirectionAt(pen, far.target), far.elevation);
  pen.solve = solved;
  if (!solved.ok) {
    setFailed({ ok: false, errors: [solved.error], warnings: [] });
    setTone(pen, 'error');
    clearPreview(pen);
    return null;
  }
  const z = farElevation(pen, far, from, solved.cand.length);
  return { far, z, strokes: [...pen.strokes, path(pen, solved.cand.pieces)] };
}

export function runEntryPlan(pen: RampPenState): void {
  const site = pen.hoverSite;
  const start = pen.start;
  if (!site || !start) return;
  runSiteCheck(pen, site, 'entry');
  const req = entryRequest(pen);
  if (!req || !req.ok) {
    pen.plan = req && !req.ok ? { ok: false, errors: [req.error], warnings: [] } : null;
    if (req && !req.ok) setTone(pen, 'error');
    clearPreview(pen);
    return;
  }
  const t0 = performance.now();
  pen.plan = planRamp(pen.editor.network, req.request);
  pen.lastPlanMs = performance.now() - t0;
  const far = draftStart(pen)!;
  showRampPlan(pen, pen.plan, 'entry', req.request.strokes!, far.position, far.elevation);
  computeCrossings(pen, pathPieces(pen, req.request.strokes!, far, 'entry'));
}

/** draft 模式：已放的中间点加上到光标这一笔，按不接主线的匝道类路规划和预览。 */
export function runDraftPlan(pen: RampPenState): void {
  pen.plan = null;
  const ready = solveToCursor(pen, (failed) => (pen.draftPlan = failed));
  if (!ready) return;
  const { far, z, strokes } = ready;
  const t0 = performance.now();
  const plan = planDraft(pen, far.target, z, strokes);
  pen.draftPlan = plan;
  pen.lastPlanMs = performance.now() - t0;
  setTone(pen, !plan.ok ? 'error' : plan.warnings.length > 0 ? 'warn' : 'ok');
  if (plan.ok) {
    showPreviewOf(pen, plan.changeset);
    clearRadiusSpans(pen);
  } else {
    showRough(pen, strokes, far.position, z, 'exit');
  }
  computeCrossings(pen, pathPieces(pen, strokes, { position: far.position, elevation: z }, 'exit'));
}

export function runConnectPlan(pen: RampPenState): void {
  const t0 = performance.now();
  const plan = planConnect(pen);
  pen.connectPlan = plan;
  const planMs = performance.now() - t0;
  const site = pen.hoverSite;
  if (site) runSiteCheck(pen, site, 'entry');
  pen.lastPlanMs = planMs;
  pen.plan = null;
  // 过水时规划本来就会被水规则拒绝，水段要按线形先算，面板才出桥 / 隧道按钮
  const req = connectRequest(pen);
  const solved = pen.solve;
  if (req && solved?.ok) computeCrossings(pen, pathPieces(pen, [...pen.strokes, path(pen, solved.cand.pieces)], req.end, 'exit'));
  if (!plan.ok) {
    setTone(pen, 'error');
    clearPreview(pen);
    return;
  }
  setTone(pen, plan.warnings.length > 0 ? 'warn' : 'ok');
  showPreviewOf(pen, plan.changeset);
  showRadiusSpans(pen, [...plan.first.shape.radiusSpans, ...plan.second.shape.radiusSpans]);
}

export function runForkPlan(pen: RampPenState): void {
  pen.plan = null;
  const ready = solveToCursor(pen, (failed) => (pen.forkPlan = failed));
  if (!ready) return;
  const { far, z, strokes } = ready;
  // 分岔的预览线形也过水：面板的桥 / 隧道按钮按它显示
  const preview = pathPieces(pen, strokes, { position: far.position, elevation: z }, 'exit');
  if (preview?.ok) computeCrossings(pen, preview);
  const req = forkRequest(pen, far.target, z, strokes)!;
  const t0 = performance.now();
  const plan = planRampFork(pen.editor.network, req);
  pen.forkPlan = plan;
  pen.lastPlanMs = performance.now() - t0;
  setTone(pen, !plan.ok ? 'error' : plan.warnings.length > 0 ? 'warn' : 'ok');
  if (plan.ok) {
    showPreviewOf(pen, plan.changeset);
    showRadiusSpans(pen, plan.shapes.flatMap((sh) => sh.radiusSpans));
  } else {
    showRough(pen, strokes, far.position, z, 'exit');
  }
}

export function showPreviewOf(pen: RampPenState, changeset: Changeset): void {
  const ground = pen.editor.network.ground;
  const g = rampPreviewGeometry(pen.editor.network, changeset);
  pen.preview.set(pen.ctx?.overlay ?? null, [...g.segments.map((s) => segmentOverlayGeometry(s, ground)), ...g.junctions.map((j) => junctionOverlayGeometry(j, ground))]);
}

/** 出口、入口的预览：规划通过时画规划结果；失败时画线形大致的形状（不含附加车道和三角区），让玩家看出问题在哪。 */
export function showRampPlan(pen: RampPenState, plan: RampPlanResult, kind: RampKind, strokes: readonly RampStroke[], farPosition: Vec2, farElevation: number): void {
  setTone(pen, !plan.ok ? 'error' : plan.warnings.length > 0 ? 'warn' : 'ok');
  if (plan.ok) {
    showPreviewOf(pen, plan.changeset);
    showRadiusSpans(pen, plan.shape.radiusSpans);
    return;
  }
  showRough(pen, strokes, farPosition, farElevation, kind);
}

export function showRough(pen: RampPenState, strokes: readonly RampStroke[], farPosition: Vec2, farElevation: number, kind: RampKind): void {
  const net = pen.editor.network;
  const cs = net.getCrossSection(pen.fork ? SINGLE_LANE_RAMP : pen.cs());
  const path = pathPieces(pen, strokes, { position: farPosition, elevation: farElevation }, kind);
  if (!cs || !path?.ok) {
    clearPreview(pen);
    return;
  }
  const ground = net.ground;
  const exit = kind === 'exit';
  try {
    const geoms: SegmentGeometry[] = path.pieces.map((p) =>
      computeRoadPreview({
        start: exit ? p.bezier.p0 : p.bezier.p3,
        end: exit ? p.bezier.p3 : p.bezier.p0,
        cubic: exit ? [p.bezier.p1, p.bezier.p2] : [p.bezier.p2, p.bezier.p1],
        crossSection: cs,
        startElevation: exit ? p.z0 : p.z1,
        endElevation: exit ? p.z1 : p.z0,
        ground,
      }),
    );
    pen.preview.set(pen.ctx?.overlay ?? null, geoms.map((g) => segmentOverlayGeometry(g, ground)));
  } catch {
    pen.preview.clear();
  }
  const spec = rampCurveRadius(pen.designSpeed(cs), rampCode(pen));
  const hard = totalWidth(cs) / 2 + MIN_RADIUS_MARGIN;
  showRadiusSpans(pen, rampRadiusSpans(path.pieces, { general: Math.max(spec.general, hard), limit: Math.max(spec.limit, hard) }));
}

/**
 * 各笔按绘制顺序的分段和两端高程（与 planRamp 相同的 rampPath）：入口从合流处画起，其余从 drawStart 画起。
 * 起点求不出时 null。
 */
export function pathPieces(pen: RampPenState, strokes: readonly RampStroke[], far: RampPoint, kind: RampKind) {
  const net = pen.editor.network;
  const inputs = pen.host.inputs();
  const st = kind === 'entry' && pen.hoverSite ? rampDrawStart(net, drawSite(pen, pen.hoverSite, 'entry'), 'entry', inputs.crossSectionId, inputs.junctionLanes) : drawStart(pen);
  if (!st) return null;
  // 没有方向的起点（draft 从空地起画）各笔都是 path 笔，rampPath 不用这个方向
  const direction = st.direction ?? normalize(sub(far.position, st.position));
  return rampPath({ start: st.position, direction, elevation: st.elevation, strokes, far, farDirection: null, exit: kind === 'exit' });
}

/** 预览线形与已有道路的立体交叉（净空、高差标注）：逐笔量，每笔两端用这一笔自己的高程（中间点的高程各自保留）。 */
export function computeCrossings(pen: RampPenState, path: ReturnType<typeof pathPieces>): void {
  pen.crossingList = [];
  pen.clearance = null;
  pen.waterSpans = [];
  pen.waterMarks = [];
  if (!path?.ok) return;
  // 预览线形的水段：标签和逐水段选择都按这里的序号。匝道笔用自己规划的线形，不按 RoadTool 放下的起点算
  const cs = pen.editor.network.getCrossSection(pen.fork ? SINGLE_LANE_RAMP : pen.cs());
  if (cs) {
    const spans = pathWaterSpans(pen.editor.network.ground, path.pieces.map((p) => p.bezier), totalWidth(cs) / 2);
    pen.waterSpans = spans;
    pen.waterMarks = waterMarksFor(path.pieces, spans, pen.waterChoices);
  }
  const byStroke = new Map<number, RampPathPiece[]>();
  for (const piece of path.pieces) {
    const list = byStroke.get(piece.stroke) ?? [];
    list.push(piece);
    byStroke.set(piece.stroke, list);
  }
  const crossings: RoadCrossing[] = [];
  for (const list of byStroke.values()) {
    const a = list[0]!;
    const b = list[list.length - 1]!;
    try {
      const m = measureRoad(pen.editor.network, {
        start: { position: a.bezier.p0, elevation: a.z0, target: { kind: 'point', position: a.bezier.p0 } },
        end: { position: b.bezier.p3, elevation: b.z1, target: { kind: 'point', position: b.bezier.p3 } },
        control: null,
        previousDirection: null,
        path: list.map((x) => x.bezier),
      });
      crossings.push(...m.crossings);
      if (m.clearance !== null) pen.clearance = pen.clearance === null ? m.clearance : Math.min(pen.clearance, m.clearance);
    } catch {
      // 量不出的一笔（太短等）不标
    }
  }
  pen.crossingList = crossings;
}

/** 水段中点的平面位置和每个水段的桥 / 隧道标签（位置、方式、桥面或隧道底所需的高程）。 */
export function waterMarksFor(pieces: readonly RampPathPiece[], spans: readonly WaterSpan[], choices: readonly WaterChoice[]): CrossingMark[] {
  if (spans.length === 0) return [];
  const { points, stations } = mergeCurves(pieces.map((p) => buildSampledCurve(p.bezier)));
  const positionAt = (s: number): Vec2 => {
    let i = 0;
    while (i + 2 < points.length && stations[i + 1]! <= s) i++;
    const a = points[i]!;
    const b = points[i + 1]!;
    const len = stations[i + 1]! - stations[i]! || 1;
    const t = Math.min(1, Math.max(0, (s - stations[i]!) / len));
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  };
  return spans.map((span, index) => {
    const mode = choices.find((c) => c.index === index)?.mode ?? 'bridge';
    const newElevation = mode === 'bridge' ? span.maxLevel + span.clearance + DECK_THICKNESS : span.minBed - TUNNEL_BELOW_BED;
    return {
      position: positionAt((span.s0 + span.s1) / 2),
      mode: mode === 'bridge' ? 'over' : 'under',
      index,
      water: mode,
      newElevation,
      otherElevation: span.maxLevel,
    };
  });
}
