import { type Changeset, combineChangesets } from '../commands/Changeset';
import { type CubicBezier, lengthAtT, reverseBezier, subBezier, tAtLength } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { controlResetBy } from '../network/controlLinkage';
import { laneLinksResetBy } from '../network/laneLinks';
import { type PlanResult, type SnapTarget, planAddRoad } from '../network/operations';
import { type PlanBase, extendBase, toPlanBase, urbanRunWarnings } from '../network/planBase';
import type { RoadNetwork } from '../network/RoadNetwork';
import type { NodeId, SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';
import type { TransitionAlign } from '../geometry/transition';
import type { AlongPoint } from './types';

// 沿已有道路正上方（或正下方）修路（docs/modules/snapping.md"语义"、docs/modules/road-planning.md"双层道路"）：起点、终点都吸在已有道路中心线的正上方时，
// 新路的曲线取已有路段曲线的对应一段，与下层道路完全重合；跨几条路段时在下层节点处分段，按各段依次接。

/** 找路径时最多展开的节点数：绘制工具每帧都调用。 */
const MAX_EXPAND = 64;

/**
 * 从 from 到 to 沿已有道路的曲线，依次相接；同一条路段时只有一段。
 * 不同路段时沿路网找最短（按弧长）的一条路径，在经过的节点处分段；找不到时返回 null。长度为 0 的段去掉。
 */
export function alongRoadPath(view: NetworkView, from: AlongPoint, to: AlongPoint): CubicBezier[] | null {
  const segA = view.getSegment(from.segmentId);
  const segB = view.getSegment(to.segmentId);
  const cA = view.getCurve(from.segmentId);
  const cB = view.getCurve(to.segmentId);
  if (!segA || !segB || !cA || !cB) return null;
  if (from.segmentId === to.segmentId) {
    if (from.t === to.t) return null;
    return from.t < to.t ? [subBezier(cA.bezier, from.t, to.t)] : [reverseBezier(subBezier(cA.bezier, to.t, from.t))];
  }
  const sA = buildSampledCurve(subBezier(cA.bezier, 0, from.t)).length;
  const sB = buildSampledCurve(subBezier(cB.bezier, 0, to.t)).length;
  // Dijkstra：节点 → (距离, 到达它经过的路段)
  const dist = new Map<NodeId, number>();
  const via = new Map<NodeId, SegmentId | null>();
  const open = new Set<NodeId>();
  const relax = (n: NodeId, d: number, sid: SegmentId | null) => {
    if (d < (dist.get(n) ?? Infinity)) {
      dist.set(n, d);
      via.set(n, sid);
      open.add(n);
    }
  };
  relax(segA.start, from.t === 0 ? 0 : sA, null);
  relax(segA.end, from.t === 1 ? 0 : cA.length - sA, null);
  const done = new Set<NodeId>();
  let best: { node: NodeId; d: number } | null = null;
  for (let k = 0; k < MAX_EXPAND && open.size > 0; k++) {
    let n: NodeId | null = null;
    for (const o of open) if (n === null || dist.get(o)! < dist.get(n)! || (dist.get(o) === dist.get(n) && o < n)) n = o;
    open.delete(n!);
    done.add(n!);
    const d = dist.get(n!)!;
    if (best && d >= best.d) break;
    if (n === segB.start || n === segB.end) {
      const total = d + (n === segB.start ? sB : cB.length - sB);
      if (!best || total < best.d) best = { node: n!, d: total };
    }
    for (const sid of view.getNode(n!)!.segments) {
      if (sid === from.segmentId || sid === to.segmentId) continue;
      const seg = view.getSegment(sid)!;
      const other = seg.start === n ? seg.end : seg.start;
      if (done.has(other)) continue;
      relax(other, d + view.getCurve(sid)!.length, sid);
    }
  }
  if (!best) return null;
  // 倒着取经过的路段
  const chain: { sid: SegmentId; toward: NodeId }[] = [];
  let n = best.node;
  for (let sid = via.get(n) ?? null; sid !== null; sid = via.get(n) ?? null) {
    chain.push({ sid, toward: n });
    const seg = view.getSegment(sid)!;
    n = seg.start === n ? seg.end : seg.start;
  }
  chain.reverse();
  const out: CubicBezier[] = [];
  // 起点所在路段：从 from 走到出发节点 n
  if (n === segA.end && from.t < 1) out.push(subBezier(cA.bezier, from.t, 1));
  else if (n === segA.start && from.t > 0) out.push(reverseBezier(subBezier(cA.bezier, 0, from.t)));
  for (const { sid, toward } of chain) {
    const bz = view.getCurve(sid)!.bezier;
    out.push(view.getSegment(sid)!.end === toward ? bz : reverseBezier(bz));
  }
  if (best.node === segB.start && to.t > 0) out.push(subBezier(cB.bezier, 0, to.t));
  else if (best.node === segB.end && to.t < 1) out.push(reverseBezier(subBezier(cB.bezier, to.t, 1)));
  return out.length > 0 ? out : null;
}

export interface AlongRoadRequest {
  readonly start: SnapTarget;
  readonly end: SnapTarget;
  /** alongRoadPath 的结果。 */
  readonly path: readonly CubicBezier[];
  readonly crossSectionId: string;
  readonly startElevation: number;
  readonly endElevation: number;
  /** path 各段端点的高程（长度为 path.length + 1，首尾等于起终点高程）；不给时按弧长线性插值。交叉方式（crossingRoad.ts）用它放变坡点。 */
  readonly elevations?: readonly number[];
  /** 首段起点、末段终点接在宽度不同的路端上时的对齐方式（AddRoadRequest.startAlign / endAlign）；path 的端点要是对齐后的中心线端点。 */
  readonly startAlign?: TransitionAlign;
  readonly endAlign?: TransitionAlign;
  /** 新路段的限速（AddRoadRequest.speedLimitKmh）。 */
  readonly speedLimitKmh?: number;
  /** 新路段的纵断面方式（AddRoadRequest.profile）。贴地时中间的节点落在该处地面上，不按两端线性插值。 */
  readonly profile?: 'terrain';
  /**
   * 逐段的纵断面方式（长度同 path，元素为 undefined 的一段按直线）：下穿、上跨只有包络之外的地面一侧贴地。
   * 给了时不再用 profile。
   */
  readonly profiles?: readonly ('terrain' | undefined)[];
  /** 与已有路段求交、重叠时忽略的路段（分段规划一组平行路时忽略同组已规划的段）。 */
  readonly ignoreSegments?: ReadonlySet<SegmentId>;
  readonly ignoreNodes?: ReadonlySet<NodeId>;
  readonly mergeSeams?: boolean;
  readonly deferCheck?: boolean;
}

/**
 * 终点吸在路段上时，前面几段的规划可能把这条路段切开（原 id 已不在叠加后的路网里）：
 * 按切分记录把终点换成切出来的、含终点位置的那一段，终点位置不变。
 */
function remapEnd(original: PlanBase, current: PlanBase, changeset: Changeset | null, end: SnapTarget): SnapTarget {
  if (end.kind !== 'segment' || current.getSegment(end.segmentId)) return end;
  const curve = original.getCurve(end.segmentId);
  if (!curve) return end;
  let id = end.segmentId;
  let s = lengthAtT(curve.table, Math.min(1, Math.max(0, end.t)));
  let fraction = s / curve.length;
  // 切分记录按先后顺序排列，一条路段可能被切开后其中一段又被切
  for (const split of changeset?.splits ?? []) {
    if (split.whole !== id) continue;
    const index = split.at.filter((a) => a <= fraction).length;
    const from = index === 0 ? 0 : split.at[index - 1]!;
    const to = index === split.at.length ? 1 : split.at[index]!;
    id = split.pieces[index]!;
    fraction = to > from ? (fraction - from) / (to - from) : 0;
  }
  const piece = current.getCurve(id);
  if (!piece || id === end.segmentId) return end;
  s = fraction * piece.length;
  return { kind: 'segment', segmentId: id, t: tAtLength(piece.table, s) };
}

/**
 * 按 path 逐段规划（每段都经过 planAddRoad 的全部校验），合成一个变更集，撤销一次撤回。
 * 各段相接处的高程按弧长在两端之间线性插值。
 */
export function planAlongRoad(network: RoadNetwork | PlanBase, req: AlongRoadRequest): PlanResult {
  const warnings: string[] = [];
  const lengths = req.path.map((bz) => buildSampledCurve(bz).length);
  const total = lengths.reduce((a, b) => a + b, 0);
  let acc = 0;
  const zs = [req.startElevation];
  for (const l of lengths) {
    acc += l;
    zs.push(req.startElevation + ((req.endElevation - req.startElevation) * acc) / total);
  }
  zs[zs.length - 1] = req.endElevation;
  if (req.elevations) zs.splice(0, zs.length, ...req.elevations);
  const original = toPlanBase(network);
  /** 第 k 段的纵断面方式。 */
  const pieceProfile = (k: number) => (req.profiles ? req.profiles[k] : req.profile);
  if (req.profile === 'terrain' && req.profiles === undefined) {
    for (let k = 1; k < req.path.length; k++) zs[k] = original.ground.heightAt(req.path[k - 1]!.p3.x, req.path[k - 1]!.p3.y);
  } else if (req.profiles) {
    // 相邻两段都贴地时，中间的节点落在该处地面上；接包络的一段保留包络的高程
    for (let k = 1; k < req.path.length; k++) if (req.profiles[k - 1] === 'terrain' && req.profiles[k] === 'terrain') zs[k] = original.ground.heightAt(req.path[k - 1]!.p3.x, req.path[k - 1]!.p3.y);
  }
  let current = original;
  let changeset: Changeset | null = null;
  let startNodeId: NodeId | null = null;
  let prev: NodeId | null = null;
  let newSegmentIds: SegmentId[] = [];
  for (let k = 0; k < req.path.length; k++) {
    const bz = req.path[k]!;
    const last = k === req.path.length - 1;
    const res = planAddRoad(current, {
      start: prev !== null ? { kind: 'node', nodeId: prev } : req.start,
      end: last ? remapEnd(original, current, changeset, req.end) : { kind: 'point', position: bz.p3 },
      cubic: [bz.p1, bz.p2],
      crossSectionId: req.crossSectionId,
      startElevation: zs[k]!,
      endElevation: zs[k + 1]!,
      lineWarnings: false,
      ...(k === 0 && req.startAlign ? { startAlign: req.startAlign } : {}),
      ...(last && req.endAlign ? { endAlign: req.endAlign } : {}),
      ...(req.speedLimitKmh !== undefined ? { speedLimitKmh: req.speedLimitKmh } : {}),
      ...(pieceProfile(k) ? { profile: pieceProfile(k) } : {}),
      ...(req.ignoreSegments ? { ignoreSegments: req.ignoreSegments } : {}),
      ...(req.ignoreNodes ? { ignoreNodes: req.ignoreNodes } : {}),
      ...(req.mergeSeams === false ? { mergeSeams: false } : {}),
      ...(req.deferCheck ? { deferCheck: true } : {}),
    });
    warnings.push(...res.warnings);
    if (!res.ok) return { ok: false, errors: res.errors, warnings: [...new Set(warnings)], ...(res.blocker ? { blocker: res.blocker } : {}) };
    changeset = changeset ? combineChangesets(changeset, res.changeset) : res.changeset;
    current = extendBase(current, res.changeset);
    startNodeId ??= res.startNodeId;
    prev = res.endNodeId;
    // 续画合成一段（planAddRoad 的 mergeSeams）时前一段已经合进这一段的第一条路段
    // 高速公路接快速路时这一段的规划会切开前面几段（逐级限速过渡段），切出的各段接替原来的
    newSegmentIds = newSegmentIds.flatMap((id) => (current.getSegment(id) ? [id] : (res.changeset.splits?.find((x) => x.whole === id)?.pieces ?? [])));
    newSegmentIds = newSegmentIds.filter((id) => current.getSegment(id) && !res.newSegmentIds.includes(id));
    newSegmentIds.push(...res.newSegmentIds);
  }
  // 线形对照按整条给：已有道路的弯道常被切成多段，逐段判会把够长的弯道报成平曲线太短
  warnings.push(...urbanRunWarnings(current, newSegmentIds));
  return {
    ok: true,
    changeset: changeset!,
    warnings: [...new Set(warnings)],
    startNodeId: startNodeId!,
    endNodeId: prev!,
    newSegmentIds,
    laneLinksReset: laneLinksResetBy(changeset!),
    controlReset: controlResetBy(changeset!),
  };
}
