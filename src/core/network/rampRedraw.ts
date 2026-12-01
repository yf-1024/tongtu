import { type Changeset, combineChangesets } from '../commands/Changeset';
import { type CubicBezier, bezierTangent, reverseBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { neg, scale } from '../math/vec';
import { rampCurveRadius } from './alignment';
import { rampCodeOf } from './rampCode';
import { isMotorUse, laneInfos, totalWidth } from './crossSections';
import { planRemoveSegment } from './operations';
import { type PlanBase, extendBase, toPlanBase } from './planBase';
import { splitMiddle } from './rampPath';
import { rampDesignSpeed } from './rampChain';
import { planRamp } from './rampPlan';
import { dualSplitNode, rampFork, rampJunction } from './rampRules';
import { customRampLane } from './rampLane';
import { findRampSite, rampDrawStart } from './rampSite';
import type { JunctionLanes, RampKind, RampLaneSetting, RampPlanResult, RampSide } from './rampTypes';
import { type RedrawResult, planRedrawChain, solvePath } from './redrawChain';
import { type RoadChain, findRoadChain } from './roadChain';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_RADIUS_MARGIN } from './rules';
import type { NodeId, SegmentId } from './types';

// 匝道重画（M5-P153）：先拆掉整条匝道（主线的变速车道按拆匝道的规则复原），再按新的分合流点和线形重新修；
// 分合流点沿主线滑动，变速车道、三角区由 planRamp 重算。一端或两端是分合流点：出口、入口、连接匝道。

export interface AnyRedrawRequest {
  /** 路链上任一路段。 */
  readonly segmentId: SegmentId;
  /** 弯点，沿路链方向（按 findRoadChain 返回的路链）。 */
  readonly vias: readonly Vec2[];
  /** 分合流点的新位置（主线附近的点），键是原分合流节点；没有的保持原位置。 */
  readonly sites?: Readonly<Record<NodeId, Vec2>>;
  readonly radius?: number;
  readonly candidate?: number;
  /** 交点法圆弧的交点（普通路链，见 RedrawRequest.vertex）；匝道不用。 */
  readonly vertex?: Vec2;
}

export interface RampChainInfo {
  readonly chain: RoadChain;
  /** 路链两端里的分合流节点和种类（按路链两端的顺序，不是分合流端则为 null）。 */
  readonly ends: readonly [GoreEnd | null, GoreEnd | null];
}

export interface GoreEnd {
  readonly node: NodeId;
  readonly kind: RampKind;
  readonly junctionLanes: JunctionLanes;
  /** 附加车道在主线左侧：重修时沿用，节点在主线中线上，不能靠位置判断。 */
  readonly left: boolean;
}

/** 路段是不是匝道类、所在路链的两端是不是分合流点。不是匝道、或有不支持的端点（分岔）时返回原因。 */
export function rampChainOf(network: RoadNetwork | PlanBase, sid: SegmentId): RampChainInfo | { error: string } | null {
  const base = toPlanBase(network);
  const seg = base.getSegment(sid);
  if (!seg) return { error: '路段不存在' };
  if (base.getCrossSection(seg.crossSectionId)?.roadClass !== 'ramp') return null;
  const chain = findRoadChain(base, sid, false)!;
  if (chain.segments.some((s) => base.getCrossSection(base.getSegment(s)!.crossSectionId)?.roadClass !== 'ramp')) return null;
  const goreOf = (nid: NodeId): GoreEnd | null => {
    const j = rampJunction(base, nid);
    if (!j || !chain.segments.includes(j.ramp)) return null;
    const lanes = base.getSegment(j.auxSide)!.auxLanes ?? [];
    return { node: nid, kind: j.kind === 'diverge' ? 'exit' : 'entry', junctionLanes: lanes.length >= 2 ? 'double' : 'single', left: lanes[0]?.left === true };
  };
  for (const nid of [chain.nodes[0]!, chain.nodes[chain.nodes.length - 1]!]) {
    if (rampFork(base, nid) || dualSplitNode(base, nid)) return { error: '匝道分岔、分幅点上的匝道不支持重画（拆了重修）' };
  }
  return { chain, ends: [goreOf(chain.nodes[0]!), goreOf(chain.nodes[chain.nodes.length - 1]!)] };
}

/** 路链里车道数最多的横断面（双车道匝道近主线一段是单车道，重修时按全宽的那个）。 */
function fullSection(base: PlanBase, chain: RoadChain): string {
  let best = base.getSegment(chain.segments[0]!)!.crossSectionId;
  let lanes = -1;
  for (const sid of chain.segments) {
    const id = base.getSegment(sid)!.crossSectionId;
    const n = laneInfos(base.getCrossSection(id)!).filter((l) => isMotorUse(l.use)).length;
    if (n > lanes) {
      lanes = n;
      best = id;
    }
  }
  return best;
}

/** 分合流点正好落在主线的接缝节点上时 s 在路段端点，planRamp 要求在路段内部：往里挪一点，规划会把 3 m 内的接缝节点当作分合流点。 */
function interiorS(base: PlanBase, site: { segmentId: SegmentId; s: number }): number {
  const len = base.getCurve(site.segmentId)!.length;
  return Math.min(Math.max(site.s, 0.5), len - 0.5);
}

function fail(errors: string[], warnings: string[] = []): RedrawResult {
  return { ok: false, errors, warnings };
}

/** 重画整条路链：匝道走拆了重修，普通路走 planRedrawChain。 */
export function planRedrawAny(network: RoadNetwork | PlanBase, req: AnyRedrawRequest): RedrawResult {
  const base = toPlanBase(network);
  const info = rampChainOf(base, req.segmentId);
  if (info && 'error' in info) return fail([info.error]);
  if (!info || (!info.ends[0] && !info.ends[1])) {
    const chain = info ? info.chain : findRoadChain(base, req.segmentId);
    if (!chain) return fail(['路段不存在']);
    return planRedrawChain(base, { chain, vias: req.vias, ...(req.radius !== undefined ? { radius: req.radius } : {}), ...(req.candidate !== undefined ? { candidate: req.candidate } : {}), ...(req.vertex ? { vertex: req.vertex } : {}) });
  }
  return planRedrawRamp(base, info, req);
}

function planRedrawRamp(base: PlanBase, info: RampChainInfo, req: AnyRedrawRequest): RedrawResult {
  const { chain, ends } = info;
  const last = chain.nodes.length - 1;
  const warnings: string[] = [];
  const goreEnds = ends.filter((e): e is GoreEnd => e !== null);
  if (goreEnds.length === 2 && goreEnds[0]!.kind === goreEnds[1]!.kind) return fail(['两端都是出口或都是入口的匝道不支持重画（拆了重修）']);
  // 重修需要的原数据：在拆除之前读出
  const csId = fullSection(base, chain);
  const cs = base.getCrossSection(csId)!;
  // 按这条匝道已存的设计速度重修：半径对照不变，各段限速保留
  const designSpeedKmh = rampDesignSpeed(base, chain.segments);
  const farIndex = ends[0] ? (ends[1] ? -1 : last) : 0;
  const farId = farIndex >= 0 ? chain.nodes[farIndex]! : null;
  const farOld = farId !== null ? base.getNode(farId)! : null;
  const farPosition: Vec2 | null = farOld ? { x: farOld.position.x, y: farOld.position.y } : null;
  const farElevation = farOld ? farOld.elevation : 0;
  const farArmCount = farOld ? farOld.segments.length - 1 : 0;
  const farAway: Vec2 | null = (() => {
    if (farId === null || farArmCount !== 1) return null;
    const other = farOld!.segments.find((s) => s !== chain.segments[farIndex === 0 ? 0 : chain.segments.length - 1])!;
    const seg = base.getSegment(other)!;
    const bz = base.getCurve(other)!.bezier;
    return seg.start === farId ? bezierTangent(bz, 0) : neg(bezierTangent(bz, 1));
  })();
  const gorePoints = new Map<NodeId, Vec2>();
  for (const e of goreEnds) gorePoints.set(e.node, req.sites?.[e.node] ?? base.getNode(e.node)!.position);

  // 拆除整条匝道
  let removal: Changeset | null = null;
  let cur: PlanBase = base;
  for (const sid of chain.segments) {
    const r = planRemoveSegment(cur, sid, { mergeSeams: false });
    if (!r.ok) return fail(r.errors, r.warnings);
    removal = removal ? combineChangesets(removal, r.changeset) : r.changeset;
    cur = extendBase(cur, r.changeset);
  }
  const stripped = cur;
  const rampLimit = rampCurveRadius(designSpeedKmh, rampCodeOf(base, chain.segments));
  const solveCommon = { minRadius: rampLimit.general, floorRadius: totalWidth(cs) / 2 + MIN_RADIUS_MARGIN, ...(req.radius !== undefined ? { radius: req.radius } : {}), ...(req.candidate !== undefined ? { candidate: req.candidate } : {}) };
  const siteOf = (e: GoreEnd) => {
    const site = findRampSite(stripped, gorePoints.get(e.node)!, 20);
    return site && { ...site, rightSide: !e.left };
  };
  /** 玩家改过的变速车道设定（形式、长度、贯通、车道数增减）：重修时沿用，拆除之前在原路网上读。 */
  const laneOf = (e: GoreEnd): RampLaneSetting => customRampLane(base, e.node);
  const sideOf = (e: GoreEnd): RampSide => (e.left ? 'left' : 'right');

  if (goreEnds.length === 1) {
    const e = goreEnds[0]!;
    const goreAtStart = ends[0] === e;
    const site = siteOf(e);
    if (!site) return fail(['找不到分合流点所在的主线']);
    const start = rampDrawStart(stripped, site, e.kind, csId, e.junctionLanes);
    if (!start) return fail(['找不到匝道的起点']);
    // 绘制顺序：从分合流点往远端；弯点按这个顺序
    const vias = goreAtStart ? req.vias : [...req.vias].reverse();
    const farNow = farId !== null ? stripped.getNode(farId) : undefined;
    const end = farNow ? farNow.position : farPosition!;
    const arrival = farNow && farAway ? neg(farAway) : undefined;
    const solved = solvePath({ start: start.position, startDirection: start.direction, vias, end, ...(arrival ? { endDirection: arrival } : {}), ...solveCommon });
    if (!solved.ok) return fail([solved.error]);
    const plan = planRamp(stripped, {
      kind: e.kind,
      segmentId: site.segmentId,
      s: interiorS(stripped, site),
      far: farNow ? { kind: 'node', nodeId: farNow.id } : { kind: 'point', position: farPosition! },
      farElevation,
      strokes: [{ type: 'path', beziers: solved.pieces }],
      crossSectionId: csId,
      junctionLanes: e.junctionLanes,
      designSpeedKmh,
      side: sideOf(e),
      lane: laneOf(e),
    });
    return finishRamp(removal!, [plan], solved.pieces, solved.count, solved.index, solved.radius, goreAtStart, goreAtStart === (e.kind === 'exit'));
  }

  // 连接匝道：从出口一端画到入口一端
  const exitEnd = goreEnds.find((g) => g.kind === 'exit')!;
  const entryEnd = goreEnds.find((g) => g.kind === 'entry')!;
  const exitAtStart = ends[0] === exitEnd;
  const exitSite = siteOf(exitEnd);
  const entrySite = siteOf(entryEnd);
  if (!exitSite || !entrySite) return fail(['找不到分合流点所在的主线']);
  const from = rampDrawStart(stripped, exitSite, 'exit', csId, exitEnd.junctionLanes);
  const to = rampDrawStart(stripped, entrySite, 'entry', csId, entryEnd.junctionLanes);
  if (!from || !to) return fail(['找不到匝道的起点']);
  const vias = exitAtStart ? req.vias : [...req.vias].reverse();
  const solved = solvePath({ start: from.position, startDirection: from.direction, vias, end: to.position, endDirection: scale(to.direction, -1), ...solveCommon });
  if (!solved.ok) return fail([solved.error]);
  const { first, second, ratio } = splitMiddle(solved.pieces);
  const mid = first[first.length - 1]!.p3;
  const z = from.elevation + (to.elevation - from.elevation) * ratio;
  const r1 = planRamp(stripped, { kind: 'exit', segmentId: exitSite.segmentId, s: interiorS(stripped, exitSite), far: { kind: 'point', position: mid }, farElevation: z, strokes: [{ type: 'path', beziers: first }], crossSectionId: csId, junctionLanes: exitEnd.junctionLanes, side: sideOf(exitEnd), designSpeedKmh, lane: laneOf(exitEnd) });
  if (!r1.ok) return fail(r1.errors.map((m) => `出口一侧：${m}`), r1.warnings);
  const base2 = extendBase(stripped, r1.changeset);
  const again = findRampSite(base2, entrySite.position, 0.5);
  if (!again) return fail(['出口修出后找不到合流点所在的主线']);
  const r2 = planRamp(base2, { kind: 'entry', segmentId: again.segmentId, s: interiorS(base2, again), far: { kind: 'node', nodeId: r1.farNodeId }, farElevation: z, strokes: [{ type: 'path', beziers: second.map(reverseBezier).reverse() }], crossSectionId: csId, junctionLanes: entryEnd.junctionLanes, side: sideOf(entryEnd), designSpeedKmh, lane: laneOf(entryEnd) });
  if (!r2.ok) return fail(r2.errors.map((m) => `入口一侧：${m}`), [...r1.warnings, ...r2.warnings]);
  warnings.push(...r1.warnings, ...r2.warnings);
  const pieces = solved.pieces;
  return finishRamp(removal!, [r1, r2], pieces, solved.count, solved.index, solved.radius, exitAtStart, exitAtStart, warnings);
}

function finishRamp(removal: Changeset, plans: RampPlanResult[], pieces: readonly CubicBezier[], count: number, index: number, radius: number, drawnFromStart: boolean, travelIsChain: boolean, extra: string[] = []): RedrawResult {
  let changeset = removal;
  const warnings = [...extra];
  const segmentIds: SegmentId[] = [];
  for (const p of plans) {
    if (!p.ok) return fail(p.errors, p.warnings);
    changeset = combineChangesets(changeset, p.changeset);
    warnings.push(...p.warnings);
    segmentIds.push(...p.rampSegmentIds);
  }
  // 返回的分段和路段按路链方向：绘制方向与路链方向相反时反转
  if (!travelIsChain) segmentIds.reverse();
  const chainPieces = drawnFromStart ? [...pieces] : pieces.map(reverseBezier).reverse();
  return { ok: true, changeset, warnings: [...new Set(warnings)], segmentIds, pieces: chainPieces, candidateCount: count, candidateIndex: index, radius };
}
