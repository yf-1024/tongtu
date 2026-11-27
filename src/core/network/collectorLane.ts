import type { Changeset } from '../commands/Changeset';
import { GORE_END_MARGIN } from '../geometry/constants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { type CubicBezier, reverseBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { addScaled, scale } from '../math/vec';
import { buildPathLine, locateOnLine, mergeShortPieces, offsetPathLine, pointAtLength, sliceLine } from '../snapping/offsetLine';
import { rampCurveRadius } from './alignment';
import { rampCodeOf } from './rampCode';
import { totalWidth } from './crossSections';
import { type PlanBase, toPlanBase } from './planBase';
import { walkChain } from './rampChain';
import { type ConnectRampResult, planConnectRamp } from './rampConnect';
import { COLLECTOR_DIVIDER, COLLECTOR_MAX_LENGTH, shoulderTransitionLength } from './rampConstants';
import { type RampSite, checkRampSite, rampDrawStart } from './rampSite';
import type { JunctionLanes, RampKind } from './rampTypes';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_SEGMENT_LENGTH } from './rules';
import { speedOf } from './segmentSpeed';
import { OverlayView } from './view';
import type { NodeId } from './types';

// 集散车道（docs/design/roads.md"立交与匝道"，JTG/T D21-2014 第 10.7 节）：在同一条单幅主线右侧的分流点 A、合流点 B 之间，
// 修一条与主线平行、隔 COLLECTOR_DIVIDER 分隔带的匝道等级道路。两端按变速车道接主线（第 10.7.2 条第 1 款），
// 交给 planConnectRamp：数据与连接匝道相同，不新增存档字段。

export interface CollectorLaneRequest {
  /** 分流点、合流点（findRampSite 的结果）：同一条主线链、都在右侧，合流点在下游。 */
  readonly exit: RampSite;
  readonly entry: RampSite;
  readonly crossSectionId: string;
  readonly junctionLanes?: JunctionLanes;
}

/** 两端过渡段（分合流处到偏移线）的最短长度（米）。 */
const TRANSITION_MIN = 30;
/** 过渡段半径相对一般值的余量：只按 L²/(6Δ) 取恰好等于一般值时，弯主线和曲率采样的误差会让半径对照判成低于一般值。 */
const TRANSITION_RADIUS_MARGIN = 1.1;

/**
 * 规划集散车道。线形：主线 A 到 B 一段的偏移线（偏移 = 主线半宽 + 分隔带 + 集散车道半宽，向右），两端各用一段
 * 两端相切的 S 形三次贝塞尔从分合流处的匝道起点接到偏移线上。
 */
export function planCollectorLane(network: RoadNetwork | PlanBase, req: CollectorLaneRequest): ConnectRampResult {
  const base = toPlanBase(network);
  const fail = (...errors: string[]): ConnectRampResult => ({ ok: false, errors, warnings: [] });
  const { exit, entry } = req;
  if (!exit.rightSide || !entry.rightSide) return fail('集散车道只能修在主线右侧（CJJ 37 第 7.3.4 条）');
  const mainCs = base.getCrossSection(base.getSegment(exit.segmentId)!.crossSectionId)!;
  if (mainCs.roadClass === 'ramp') return fail('集散车道接在单幅快速路主线上，不接在匝道上');
  const cs = base.getCrossSection(req.crossSectionId)!;

  // 两点在同一条主线链上，B 在 A 下游
  const chain = walkChain(base, exit.segmentId, COLLECTOR_MAX_LENGTH);
  const piece = chain.pieces.find((p) => p.seg.id === entry.segmentId);
  if (!piece) return fail('起点、终点不在同一条主线上（或相隔超过 3 km）');
  const u0 = chain.pieces[0]!.u0;
  const sA = exit.s - u0;
  const sB = piece.u0 + entry.s - u0;
  if (sB <= sA) return fail('终点要在起点的下游（沿主线行车方向）');

  // 偏移线：主线链按行车方向，向右偏移
  const mainLine = buildPathLine(chain.pieces.map((p) => base.getCurve(p.seg.id)!.bezier));
  const half = totalWidth(cs) / 2;
  const offset = totalWidth(mainCs) / 2 + COLLECTOR_DIVIDER + half;
  const line = offsetPathLine(mainLine, offset);
  if (!line) return fail('主线弯道半径太小，集散车道的偏移线折叠');

  const jl = req.junctionLanes;
  type Draw = { position: Vec2; direction: Vec2; elevation: number };
  const locate = (site: RampSite, kind: RampKind): { errors: string[] } | { draw: Draw } => {
    const check = checkRampSite(base, { kind, segmentId: site.segmentId, s: site.s, crossSectionId: req.crossSectionId, ...(jl ? { junctionLanes: jl } : {}) });
    if (check.errors.length > 0 || !check.at) return { errors: check.errors };
    const draw = rampDrawStart(base, { ...site, ...check.at }, kind, req.crossSectionId, jl);
    return draw ? { draw } : { errors: [`横断面 ${req.crossSectionId} 不能接出入口`] };
  };
  const a = locate(exit, 'exit');
  if ('errors' in a) return fail(...a.errors.map((e) => `出口一侧：${e}`));
  const b = locate(entry, 'entry');
  if ('errors' in b) return fail(...b.errors.map((e) => `入口一侧：${e}`));

  const radius = rampCurveRadius(cs.speedLimitKmh, rampCodeOf(base, [exit.segmentId])).general;
  // 过渡段用一段三次贝塞尔（两端切向分别沿匝道起点方向、偏移线方向，控制柄各取长度的 1/3）：分合流节点的三角区只在
  // 节点相连的第一条匝道路段上求鼻端（gore.ts），过渡段拆成多段时鼻端落不到第一段里。这种 S 形横移 Δ、长 L 时
  // 最小半径约 L²/(6Δ)，取 L = √(6RΔ × TRANSITION_RADIUS_MARGIN) 让它不低于规范一般半径 R。
  // sign：出口沿线往下游找接点（+1），入口往上游（−1）
  const transition = (draw: Draw, sign: 1 | -1, extra: number): { piece: CubicBezier; s: number } | null => {
    const hit = locateOnLine(line, draw.position);
    const length = Math.max(TRANSITION_MIN, Math.sqrt(6 * radius * TRANSITION_RADIUS_MARGIN * Math.abs(hit.lateral))) + extra;
    const s = hit.s + sign * length;
    if (s < 0 || s > line.length) return null;
    const p = pointAtLength(line, s);
    const dir = sign > 0 ? p.tangent : scale(p.tangent, -1);
    const handle = length / 3;
    return { piece: { p0: draw.position, p1: addScaled(draw.position, draw.direction, handle), p2: addScaled(p.point, dir, -handle), p3: p.point }, s };
  };
  const plan = (extraExit: number, extraEntry: number): ConnectRampResult => {
    const start = transition(a.draw, 1, extraExit);
    const end = transition(b.draw, -1, extraEntry);
    if (!start || !end) return fail('分合流处接不到集散车道上（主线太短或弯道太急）');
    if (end.s - start.s < MIN_SEGMENT_LENGTH) {
      return fail(`起点、终点太近，放不下两端的过渡段（沿主线还差约 ${Math.ceil(MIN_SEGMENT_LENGTH - (end.s - start.s))} m）`);
    }
    const middle = sliceLine(line, start.s, end.s)!;
    const pieces = [start.piece, ...mergeShortPieces(middle.pieces, MIN_SEGMENT_LENGTH), reverseBezier(end.piece)];
    return planConnectRamp(base, {
      exitSegmentId: exit.segmentId,
      exitS: exit.s,
      entryPosition: entry.position,
      strokes: [],
      pieces,
      startElevation: a.draw.elevation,
      endElevation: b.draw.elevation,
      crossSectionId: req.crossSectionId,
      ...(jl ? { junctionLanes: jl } : {}),
    });
  };
  // 过渡段还要放下鼻端之后的路肩过渡（gore.ts 的 fitTaper 只在这一段里过渡，放不下就变陡）：主线设计速度高时鼻端更远，
  // 只按半径取的长度不够，加长后重新规划。S 形变缓后鼻端也跟着往后移（高速公路上约为加长量的 3/4），所以每次加差额的 SHOULDER_FIT_GAIN 倍
  let extraExit = 0;
  let extraEntry = 0;
  let r = plan(0, 0);
  for (let k = 0; k < SHOULDER_FIT_TRIES && r.ok; k++) {
    const se = shoulderShortfall(base, r.changeset, r.first.nodeId);
    const sn = shoulderShortfall(base, r.changeset, r.second.nodeId);
    if (se <= 0 && sn <= 0) break;
    if (se > 0) extraExit += se * SHOULDER_FIT_GAIN + SHOULDER_FIT_STEP;
    if (sn > 0) extraEntry += sn * SHOULDER_FIT_GAIN + SHOULDER_FIT_STEP;
    r = plan(extraExit, extraEntry);
  }
  return r;
}

/** 放不下路肩过渡时加长过渡段：次数上限、差额的倍数、每次再多加的长度（米）。 */
const SHOULDER_FIT_TRIES = 4;
const SHOULDER_FIT_GAIN = 2;
const SHOULDER_FIT_STEP = 1;

/** 分合流节点 nid 的匝道臂上，路肩加宽的保持段 + 按渐变率的过渡段 + GORE_END_MARGIN 超出路段长度的量（米）；放得下时 ≤ 0。 */
function shoulderShortfall(base: PlanBase, changeset: Changeset, nid: NodeId): number {
  const view = new OverlayView(base, changeset);
  const layout = computeJunctionLayout(view, nid)!;
  const gore = layout.gore!;
  let short = -Infinity;
  for (const { arm, widening } of gore.shoulders) {
    if (arm !== gore.rampArm) continue;
    const ctx = layout.arms[arm]!;
    const speed = speedOf(view, ctx.segment);
    short = Math.max(short, widening.hold + shoulderTransitionLength(widening.width, speed) + GORE_END_MARGIN - ctx.curve.length);
  }
  return short;
}
