import { type Ground, heightAboveGround } from '../ground';
import type { Vec2 } from '../math/types';
import {
  type CubicBezier,
  bezierDerivative,
  bezierTangent,
  bezierPoint,
  lengthAtT,
  moveBezierEnd,
  moveBezierStart,
  quadraticToCubic,
  splitBezierMulti,
  straightBezier,
  tAtLength,
} from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { clipBezierToMap, insideMap } from '../mapBounds';
import { type PolylineOverlap, polylineIntersections, projectOnPolyline } from '../math/polyline';
import { addScaled, cross, distance, dot, neg, normalize, rightNormal, sub } from '../math/vec';
import { type Changeset, type SegmentSplit, cloneNode, cloneSegment, combineChangesets, isEmptyChangeset } from '../commands/Changeset';
import { FREE_END, buildSegmentGeometry } from '../geometry/segment';
import { TERRAIN_END_BAND, smoothedTerrain, terrainSurface, terrainWindow } from '../geometry/terrainProfile';
import type { TransitionAlign } from '../geometry/transition';
import type { SegmentGeometry } from '../geometry/types';
import { approachFixes } from './approachRules';
import { combineForRoad, splitBackAfter } from './autoCombine';
import { splitAuxLanes, setAuxLanes } from './auxSplit';
import { defaultOtherSpeedLimit, totalWidth } from './crossSections';
import { completeArmChanges } from './armChange';
import { type ArmChange, carryJunctionSettings, controlResetBy } from './controlLinkage';
import { laneLinksResetBy } from './laneLinks';
import { type PlanBlocker, ceilTenth, compassName, markBlocker, shapeBlocker, withElevation } from './planBlocker';
import { OUTSIDE_MAP_MESSAGE, type PlanBase, checkPlannedChange, extendBase, surfaceProfile, toPlanBase, urbanRunWarnings } from './planBase';
import { isTerrainRuleError } from './terrainRules';
import { speedStepGroup } from './rampChain';
import { dualSplitNode, isShiftedTransition } from './rampRules';
import { rampRemovalFix } from './rampRemoval';
import { TUNNEL_JUNCTION_MESSAGE, junctionInTunnel } from './tunnelRules';
import { type MergeGroup, mergeForJunction, mergeForTaper, mergeSeams, mergeSeamsDetailed } from './seamCleanup';
import { nodeType } from '../geometry/nodeType';
import { junctionShapeDetail } from '../geometry/junctionProblems';
import { plannedLayout } from './planLayouts';
import { SeamFixes } from './seamFixes';
import { planSeamSpeedSteps } from './seamSpeedSteps';
import { type MergePart, type NewPiece } from './seamMerge';
import type { RoadNetwork } from './RoadNetwork';
import { isCombinedSectionId } from './combinedSection';
import { AT_GRADE_MAX_DZ, GROUND_TOLERANCE, MIN_CLEARANCE, STANDARD_CLEARANCE, clearanceBelowStandardText, clearanceShortText, MIN_HEIGHT_ABOVE_GROUND, MIN_RADIUS_MARGIN, MIN_SEGMENT_LENGTH, NODE_REUSE_DISTANCE, tooDeepMessage } from './rules';
import { continuedRoadName, pickRoadName } from './roadNames';
import type { CrossSection, NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { type NetworkView, OverlayView, segmentElevationAt } from './view';

export { cachedLayout } from './planBase';

// 路网修改操作：全部是纯规划函数，读取路网，返回变更集或错误，不直接修改路网。

/** 道路端点的吸附目标。 */
export type SnapTarget =
  | { readonly kind: 'node'; readonly nodeId: NodeId }
  /** 已有路段上的一点，t 为贝塞尔参数。 */
  | { readonly kind: 'segment'; readonly segmentId: SegmentId; readonly t: number }
  | { readonly kind: 'point'; readonly position: Vec2 };

export interface AddRoadRequest {
  readonly start: SnapTarget;
  readonly end: SnapTarget;
  /** 二次曲线控制点；不给则为直线。 */
  readonly control?: Vec2 | null;
  /** 三次曲线的两个内控制点（双幅修路的偏移曲线用）；给了就不用 control。 */
  readonly cubic?: readonly [Vec2, Vec2] | null;
  readonly crossSectionId: string;
  /** 端点吸附到节点 / 路段时使用目标的实际高程，这两个值只对空地端点生效。 */
  readonly startElevation: number;
  readonly endElevation: number;
  /**
   * 起点、终点接在已有道路的路端（断头节点）上、两条路宽度不同时的对齐方式（docs/modules/road-planning.md"变宽相接"）。
   * 没有值或 'center' 是中心线对齐；'left' / 'right' 是左侧、右侧红线对齐，左右按新路的画线方向（start → end）看。
   * 边缘对齐时新路这一端的中心线端点不在节点上，而在 alignedEndPoint 给出的位置，control / cubic 要按那个端点画。
   * 结果：新路较窄时新路段这一端带偏移（startShift / endShift），节点不动；新路较宽时节点挪到新路的中心线端点上，
   * 已有路段在这一端加偏移，曲线不变（偏移端按切点规则仍落在原来的端点上）。只能用在吸附到断头节点（只关联 1 条路段）的一端。
   */
  readonly startAlign?: TransitionAlign;
  readonly endAlign?: TransitionAlign;
  /**
   * 续画自动合成一段（默认开）：新路从断头接出、能与那条路无损合成一段时，在同一个变更集里合成（docs/modules/road-planning.md"接缝和断头附近"）。
   * false 时保留接缝，只给故意造接缝的测试用。
   */
  readonly mergeSeams?: boolean;
  /** 给城市道路线形对照的警告（默认开）。双幅修路逐段调用时关掉，由 planParallelRoads 按整条路一起给。 */
  readonly lineWarnings?: boolean;
  /** 新路段的限速（km/h）：匝道类横断面按玩家选的设计速度修时给（M5-P144）；不给或等于横断面预设时不写。 */
  readonly speedLimitKmh?: number;
  /** 新路段的纵断面方式：'terrain' 贴地（RoadSegment.profile）；不给是直线。平地上不写。 */
  readonly profile?: 'terrain';
  /**
   * 不当作已有道路的路段、节点（不相交、不吸附、不合幅）：平行修路分段规划时，同一组里先规划的各段与后面的段首尾相接，
   * 要等全部规划完在合幅点上接起来（parallelRoad.ts）。
   */
  readonly ignoreSegments?: ReadonlySet<SegmentId>;
  readonly ignoreNodes?: ReadonlySet<NodeId>;
  /** 只出变更集，不做 finishPlan 的接缝合并和校验：由调用方在整个变更集上做（finishPlannedChange）。 */
  readonly deferCheck?: boolean;
  /** 不做自动合幅：合幅不成时按原来的规则再规划一次用。 */
  readonly noCombine?: boolean;
}

const NO_IDS: ReadonlySet<number> = new Set();

/** 新路一端按对齐方式接到已有路端时的处理（planAddRoad 内部用）。 */
interface AlignedEnd {
  readonly nodeId: NodeId;
  /** 新路这一端的中心线端点。 */
  readonly position: Vec2;
  /** 新路较窄：新路段这一端的偏移。 */
  readonly newShift: number | null;
  /** 新路较宽：节点挪到的位置、已有路段和它在这一端的偏移。 */
  readonly moved: { readonly position: Vec2; readonly segmentId: SegmentId; readonly end: 'start' | 'end'; readonly shift: number } | null;
}

/**
 * 新路一端按对齐方式接到已有路端（断头节点 nodeId）时，新路这一端中心线端点的位置（T12b 的吸附点据此给出新路的起点或终点）。
 * role 是这一端在新路上是起点还是终点。横向位移垂直于已有路段在节点处的方向：右侧红线对齐时位移 = (已有宽 − 新宽) / 2，
 * 向画线方向的右侧为正，左侧相反。节点不是断头、横断面不存在时返回 null。
 */
export function alignedEndPoint(view: NetworkView, nodeId: NodeId, crossSectionId: string, align: TransitionAlign, role: 'start' | 'end'): Vec2 | null {
  const a = alignEnd(view, nodeId, crossSectionId, align, role);
  return typeof a === 'string' ? null : a.position;
}

function alignEnd(view: NetworkView, nodeId: NodeId, crossSectionId: string, align: TransitionAlign, role: 'start' | 'end'): AlignedEnd | string {
  const node = view.getNode(nodeId);
  const cs = view.getCrossSection(crossSectionId);
  if (!node || !cs) return '对齐的路端不存在';
  if (node.segments.length !== 1) return '只有接在路端时才能选择对齐方式';
  const old = view.getSegment(node.segments[0]!)!;
  const ocs = view.getCrossSection(old.crossSectionId)!;
  const c = view.getCurve(old.id)!;
  const end: 'start' | 'end' = old.start === nodeId ? 'start' : 'end';
  // 已有路段在节点处离开节点的方向；新路从这里画出去（起点）时画线方向与它相反，画到这里（终点）时相同
  const tangent = bezierTangent(c.bezier, end === 'start' ? 0 : 1);
  const away = end === 'start' ? tangent : neg(tangent);
  const draw = role === 'start' ? neg(away) : away;
  const half = (totalWidth(ocs) - totalWidth(cs)) / 2;
  const off = align === 'center' || Math.abs(half) < 1e-9 ? 0 : align === 'right' ? half : -half;
  const oldEnd = end === 'start' ? c.bezier.p0 : c.bezier.p3;
  if (off === 0) return { nodeId, position: node.position, newShift: null, moved: null };
  const position = addScaled(oldEnd, rightNormal(draw), off);
  if (half > 0) return { nodeId, position, newShift: off, moved: null };
  // 新路较宽：节点挪到新路中心线端点，已有路段在这一端加偏移。节点按切点规则反算，已有路段的端点逐位不变（只差舍入）：
  // 端点 − 节点垂直于端点处的切向（控制点 → 端点的方向），偏移为正时在切向右侧（view.ts 的 segmentBezier）
  const ctrl = end === 'start' ? old.c1 : old.c2;
  const dir = normalize(end === 'start' ? sub(ctrl, oldEnd) : sub(oldEnd, ctrl));
  const rn = rightNormal(dir);
  const shift = dot(sub(oldEnd, position), rn);
  const moved = addScaled(oldEnd, rn, -shift);
  return { nodeId, position: moved, newShift: null, moved: { position: moved, segmentId: old.id, end, shift } };
}

export type PlanResult =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 警告的悬停说明（差值、规范值），按警告文字索引；没有时缺省。 */
      readonly warningDetails?: Readonly<Record<string, string>>;
      /**
       * 新路的起点、终点节点（可能是已有节点）。连续绘制时下一段从 endNodeId 开始。
       * 原来是断头、续画时合成一段的端点已经被合掉，在变更集应用后不存在。
       */
      readonly startNodeId: NodeId;
      readonly endNodeId: NodeId;
      /** 新路被分割成的路段，按 start → end 顺序；续画合成一段时是合成后的路段（包含原有的那段路）。 */
      readonly newSegmentIds: SegmentId[];
      /** 臂变了、车道连接被恢复默认的节点（laneLinksResetBy），升序。 */
      readonly laneLinksReset: NodeId[];
      /** 臂变了、路口控制被恢复默认的节点（controlResetBy），升序。 */
      readonly controlReset: NodeId[];
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[]; readonly blocker?: PlanBlocker };

export type RemovePlanResult =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 臂变了、车道连接被恢复默认的节点，升序。 */
      readonly laneLinksReset: NodeId[];
      /** 臂变了、路口控制被恢复默认的节点，升序。 */
      readonly controlReset: NodeId[];
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

// ---------- 吸附 ----------

export interface SnapResult {
  readonly target: Extract<SnapTarget, { kind: 'node' | 'segment' }>;
  readonly position: Vec2;
  readonly elevation: number;
  readonly distance: number;
}

/**
 * 最近的吸附目标：节点优先，其次路段上的投影点。
 * 给了 elevation 时只吸附高差 ≤ 1 m 的对象。
 */
export function findSnap(net: RoadNetwork | PlanBase, point: Vec2, radius: number, elevation?: number): SnapResult | null {
  const box = { minX: point.x - radius, minY: point.y - radius, maxX: point.x + radius, maxY: point.y + radius };
  const segIds = net.querySegments(box);
  const okZ = (z: number) => elevation === undefined || Math.abs(z - elevation) <= AT_GRADE_MAX_DZ;

  let bestNode: SnapResult | null = null;
  const seen = new Set<NodeId>();
  for (const sid of segIds) {
    const seg = net.getSegment(sid)!;
    for (const nid of [seg.start, seg.end]) {
      if (seen.has(nid)) continue;
      seen.add(nid);
      const n = net.getNode(nid)!;
      const d = distance(n.position, point);
      if (d > radius || !okZ(n.elevation)) continue;
      if (!bestNode || d < bestNode.distance || (d === bestNode.distance && nid < (bestNode.target as { nodeId: NodeId }).nodeId)) {
        bestNode = { target: { kind: 'node', nodeId: nid }, position: n.position, elevation: n.elevation, distance: d };
      }
    }
  }
  if (bestNode) return bestNode;

  let best: SnapResult | null = null;
  for (const sid of segIds) {
    const seg = net.getSegment(sid)!;
    const c = net.getCurve(sid)!;
    const pr = projectOnPolyline(c.points, c.stations, point);
    if (pr.distance > radius) continue;
    const z = segmentElevationAt(net, seg, pr.s, c.length);
    if (!okZ(z)) continue;
    if (!best || pr.distance < best.distance) {
      const t = tAtLength(c.table, pr.s);
      best = {
        target: { kind: 'segment', segmentId: sid, t },
        position: bezierPoint(c.bezier, t),
        elevation: z,
        distance: pr.distance,
      };
    }
  }
  return best;
}

// ---------- 修路 ----------

type EndRef =
  | { readonly kind: 'node'; readonly nodeId: NodeId }
  | { readonly kind: 'segment'; readonly segmentId: SegmentId; readonly t: number; readonly s: number }
  | { readonly kind: 'free' };

interface ResolvedEnd {
  readonly position: Vec2;
  readonly elevation: number;
  readonly ref: EndRef;
}

/** 新路沿线需要落节点的位置。 */
interface Stop {
  /** 在新路上的弧长、参数。 */
  s: number;
  t: number;
  /** 'start' / 'end' 端点，或与已有路段的交点。 */
  readonly role: 'start' | 'end' | 'cross';
  /** 解析结果：复用已有节点，或在已有路段上分割，或空地新节点。 */
  target: { kind: 'node'; nodeId: NodeId } | { kind: 'split'; segmentId: SegmentId; t: number } | { kind: 'free' };
  position: Vec2;
  elevation: number;
  /** 端点被并入相邻交点时的标记。 */
  isEndpoint: boolean;
}

function resolveEnd(net: NetworkView, target: SnapTarget, elevation: number, errors: string[], which: string): ResolvedEnd | null {
  if (target.kind === 'node') {
    const n = net.getNode(target.nodeId);
    if (!n) {
      errors.push(`${which}吸附的节点不存在`);
      return null;
    }
    return { position: n.position, elevation: n.elevation, ref: { kind: 'node', nodeId: n.id } };
  }
  if (target.kind === 'segment') {
    const seg = net.getSegment(target.segmentId);
    const c = net.getCurve(target.segmentId);
    if (!seg || !c) {
      errors.push(`${which}吸附的路段不存在`);
      return null;
    }
    const t = Math.min(1, Math.max(0, target.t));
    const s = lengthAtT(c.table, t);
    return {
      position: bezierPoint(c.bezier, t),
      elevation: segmentElevationAt(net, seg, s, c.length),
      ref: { kind: 'segment', segmentId: seg.id, t, s },
    };
  }
  if (!Number.isFinite(target.position.x) || !Number.isFinite(target.position.y)) {
    errors.push(`${which}坐标无效`);
    return null;
  }
  return { position: target.position, elevation, ref: { kind: 'free' } };
}

/** 两条贝塞尔交点的牛顿迭代精化。失败（发散、接近平行）时返回初值。 */
function refineIntersection(b1: CubicBezier, t1: number, b2: CubicBezier, t2: number): [number, number] {
  let u = t1;
  let v = t2;
  for (let k = 0; k < 10; k++) {
    const p = bezierPoint(b1, u);
    const q = bezierPoint(b2, v);
    const fx = p.x - q.x;
    const fy = p.y - q.y;
    if (Math.hypot(fx, fy) < 1e-10) break;
    const d1 = bezierDerivative(b1, u);
    const d2 = bezierDerivative(b2, v);
    // 解 d1·du - d2·dv = -F
    const c2 = { x: -d2.x, y: -d2.y };
    const det = cross(d1, c2);
    if (Math.abs(det) < 1e-12) break;
    const r = { x: -fx, y: -fy };
    u = Math.min(1, Math.max(0, u + cross(r, c2) / det));
    v = Math.min(1, Math.max(0, v + cross(d1, r) / det));
  }
  const p = bezierPoint(b1, u);
  const q = bezierPoint(b2, v);
  if (distance(p, q) > 1e-6 || distance(p, bezierPoint(b1, t1)) > 1) return [t1, t2];
  return [u, v];
}

/**
 * 把已有路段上的分割点解析为"复用端点节点 / 分割"。
 * 离端点 3–8 m 时交给 fixes：端点是能合掉的接缝或断头时照样分割，之后由 fixes 合成或修剪；
 * 端点是路口或合不成的接缝时并入最近的节点，不分割已有路段；两端都是断头时仍拒绝。
 */
function resolveOnSegment(
  net: NetworkView,
  sid: SegmentId,
  t: number,
  s: number,
  errors: string[],
  fixes: SeamFixes,
): Stop['target'] | null {
  const seg = net.getSegment(sid)!;
  const c = net.getCurve(sid)!;
  const dStart = s;
  const dEnd = c.length - s;
  const near = dStart <= dEnd ? seg.start : seg.end;
  const d = Math.min(dStart, dEnd);
  if (d <= NODE_REUSE_DISTANCE) return { kind: 'node', nodeId: near };
  if (d < MIN_SEGMENT_LENGTH) {
    const ends = [
      { node: seg.start, d: dStart },
      { node: seg.end, d: dEnd },
    ].filter((e) => e.d < MIN_SEGMENT_LENGTH);
    const fix = fixes.accept(ends);
    if (fix === 'split') return { kind: 'split', segmentId: sid, t };
    if ('error' in fix) {
      errors.push(fix.error);
      return null;
    }
    return { kind: 'node', nodeId: fix.nodeId };
  }
  return { kind: 'split', segmentId: sid, t };
}

/** 空地端点离已有路段中心线（采样折线）不超过它（米）就算压在这条路上。 */
const TOUCH_DISTANCE = 1e-6;

/**
 * 空地端点压在一条平面相交的已有路段中心线上时，返回这条路段和端点在其上的位置；否则 null。
 * 端点正好压在中心线上时，坐标的浮点误差让求交（polylineIntersections）时有时无，这里直接按"接在这条路上"处理。
 */
function touchedSegment(
  base: PlanBase,
  p: Vec2,
  z: number,
  ignore: ReadonlySet<SegmentId>,
): { segmentId: SegmentId; t: number; s: number; elevation: number } | null {
  const box = { minX: p.x - TOUCH_DISTANCE, minY: p.y - TOUCH_DISTANCE, maxX: p.x + TOUCH_DISTANCE, maxY: p.y + TOUCH_DISTANCE };
  for (const sid of base.querySegments(box)) {
    if (ignore.has(sid)) continue;
    const c = base.getCurve(sid)!;
    const pr = projectOnPolyline(c.points, c.stations, p);
    if (pr.distance > TOUCH_DISTANCE) continue;
    const ze = segmentElevationAt(base, base.getSegment(sid)!, pr.s, c.length);
    if (Math.abs(ze - z) >= AT_GRADE_MAX_DZ) continue;
    return { segmentId: sid, t: tAtLength(c.table, pr.s), s: pr.s, elevation: ze };
  }
  return null;
}

function sameTarget(a: Stop['target'], b: Stop['target']): boolean {
  if (a.kind === 'node' && b.kind === 'node') return a.nodeId === b.nodeId;
  return false;
}

/**
 * 规划修一条路。读取路网（或叠加了未应用变更集的规划基座），返回变更集（或错误），不修改路网。
 * 处理：端点吸附到节点 / 路段中间（分割路段）、与已有路段相交（平面交叉生成路口、立体交叉跳过、
 * 净空不足报错）、交点复用附近节点、新路按路口点分割，以及长度、坡度、夹角、弯道半径、路口退让等校验。
 * 贴地（profile: 'terrain'）被贴地规则拒绝（坡太陡、路基太高）时自动按直线重试：
 * 两端高程不变，中间不再顺着地形起伏，避免山地常见的修不了。
 */
export function planAddRoad(network: RoadNetwork | PlanBase, req: AddRoadRequest): PlanResult {
  const first = planAddRoadOnce(network, req);
  if (first.ok || req.profile !== 'terrain') return first;
  if (!first.errors.some(isTerrainRuleError) && !(first.blocker && isTerrainRuleError(first.blocker.text))) return first;
  const { profile: _dropped, ...straight } = req;
  return planAddRoadOnce(network, straight);
}

/** 规划一段新路，不自动改纵断面重试。 */
function planAddRoadOnce(network: RoadNetwork | PlanBase, req: AddRoadRequest): PlanResult {
  const base = toPlanBase(network);
  const errors: string[] = [];
  const warnings: string[] = [];
  const blockers: PlanBlocker[] = [];
  const fail = (): PlanResult => ({ ok: false, errors: dedupe(errors), warnings: dedupe(warnings), ...(blockers[0] ? { blocker: withElevation(base, blockers[0]) } : {}) });

  const cs = base.getCrossSection(req.crossSectionId);
  if (!cs) {
    errors.push(`横断面 ${req.crossSectionId} 不存在`);
    return fail();
  }
  const hw = totalWidth(cs) / 2;
  let A = resolveEnd(base, req.start, req.startElevation, errors, '起点');
  let B = resolveEnd(base, req.end, req.endElevation, errors, '终点');
  if (!A || !B) return fail();
  // 变宽点的边缘对齐：新路这一端的中心线端点挪到对齐的位置
  const aligned = new Map<'start' | 'end', AlignedEnd>();
  for (const [role, align, e] of [
    ['start', req.startAlign, A],
    ['end', req.endAlign, B],
  ] as const) {
    if (!align || align === 'center') continue;
    if (e.ref.kind !== 'node') {
      errors.push('只有接在路端才能选对齐方式');
      continue;
    }
    const r = alignEnd(base, e.ref.nodeId, req.crossSectionId, align, role);
    if (typeof r === 'string') {
      errors.push(r);
      continue;
    }
    if (r.newShift === null && r.moved === null) continue;
    aligned.set(role, r);
    if (role === 'start') A = { ...A, position: r.position };
    else B = { ...B, position: r.position };
  }
  if (aligned.size === 2 && aligned.get('start')!.nodeId === aligned.get('end')!.nodeId) errors.push('起点与终点重合');
  if (errors.length) return fail();
  if (A.ref.kind === 'node' && B.ref.kind === 'node' && A.ref.nodeId === B.ref.nodeId) {
    errors.push('起点与终点重合');
    return fail();
  }
  let bez: CubicBezier = req.cubic
    ? { p0: A.position, p1: req.cubic[0], p2: req.cubic[1], p3: B.position }
    : req.control
      ? quadraticToCubic(A.position, req.control, B.position)
      : straightBezier(A.position, B.position);
  // 路不能修出地图：空地一端画到图外时截在边界上，形状不变，这一端保持原来的离地高度
  const startOut = !insideMap(A.position);
  const endOut = !insideMap(B.position);
  if (startOut && endOut) {
    errors.push(OUTSIDE_MAP_MESSAGE);
    return fail();
  }
  const clipEnd = (e: ResolvedEnd, p: Vec2): ResolvedEnd => ({ ...e, position: p, elevation: e.elevation + heightAboveGround(base, e.position, 0) - heightAboveGround(base, p, 0) });
  if (startOut || endOut) {
    const out = startOut ? A : B;
    const clipped = out.ref.kind === 'free' ? clipBezierToMap(bez, startOut ? 'end' : 'start') : null;
    if (!clipped) {
      errors.push(OUTSIDE_MAP_MESSAGE);
      return fail();
    }
    bez = clipped;
    if (startOut) A = clipEnd(A, clipped.p0);
    else B = clipEnd(B, clipped.p3);
  }
  for (const [e, name] of [
    [A, '起点'],
    [B, '终点'],
  ] as const) {
    if (!Number.isFinite(e.elevation) || heightAboveGround(base, e.position, e.elevation) < MIN_HEIGHT_ABOVE_GROUND - GROUND_TOLERANCE) errors.push(tooDeepMessage(name));
  }
  if (errors.length) return fail();

  const curve = buildSampledCurve(bez);
  const L = curve.length;
  if (L < MIN_SEGMENT_LENGTH) {
    errors.push(`路段长度不足 ${MIN_SEGMENT_LENGTH} m`);
    return fail();
  }
  if (curve.maxCurvature > 0 && 1 / curve.maxCurvature < hw + MIN_RADIUS_MARGIN) {
    errors.push('转弯半径不足');
    return fail();
  }
  // 贴地新路：规划用的路面高程与写入后的贴地路段一致（交叉、重叠、复用节点都按它判断）
  const terrainNew =
    req.profile === 'terrain' &&
    !base.ground.flat &&
    Math.abs(heightAboveGround(base, A.position, A.elevation)) <= TERRAIN_END_BAND &&
    Math.abs(heightAboveGround(base, B.position, B.elevation)) <= TERRAIN_END_BAND
      ? smoothedTerrain(curve, base.ground, terrainWindow(req.speedLimitKmh ?? cs.speedLimitKmh))
      : null;
  const zNew = terrainNew
    ? (s: number) => terrainSurface(s, 0, L, A.elevation, B.elevation, terrainNew.at)
    : (s: number) => A.elevation + ((B.elevation - A.elevation) * s) / L;
  const ignoreSegs = req.ignoreSegments ?? NO_IDS;
  const ignoreNodes = req.ignoreNodes ?? NO_IDS;

  // ---- 自动合幅：穿过或接到一组平行路时，先把那一组在交点前后合成组合路段，再在合幅后的路网上规划 ----
  const comb = req.noCombine
    ? null
    : combineForRoad(
    base,
    curve,
    hw,
    zNew,
    {
      start: A.ref.kind === 'segment' ? A.ref.segmentId : null,
      end: B.ref.kind === 'segment' ? B.ref.segmentId : null,
      nodes: [A.ref, B.ref].flatMap((r) => (r.kind === 'node' ? [r.nodeId] : [])),
    },
    ignoreSegs,
  );
  if (comb) {
    if (!comb.ok) {
      // 合幅不成（范围内有路口、接缝或路端）时按原来的规则规划；原规则也修不成时报合幅的原因
      const plain = planAddRoad(base, { ...req, noCombine: true });
      if (plain.ok) return plain;
      errors.push(comb.error);
      return fail();
    }
    const next = extendBase(base, comb.changeset);
    const retarget = (t: SnapTarget, e: ResolvedEnd): SnapTarget | null => {
      if (t.kind === 'node') return next.getNode(t.nodeId) ? t : null;
      if (t.kind !== 'segment' || next.getSegment(t.segmentId)) return t;
      // 端点吸附的路段被合进了组合路段（或组合路段接长后换了编号）：改为吸附到组合路段上的对应点（沿法向投影）
      const kc = next.getCurve(comb.trunk)!;
      const pr = projectOnPolyline(kc.points, kc.stations, e.position);
      return { kind: 'segment', segmentId: comb.trunk, t: tAtLength(kc.table, pr.s) };
    };
    const start = retarget(req.start, A);
    const end = retarget(req.end, B);
    if (!start || !end) {
      errors.push('接点已并入合幅路段');
      return fail();
    }
    const inner = planAddRoad(next, { ...req, start, end });
    if (!inner.ok) return inner;
    const changeset = combineChangesets(comb.changeset, inner.changeset);
    if (!req.deferCheck) {
      // 内层只校验了新路本身：组合路段和各幅靠外的一截也要与周围的路比较
      const after = extendBase(base, changeset);
      const ids = changeset.segments.added.map((s) => s.id).filter((id) => after.getSegment(id));
      checkPlannedChange(base, changeset, ids, errors, warnings, blockers);
      if (errors.length) return fail();
    }
    return { ...inner, changeset, warnings: dedupe([...inner.warnings, ...warnings]), laneLinksReset: laneLinksResetBy(changeset), controlReset: controlResetBy(changeset) };
  }
  const fixes = new SeamFixes(base);

  // ---- 端点 ----
  const stops: Stop[] = [];
  const endStop = (e: ResolvedEnd, role: 'start' | 'end'): Stop | null => {
    const s = role === 'start' ? 0 : L;
    const t = role === 'start' ? 0 : 1;
    let target: Stop['target'];
    const touch = e.ref.kind === 'free' ? touchedSegment(base, e.position, e.elevation, ignoreSegs) : null;
    const ref: EndRef = touch ? { kind: 'segment', segmentId: touch.segmentId, t: touch.t, s: touch.s } : e.ref;
    let position = e.position;
    let elevation = touch ? touch.elevation : e.elevation;
    if (ref.kind === 'node') target = { kind: 'node', nodeId: ref.nodeId };
    else if (ref.kind === 'free') target = { kind: 'free' };
    else {
      const r = resolveOnSegment(base, ref.segmentId, ref.t, ref.s, errors, fixes);
      if (!r) return null;
      target = r;
      if (r.kind === 'node') {
        const n = base.getNode(r.nodeId)!;
        position = n.position;
        elevation = n.elevation;
      }
    }
    return { s, t, role, target, position, elevation, isEndpoint: true };
  };
  const sStop = endStop(A, 'start');
  const eStop = endStop(B, 'end');
  if (!sStop || !eStop) return fail();
  stops.push(sStop, eStop);

  const endpointNodes = new Set<NodeId>();
  for (const st of [sStop, eStop]) if (st.target.kind === 'node') endpointNodes.add(st.target.nodeId);
  const isOwnEndTouch = (sid: SegmentId, p: Vec2): boolean => {
    const seg = base.getSegment(sid)!;
    for (const st of [sStop, eStop]) {
      if (distance(st.position, p) > NODE_REUSE_DISTANCE) continue;
      if (st.target.kind === 'node' && (seg.start === st.target.nodeId || seg.end === st.target.nodeId)) return true;
      if (st.target.kind === 'split' && st.target.segmentId === sid) return true;
    }
    return false;
  };

  // ---- 与已有路段相交 ----
  const pad = 1;
  const box = {
    minX: curve.bounds.minX - pad,
    minY: curve.bounds.minY - pad,
    maxX: curve.bounds.maxX + pad,
    maxY: curve.bounds.maxY + pad,
  };
  const candidates = base.querySegments(box);
  const candidateNodes = new Set<NodeId>();
  for (const sid of candidates) {
    if (ignoreSegs.has(sid)) continue;
    const seg = base.getSegment(sid)!;
    const ec = base.getCurve(sid)!;
    candidateNodes.add(seg.start);
    candidateNodes.add(seg.end);
    const eb = ec.bounds;
    if (eb.minX > box.maxX || eb.maxX < box.minX || eb.minY > box.maxY || eb.maxY < box.minY) continue;
    const res = polylineIntersections(curve.points, curve.stations, ec.points, ec.stations);
    if (res.overlap) {
      // 中心线重合的部分全程高差够净空就是双层道路（docs/modules/road-planning.md"双层道路"），否则拒绝。
      // 已有路段按几何层的路面剖面比，再按节点间线性插值比一次（validateNetwork 用它），取小的
      const dz = Math.min(
        overlapClearance(res.overlaps, zNew, surfaceProfile(base, sid, (nid) => base.layout(nid))),
        overlapClearance(res.overlaps, zNew, (s) => segmentElevationAt(base, seg, s, ec.length)),
      );
      if (dz < AT_GRADE_MAX_DZ) {
        const overlapLength = res.overlaps.reduce((n, o) => n + (o.sb1 - o.sb0), 0);
        errors.push('与已有道路重叠');
        blockers.push(collinearBlocker(sid, ec, res.overlaps, '与已有道路重叠', `路面完全重合 ${overlapLength.toFixed(1)} m：改到旁边，或调整高差满足净空`));
        continue;
      }
      if (dz < MIN_CLEARANCE) {
        errors.push('与已有道路重叠，净空不足');
        blockers.push(collinearBlocker(sid, ec, res.overlaps, '与已有道路重叠，净空不足', clearanceShortText(dz)));
        continue;
      }
      if (dz < STANDARD_CLEARANCE) warnings.push(clearanceBelowStandardText(dz));
    }
    for (const x of res.crossings) {
      const [tn, te] = refineIntersection(bez, tAtLength(curve.table, x.sa), ec.bezier, tAtLength(ec.table, x.sb));
      const p = bezierPoint(ec.bezier, te);
      if (isOwnEndTouch(sid, p)) continue;
      const sn = lengthAtT(curve.table, tn);
      const se = lengthAtT(ec.table, te);
      const ze = segmentElevationAt(base, seg, se, ec.length);
      const dz = Math.abs(zNew(sn) - ze);
      if (dz >= MIN_CLEARANCE) {
        if (dz < STANDARD_CLEARANCE) warnings.push(clearanceBelowStandardText(dz));
        continue;
      }
      if (dz >= AT_GRADE_MAX_DZ) {
        errors.push('与已有道路净空不足');
        blockers.push(markBlocker({ kind: 'segment', id: sid }, p, 8, '与已有道路净空不足', `${clearanceShortText(dz)}；或降到高差不超过 ${AT_GRADE_MAX_DZ} m 改为平面交叉`));
        continue;
      }
      const target = resolveOnSegment(base, sid, te, se, errors, fixes);
      if (!target) continue;
      let position = p;
      let elevation = ze;
      if (target.kind === 'node') {
        const n = base.getNode(target.nodeId)!;
        position = n.position;
        elevation = n.elevation;
      }
      stops.push({ s: sn, t: tn, role: 'cross', target, position, elevation, isEndpoint: false });
    }
  }
  // 新路从旁边（≤ 3 m）经过的已有节点：直接穿过它（例如正好穿过一个断头或路口）
  for (const nid of [...candidateNodes].sort((a, b) => a - b)) {
    if (endpointNodes.has(nid) || ignoreNodes.has(nid)) continue;
    const n = base.getNode(nid)!;
    const pr = projectOnPolyline(curve.points, curve.stations, n.position);
    if (pr.distance > NODE_REUSE_DISTANCE) continue;
    if (Math.abs(zNew(pr.s) - n.elevation) >= AT_GRADE_MAX_DZ) continue;
    const t = tAtLength(curve.table, pr.s);
    stops.push({ s: pr.s, t, role: 'cross', target: { kind: 'node', nodeId: nid }, position: n.position, elevation: n.elevation, isEndpoint: false });
  }
  if (errors.length) return fail();

  // ---- 合并相近的落点 ----
  stops.sort((a, b) => a.s - b.s || roleOrder(a.role) - roleOrder(b.role));
  const merged: Stop[] = [];
  for (const st of stops) {
    const prev = merged[merged.length - 1];
    if (!prev || st.s - prev.s > NODE_REUSE_DISTANCE) {
      merged.push(st);
      continue;
    }
    if (sameTarget(prev.target, st.target)) {
      // 同一个已有节点：保留端点的弧长，这样新路不会被截短
      if (st.isEndpoint) {
        prev.s = st.s;
        prev.t = st.t;
        prev.isEndpoint = true;
      }
      continue;
    }
    // 空地端点并入相邻的交点：端点改为该路口
    if (prev.target.kind === 'free' && prev.isEndpoint && st.role === 'cross') {
      merged[merged.length - 1] = { ...st, isEndpoint: true };
      continue;
    }
    if (st.target.kind === 'free' && st.isEndpoint && prev.role === 'cross') {
      prev.isEndpoint = true;
      continue;
    }
    errors.push('离已有路口过近');
    const near = stopGapBlocker(base, prev, st, st.s - prev.s, NODE_REUSE_DISTANCE);
    if (near) blockers.push(near);
  }
  if (errors.length) return fail();
  if (merged.length < 2) {
    errors.push(`路段长度不足 ${MIN_SEGMENT_LENGTH} m`);
    return fail();
  }
  for (let i = 1; i < merged.length; i++) {
    const gap = merged[i]!.s - merged[i - 1]!.s;
    if (gap < MIN_SEGMENT_LENGTH) {
      const bothEnds = merged[i]!.role !== 'cross' && merged[i - 1]!.role !== 'cross';
      const near = stopGapBlocker(base, merged[i - 1]!, merged[i]!, gap, MIN_SEGMENT_LENGTH);
      if (near) blockers.push(near);
      errors.push(bothEnds ? `路段长度不足 ${MIN_SEGMENT_LENGTH} m` : '离已有路口过近');
    }
  }
  // 同一个已有节点出现两次（新路绕回来又经过它）会产生环
  const nodeSeen = new Set<NodeId>();
  for (const st of merged) {
    if (st.target.kind !== 'node') continue;
    if (nodeSeen.has(st.target.nodeId)) errors.push('新路重复经过同一路口');
    nodeSeen.add(st.target.nodeId);
  }
  if (errors.length) return fail();
  if (fixes.active) fixes.apply(merged, errors);
  if (errors.length) return fail();

  // ---- 分配 id ----
  let nextNode = base.peekNextNodeId();
  let nextSeg = base.peekNextSegmentId();
  const stopNode: NodeId[] = merged.map((st) => (st.target.kind === 'node' ? st.target.nodeId : nextNode++));
  const newNodes = new Map<NodeId, RoadNode>();
  merged.forEach((st, i) => {
    if (st.target.kind === 'node') return;
    newNodes.set(stopNode[i]!, { id: stopNode[i]!, position: st.position, elevation: st.elevation, segments: [] });
  });

  // ---- 分割已有路段 ----
  const removedSegs: RoadSegment[] = [];
  const addedSegs: RoadSegment[] = [];
  const splitRecords: SegmentSplit[] = [];
  const mergeRecords: SegmentSplit[] = [];
  const tempSegments: SegmentId[] = [];
  const splitsBySeg = new Map<SegmentId, { t: number; node: NodeId }[]>();
  // 被切分的路段在原两端节点处换成了哪一段：节点 → (原路段 → 新路段)
  const renamedAt = new Map<NodeId, Map<SegmentId, SegmentId>>();
  // 合成时方向反过来的原路段：节点 → (原路段 → 车道数)
  const reversedAt = new Map<NodeId, Map<SegmentId, number>>();
  const rename = (nid: NodeId, part: MergePart, to: SegmentId) => {
    const m = renamedAt.get(nid) ?? new Map<SegmentId, SegmentId>();
    m.set(part.segmentId, to);
    renamedAt.set(nid, m);
    const lanes = fixes.laneCountIfReversed(part);
    if (lanes === undefined) return;
    const r = reversedAt.get(nid) ?? new Map<SegmentId, number>();
    r.set(part.segmentId, lanes);
    reversedAt.set(nid, r);
  };
  merged.forEach((st, i) => {
    if (st.target.kind !== 'split') return;
    const list = splitsBySeg.get(st.target.segmentId) ?? [];
    list.push({ t: st.target.t, node: stopNode[i]! });
    splitsBySeg.set(st.target.segmentId, list);
  });
  for (const sid of [...splitsBySeg.keys()].sort((a, b) => a - b)) {
    // sid 可能是 fixes 合成的路段（负数编号）
    const seg = fixes.segment(sid);
    const c = fixes.curve(sid);
    const splits = splitsBySeg.get(sid)!.sort((a, b) => a.t - b.t);
    // 断头外剩下的一截去掉
    const at = splits.map((x) => lengthAtT(c.table, x.t));
    const dropFirst = fixes.trims.has(seg.start) && at[0]! < MIN_SEGMENT_LENGTH;
    const dropLast = fixes.trims.has(seg.end) && c.length - at[at.length - 1]! < MIN_SEGMENT_LENGTH;
    const gaps = [...(dropFirst ? [] : [at[0]!]), ...at.slice(1).map((x, k) => x - at[k]!), ...(dropLast ? [] : [c.length - at[at.length - 1]!])];
    for (const gap of gaps) {
      if (gap < MIN_SEGMENT_LENGTH) errors.push('切出的路段过短');
    }
    // 被分割的路段靠近端点的那一截太短：圈出那个端点的路口，往远离它的方向挪
    const nearStart = !dropFirst && at[0]! < MIN_SEGMENT_LENGTH;
    const nearEnd = !dropLast && c.length - at[at.length - 1]! < MIN_SEGMENT_LENGTH;
    if (nearStart || nearEnd) {
      const nodeId = nearStart ? seg.start : seg.end;
      const node = base.getNode(nodeId);
      const cut = bezierPoint(c.bezier, nearStart ? splits[0]!.t : splits[splits.length - 1]!.t);
      if (node) {
        const shortBy = MIN_SEGMENT_LENGTH - (nearStart ? at[0]! : c.length - at[at.length - 1]!);
        blockers.push(nodeGapBlocker(node, cut, shortBy));
      }
    }
    const pieces = splitBezierMulti(
      c.bezier,
      splits.map((x) => x.t),
    );
    // 附加车道：渐变留在对应的一端；切点落在渐变段内、切开匝道都拒绝。
    // 边缘对齐的变宽点上较窄一条的偏移可以切开：偏移只留在接变宽点的那一段，那段的控制点在原曲线端点切线上，
    // 按切点规则端点仍落在原处（匝道的偏移端仍然拒绝，见 splitAuxLanes）
    const keepStart = seg.startShift !== undefined && isShiftedTransition(base, seg.start);
    const keepEnd = seg.endShift !== undefined && isShiftedTransition(base, seg.end);
    const plain = keepStart || keepEnd ? { ...seg, ...(keepStart ? { startShift: undefined } : {}), ...(keepEnd ? { endShift: undefined } : {}) } : seg;
    const aux = splitAuxLanes(plain, c.length, at);
    if (!aux.ok) {
      errors.push(aux.error);
      continue;
    }
    const ends = [seg.start, ...splits.map((x) => x.node), seg.end];
    // 分割点的节点位置取 de Casteljau 的分割点，保证两段曲线与原曲线完全重合
    splits.forEach((x, k) => {
      const n = newNodes.get(x.node)!;
      n.position = pieces[k]!.p3;
    });
    removedSegs.push(...fixes.removedOriginals(sid));
    const parts = fixes.parts(sid);
    const bounds = [0, ...at, c.length];
    const kept: NewPiece[] = [];
    pieces.forEach((pc, k) => {
      if ((k === 0 && dropFirst) || (k === pieces.length - 1 && dropLast)) return;
      const id = nextSeg++;
      kept.push({ id, s0: bounds[k]!, s1: bounds[k + 1]! });
      if (k === 0) rename(seg.start, parts[0]!, id);
      if (k === pieces.length - 1) rename(seg.end, parts[parts.length - 1]!, id);
      // 切出来的每一段沿用原路段的交通属性（限速、实线、禁止变道）
      const piece = setAuxLanes({ ...cloneSegment(seg as RoadSegment), id, start: ends[k]!, end: ends[k + 1]!, c1: pc.p1, c2: pc.p2 }, aux.auxLanes[k]);
      if (k > 0) delete piece.startShift;
      if (k < pieces.length - 1) delete piece.endShift;
      if (k > 0) delete piece.startApproach;
      if (k < pieces.length - 1) delete piece.endApproach;
      // 切点落在进口道展宽（展宽段加渐变段）范围内：新路口截断了进口道，展宽取消
      const pieceLength = bounds[k + 1]! - bounds[k]!;
      for (const key of ['startApproach', 'endApproach'] as const) {
        const a = piece[key];
        if (a && a.length + a.taper > pieceLength) {
          delete piece[key];
          warnings.push('接入点落在进口道展宽范围内，这一端的进口道展宽已取消');
        }
      }
      addedSegs.push(piece);
    });
    const rec = fixes.records(sid, kept, () => nextSeg++);
    splitRecords.push(...rec.splits);
    mergeRecords.push(...rec.merges);
    tempSegments.push(...rec.temps);
  }
  if (errors.length) return fail();

  // ---- 新路分段 ----
  const movedNodes = new Map<NodeId, Vec2>();
  for (const a of aligned.values()) if (a.moved) movedNodes.set(a.nodeId, a.moved.position);
  const nodePos = (id: NodeId): Vec2 => movedNodes.get(id) ?? (newNodes.get(id) ?? base.getNode(id)!).position;
  const narrowStart = aligned.get('start')?.newShift ?? null;
  const narrowEnd = aligned.get('end')?.newShift ?? null;
  const interiorTs = merged.map((st) => st.t).filter((t) => t > 0 && t < 1);
  const bounds = [0, ...interiorTs, 1];
  const allPieces = splitBezierMulti(bez, interiorTs);
  const newSegmentIds: SegmentId[] = [];
  // 接着已有道路的尽头修、等级相同、转角不大时沿用原路名，其余情况起新名字（docs/design/road-names.md）
  const roadName =
    cs.roadClass === 'ramp'
      ? undefined
      : (continuedRoadName(
          base,
          bez,
          cs.roadClass,
          sStop.target.kind === 'node' ? sStop.target.nodeId : null,
          eStop.target.kind === 'node' ? eStop.target.nodeId : null,
        ) ?? pickRoadName(base, cs.roadClass));
  const otherSpeed = defaultOtherSpeedLimit(cs);
  for (let i = 0; i + 1 < merged.length; i++) {
    const ta = merged[i]!.t;
    const tb = merged[i + 1]!.t;
    // 找到 [ta, tb] 对应的那一段
    const k = bounds.findIndex((b, idx) => idx + 1 < bounds.length && b === ta && bounds[idx + 1] === tb);
    let pc = k >= 0 ? allPieces[k]! : splitRange(bez, ta, tb);
    // 较窄的新路带偏移的一端：曲线端点就是对齐的位置，不挪到节点上（偏移按切点规则把端点放回这里）
    const shiftStart = i === 0 && narrowStart !== null;
    const shiftEnd = i + 2 === merged.length && narrowEnd !== null;
    if (!shiftStart) pc = moveBezierStart(pc, nodePos(stopNode[i]!));
    if (!shiftEnd) pc = moveBezierEnd(pc, nodePos(stopNode[i + 1]!));
    const id = nextSeg++;
    newSegmentIds.push(id);
    addedSegs.push({
      id,
      start: stopNode[i]!,
      end: stopNode[i + 1]!,
      c1: pc.p1,
      c2: pc.p2,
      crossSectionId: cs.id,
      ...(roadName !== undefined ? { name: roadName } : {}),
      ...(req.profile && !base.ground.flat ? { profile: req.profile } : {}),
      ...(req.speedLimitKmh !== undefined && req.speedLimitKmh !== cs.speedLimitKmh ? { speedLimitKmh: req.speedLimitKmh } : {}),
      ...(otherSpeed !== undefined ? { otherSpeedLimitKmh: otherSpeed } : {}),
      ...(shiftStart ? { startShift: narrowStart } : {}),
      ...(shiftEnd ? { endShift: narrowEnd } : {}),
    });
  }
  // 较宽的新路：已有路段在这一端加偏移（节点挪到新路的中心线端点上）
  const modifiedSegs: { before: RoadSegment; after: RoadSegment }[] = [];
  for (const a of aligned.values()) {
    if (!a.moved) continue;
    const before = cloneSegment(base.getSegment(a.moved.segmentId)! as RoadSegment);
    const after = cloneSegment(before);
    if (a.moved.end === 'start') after.startShift = a.moved.shift;
    else after.endShift = a.moved.shift;
    modifiedSegs.push({ before, after });
  }

  // ---- 节点的路段列表 ----
  const lists = new Map<NodeId, Set<SegmentId>>();
  const listOf = (nid: NodeId): Set<SegmentId> => {
    let l = lists.get(nid);
    if (!l) {
      l = new Set(newNodes.get(nid)?.segments ?? base.getNode(nid)!.segments);
      lists.set(nid, l);
    }
    return l;
  };
  for (const s of removedSegs) {
    listOf(s.start).delete(s.id);
    listOf(s.end).delete(s.id);
  }
  for (const s of addedSegs) {
    listOf(s.start).add(s.id);
    listOf(s.end).add(s.id);
  }
  const afterSegment = (id: SegmentId) => addedSegs.find((s) => s.id === id) ?? modifiedSegs.find((m) => m.after.id === id)?.after ?? base.getSegment(id);
  const addedNodes: RoadNode[] = [];
  const removedNodes: RoadNode[] = [];
  const modifiedNodes: { before: RoadNode; after: RoadNode }[] = [];
  const armChanges = new Map<NodeId, ArmChange>();
  for (const nid of [...lists.keys()].sort((a, b) => a - b)) {
    const segs = [...lists.get(nid)!].sort((a, b) => a - b);
    const fresh = newNodes.get(nid);
    if (fresh) {
      addedNodes.push({ ...fresh, segments: segs });
    } else if (segs.length === 0) {
      // 合掉的接缝、去掉的断头
      removedNodes.push(cloneNode(base.getNode(nid)! as RoadNode));
    } else {
      const before = cloneNode(base.getNode(nid)! as RoadNode);
      const after: RoadNode = { ...cloneNode(before), segments: segs };
      const moved = movedNodes.get(nid);
      if (moved) after.position = { x: moved.x, y: moved.y };
      armChanges.set(nid, carryJunctionSettings(before, after, renamedAt.get(nid) ?? new Map(), { base, after: afterSegment }, reversedAt.get(nid), true));
      modifiedNodes.push({ before, after });
    }
  }
  const plain: Changeset = {
    nodes: { added: addedNodes, removed: removedNodes, modified: modifiedNodes },
    segments: { added: addedSegs, removed: removedSegs, modified: modifiedSegs },
    splits: splitRecords,
    ...(mergeRecords.length ? { merges: mergeRecords } : {}),
    ...(tempSegments.length ? { tempSegments } : {}),
  };
  // 接上新路的路口：原有的车道连接、配时保留，新路补默认
  warnings.push(...completeArmChanges(base, plain, armChanges));

  if (req.deferCheck) {
    return {
      ok: true,
      changeset: plain,
      warnings: dedupe(warnings),
      startNodeId: stopNode[0]!,
      endNodeId: stopNode[stopNode.length - 1]!,
      newSegmentIds,
      laneLinksReset: laneLinksResetBy(plain),
      controlReset: controlResetBy(plain),
    };
  }

  // ---- 续画合成一段、渐变段跨过的接缝合掉，再校验结果 ----
  // 合成后的曲线与原来最多差 MERGE_TOLERANCE，贴得很紧的路（双幅路两幅）可能因此通不过重叠检查：这时退回不合成的结果
  const attempts: Planned[] = [];
  if (req.mergeSeams !== false) {
    const joined = joinAtEnds(base, plain, newSegmentIds, [stopNode[0]!, stopNode[stopNode.length - 1]!]);
    if (joined) attempts.push(joined);
  }
  attempts.push({ changeset: plain, segmentIds: newSegmentIds });
  let failed: { errors: string[]; warnings: string[]; blocker?: PlanBlocker } | null = null;
  for (const a of attempts) {
    const e: string[] = [];
    const w = [...warnings];
    const bl: PlanBlocker[] = [];
    let done = finishPlan(base, a, e, w, bl);
    if (e.length) {
      failed ??= { errors: e, warnings: w, blocker: bl[0] };
      continue;
    }
    // 高速公路接限速低得多的路：衔接点上游切出逐级限速过渡段；切完通不过校验时不切
    const steps = planSeamSpeedSteps(base, done.changeset, done.segmentIds, [stopNode[0]!, stopNode[stopNode.length - 1]!]);
    if (steps) {
      const e2: string[] = [];
      const w2 = [...w];
      const stepped = finishPlan(base, { changeset: steps.changeset, segmentIds: steps.segmentIds }, e2, w2);
      if (!e2.length) {
        done = stepped;
        w.splice(0, w.length, ...w2, ...steps.warnings);
      } else {
        w.push(`高速公路接快速路处的逐级限速过渡段没有设：${e2[0]}`);
      }
    }
    if (req.lineWarnings !== false) w.push(...urbanRunWarnings(new OverlayView(base, done.changeset), done.segmentIds));
    return {
      ok: true,
      changeset: done.changeset,
      warnings: dedupe(w),
      startNodeId: stopNode[0]!,
      endNodeId: stopNode[stopNode.length - 1]!,
      newSegmentIds: done.segmentIds,
      laneLinksReset: laneLinksResetBy(done.changeset),
      controlReset: controlResetBy(done.changeset),
    };
  }
  return { ok: false, errors: dedupe(failed!.errors), warnings: dedupe(failed!.warnings), ...(failed!.blocker ? { blocker: failed!.blocker } : {}) };
}

/**
 * 新路上相邻两个落点离得太近（gap < need）：圈出其中已有的那个路口或路段，写还差多少。
 * 另一个落点是空地上的端点时，端点往远离已有对象的方向挪；其余情况挪不出唯一方向，只写差值。
 * 两个落点都是空地端点（没有已有对象）时返回 undefined。
 */
function stopGapBlocker(base: PlanBase, a: Stop, b: Stop, gap: number, need: number): PlanBlocker | undefined {
  const anchor = [b, a].find((x) => x.role === 'cross' && x.target.kind !== 'free') ?? [b, a].find((x) => x.target.kind !== 'free');
  if (!anchor) return undefined;
  const other = anchor === a ? b : a;
  const t = anchor.target;
  if (t.kind === 'free') return undefined;
  const object = t.kind === 'node' ? ({ kind: 'node', id: t.nodeId } as const) : ({ kind: 'segment', id: t.segmentId } as const);
  const what = t.kind === 'node' ? ((base.getNode(t.nodeId)?.segments.length ?? 0) >= 3 ? '路口' : '路的端头') : '已有道路';
  const amount = Math.max(0.1, Number(ceilTenth(need - gap)));
  let direction: Vec2 | null = null;
  if (other.target.kind === 'free') {
    const d = sub(other.position, anchor.position);
    const len = Math.hypot(d.x, d.y);
    if (len > 1e-6) direction = { x: d.x / len, y: d.y / len };
  }
  const detail = direction
    ? `还差 ${amount.toFixed(1)} m：往${compassName(direction)}挪远 ${amount.toFixed(1)} m 以上`
    : `还差 ${amount.toFixed(1)} m：两处至少间隔 ${need} m`;
  return { object, position: anchor.position, radius: 8, amount, direction, text: `距${what}过近`, detail };
}

/** 新路与已有路段共线重叠：圈出被压的那一段（取第一处重叠的中点），长度作半径。 */
function collinearBlocker(sid: SegmentId, ec: { readonly points: readonly Vec2[]; readonly stations: readonly number[] }, overlaps: readonly { readonly sb0: number; readonly sb1: number }[], text: string, detail: string): PlanBlocker {
  const o = overlaps[0]!;
  const mid = (o.sb0 + o.sb1) / 2;
  const at = projectAtStation(ec, mid);
  return markBlocker({ kind: 'segment', id: sid }, at, Math.min(30, Math.max(6, (o.sb1 - o.sb0) / 2 + 2)), text, detail);
}

function projectAtStation(c: { readonly points: readonly Vec2[]; readonly stations: readonly number[] }, s: number): Vec2 {
  const { points, stations } = c;
  for (let i = 1; i < points.length; i++) {
    if (stations[i]! >= s || i === points.length - 1) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const span = stations[i]! - stations[i - 1]!;
      const u = span > 0 ? Math.min(1, Math.max(0, (s - stations[i - 1]!) / span)) : 0;
      return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    }
  }
  return points[0]!;
}

/** 被新路分割的已有路段靠近端点的一截太短：圈出那个端点，往远离它的方向挪切点。 */
function nodeGapBlocker(node: { readonly id: NodeId; readonly position: Vec2; readonly segments: readonly SegmentId[] }, cut: Vec2, shortBy: number): PlanBlocker {
  const d = sub(cut, node.position);
  const len = Math.hypot(d.x, d.y);
  const direction = len > 1e-6 ? { x: d.x / len, y: d.y / len } : null;
  const amount = Math.max(0.1, Number(ceilTenth(shortBy)));
  const what = node.segments.length >= 3 ? '路口' : '路端';
  return {
    object: { kind: 'node', id: node.id },
    position: node.position,
    radius: 8,
    amount,
    direction,
    text: `距${what}过近`,
    detail: direction ? `还差 ${amount.toFixed(1)} m：往${compassName(direction)}挪远 ${amount.toFixed(1)} m 以上` : `还差 ${amount.toFixed(1)} m`,
  };
}

/** 规划到一半的结果：变更集和新路占用的路段（按 start → end）。 */
interface Planned {
  readonly changeset: Changeset;
  readonly segmentIds: SegmentId[];
}

/** 合成后新路的路段：被合进合成路段的换成合成路段，相邻重复的去掉。 */
function remapSegments(ids: readonly SegmentId[], groups: readonly MergeGroup[]): SegmentId[] {
  const owner = new Map<SegmentId, SegmentId>();
  for (const g of groups) for (const p of g.parts) owner.set(p, g.id);
  const out: SegmentId[] = [];
  for (const id of ids) {
    const x = owner.get(id) ?? id;
    if (out[out.length - 1] !== x) out.push(x);
  }
  return out;
}

/**
 * 续画自动合成一段（docs/modules/road-planning.md"接缝和断头附近"）：新路的端点原来是断头、修完正好连着两段路，
 * 两段能无损合成（seamMerge.ts 的条件：曲线和高程偏差、切线夹角、横断面和按段设置相同、都没有端点偏移和附加车道）时合成一段。
 * 没有可合的返回 null。
 */
function joinAtEnds(base: PlanBase, cs: Changeset, segmentIds: readonly SegmentId[], ends: readonly NodeId[]): Planned | null {
  const view = new OverlayView(base, cs);
  const seams = [...new Set(ends)].filter((nid) => {
    if (base.getNode(nid)?.segments.length !== 1 || view.getNode(nid)?.segments.length !== 2) return false;
    return view.getNode(nid)!.segments.every((sid) => !view.getSegment(sid)!.auxLanes?.length);
  });
  if (!seams.length) return null;
  const r = mergeSeamsDetailed(view, seams, extendBase(base, cs).peekNextSegmentId());
  if (isEmptyChangeset(r.changeset)) return null;
  return { changeset: combineChangesets(cs, r.changeset), segmentIds: remapSegments(segmentIds, r.groups) };
}

/**
 * 变宽点的渐变段、路口的退让跨过接缝时先合掉接缝（mergeForTaper、mergeForJunction），再做规划的完整校验。
 * 要看的变宽点：变更集里新增、修改的路段的端点，以及这些端点上的路段另一端（另一端路口的退让变了，可用长度跟着变）；
 * 后一种只管这次修改新产生的问题。
 */
function finishPlan(base: PlanBase, planned: Planned, errors: string[], warnings: string[], blockers?: PlanBlocker[]): Planned & { readonly groups: MergeGroup[] } {
  let cs = planned.changeset;
  let ids = planned.segmentIds;
  const groups: MergeGroup[] = [];
  const view0 = new OverlayView(base, cs);
  const touched = new Set<NodeId>();
  for (const s of [...cs.segments.added, ...cs.segments.modified.map((m) => m.after)]) {
    touched.add(s.start);
    touched.add(s.end);
  }
  const candidates = new Set(touched);
  for (const nid of touched) {
    for (const sid of view0.getNode(nid)?.segments ?? []) {
      const seg = view0.getSegment(sid)!;
      candidates.add(seg.start === nid ? seg.end : seg.start);
    }
  }
  for (const nid of [...candidates].sort((a, b) => a - b)) {
    const view = new OverlayView(base, cs);
    const kind = nodeType(view, nid)?.kind;
    if (kind !== 'transition' && kind !== 'junction') continue;
    // 只管这次修改新产生的问题：原来就放不下的节点不挡无关的修路
    if (!touched.has(nid) && (kind === 'transition' ? base.layout(nid)?.problem : base.layout(nid)?.cuts.some((c) => c.capped))) continue;
    // 隧道里不能修平面路口：先于接缝合并报，否则会先报"接缝合不成一段"
    if (touched.has(nid) && junctionInTunnel(view, nid)) {
      errors.push(TUNNEL_JUNCTION_MESSAGE);
      return { ...planned, groups };
    }
    const firstId = extendBase(base, cs).peekNextSegmentId();
    const r = kind === 'transition' ? mergeForTaper(view, nid, firstId) : mergeForJunction(view, nid, firstId);
    if ('error' in r) {
      if (r.error) errors.push(r.error);
      if (r.error) {
        const layout = plannedLayout(view, nid);
        if (layout) blockers?.push(shapeBlocker(layout, r.error, r.detail ?? junctionShapeDetail(layout) ?? undefined));
      }
      return { ...planned, groups };
    }
    if (isEmptyChangeset(r.changeset)) continue;
    cs = combineChangesets(cs, r.changeset);
    ids = remapSegments(ids, r.groups);
    groups.push(...r.groups);
  }
  // 路口多了臂、退让变长后放不下的进口道展宽清掉并提示
  const fix = approachFixes(new OverlayView(base, cs), candidates);
  if (fix.warnings.length) {
    cs = combineChangesets(cs, fix.changeset);
    warnings.push(...fix.warnings);
  }
  checkPlannedChange(base, cs, ids, errors, warnings, blockers);
  return { changeset: cs, segmentIds: ids, groups };
}

/**
 * 分段规划（AddRoadRequest.deferCheck）拼好的整个变更集做 finishPlan：接缝合并、进口道展宽善后、完整校验。
 * remap 把调用方另外记的路段 id 列表换成合并后的 id。
 */
export function finishPlannedChange(
  base: PlanBase,
  changeset: Changeset,
  segmentIds: readonly SegmentId[],
): { changeset: Changeset; segmentIds: SegmentId[]; errors: string[]; warnings: string[]; blocker?: PlanBlocker; remap: (ids: readonly SegmentId[]) => SegmentId[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const blockers: PlanBlocker[] = [];
  const done = finishPlan(base, { changeset, segmentIds: [...segmentIds] }, errors, warnings, blockers);
  return { changeset: done.changeset, segmentIds: done.segmentIds, errors: dedupe(errors), warnings: dedupe(warnings), ...(blockers[0] ? { blocker: blockers[0] } : {}), remap: (ids) => remapSegments(ids, done.groups) };
}

/** 重叠步长（米）：沿重叠区间每隔这么远比较一次两条路的高程。 */
const OVERLAP_STEP = 1;

/** 中心线重叠区间内两条路路面高差的最小值。 */
function overlapClearance(overlaps: readonly PolylineOverlap[], zA: (s: number) => number, zB: (s: number) => number): number {
  let min = Infinity;
  for (const o of overlaps) {
    const len = o.sa1 - o.sa0;
    const n = Math.max(1, Math.ceil(len / OVERLAP_STEP));
    for (let k = 0; k <= n; k++) {
      const u = k / n;
      const dz = Math.abs(zA(o.sa0 + len * u) - zB(o.sb0 + (o.sb1 - o.sb0) * u));
      if (dz < min) min = dz;
    }
  }
  return min;
}

function roleOrder(r: Stop['role']): number {
  return r === 'start' ? 0 : r === 'cross' ? 1 : 2;
}

function splitRange(c: CubicBezier, ta: number, tb: number): CubicBezier {
  const ts = [ta, tb].filter((t) => t > 0 && t < 1);
  const parts = splitBezierMulti(c, ts);
  return ta > 0 ? parts[1]! : parts[0]!;
}

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)];
}

// ---------- 删除 ----------

/**
 * 规划删除一条路段，同时删除因此变成孤立的节点。
 * opts.seamsOut：把这次拆除留下的接缝候选节点（含匝道善后产生的）加进去，供调用方自己统一合并。
 * 端点因此只剩两段路、两段能无损合成时，在同一个变更集里合成一段，不留接缝（mergeSeams；opts.mergeSeams 为 false 时不合，匝道重画在拆除后马上重新规划，合了再切分的记录无法表示）。
 * 不做其他路口布局检查：删路不会让任何节点变成路口，相邻路口的退让上限只会变大或不变。
 */
export function planRemoveSegment(network: RoadNetwork | PlanBase, segmentId: SegmentId, opts: { readonly mergeSeams?: boolean; readonly seamsOut?: Set<NodeId> } = {}): RemovePlanResult {
  const net = toPlanBase(network);
  const seg = net.getSegment(segmentId);
  if (!seg) return { ok: false, errors: ['路段不存在'], warnings: [] };
  // 单拆一幅后组合路段里这一幅的车道无处可去；先拆横穿的路（拆回各条路）或拆组合路段
  if (
    [seg.start, seg.end].some((nid) => {
      const split = dualSplitNode(net, nid);
      return split && split.parts.includes(segmentId) && isCombinedSectionId(net.getSegment(split.trunk)!.crossSectionId);
    })
  ) {
    return { ok: false, errors: ['接在合幅点上的一幅不能单独拆（先拆横穿的路或组合路段）'], warnings: [] };
  }
  const removedNodes: RoadNode[] = [];
  const modified: { before: RoadNode; after: RoadNode }[] = [];
  const armChanges = new Map<NodeId, ArmChange>();
  const ends = seg.start === seg.end ? [seg.start] : [seg.start, seg.end].sort((a, b) => a - b);
  for (const nid of ends) {
    const n = cloneNode(net.getNode(nid)! as RoadNode);
    const rest = n.segments.filter((s) => s !== segmentId);
    if (rest.length === 0) {
      removedNodes.push(n);
      continue;
    }
    // 少了一条臂：连到它的车道连接和信号流向去掉，其余保留
    const after: RoadNode = { ...cloneNode(n), segments: rest };
    armChanges.set(nid, carryJunctionSettings(n, after, new Map(), { base: net, after: (s) => net.getSegment(s) }, new Map(), true));
    modified.push({ before: n, after });
  }
  let removal: Changeset = {
    nodes: { added: [], removed: removedNodes, modified },
    segments: { added: [], removed: [cloneSegment(seg as RoadSegment)], modified: [] },
  };
  const armWarnings = completeArmChanges(net, removal, armChanges);
  // 匝道脱钩、附加车道去掉或补渐变（rampRemoval.ts）
  const fix = rampRemovalFix(net, removal);
  if (!fix.ok) return { ok: false, errors: [fix.error], warnings: [] };
  if (!isEmptyChangeset(fix.changeset)) removal = combineChangesets(removal, fix.changeset);
  // 少了一条臂：不再是平面路口、没了转向出口的进口道展宽清掉（接缝合并要求展宽只在整串的两个外端）
  // 节点变了（例如成了变宽点、渐变段占了长度）也影响相邻路段另一端展宽放不放得下，一起检查
  const removalView = new OverlayView(net, removal);
  const approachNodes = new Set(modified.map((m) => m.after.id));
  for (const m of modified) {
    for (const sid of m.after.segments) {
      const g = removalView.getSegment(sid);
      if (g) approachNodes.add(g.start === m.after.id ? g.end : g.start);
    }
  }
  const approach = approachFixes(removalView, approachNodes);
  const warnings = [...armWarnings, ...approach.warnings];
  if (approach.warnings.length) removal = combineChangesets(removal, approach.changeset);
  const afterView = new OverlayView(net, removal);
  const seams = [...new Set([...modified.map((m) => m.after.id), ...fix.seams])]
    .filter((nid) => afterView.getNode(nid)?.segments.length === 2)
    .sort((a, b) => a - b);
  for (const n of seams) opts.seamsOut?.add(n);
  // 善后可能切开主线（恢复变速车道），新路段 id 接在它用过的后面
  const merge = seams.length && opts.mergeSeams !== false ? mergeSeams(afterView, seams, extendBase(net, removal).peekNextSegmentId()) : null;
  const merged = !merge || isEmptyChangeset(merge) ? removal : combineChangesets(removal, merge);
  // 少了相交的路以后，两端只剩合幅点的组合路段拆回各条平行路（合并路口决策记录"拆除时还原"）
  const changeset = opts.mergeSeams === false ? merged : splitBackAfter(net, merged);
  // 被合掉的接缝在删路时已经少了一条臂，它的车道连接、路口控制同样算作恢复默认
  const union = (f: (cs: Changeset) => NodeId[]) => [...new Set([...f(removal), ...(merge ? f(merge) : []), ...f(changeset)])].sort((a, b) => a - b);
  return { ok: true, warnings, changeset, laneLinksReset: union(laneLinksResetBy), controlReset: union(controlResetBy) };
}

/** 拆路工具点路段 sid 时一起拆的路段：出口匝道的逐级限速段和它们降到的那一段（M5-P183），其余只有 sid 自己。 */
export function removalGroup(view: NetworkView, sid: SegmentId): SegmentId[] {
  return speedStepGroup(view, sid) ?? [sid];
}

/** 拆路工具：拆掉 removalGroup 的各段，合成一个变更集（一步撤销）。先拆接分流节点的一段，主线的减速车道按拆匝道的规则复原。 */
export function planRemoveRoad(network: RoadNetwork | PlanBase, segmentId: SegmentId): RemovePlanResult {
  const base = toPlanBase(network);
  if (!base.getSegment(segmentId)) return { ok: false, errors: ['路段不存在'], warnings: [] };
  const group = removalGroup(base, segmentId);
  if (group.length === 1) return planRemoveSegment(base, segmentId);
  let changeset: Changeset | null = null;
  let cur: PlanBase = base;
  const warnings: string[] = [];
  const laneLinksReset = new Set<NodeId>();
  const controlReset = new Set<NodeId>();
  for (const sid of group) {
    const r = planRemoveSegment(cur, sid);
    if (!r.ok) return r;
    changeset = changeset ? combineChangesets(changeset, r.changeset) : r.changeset;
    cur = extendBase(cur, r.changeset);
    warnings.push(...r.warnings);
    for (const n of r.laneLinksReset) laneLinksReset.add(n);
    for (const n of r.controlReset) controlReset.add(n);
  }
  const sorted = (s: Set<NodeId>) => [...s].sort((a, b) => a - b);
  return { ok: true, changeset: changeset!, warnings: [...new Set(warnings)], laneLinksReset: sorted(laneLinksReset), controlReset: sorted(controlReset) };
}

/**
 * 拖选拆除：把几段路（各自带 removalGroup）一次拆掉，合成一个变更集（一步撤销）。
 * 逐段拆时不合接缝（否则选中的相邻路段会被合成新 id、后面的 id 失效），全拆完再对受影响且只剩两段路的节点统一合接缝、拆回平行路。
 * 只选一段时与 planRemoveRoad 完全相同。已经不存在的 id 跳过；全都不存在才算失败。
 */
export function planRemoveRoads(network: RoadNetwork | PlanBase, segmentIds: readonly SegmentId[]): RemovePlanResult {
  const base = toPlanBase(network);
  const ids = [...new Set(segmentIds)].filter((id) => base.getSegment(id));
  if (ids.length === 0) return { ok: false, errors: ['路段不存在'], warnings: [] };
  if (ids.length === 1) return planRemoveRoad(base, ids[0]!);
  const targets = [...new Set(ids.flatMap((id) => removalGroup(base, id)))];
  let changeset: Changeset | null = null;
  let cur: PlanBase = base;
  const warnings: string[] = [];
  const touched = new Set<NodeId>();
  for (const sid of targets) {
    if (!cur.getSegment(sid)) continue;
    const r = planRemoveSegment(cur, sid, { mergeSeams: false, seamsOut: touched });
    if (!r.ok) return r;
    changeset = changeset ? combineChangesets(changeset, r.changeset) : r.changeset;
    cur = extendBase(cur, r.changeset);
    warnings.push(...r.warnings);
  }
  if (!changeset) return { ok: false, errors: ['路段不存在'], warnings: [] };
  const seams = [...touched].filter((nid) => cur.getNode(nid)?.segments.length === 2).sort((a, b) => a - b);
  const merge = seams.length ? mergeSeams(cur, seams, cur.peekNextSegmentId()) : null;
  const merged = !merge || isEmptyChangeset(merge) ? changeset : combineChangesets(changeset, merge);
  const final = splitBackAfter(base, merged);
  const union = (f: (cs: Changeset) => NodeId[]) => [...new Set([...f(changeset), ...(merge ? f(merge) : []), ...f(final)])].sort((a, b) => a - b);
  return { ok: true, warnings: [...new Set(warnings)], changeset: final, laneLinksReset: union(laneLinksResetBy), controlReset: union(controlResetBy) };
}

// ---------- 预览 ----------

export interface RoadPreviewRequest {
  readonly start: Vec2;
  readonly end: Vec2;
  readonly control?: Vec2 | null;
  /** 三次曲线的两个内控制点（沿已有道路正上方修路时用）；给了就不用 control。 */
  readonly cubic?: readonly [Vec2, Vec2] | null;
  readonly crossSection: CrossSection;
  readonly startElevation: number;
  readonly endElevation: number;
  /** 路网的地面（NetworkView.ground）：桥墩按离地高度放。 */
  readonly ground: Ground;
  /** 纵断面方式：给了 'terrain' 且两端在地面带内时，路面高程与建成后的贴地路段用同一个 terrainSurface。 */
  readonly profile?: 'terrain';
  /** 贴地平顺窗口用的设计速度（km/h）；不给时取横断面的限速。 */
  readonly speedLimitKmh?: number;
}

/** 不依赖路网，直接根据曲线、横断面和两端高程算出路段几何（不做路口退让），供绘制工具显示虚影。 */
export function computeRoadPreview(req: RoadPreviewRequest): SegmentGeometry {
  const bez = req.cubic
    ? { p0: req.start, p1: req.cubic[0], p2: req.cubic[1], p3: req.end }
    : req.control
      ? quadraticToCubic(req.start, req.control, req.end)
      : straightBezier(req.start, req.end);
  const curve = buildSampledCurve(bez);
  // 贴地：与 planAddRoad 的判断相同（两端离地不超过地形端部带宽），路面高程走同一个 terrainSurface
  const terrain =
    req.profile === 'terrain' &&
    !req.ground.flat &&
    Math.abs(req.startElevation - req.ground.heightAt(req.start.x, req.start.y)) <= TERRAIN_END_BAND &&
    Math.abs(req.endElevation - req.ground.heightAt(req.end.x, req.end.y)) <= TERRAIN_END_BAND
      ? smoothedTerrain(curve, req.ground, terrainWindow(req.speedLimitKmh ?? req.crossSection.speedLimitKmh))
      : null;
  return buildSegmentGeometry({
    segmentId: -1,
    curve,
    crossSection: req.crossSection,
    startElevation: req.startElevation,
    endElevation: req.endElevation,
    ...(terrain ? { terrain: terrain.at } : {}),
    startCap: FREE_END,
    endCap: FREE_END,
    ground: req.ground,
  });
}
