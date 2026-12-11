import type { Vec2 } from '../math/types';
import {
  type CubicBezier,
  bezierDerivative,
  bezierPoint,
  bezierSecondDerivative,
  lengthAtT,
  reverseBezier,
  tAtLength,
} from '../math/bezier';
import { type SampledCurve, buildSampledCurve } from '../math/curve';
import { polylineBlocks, projectOnBlocks, projectOnPolyline } from '../math/polyline';
import { cross, distance, dot, length, sub } from '../math/vec';
import { type SegmentSplit, cloneSegment, sameTrafficFields } from '../commands/Changeset';
import { oppositeShift } from './combinedSection';
import { mirroredElements, sameElements } from './crossSections';
import type { AuxLane, NodeId, RoadSegment, SegmentId } from './types';
import { type NetworkView, type ReadonlyRoadSegment, segmentBezier } from './view';

// 接缝：只连两段路的节点（道路延续），玩家看不出它在哪里。
// 接缝两侧的路段能无损合成一段时，拆路、修路时把它们合成一段（docs/modules/road-planning.md"接缝和断头附近"）。

/** 合成后的曲线、高程与原来各段的最大偏差（米）。 */
export const MERGE_TOLERANCE = 0.1;
/** 带偏移的外端：合成后按路段规则重算的端点与合成曲线端点的最大偏差（米）。 */
const SHIFT_END_TOLERANCE = 1e-6;
/** 接缝处两段切线的最大夹角。真正的判断靠偏差，这里先挡掉明显的折角。 */
export const SEAM_MAX_TURN = (0.5 * Math.PI) / 180;

/** 合成路段里的一段原有路段。 */
export interface MergePart {
  readonly segmentId: SegmentId;
  /** 与合成路段方向相反。 */
  readonly reversed: boolean;
  /** 在合成路段上的弧长范围。 */
  readonly s0: number;
  readonly s1: number;
}

export interface MergedRoad {
  /** 合成的路段，id 由调用方给定。 */
  readonly segment: RoadSegment;
  readonly curve: SampledCurve;
  /** 按合成路段 start → end 排列。 */
  readonly parts: readonly MergePart[];
  /** 被合掉的接缝节点。 */
  readonly seams: readonly NodeId[];
}

/** 节点是不是接缝：恰好连着两条不同的路段，且两条都不是首尾同点的环。掉头开口、路段横道、分段点不是接缝（玩家放的，不能合掉）。 */
export function isSeam(view: NetworkView, nodeId: NodeId): boolean {
  const n = view.getNode(nodeId);
  if (!n || n.uturnOpening || n.midCrossing || n.sideOpening || n.splitPoint || n.segments.length !== 2 || n.segments[0] === n.segments[1]) return false;
  return n.segments.every((sid) => {
    const s = view.getSegment(sid);
    return !!s && s.start !== s.end;
  });
}

interface ChainStep {
  readonly seg: ReadonlyRoadSegment;
  readonly from: NodeId;
  readonly to: NodeId;
}

/** 从接缝出发向两侧走，经过 alsoMerge 里的接缝继续走，得到按顺序排列的路段串。成环时返回 null。 */
function walkChain(view: NetworkView, seam: NodeId, alsoMerge: ReadonlySet<NodeId>): { steps: ChainStep[]; seams: NodeId[] } | null {
  const node = view.getNode(seam)!;
  const seams = [seam];
  const side = (first: SegmentId): ChainStep[] | null => {
    const out: ChainStep[] = [];
    let sid = first;
    let at = seam;
    for (;;) {
      const seg = view.getSegment(sid)!;
      const to = seg.start === at ? seg.end : seg.start;
      out.push({ seg, from: at, to });
      if (to === seam) return null;
      if (!alsoMerge.has(to) || !isSeam(view, to)) return out;
      seams.push(to);
      const n = view.getNode(to)!;
      sid = n.segments[0] === sid ? n.segments[1]! : n.segments[0]!;
      at = to;
    }
  };
  const left = side(node.segments[0]!);
  const right = side(node.segments[1]!);
  if (!left || !right) return null;
  const steps = [...left.reverse().map((s) => ({ seg: s.seg, from: s.to, to: s.from })), ...right];
  if (steps[0]!.from === steps[steps.length - 1]!.to) return null;
  return { steps, seams };
}

/** 横断面、交通属性相同，附加车道条数和宽度相同（渐变另由 joinedAuxLanes 检查）。 */
export function sameTraffic(a: ReadonlyRoadSegment, b: ReadonlyRoadSegment): boolean {
  return (
    a.crossSectionId === b.crossSectionId &&
    sameTrafficFields(a, b) &&
    sameAuxWidths(a.auxLanes, b.auxLanes)
  );
}

function sameAuxWidths(a: readonly AuxLane[] | undefined, b: readonly AuxLane[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((l, k) => l.width === y[k]!.width && l.left === y[k]!.left && l.part === y[k]!.part);
}

/**
 * 依次相接（都与合成方向相同）的路段合成后的附加车道：起点渐变取第一段的，终点渐变取最后一段的。
 * 接缝处任何一侧有渐变（附加车道在接缝处宽度为 0）时合不成，返回 null；都没有附加车道时返回 undefined。
 */
function joinedAuxLanes(segs: readonly ReadonlyRoadSegment[]): AuxLane[] | undefined | null {
  const first = segs[0]!;
  const last = segs[segs.length - 1]!;
  if (!first.auxLanes) return segs.some((s) => s.auxLanes) ? null : undefined;
  for (let i = 0; i + 1 < segs.length; i++) {
    for (const a of segs[i]!.auxLanes ?? []) if (a.endTaper !== undefined) return null;
    for (const a of segs[i + 1]!.auxLanes ?? []) if (a.startTaper !== undefined) return null;
  }
  return first.auxLanes.map((a, k) => {
    const out: { width: number; startTaper?: number; endTaper?: number; left?: true; part?: number } = { width: a.width };
    if (a.startTaper !== undefined) out.startTaper = a.startTaper;
    if (a.left) out.left = true;
    if (a.part !== undefined) out.part = a.part;
    const e = last.auxLanes![k]!.endTaper;
    if (e !== undefined) out.endTaper = e;
    return out;
  });
}

/**
 * 把两段首尾相接、接点处切线连续的三次曲线合成一段。
 * 两段恰好是同一条三次曲线在某个参数处分割出来的时，按接点两侧控制柄的长度比还原出那个参数，结果就是原曲线。
 */
function joinTwo(a: CubicBezier, b: CubicBezier): CubicBezier | null {
  const ha = sub(a.p3, a.p2);
  const hb = sub(b.p1, b.p0);
  const la = length(ha);
  const lb = length(hb);
  if (la < 1e-9 || lb < 1e-9) return null;
  if (Math.atan2(Math.abs(cross(ha, hb)), dot(ha, hb)) > SEAM_MAX_TURN) return null;
  const t0 = la / (la + lb);
  return {
    p0: a.p0,
    p1: { x: a.p0.x + (a.p1.x - a.p0.x) / t0, y: a.p0.y + (a.p1.y - a.p0.y) / t0 },
    p2: { x: b.p3.x + (b.p2.x - b.p3.x) / (1 - t0), y: b.p3.y + (b.p2.y - b.p3.y) / (1 - t0) },
    p3: b.p3,
  };
}

/** 各曲线采样折线的分组包围盒（polylineBlocks）；曲线对象不可变，按对象缓存。 */
const curveBlocks = new WeakMap<SampledCurve, Float64Array>();
/** 采样点少于这个数时逐段投影，分组省不了多少。 */
const BLOCKS_MIN_POINTS = 64;

/** 点到曲线的最近距离和最近点的弧长：先投影到采样折线，再用牛顿迭代在曲线上精化。 */
export function nearestOnCurve(c: SampledCurve, p: Vec2): { distance: number; s: number } {
  let pr;
  if (c.points.length < BLOCKS_MIN_POINTS) pr = projectOnPolyline(c.points, c.stations, p);
  else {
    let blocks = curveBlocks.get(c);
    if (!blocks) curveBlocks.set(c, (blocks = polylineBlocks(c.points)));
    pr = projectOnBlocks(c.points, c.stations, blocks, p);
  }
  let t = tAtLength(c.table, pr.s);
  for (let k = 0; k < 8; k++) {
    const q = bezierPoint(c.bezier, t);
    const d1 = bezierDerivative(c.bezier, t);
    const d2 = bezierSecondDerivative(c.bezier, t);
    const rx = q.x - p.x;
    const ry = q.y - p.y;
    const df = d1.x * d1.x + d1.y * d1.y + rx * d2.x + ry * d2.y;
    if (Math.abs(df) < 1e-12) break;
    const nt = Math.min(1, Math.max(0, t - (rx * d1.x + ry * d1.y) / df));
    if (Math.abs(nt - t) < 1e-13) break;
    t = nt;
  }
  const d = distance(bezierPoint(c.bezier, t), p);
  if (d <= pr.distance) return { distance: d, s: lengthAtT(c.table, t) };
  return { distance: pr.distance, s: pr.s };
}

/** a 上均匀取点到 b 的最大距离。 */
function maxDistance(a: SampledCurve, others: readonly SampledCurve[]): number {
  const n = Math.max(16, Math.ceil(a.length / 2));
  let worst = 0;
  for (let i = 0; i <= n; i++) {
    const p = bezierPoint(a.bezier, i / n);
    let best = Infinity;
    for (const o of others) best = Math.min(best, nearestOnCurve(o, p).distance);
    worst = Math.max(worst, best);
  }
  return worst;
}

/**
 * 从接缝 seam 出发，沿两侧经过 alsoMerge 里的其他接缝，把整串路段合成一段。
 * 合成路段的方向取与它同向的原路段总长更长的那个方向。
 * 合不成时返回 null：不是接缝、成环、横断面或路段属性不同、有反向的段而横断面左右不对称或接着主辅路进出口、
 * 接缝处切线不连续、接缝高程偏离两端之间的直线、曲线偏差超过容差（curveTolerance，缺省 MERGE_TOLERANCE；玩家主动删点时放宽）。
 */
export function mergeRoad(view: NetworkView, seam: NodeId, alsoMerge: ReadonlySet<NodeId>, id: SegmentId, curveTolerance = MERGE_TOLERANCE): MergedRoad | null {
  if (!isSeam(view, seam)) return null;
  const chain = walkChain(view, seam, alsoMerge);
  if (!chain) return null;
  let steps = chain.steps;
  const first = steps[0]!.seg;
  if (steps.some((s) => !sameTraffic(s.seg, first))) return null;
  // 带偏移的端只能在整串的两个外端：接缝处两段的端点本来就要重合，偏移会让它们错开
  const shiftAt = (s: ChainStep, node: NodeId) => (s.seg.start === node ? s.seg.startShift : s.seg.endShift);
  // 进口道展宽同样只能在两个外端（接缝不是路口，合法数据里本来就没有）
  const approachAt = (s: ChainStep, node: NodeId) => (s.seg.start === node ? s.seg.startApproach : s.seg.endApproach);
  for (let i = 0; i < steps.length; i++) {
    if (i > 0 && (shiftAt(steps[i]!, steps[i]!.from) || approachAt(steps[i]!, steps[i]!.from))) return null;
    if (i + 1 < steps.length && (shiftAt(steps[i]!, steps[i]!.to) || approachAt(steps[i]!, steps[i]!.to))) return null;
  }
  const lengthOf = (s: ChainStep) => view.getCurve(s.seg.id)!.length;
  const total = steps.reduce((acc, s) => acc + lengthOf(s), 0);
  const along = steps.filter((s) => s.seg.start === s.from).reduce((acc, s) => acc + lengthOf(s), 0);
  if (along < total / 2) steps = [...steps].reverse().map((s) => ({ seg: s.seg, from: s.to, to: s.from }));
  const reversed = steps.map((s) => s.seg.start !== s.from);
  const cs = view.getCrossSection(first.crossSectionId);
  if (!cs) return null;
  if (reversed.some((r) => r) && !sameElements(mirroredElements(cs.elements), cs.elements)) return null;
  // 附加车道只在右侧，掉头后不再在右侧：有附加车道的路段不能反向合入
  if (reversed.some((r) => r) && first.auxLanes) return null;
  // 进口道展宽的新车道编号排在基本车道之后，反向后车道连接的编号对应不上：有展宽的路段不能反向合入
  if (steps.some((s, i) => reversed[i] && (s.seg.startApproach || s.seg.endApproach))) return null;
  // 主辅路进出口按臂的方向记幅序，两条臂要同向：接着进出口的路段不能反向合入
  if (steps.some((s, i) => reversed[i] && (view.getNode(s.seg.start)!.sideOpening || view.getNode(s.seg.end)!.sideOpening))) return null;
  const auxLanes = joinedAuxLanes(steps.map((s) => s.seg));
  if (auxLanes === null) return null;

  const curves = steps.map((s) => view.getCurve(s.seg.id)!);
  let bez: CubicBezier | null = null;
  for (let i = 0; i < steps.length; i++) {
    const b = reversed[i] ? reverseBezier(curves[i]!.bezier) : curves[i]!.bezier;
    bez = bez ? joinTwo(bez, b) : b;
    if (!bez) return null;
  }
  const curve = buildSampledCurve(bez!);
  if (maxDistance(curve, curves) > curveTolerance) return null;
  for (const c of curves) if (maxDistance(c, [curve]) > curveTolerance) return null;

  const n1 = steps[0]!.from;
  const n2 = steps[steps.length - 1]!.to;
  const z1 = view.getNode(n1)!.elevation;
  const z2 = view.getNode(n2)!.elevation;
  const parts: MergePart[] = [];
  let s0 = 0;
  for (let i = 0; i < steps.length; i++) {
    const to = steps[i]!.to;
    let s1 = curve.length;
    if (i + 1 < steps.length) {
      const node = view.getNode(to)!;
      s1 = nearestOnCurve(curve, node.position).s;
      if (Math.abs(node.elevation - (z1 + ((z2 - z1) * s1) / curve.length)) > MERGE_TOLERANCE) return null;
    }
    parts.push({ segmentId: steps[i]!.seg.id, reversed: reversed[i]!, s0, s1 });
    s0 = s1;
  }
  const segment: RoadSegment = { ...cloneSegment(first as RoadSegment), id, start: n1, end: n2, c1: bez!.p1, c2: bez!.p2 };
  // 合并后名字取最长的一段的；长度相同取靠前的
  const longest = steps.reduce((best, s) => (lengthOf(s) > lengthOf(best) ? s : best), steps[0]!);
  if (longest.seg.name !== undefined) segment.name = longest.seg.name;
  else delete segment.name;
  delete segment.startShift;
  delete segment.endShift;
  delete segment.startApproach;
  delete segment.endApproach;
  const firstApproach = approachAt(steps[0]!, n1);
  const lastApproach = approachAt(steps[steps.length - 1]!, n2);
  if (firstApproach) segment.startApproach = { ...firstApproach };
  if (lastApproach) segment.endApproach = { ...lastApproach };
  // 偏移相对行进方向的右侧：原路段与合成方向相反时取负
  const firstShift = shiftAt(steps[0]!, n1);
  const lastShift = shiftAt(steps[steps.length - 1]!, n2);
  if (firstShift !== undefined) segment.startShift = reversed[0] ? oppositeShift(firstShift) : firstShift;
  if (lastShift !== undefined) segment.endShift = reversed[steps.length - 1] ? oppositeShift(lastShift) : lastShift;
  if (segment.startShift !== undefined || segment.endShift !== undefined) {
    // 控制点仍在偏移端的切线上时端点不动（view.ts 的 shiftedEnd）；按路段规则重算端点，对不上就不合
    const check = segmentBezier(view, segment);
    if (distance(check.p0, bez!.p0) > SHIFT_END_TOLERANCE || distance(check.p3, bez!.p3) > SHIFT_END_TOLERANCE) return null;
  }
  if (auxLanes) segment.auxLanes = auxLanes;
  return { segment, curve, parts, seams: chain.seams };
}

/** 新路段在曲线上的弧长范围。 */
export interface NewPiece {
  readonly id: SegmentId;
  readonly s0: number;
  readonly s1: number;
}

/**
 * 同一条曲线上，旧路段 parts（覆盖整条曲线）换成新路段 pieces 时的切分、合并记录（M2-B7）。
 * 没有被 pieces 覆盖的部分是去掉的路面。用两组区间的端点把曲线切成小段：旧路段切成小段（切分），
 * 小段再合成新路段（合并）；既不是一整段新路段、也不是一整段旧路段的小段用临时 id。
 * 与曲线方向相反的旧路段不能按车道号对应，不写它的记录，上面的车辆和路线由模拟按删除处理。
 */
export function replaceRecords(
  parts: readonly MergePart[],
  pieces: readonly NewPiece[],
  newTempId: () => SegmentId,
): { splits: SegmentSplit[]; merges: SegmentSplit[]; temps: SegmentId[] } {
  const eps = 1e-6;
  const cuts: number[] = [];
  for (const r of [...parts, ...pieces]) cuts.push(r.s0, r.s1);
  cuts.sort((a, b) => a - b);
  const bounds = cuts.filter((x, i) => i === 0 || x - cuts[i - 1]! > eps);
  const temps: SegmentId[] = [];
  const atoms: { s0: number; s1: number; id: SegmentId; part: MergePart; piece: NewPiece | undefined }[] = [];
  for (let k = 0; k + 1 < bounds.length; k++) {
    const s0 = bounds[k]!;
    const s1 = bounds[k + 1]!;
    const mid = (s0 + s1) / 2;
    const part = parts.find((p) => p.s0 <= mid && mid <= p.s1)!;
    const piece = pieces.find((p) => p.s0 <= mid && mid <= p.s1);
    const same = (r: { s0: number; s1: number }) => Math.abs(r.s0 - s0) <= eps && Math.abs(r.s1 - s1) <= eps;
    let id: SegmentId;
    if (piece && same(piece)) id = piece.id;
    else if (same(part) && !part.reversed) id = part.segmentId;
    else {
      id = newTempId();
      temps.push(id);
    }
    atoms.push({ s0, s1, id, part, piece });
  }
  const record = (whole: SegmentId, r: { s0: number; s1: number }, list: typeof atoms): SegmentSplit | null => {
    if (list.length === 1 && list[0]!.id === whole) return null;
    return { whole, pieces: list.map((a) => a.id), at: list.slice(1).map((a) => (a.s0 - r.s0) / (r.s1 - r.s0)) };
  };
  const splits: SegmentSplit[] = [];
  for (const p of parts) {
    if (p.reversed) continue;
    const r = record(p.segmentId, p, atoms.filter((a) => a.part === p));
    if (r) splits.push(r);
  }
  const merges: SegmentSplit[] = [];
  for (const p of pieces) {
    const r = record(p.id, p, atoms.filter((a) => a.piece === p));
    if (r) merges.push(r);
  }
  return { splits, merges, temps };
}
