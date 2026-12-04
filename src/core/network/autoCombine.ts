import { type Changeset, type SegmentSplit, cloneNode, cloneSegment, combineChangesets } from '../commands/Changeset';
import { partBansOf, partNoLaneChangeOf, partSpeedsOf, storePartBans, storePartNoLaneChange } from './segmentSpeed';
import { SOLID_APPROACH_LENGTH } from '../geometry/constants';
import { type CubicBezier, bezierPoint, bezierTangent, splitBezierMulti, subBezier, tAtLength } from '../math/bezier';
import type { SampledCurve } from '../math/curve';
import { polylineIntersections, projectOnPolyline } from '../math/polyline';
import type { Vec2 } from '../math/types';
import { add, cross, distance, dot, neg, normalize, rightNormal, scale, sub } from '../math/vec';
import type { SegmentEnd } from '../geometry/types';
import { approachOf, endUsed } from './approachRules';
import { type CombinedPart, canAutoCombine, combinedSectionId, isCombinedSectionId, mainOnlyParts, oppositeShift, parseCombinedSectionId, partOffsets } from './combinedSection';
import { carryJunctionSettings } from './controlLinkage';
import { totalWidth } from './crossSections';
import { isIntersectionNode } from './laneLinks';
import { type PlanBase, extendBase } from './planBase';
import { dualSplitNode } from './rampRules';
import { AT_GRADE_MAX_DZ, MIN_SEGMENT_LENGTH, NODE_REUSE_DISTANCE } from './rules';
import { mergeSeams, mergeSeamsDetailed } from './seamCleanup';
import { isSeam } from './seamMerge';
import type { NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { type NetworkView, OverlayView, segmentElevationAt, tangentControlPoint } from './view';

// 自动合幅（合并路口决策记录）：一组平行路（主辅路）与别的路平交时，交点前后把这组路合成一条组合路段，
// 两端各一个合幅点（dual-split 节点），交点就是普通路口。拆掉相交的路后组合路段拆回各条平行路。

/** 一组平行路里相邻两条红线间距的上限、下限（米）；与平行开关续画识别路端（parallelRoad.ts）相同。 */
export const COMBINE_MAX_GAP = 20;
const COMBINE_MIN_GAP = -0.05;
/** 一组最多几条。 */
const COMBINE_MAX_PARTS = 4;
/** 合幅点离对方道路外侧红线的距离：进口道实线默认长度加 10 m 余量。 */
export const COMBINE_REACH = SOLID_APPROACH_LENGTH + 10;
/** 两段合幅范围之间剩下的分开段短于它时不再分开，整段保持组合路段；合幅范围离路端短于它时组合路段修到路端。 */
export const COMBINE_MIN_RUN = 50;
/** 找同组路时沿法向找多远（米）：4 条最宽的路加间距。 */
const GROUP_REACH = 120;
/** 同组两条路的方向：单位切向点积的绝对值至少这么大（约 1.8°）。 */
const PARALLEL_DOT = 0.9995;
/** 同组两条路在对应点上的高差上限（米）。 */
const GROUP_Z_TOL = 0.3;
/** 交角下限：按 15° 算新路红线在组上的投影长度，更斜的交叉由规划的夹角检查拒绝。 */
const MIN_SIN = Math.sin((15 * Math.PI) / 180);

/** 组里的一条路。 */
export interface GroupMember {
  readonly segmentId: SegmentId;
  /** 行车方向（start → end）与参考路段相反。 */
  readonly reversed: boolean;
  readonly crossSectionId: string;
  readonly width: number;
}

/** 识别出的一组平行路，以其中一条路段为参考：方向、弧长坐标都按参考路段。 */
export interface GroupRun {
  readonly ref: SegmentId;
  /** 面向参考路段方向从左到右。 */
  readonly members: readonly GroupMember[];
  /** 相邻两条红线间距（米，0.01 m 取整）。 */
  readonly gaps: readonly number[];
  /** 识别点处各条中线相对参考中线的横向位置（向右为正），与 members 同序。 */
  readonly laterals: readonly number[];
}

/** 曲线上弧长 s 处的单位切向。 */
function tangentAtS(c: SampledCurve, s: number): Vec2 {
  return bezierTangent(c.bezier, tAtLength(c.table, s));
}

/** 从 p 沿 n 方向（±reach）与曲线的交点里离 p 最近的一个：沿 n 的距离、在曲线上的弧长。 */
function normalHit(c: SampledCurve, p: Vec2, n: Vec2, reach: number): { lateral: number; s: number } | null {
  const a = sub(p, scale(n, reach));
  const b = add(p, scale(n, reach));
  const r = polylineIntersections([a, b], [0, 2 * reach], c.points, c.stations);
  let best: { lateral: number; s: number } | null = null;
  for (const x of r.crossings) {
    const lateral = x.sa - reach;
    if (!best || Math.abs(lateral) < Math.abs(best.lateral)) best = { lateral, s: x.sb };
  }
  return best;
}

/**
 * 路段 sid 上点 p 处所在的一组平行路：沿 p 处的法向找方向平行、高程相同的普通道路，按横向位置排成一串，
 * 相邻红线间距在 [0, COMBINE_MAX_GAP]。2～4 条、都能合进组合横断面（canAutoCombine）、都没有附加车道时返回，否则 null。
 * ignore 里的路段不算。
 */
export function groupAt(base: PlanBase, sid: SegmentId, p: Vec2, ignore: ReadonlySet<SegmentId> = new Set()): GroupRun | null {
  const seg = base.getSegment(sid)!;
  const cs = base.getCrossSection(seg.crossSectionId)!;
  if (!canAutoCombine(cs) || seg.auxLanes?.length) return null;
  const c = base.getCurve(sid)!;
  const pr = projectOnPolyline(c.points, c.stations, p);
  const t = tangentAtS(c, pr.s);
  const n = rightNormal(t);
  const z = segmentElevationAt(base, seg, pr.s, c.length);
  const hits: { m: GroupMember; lateral: number }[] = [{ m: { segmentId: sid, reversed: false, crossSectionId: cs.id, width: totalWidth(cs) }, lateral: 0 }];
  const box = { minX: pr.point.x - GROUP_REACH, minY: pr.point.y - GROUP_REACH, maxX: pr.point.x + GROUP_REACH, maxY: pr.point.y + GROUP_REACH };
  for (const qid of base.querySegments(box)) {
    if (qid === sid || ignore.has(qid)) continue;
    const q = base.getSegment(qid)!;
    const qcs = base.getCrossSection(q.crossSectionId)!;
    if (!canAutoCombine(qcs) || q.auxLanes?.length) continue;
    const qc = base.getCurve(qid)!;
    const hit = normalHit(qc, pr.point, n, GROUP_REACH);
    if (!hit) continue;
    const d = dot(tangentAtS(qc, hit.s), t);
    if (Math.abs(d) < PARALLEL_DOT) continue;
    if (Math.abs(segmentElevationAt(base, q, hit.s, qc.length) - z) > GROUP_Z_TOL) continue;
    hits.push({ m: { segmentId: qid, reversed: d < 0, crossSectionId: qcs.id, width: totalWidth(qcs) }, lateral: hit.lateral });
  }
  hits.sort((a, b) => a.lateral - b.lateral || a.m.segmentId - b.m.segmentId);
  const at = hits.findIndex((h) => h.m.segmentId === sid);
  const gapOf = (a: (typeof hits)[number], b: (typeof hits)[number]) => b.lateral - a.lateral - (a.m.width + b.m.width) / 2;
  const ok = (g: number) => g >= COMBINE_MIN_GAP && g <= COMBINE_MAX_GAP;
  let lo = at;
  let hi = at;
  while (lo > 0 && ok(gapOf(hits[lo - 1]!, hits[lo]!))) lo--;
  while (hi < hits.length - 1 && ok(gapOf(hits[hi]!, hits[hi + 1]!))) hi++;
  const run = hits.slice(lo, hi + 1);
  if (run.length < 2 || run.length > COMBINE_MAX_PARTS) return null;
  const gaps: number[] = [];
  for (let i = 0; i + 1 < run.length; i++) gaps.push(Math.max(0, Math.round(gapOf(run[i]!, run[i + 1]!) * 100) / 100));
  return { ref: sid, members: run.map((h) => h.m), gaps, laterals: run.map((h) => h.lateral) };
}

/** 组合横断面的各条（面向参考方向从左到右）。 */
export function runParts(run: GroupRun): CombinedPart[] {
  return run.members.map((m) => ({ crossSectionId: m.crossSectionId, reversed: m.reversed }));
}

/** 三次曲线从 p0 以切向 t0 出发、到 p3 时切向 t3（圆弧近似：控制点距离按弦长和转角取）。 */
export function hermite(p0: Vec2, t0: Vec2, p3: Vec2, t3: Vec2): CubicBezier {
  const chord = distance(p0, p3);
  const phi = Math.acos(Math.max(-1, Math.min(1, dot(t0, t3))));
  const h = phi < 1e-6 ? chord / 3 : (chord * (2 / 3) * Math.tan(phi / 4)) / Math.sin(phi / 2);
  return { p0, p1: add(p0, scale(t0, h)), p2: sub(p3, scale(t3, h)), p3 };
}

// ---------- 路链：组里一条路经过接缝连起来的几段 ----------

/** 路链上的一段，reversed 是它的方向与参考方向相反。 */
interface Link {
  readonly seg: Readonly<RoadSegment>;
  readonly reversed: boolean;
  readonly curve: SampledCurve;
}

/** 一条路从 sid 出发、经过接缝向两侧延伸的几段，按参考方向排列；nodes[k] 是 links[k] 在参考方向上的起点，最后一个是终点。 */
interface Chain {
  readonly links: readonly Link[];
  readonly nodes: readonly NodeId[];
  /** links[k] 起点的弧长（参考方向）。 */
  readonly starts: readonly number[];
  readonly length: number;
}

/** 节点是同一条路前后两段之间的接缝（横断面相同、都没有端点偏移）时，返回 from 之外的那一段。 */
function nextAcrossSeam(view: NetworkView, nid: NodeId, from: SegmentId): SegmentId | null {
  if (!isSeam(view, nid)) return null;
  const other = view.getNode(nid)!.segments.find((x) => x !== from)!;
  const a = view.getSegment(from)!;
  const b = view.getSegment(other)!;
  if (a.crossSectionId !== b.crossSectionId) return null;
  const shiftAt = (s: Readonly<RoadSegment>) => (s.start === nid ? s.startShift : s.endShift);
  return shiftAt(a) === undefined && shiftAt(b) === undefined ? other : null;
}

function chainOf(view: NetworkView, sid: SegmentId, reversed: boolean): Chain {
  const link = (id: SegmentId, rev: boolean): Link => ({ seg: view.getSegment(id)!, reversed: rev, curve: view.getCurve(id)! });
  const first = link(sid, reversed);
  const links: Link[] = [first];
  const nodes: NodeId[] = [reversed ? first.seg.end : first.seg.start, reversed ? first.seg.start : first.seg.end];
  const seen = new Set<SegmentId>([sid]);
  // 向参考方向的前方
  for (;;) {
    const last = links[links.length - 1]!;
    const at = nodes[nodes.length - 1]!;
    const next = nextAcrossSeam(view, at, last.seg.id);
    if (next === null || seen.has(next)) break;
    seen.add(next);
    const s = view.getSegment(next)!;
    const rev = s.end === at;
    links.push(link(next, rev));
    nodes.push(rev ? s.start : s.end);
  }
  // 向后方
  for (;;) {
    const at = nodes[0]!;
    const next = nextAcrossSeam(view, at, links[0]!.seg.id);
    if (next === null || seen.has(next)) break;
    seen.add(next);
    const s = view.getSegment(next)!;
    const rev = s.start === at;
    links.unshift(link(next, rev));
    nodes.unshift(rev ? s.end : s.start);
  }
  const starts: number[] = [];
  let acc = 0;
  for (const l of links) {
    starts.push(acc);
    acc += l.curve.length;
  }
  return { links, nodes, starts, length: acc };
}

/** 路链上弧长 u 处：第几段、在那一段自己曲线上的弧长。 */
function locateOn(ch: Chain, u: number): { k: number; s: number } {
  let k = ch.links.length - 1;
  while (k > 0 && ch.starts[k]! > u) k--;
  const l = ch.links[k]!;
  const local = Math.max(0, Math.min(l.curve.length, u - ch.starts[k]!));
  return { k, s: l.reversed ? l.curve.length - local : local };
}

/** 路链上弧长 u 处的点、参考方向的单位切向、高程。 */
function chainAt(view: NetworkView, ch: Chain, u: number): { point: Vec2; tangent: Vec2; elevation: number } {
  const { k, s } = locateOn(ch, u);
  const l = ch.links[k]!;
  const t = tangentAtS(l.curve, s);
  return { point: bezierPoint(l.curve.bezier, tAtLength(l.curve.table, s)), tangent: l.reversed ? neg(t) : t, elevation: segmentElevationAt(view, l.seg, s, l.curve.length) };
}

/** 点 q 投到路链上：弧长（落在两端外时沿端点切向外推）、垂足、参考方向的切向。 */
function projectOnChain(ch: Chain, q: Vec2): { u: number; point: Vec2; tangent: Vec2 } {
  let best: { u: number; point: Vec2; tangent: Vec2; d: number } | null = null;
  ch.links.forEach((l, k) => {
    const pr = projectOnPolyline(l.curve.points, l.curve.stations, q);
    if (best && pr.distance >= best.d) return;
    const t = tangentAtS(l.curve, pr.s);
    best = { u: ch.starts[k]! + (l.reversed ? l.curve.length - pr.s : pr.s), point: pr.point, tangent: l.reversed ? neg(t) : t, d: pr.distance };
  });
  const b = best!;
  const along = dot(sub(q, b.point), b.tangent);
  const u = (b.u <= 1e-9 && along < 0) || (b.u >= ch.length - 1e-9 && along > 0) ? b.u + along : b.u;
  return { u, point: b.point, tangent: b.tangent };
}

/** 从 p 沿 n 方向与路链的交点里离 p 最近的一个：第几段、那一段上的弧长、沿 n 的距离。 */
function chainHit(ch: Chain, p: Vec2, n: Vec2): { k: number; s: number; lateral: number } | null {
  let best: { k: number; s: number; lateral: number } | null = null;
  ch.links.forEach((l, k) => {
    const h = normalHit(l.curve, p, n, GROUP_REACH);
    if (h && (!best || Math.abs(h.lateral) < Math.abs(best.lateral))) best = { k, s: h.s, lateral: h.lateral };
  });
  return best;
}

// ---------- 合幅 ----------

/**
 * 合幅的一端：cut 在参考路链弧长 u 处放新的合幅点；deadEnd 组合路段修到路端（各条路这一端的断头去掉）；
 * absorb 这一端已经是同一组的合幅点 node（前一次合幅留下的），组合路段从它接出，它变成两段组合路段之间的接缝、再合成一段。
 */
type RunEnd = { readonly kind: 'cut'; readonly u: number } | { readonly kind: 'deadEnd'; readonly u: number } | { readonly kind: 'absorb'; readonly u: number; readonly node: NodeId };

export type CombineResult =
  | { readonly ok: true; readonly changeset: Changeset; readonly trunk: SegmentId; readonly removed: ReadonlySet<SegmentId> }
  | { readonly ok: false; readonly error: string };

const fmt = (x: number) => x.toFixed(0);
/**
 * 合幅点离新路只差这么多（米）时不再往外推：合幅范围在参考路链上量，再算一次时在组合路段上量，
 * 曲线组上两者差 1～2 m（半径 150 m 实测不到 2 m）。
 */
const PUSH_TOLERANCE = 3;
/** 合幅点为避开接缝最多往外挪的距离（m）：平行路的曲线段一般长几十米，挪两倍最短路段长总能越过一个接缝。 */
const CUT_SHIFT_MAX = 2 * MIN_SEGMENT_LENGTH + 2;
const TOO_CLOSE = `主辅路合幅要在交点两侧各留出 ${COMBINE_REACH} m（到对方红线）`;

/**
 * 新建组合路段（两端都不接已有组合路段）时取哪个方向：同一组路先后几次合幅要取同一个方向，相邻两段才能接长成一段。
 * 两个方向的横断面编号不同时取编号小的一个；相同时（两个方向看横断面完全对称）按走向取 x 增大的方向，x 不变时取 y 增大的方向。
 */
function canonicalFlip(forwardId: string, backwardId: string, tangent: Vec2): boolean {
  if (forwardId !== backwardId) return backwardId < forwardId;
  return Math.abs(tangent.x) > 1e-6 ? tangent.x < 0 : tangent.y < 0;
}

/**
 * 把一组平行路在参考路链弧长 [u0, u1] 之间合成一条组合路段。两端各是新的合幅点、组合路段的断头（离路端不到 COMBINE_MIN_RUN）
 * 或已有的同组合幅点（接长原来的组合路段）。各条路在对应位置切开，中间的部分（可以跨过接缝）换成组合路段，靠外的一截在合幅点带偏移接上；
 * 切分记录让车辆留在靠外的一截上。切点要离所在路段两端不少于 MIN_SEGMENT_LENGTH，否则返回错误。
 * asMainSection：玩家"合成一条"时为 true，主路换成主路横断面。
 */
export function combineRun(base: PlanBase, run: GroupRun, u0: number, u1: number, asMainSection = false): CombineResult {
  const lookup = (id: string) => base.getCrossSection(id);
  const chains = run.members.map((m) => chainOf(base, m.segmentId, m.reversed));
  const refChain = chains[run.members.findIndex((m) => m.segmentId === run.ref)]!;
  const ends: RunEnd[] = [];
  for (const side of [0, 1] as const) {
    const u = side === 0 ? u0 : u1;
    const at = side === 0 ? 0 : refChain.length;
    const near = Math.abs(u - at) < COMBINE_MIN_RUN || (side === 0 ? u < 0 : u > refChain.length);
    if (!near) {
      ends.push({ kind: 'cut', u });
      continue;
    }
    const nodes = chains.map((c) => (side === 0 ? c.nodes[0]! : c.nodes[c.nodes.length - 1]!));
    // 各条路都在这附近结束（路端投到参考路链上离参考路端不到 COMBINE_MIN_RUN）才修到路端：参考路较短时别的路靠外的部分不能一起去掉
    const endsHere = nodes.every((x) => Math.abs(projectOnChain(refChain, base.getNode(x)!.position).u - at) < COMBINE_MIN_RUN);
    if (endsHere && nodes.every((x) => base.getNode(x)!.segments.length === 1)) {
      ends.push({ kind: 'deadEnd', u: at });
      continue;
    }
    const nid = nodes[0]!;
    const split = dualSplitNode(base, nid);
    const endLinks = chains.map((c) => (side === 0 ? c.links[0]! : c.links[c.links.length - 1]!).seg.id);
    if (split && split.parts.length === chains.length && nodes.every((x) => x === nid) && endLinks.every((id) => split.parts.includes(id))) {
      ends.push({ kind: 'absorb', u: at, node: nid });
      continue;
    }
    return { ok: false, error: `${TOO_CLOSE}，这一侧 ${fmt(side === 0 ? Math.max(0, u0 + COMBINE_REACH) : Math.max(0, refChain.length - u1 + COMBINE_REACH))} m 内有路口或别的路` };
  }
  // 组合路段的方向：接长已有组合路段时与它相同（新的一段按参考方向从 side 0 走到 side 1），否则按参考方向
  const flips = ends.flatMap((e, side) => {
    if (e.kind !== 'absorb') return [];
    const k = base.getSegment(dualSplitNode(base, e.node)!.trunk)!;
    return [side === 0 ? k.end !== e.node : k.start !== e.node];
  });
  if (flips.length === 2 && flips[0] !== flips[1]) return { ok: false, error: '交点两侧的组合路段方向不同，合不成一段' };
  const absorbed = ends.find((e) => e.kind === 'absorb');
  const old = absorbed?.kind === 'absorb' ? parseCombinedSectionId(base.getSegment(dualSplitNode(base, absorbed.node)!.trunk)!.crossSectionId)! : null;
  // asMainSection（合成一条）时主路换成主路横断面；局部合幅不换，否则合幅点两侧这一幅横断面不同，路口生成不了。
  // 接长已有组合路段时与它的幅一致，否则新旧组合横断面 id 不同接不成一段
  const asRun = runParts(run);
  const choices = asMainSection ? [mainOnlyParts(lookup, asRun), asRun] : [asRun, mainOnlyParts(lookup, asRun)];
  const oldIds = old ? (flips[0] ? [...old.parts].reverse() : old.parts).map((p) => p.crossSectionId) : null;
  const parts = (oldIds && choices.find((c) => c.every((p, i) => p.crossSectionId === oldIds[i]))) || choices[0]!;
  // 各条路的宽度；中线位置不动，间距补回变窄的部分，车道横向位置与原路段相同
  const widths = parts.map((p) => totalWidth(lookup(p.crossSectionId)!));
  let gaps: readonly number[] = run.gaps.map((g, i) => Math.round((g + (run.members[i]!.width - widths[i]!) / 2 + (run.members[i + 1]!.width - widths[i + 1]!) / 2) * 100) / 100);
  // 接长已有组合路段时沿用它的间距：曲线组上每次量出的间距差几厘米，组合横断面 id 不同就接不成一段
  if (old && old.gaps.length === gaps.length) gaps = flips[0] ? [...old.gaps].reverse() : old.gaps;
  const offsets = partOffsets(lookup, parts, gaps);
  const flipPart = (p: CombinedPart): CombinedPart => ({ crossSectionId: p.crossSectionId, reversed: !p.reversed });
  const forwardId = combinedSectionId(parts, gaps);
  const backwardId = combinedSectionId([...parts].reverse().map(flipPart), [...gaps].reverse());
  const flip = flips[0] ?? canonicalFlip(forwardId, backwardId, chainAt(base, refChain, Math.max(0, Math.min(refChain.length, (u0 + u1) / 2))).tangent);
  const csId = flip ? backwardId : forwardId;

  // 每条路在两端的切点（路链上第几段、那一段上的弧长；整截去掉时为 null）和组合路段两端的位置
  const cuts: ({ k: number; s: number } | null)[][] = run.members.map(() => []);
  const tips: { position: Vec2; elevation: number; tangent: Vec2 }[] = [];
  // 切点在哪条路上离接缝或路段端点不到 MIN_SEGMENT_LENGTH 时，合幅点往外（远离交点）挪，最多挪 CUT_SHIFT_MAX
  const cutAt = (u: number) => {
    const here = chainAt(base, refChain, u);
    const n = rightNormal(here.tangent);
    const lat: number[] = [];
    const at: { k: number; s: number }[] = [];
    for (const ch of chains) {
      const hit = ch === refChain ? { ...locateOn(ch, u), lateral: 0 } : chainHit(ch, here.point, n);
      if (!hit) return null;
      const len = ch.links[hit.k]!.curve.length;
      if (hit.s < MIN_SEGMENT_LENGTH || len - hit.s < MIN_SEGMENT_LENGTH) return null;
      lat.push(hit.lateral);
      at.push({ k: hit.k, s: hit.s });
    }
    return { here, n, lat, at };
  };
  for (const [side, e] of ends.entries()) {
    if (e.kind === 'absorb') {
      const node = base.getNode(e.node)!;
      for (const c of cuts) c.push(null);
      tips.push({ position: node.position, elevation: node.elevation, tangent: chainAt(base, refChain, e.u).tangent });
      continue;
    }
    let found: NonNullable<ReturnType<typeof cutAt>> | null = null;
    if (e.kind === 'deadEnd') {
      const here = chainAt(base, refChain, e.u);
      const n = rightNormal(here.tangent);
      const lat = chains.map((ch) => {
        const l = e.u === 0 ? ch.links[0]! : ch.links[ch.links.length - 1]!;
        const atStart = (e.u === 0) !== l.reversed;
        return dot(sub(bezierPoint(l.curve.bezier, atStart ? 0 : 1), here.point), n);
      });
      for (const c of cuts) c.push(null);
      found = { here, n, lat, at: [] };
    } else {
      for (let step = 0; step <= CUT_SHIFT_MAX && !found; step++) {
        const u = side === 0 ? e.u - step : e.u + step;
        if (u < 0 || u > refChain.length) break;
        found = cutAt(u);
      }
      if (!found) return { ok: false, error: `${TOO_CLOSE}，组里有一条路在合幅点附近到了路口、接缝或路端` };
      found.at.forEach((c, i) => cuts[i]!.push(c));
    }
    const left = found.lat[0]! - widths[0]! / 2;
    const right = found.lat[found.lat.length - 1]! + widths[widths.length - 1]! / 2;
    tips.push({ position: add(found.here.point, scale(found.n, (left + right) / 2)), elevation: found.here.elevation, tangent: found.here.tangent });
  }

  let nextNode = base.peekNextNodeId();
  let nextSeg = base.peekNextSegmentId();
  const addedNodes: RoadNode[] = [];
  // 节点的改动集中记：同一个节点可能被几条路改到
  const edits = new Map<NodeId, { before: RoadNode; after: RoadNode; renamed: Map<SegmentId, SegmentId> }>();
  const edit = (nid: NodeId) => {
    let e = edits.get(nid);
    if (!e) {
      const before = cloneNode(base.getNode(nid)! as RoadNode);
      e = { before, after: cloneNode(before), renamed: new Map() };
      edits.set(nid, e);
    }
    return e;
  };
  const endNodes: NodeId[] = ends.map((e, k) => {
    if (e.kind === 'absorb') return e.node;
    const id = nextNode++;
    addedNodes.push({ id, position: tips[k]!.position, elevation: tips[k]!.elevation, segments: [] });
    return id;
  });
  const segmentsOf = (nid: NodeId): SegmentId[] => addedNodes.find((n) => n.id === nid)?.segments ?? edit(nid).after.segments;
  const trunkId = nextSeg++;
  const bez = hermite(tips[0]!.position, tips[0]!.tangent, tips[1]!.position, tips[1]!.tangent);
  const trunk: RoadSegment = flip
    ? { id: trunkId, start: endNodes[1]!, end: endNodes[0]!, c1: bez.p2, c2: bez.p1, crossSectionId: csId }
    : { id: trunkId, start: endNodes[0]!, end: endNodes[1]!, c1: bez.p1, c2: bez.p2, crossSectionId: csId };
  // 各幅限速：接长已有组合路段时沿用它的；否则取各条路在合幅范围起点那一段的限速，都等于各自预设时不存
  const partSpeeds = absorbed?.kind === 'absorb' ? base.getSegment(dualSplitNode(base, absorbed.node)!.trunk)!.partSpeedsKmh : speedsOfRun(base, run, chains, cuts, flip);
  if (partSpeeds) trunk.partSpeedsKmh = [...partSpeeds];
  // 各幅限行、禁止变道：接长已有组合路段时沿用它的，否则取各条路在合幅范围起点那一段的
  if (absorbed?.kind === 'absorb') {
    const old = base.getSegment(dualSplitNode(base, absorbed.node)!.trunk)!;
    storePartBans(trunk, partBansOf(old)!);
    storePartNoLaneChange(trunk, partNoLaneChangeOf(old)!);
  } else {
    const links = run.members.map((_, i) => chains[i]!.links[cuts[i]![0] ? cuts[i]![0]!.k : 0]!.seg);
    const order = <T,>(xs: T[]): T[] => (flip ? xs.reverse() : xs);
    storePartBans(trunk, order(links.map((l) => l.bannedVehicleTypes ?? 0)));
    storePartNoLaneChange(trunk, order(links.map((l) => l.noLaneChange === true)));
  }
  segmentsOf(endNodes[0]!).push(trunkId);
  segmentsOf(endNodes[1]!).push(trunkId);
  const addedSegs: RoadSegment[] = [trunk];
  const removedSegs: RoadSegment[] = [];
  const removedNodes: RoadNode[] = [];
  const splits: SegmentSplit[] = [];
  const temps: SegmentId[] = [];
  const removed = new Set<SegmentId>();

  for (let i = 0; i < run.members.length; i++) {
    const ch = chains[i]!;
    const [cut0, cut1] = cuts[i]! as [{ k: number; s: number } | null, { k: number; s: number } | null];
    const j0 = cut0 ? cut0.k : 0;
    const j1 = cut1 ? cut1.k : ch.links.length - 1;
    if (j0 > j1 || (cut0 && cut1 && j0 === j1 && (ch.links[j0]!.reversed ? cut1.s > cut0.s : cut0.s > cut1.s))) {
      return { ok: false, error: `${TOO_CLOSE}，组里各条路对不齐` };
    }
    const offset = offsets[i]!;
    for (let j = j0; j <= j1; j++) {
      const l = ch.links[j]!;
      const seg = cloneSegment(l.seg as RoadSegment);
      removedSegs.push(seg);
      removed.add(seg.id);
      // 这一段上保留靠 side 0、side 1 的一截（切点在这一段上时）；按这一段自己的方向排切点
      const keep0 = j === j0 && cut0 ? cut0.s : null;
      const keep1 = j === j1 && cut1 ? cut1.s : null;
      const shift = l.reversed ? oppositeShift(offset) : offset;
      // 自己起点一侧对应 side 0（同向）或 side 1（反向）
      const [startKeep, startSide, endKeep, endSide] = l.reversed ? [keep1, 1, keep0, 0] : [keep0, 0, keep1, 1];
      const cutsOwn = [startKeep, endKeep].filter((s): s is number => s !== null);
      const pieces = splitBezierMulti(
        l.curve.bezier,
        cutsOwn.map((s) => tAtLength(l.curve.table, s)),
      );
      const record: SegmentId[] = [];
      let p = 0;
      const keepPiece = (pc: CubicBezier, which: 'start' | 'end', side: number): SegmentId => {
        const id = nextSeg++;
        // 合幅点一端的切向取组合路段的切向：各条平行路在切点的切向与它差零点几度，乘上横向偏移会让两边路面沿路方向错开厘米级
        const tip = tips[side]!;
        const own = l.reversed ? neg(tip.tangent) : tip.tangent;
        const c1 = which === 'end' ? tangentControlPoint(tip.position, own, shift, distance(pc.p0, pc.p1), 'start') : pc.p1;
        const c2 = which === 'start' ? tangentControlPoint(tip.position, own, shift, distance(pc.p2, pc.p3), 'end') : pc.p2;
        const piece: RoadSegment = { ...cloneSegment(seg), id, c1, c2 };
        delete piece.auxLanes;
        const node = endNodes[side]!;
        if (which === 'start') {
          piece.end = node;
          piece.endShift = shift;
          delete piece.endApproach;
          const e = edit(seg.start);
          e.after.segments = e.after.segments.map((x) => (x === seg.id ? id : x));
          e.renamed.set(seg.id, id);
        } else {
          piece.start = node;
          piece.startShift = shift;
          delete piece.startApproach;
          const e = edit(seg.end);
          e.after.segments = e.after.segments.map((x) => (x === seg.id ? id : x));
          e.renamed.set(seg.id, id);
        }
        segmentsOf(node).push(id);
        addedSegs.push(piece);
        return id;
      };
      if (startKeep !== null) record.push(keepPiece(pieces[p++]!, 'start', startSide));
      const mid = nextSeg++;
      temps.push(mid);
      record.push(mid);
      p++;
      if (endKeep !== null) record.push(keepPiece(pieces[p++]!, 'end', endSide));
      if (record.length > 1) splits.push({ whole: seg.id, pieces: record, at: cutsOwn.map((s) => s / l.curve.length) });
    }
    // 去掉的几段之间的接缝删掉；整截去掉的一端：断头删掉，已有合幅点上去掉这一幅
    for (let j = j0 + 1; j <= j1; j++) removedNodes.push(cloneNode(base.getNode(ch.nodes[j]!)! as RoadNode));
    for (const [cut, nid, sid] of [
      [cut0, ch.nodes[0]!, ch.links[0]!.seg.id],
      [cut1, ch.nodes[ch.nodes.length - 1]!, ch.links[ch.links.length - 1]!.seg.id],
    ] as const) {
      if (cut) continue;
      if (base.getNode(nid)!.segments.length === 1) removedNodes.push(cloneNode(base.getNode(nid)! as RoadNode));
      else edit(nid).after.segments = edit(nid).after.segments.filter((x) => x !== sid);
    }
  }

  const afterSeg = (id: SegmentId) => addedSegs.find((s) => s.id === id) ?? base.getSegment(id);
  const modifiedNodes = [...edits.values()].map((e) => {
    e.after.segments.sort((a, b) => a - b);
    if (e.renamed.size) carryJunctionSettings(e.before, e.after, e.renamed, { base, after: afterSeg });
    return { before: e.before, after: e.after };
  });
  for (const n of addedNodes) n.segments.sort((a, b) => a - b);
  let changeset: Changeset = {
    nodes: { added: addedNodes, removed: removedNodes, modified: modifiedNodes },
    segments: { added: addedSegs, removed: removedSegs, modified: [] },
    splits,
    tempSegments: temps,
  };
  // 接长已有组合路段：原来的合幅点现在只连两段组合路段，合成一段
  let trunkOut = trunkId;
  const seams = ends.flatMap((e) => (e.kind === 'absorb' ? [e.node] : []));
  if (seams.length) {
    const r = mergeSeamsDetailed(new OverlayView(base, changeset), seams, extendBase(base, changeset).peekNextSegmentId());
    changeset = combineChangesets(changeset, r.changeset);
    trunkOut = r.groups.find((g) => g.parts.includes(trunkId))?.id ?? trunkId;
  }
  return { ok: true, changeset, trunk: trunkOut, removed };
}

/** 各条路在合幅范围起点那一段的生效限速，按组合横断面的幅序；都等于这条路自己横断面的预设限速时返回 undefined。 */
function speedsOfRun(base: PlanBase, run: GroupRun, chains: readonly Chain[], cuts: readonly ({ k: number; s: number } | null)[][], flip: boolean): number[] | undefined {
  const speeds = run.members.map((m, i) => {
    const link = chains[i]!.links[cuts[i]![0] ? cuts[i]![0]!.k : 0]!.seg;
    return { own: link.speedLimitKmh ?? base.getCrossSection(link.crossSectionId)!.speedLimitKmh, preset: base.getCrossSection(m.crossSectionId)!.speedLimitKmh };
  });
  if (speeds.every((x) => x.own === x.preset)) return undefined;
  const list = speeds.map((x) => x.own);
  return flip ? list.reverse() : list;
}

// ---------- 修路时识别要合幅的组 ----------

/** 要合幅的组和范围（参考路链上的弧长）。 */
export interface CombineSpan {
  readonly run: GroupRun;
  readonly u0: number;
  readonly u1: number;
}

/**
 * 一条曲线（新路中线，半宽 halfWidth，高程 z(s)）与路链 ch 两侧 [left, right]（横向位置，向右为正）之间的路面带平面相交的范围，
 * 换成路链上的弧长区间，两侧各加上新路红线在路链方向上的投影长度（不加 COMBINE_REACH）。不相交时返回 null。
 */
function bandSpan(base: PlanBase, ch: Chain, left: number, right: number, curve: SampledCurve, halfWidth: number, z: (s: number) => number): { lo: number; hi: number } | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < curve.points.length; k++) {
    const q = curve.points[k]!;
    const pr = projectOnChain(ch, q);
    const lat = dot(sub(q, pr.point), rightNormal(pr.tangent));
    if (lat < left || lat > right) continue;
    const zr = chainAt(base, ch, Math.max(0, Math.min(ch.length, pr.u))).elevation;
    if (Math.abs(z(curve.stations[k]!) - zr) >= AT_GRADE_MAX_DZ) continue;
    const kk = Math.min(k, curve.points.length - 2);
    const tn = normalize(sub(curve.points[kk + 1]!, curve.points[kk]!));
    const ext = halfWidth / Math.max(Math.abs(cross(tn, pr.tangent)), MIN_SIN);
    lo = Math.min(lo, pr.u - ext);
    hi = Math.max(hi, pr.u + ext);
  }
  return lo > hi ? null : { lo, hi };
}

/**
 * 一条曲线（新路中线，半宽 halfWidth，高程 z(s)）与组 run 的路面带平面相交的范围，换成参考路链上的弧长区间，
 * 两侧各加上新路红线在组方向上的投影长度和 COMBINE_REACH。不相交时返回 null。
 */
export function spanAgainst(base: PlanBase, run: GroupRun, curve: SampledCurve, halfWidth: number, z: (s: number) => number): CombineSpan | null {
  const ch = chainOf(base, run.ref, false);
  const left = run.laterals[0]! - run.members[0]!.width / 2;
  const right = run.laterals[run.laterals.length - 1]! + run.members[run.members.length - 1]!.width / 2;
  const r = bandSpan(base, ch, left, right, curve, halfWidth, z);
  return r ? { run, u0: r.lo - COMBINE_REACH, u1: r.hi + COMBINE_REACH } : null;
}

/** 新路与路段 sid 的平交点（或新路端点吸附在 sid 上时的端点投影）；没有时返回 null。 */
function crossingWith(
  base: PlanBase,
  sid: SegmentId,
  curve: SampledCurve,
  z: (s: number) => number,
  ends: { readonly start: SegmentId | null; readonly end: SegmentId | null; readonly nodes: readonly NodeId[] },
): Vec2 | null {
  const seg = base.getSegment(sid)!;
  const ec = base.getCurve(sid)!;
  if (ends.start === sid || ends.end === sid) {
    return projectOnPolyline(ec.points, ec.stations, ends.start === sid ? curve.points[0]! : curve.points[curve.points.length - 1]!).point;
  }
  const touches = ends.nodes.includes(seg.start) || ends.nodes.includes(seg.end);
  const head = curve.points[0]!;
  const tail = curve.points[curve.points.length - 1]!;
  for (const x of polylineIntersections(curve.points, curve.stations, ec.points, ec.stations).crossings) {
    if (touches && Math.min(distance(x.point, head), distance(x.point, tail)) <= NODE_REUSE_DISTANCE) continue;
    if (Math.abs(z(x.sa) - segmentElevationAt(base, seg, x.sb, ec.length)) >= AT_GRADE_MAX_DZ) continue;
    return x.point;
  }
  return null;
}

/**
 * 修一条路之前的合幅：新路（曲线 curve、半宽 halfWidth、高程 z）平面穿过、或端点落在一组已有平行路上时，返回把这组路合幅的变更集；
 * 穿过已有的组合路段、离它端上的合幅点不到 COMBINE_REACH 时，返回把合幅点往外推（接长组合路段）的变更集。没有要做的返回 null。
 * 每次只处理一处，调用方在结果上再调用，直到没有。
 * ends 是新路两端吸附到的路段（端点落在组里的一条路上时也要合幅）和节点（接在节点上的路段在端点处与新路相接，不算穿过）。
 */
export function combineForRoad(
  base: PlanBase,
  curve: SampledCurve,
  halfWidth: number,
  z: (s: number) => number,
  ends: { readonly start: SegmentId | null; readonly end: SegmentId | null; readonly nodes: readonly NodeId[] },
  ignore: ReadonlySet<SegmentId>,
): CombineResult | null {
  const pad = 1;
  const box = { minX: curve.bounds.minX - pad, minY: curve.bounds.minY - pad, maxX: curve.bounds.maxX + pad, maxY: curve.bounds.maxY + pad };
  for (const sid of base.querySegments(box)) {
    if (ignore.has(sid)) continue;
    const seg = base.getSegment(sid)!;
    const combined = isCombinedSectionId(seg.crossSectionId);
    if (!combined && !canAutoCombine(base.getCrossSection(seg.crossSectionId)!)) continue;
    const at = crossingWith(base, sid, curve, z, ends);
    if (!at) continue;
    if (!combined) {
      const run = groupAt(base, sid, at, ignore);
      if (!run) continue;
      const span = spanAgainst(base, run, curve, halfWidth, z);
      if (span) return combineRun(base, run, span.u0, span.u1);
      continue;
    }
    // 穿过组合路段：两端的合幅点离新路不够远时，从合幅点那一侧的各幅上接长。范围在组合路段自己身上量：
    // 在各幅的路链上量，曲线组上弧长与组合路段的不同，刚放好的合幅点会被判为差一点、再推一次
    const ch = chainOf(base, sid, false);
    const half = totalWidth(base.getCrossSection(seg.crossSectionId)!) / 2;
    const r = bandSpan(base, ch, -half, half, curve, halfWidth, z);
    if (!r) continue;
    for (const nid of [seg.start, seg.end]) {
      if (dualSplitNode(base, nid)?.trunk !== sid) continue;
      const atStart = ch.nodes[0] === nid;
      if (!atStart && ch.nodes[ch.nodes.length - 1] !== nid) continue;
      const need = atStart ? COMBINE_REACH - r.lo : r.hi + COMBINE_REACH - ch.length;
      if (need <= PUSH_TOLERANCE) continue;
      const grown = growTrunk(base, sid, seg.start === nid ? 'end' : 'start', need, ignore);
      if (grown) return grown;
    }
  }
  return null;
}

// ---------- 拆回、缩短、加长 ----------

/** 合幅点上的一幅：路段、在组合路段坐标系里的横向位置、在这一幅上的端点位置。 */
export interface PartEnd {
  readonly seg: RoadSegment;
  readonly lateral: number;
  /** 这一幅接合幅点的一端。 */
  readonly end: 'start' | 'end';
  readonly point: Vec2;
  /** 离开合幅点方向的单位切向。 */
  readonly away: Vec2;
}

export function partEnds(view: NetworkView, node: NodeId, trunk: SegmentId): PartEnd[] | null {
  const s = dualSplitNode(view, node);
  if (!s || s.trunk !== trunk) return null;
  const k = view.getSegment(trunk)!;
  const kc = view.getCurve(trunk)!;
  const n = view.getNode(node)!;
  // 组合路段在这一端的切向（按组合路段方向）
  const T = bezierTangent(kc.bezier, k.start === node ? 0 : 1);
  const out: PartEnd[] = [];
  for (const sid of s.parts) {
    const seg = view.getSegment(sid)! as RoadSegment;
    const c = view.getCurve(sid)!;
    const end = seg.start === node ? 'start' : 'end';
    const point = end === 'start' ? c.bezier.p0 : c.bezier.p3;
    const tan = bezierTangent(c.bezier, end === 'start' ? 0 : 1);
    out.push({ seg, lateral: dot(sub(point, n.position), rightNormal(T)), end, point, away: end === 'start' ? tan : neg(tan) });
  }
  return out;
}

/**
 * 从组合路段 trunk 两端沿同一组合横断面的路段穿过路口往外找，第一个合幅点上的各幅（横向偏移按 trunk 方向）。
 * 两端都找不到时返回空数组。
 */
function nearestParts(view: NetworkView, trunk: SegmentId): { seg: RoadSegment; lateral: number }[] {
  const k = view.getSegment(trunk)!;
  for (const first of [k.start, k.end]) {
    let cur = k;
    let at = first;
    // 当前路段与 trunk 同向时为 1，反向时为 -1
    let sign = 1;
    const seen = new Set<SegmentId>([trunk]);
    for (;;) {
      const parts = partEnds(view, at, cur.id);
      if (parts) return parts.map((x) => ({ seg: x.seg, lateral: x.lateral * sign }));
      const nextId = view.getNode(at)!.segments.find((x) => !seen.has(x) && view.getSegment(x)!.crossSectionId === k.crossSectionId);
      if (nextId === undefined) break;
      seen.add(nextId);
      const next = view.getSegment(nextId)!;
      // 从 cur 的 at 端走到 next：at 是 cur 的起点时 cur 朝 at 反走，next 终点在 at 才与 cur 同向
      const curEntersAt = cur.end === at;
      const nextLeavesAt = next.start === at;
      if (curEntersAt !== nextLeavesAt) sign = -sign;
      cur = next as RoadSegment;
      at = next.start === at ? next.end : next.start;
    }
  }
  return [];
}

/** 拆回范围的一端：在组合路段中间放新的合幅点（keep），或是组合路段端上已有的合幅点（parts）、断头（dead）。 */
type RangeEnd =
  | { readonly kind: 'keep'; readonly s: number; readonly node: RoadNode; readonly tangent: Vec2 }
  | { readonly kind: 'parts'; readonly nid: NodeId; readonly parts: readonly PartEnd[] }
  | { readonly kind: 'dead'; readonly nid: NodeId; readonly tangent: Vec2 };

/**
 * 组合路段 trunk 上弧长 [s0, s1] 这一截拆回各条平行路。范围的一端在组合路段中间时，组合路段在那里切开、留下靠外的一截，
 * 切点是新的合幅点；一端在组合路段端上时，那一端必须是以它为主干的合幅点（各幅接上中间补的一截、合掉接缝）或断头。
 * 各条路中间补的一截按两端切向用三次曲线连接。范围的端点不合要求时返回 null。
 */
export function uncombineRange(base: PlanBase, trunk: SegmentId, s0: number, s1: number): Changeset | null {
  const k = base.getSegment(trunk)!;
  const kc = base.getCurve(trunk)!;
  const L = kc.length;
  const parsed = parseCombinedSectionId(k.crossSectionId)!;
  const offsets = partOffsets((id) => base.getCrossSection(id), parsed.parts, parsed.gaps);
  let nextNode = base.peekNextNodeId();
  let nextSeg = base.peekNextSegmentId();
  const at = (s: number) => {
    const t = tAtLength(kc.table, s);
    return { t, point: bezierPoint(kc.bezier, t), tangent: bezierTangent(kc.bezier, t) };
  };
  const ends: RangeEnd[] = [];
  for (const side of [0, 1] as const) {
    const s = side === 0 ? s0 : s1;
    const onEnd = side === 0 ? s <= 1e-6 : s >= L - 1e-6;
    if (!onEnd) {
      const p = at(s);
      ends.push({ kind: 'keep', s, node: { id: nextNode++, position: p.point, elevation: segmentElevationAt(base, k, s, L), segments: [] }, tangent: p.tangent });
      continue;
    }
    const nid = side === 0 ? k.start : k.end;
    if (base.getNode(nid)!.segments.length === 1) {
      ends.push({ kind: 'dead', nid, tangent: at(side === 0 ? 0 : L).tangent });
      continue;
    }
    const parts = partEnds(base, nid, trunk);
    if (!parts || parts.length !== offsets.length) return null;
    ends.push({ kind: 'parts', nid, parts });
  }
  const [e0, e1] = ends as [RangeEnd, RangeEnd];

  const addedNodes: RoadNode[] = ends.flatMap((e) => (e.kind === 'keep' ? [e.node] : []));
  const addedSegs: RoadSegment[] = [];
  const modifiedSegs: { before: RoadSegment; after: RoadSegment }[] = [];
  const removedNodes: RoadNode[] = ends.flatMap((e) => (e.kind === 'keep' ? [] : [cloneNode(base.getNode(e.nid)! as RoadNode)]));
  const seams: NodeId[] = [];
  const edits = new Map<NodeId, { before: RoadNode; after: RoadNode; renamed: Map<SegmentId, SegmentId> }>();

  // 组合路段留下的一截：换新 id，原端点上的路口设置改指它；切分记录让车辆留在这一截上
  const pieces: SegmentId[] = [];
  const cutAt: number[] = [];
  const temp = (): SegmentId => {
    const id = nextSeg++;
    pieces.push(id);
    return id;
  };
  let tempId: SegmentId | null = null;
  const keepPiece = (e: RangeEnd & { kind: 'keep' }, side: 0 | 1) => {
    const id = nextSeg++;
    const t = tAtLength(kc.table, e.s);
    const sb = side === 0 ? subBezier(kc.bezier, 0, t) : subBezier(kc.bezier, t, 1);
    const piece: RoadSegment = { ...cloneSegment(k as RoadSegment), id, c1: sb.p1, c2: sb.p2 };
    const far = side === 0 ? k.start : k.end;
    if (side === 0) {
      piece.end = e.node.id;
      delete piece.endApproach;
    } else {
      piece.start = e.node.id;
      delete piece.startApproach;
    }
    e.node.segments.push(id);
    addedSegs.push(piece);
    const before = cloneNode(base.getNode(far)! as RoadNode);
    const after = cloneNode(before);
    after.segments = after.segments.map((x) => (x === trunk ? id : x)).sort((a, b) => a - b);
    edits.set(far, { before, after, renamed: new Map([[trunk, id]]) });
    pieces.push(id);
    cutAt.push(e.s / L);
  };
  if (e0.kind === 'keep') keepPiece(e0, 0);
  if (e0.kind === 'keep' || e1.kind === 'keep') tempId = temp();
  if (e1.kind === 'keep') keepPiece(e1, 1);

  // 各条路中间的一截沿用同一条路在合幅点外那一段的属性（限速、限行等）
  const from = [e0, e1].find((e): e is RangeEnd & { kind: 'parts' } => e.kind === 'parts');
  const sources = from ? from.parts.map((x) => ({ seg: x.seg, lateral: x.lateral })) : nearestParts(base, trunk);
  const template = (i: number, id: SegmentId): RoadSegment => {
    const pe = sources.find((x) => Math.abs(x.lateral - offsets[i]!) < 0.5);
    const seg: RoadSegment = pe ? { ...cloneSegment(pe.seg), id } : { id, start: 0, end: 0, c1: { x: 0, y: 0 }, c2: { x: 0, y: 0 }, crossSectionId: parsed.parts[i]!.crossSectionId };
    for (const key of ['startShift', 'endShift', 'startApproach', 'endApproach', 'auxLanes'] as const) delete seg[key];
    // 组合路段上这一幅设过限速：中间这一截沿用它（等于预设的不存）
    const set = k.partSpeedsKmh || k.speedLimitKmh !== undefined ? partSpeedsOf(base, k)![i] : undefined;
    if (set !== undefined) {
      if (set === base.getCrossSection(parsed.parts[i]!.crossSectionId)!.speedLimitKmh) delete seg.speedLimitKmh;
      else seg.speedLimitKmh = set;
    }
    // 组合路段上设过限行、禁止变道：中间这一截按这一幅的取
    if (k.bannedVehicleTypes !== undefined || k.partBannedVehicleTypes) {
      const ban = partBansOf(k)![i]!;
      if (ban !== 0) seg.bannedVehicleTypes = ban;
      else delete seg.bannedVehicleTypes;
    }
    if (k.noLaneChange !== undefined || k.partNoLaneChange) {
      if (partNoLaneChangeOf(k)![i]) seg.noLaneChange = true;
      else delete seg.noLaneChange;
    }
    return seg;
  };
  for (let i = 0; i < offsets.length; i++) {
    const lat = offsets[i]!;
    const forward = !parsed.parts[i]!.reversed;
    // 这一幅在范围一端的节点、端点、组合路段方向的切向、端点偏移（按组合路段方向，keep 时才有）
    const endOf = (e: RangeEnd, side: 0 | 1): { node: RoadNode; point: Vec2; tangent: Vec2; shift?: number } | null => {
      if (e.kind === 'keep') return { node: e.node, point: add(e.node.position, scale(rightNormal(e.tangent), lat)), tangent: e.tangent, shift: lat };
      const n = base.getNode(e.nid)!;
      if (e.kind === 'dead') {
        const node: RoadNode = { id: nextNode++, position: add(n.position, scale(rightNormal(e.tangent), lat)), elevation: n.elevation, segments: [] };
        addedNodes.push(node);
        return { node, point: node.position, tangent: e.tangent };
      }
      const pe = e.parts.find((x) => Math.abs(x.lateral - lat) < 0.5);
      if (!pe) return null;
      const node: RoadNode = { id: nextNode++, position: pe.point, elevation: n.elevation, segments: [] };
      addedNodes.push(node);
      // 离开合幅点的方向在起点一端与组合路段方向相反
      const tangent = side === 0 ? neg(pe.away) : pe.away;
      const after = cloneSegment(pe.seg);
      if (pe.end === 'start') {
        after.start = node.id;
        delete after.startShift;
      } else {
        after.end = node.id;
        delete after.endShift;
      }
      modifiedSegs.push({ before: cloneSegment(pe.seg), after });
      node.segments.push(pe.seg.id);
      seams.push(node.id);
      return { node, point: pe.point, tangent };
    };
    const a = endOf(e0, 0);
    const b = endOf(e1, 1);
    if (!a || !b) return null;
    const bez = hermite(a.point, a.tangent, b.point, b.tangent);
    const mid = template(i, nextSeg++);
    // 中间一截按这一幅自己的行车方向：与组合路段相反时起终点对调，偏移取相反数
    const [s, e, c1, c2, own] = forward ? [a, b, bez.p1, bez.p2, 1] : [b, a, bez.p2, bez.p1, -1];
    mid.start = s.node.id;
    mid.end = e.node.id;
    mid.c1 = s.shift === undefined ? c1 : tangentControlPoint(s.node.position, scale(s.tangent, own), forward ? s.shift : oppositeShift(s.shift), distance(forward ? bez.p0 : bez.p3, c1), 'start');
    mid.c2 = e.shift === undefined ? c2 : tangentControlPoint(e.node.position, scale(e.tangent, own), forward ? e.shift : oppositeShift(e.shift), distance(forward ? bez.p3 : bez.p0, c2), 'end');
    if (s.shift !== undefined) mid.startShift = forward ? s.shift : oppositeShift(s.shift);
    if (e.shift !== undefined) mid.endShift = forward ? e.shift : oppositeShift(e.shift);
    addedSegs.push(mid);
    s.node.segments.push(mid.id);
    e.node.segments.push(mid.id);
  }
  for (const n of addedNodes) n.segments.sort((x, y) => x - y);
  const afterSeg = (id: SegmentId) => addedSegs.find((x) => x.id === id) ?? base.getSegment(id);
  const modifiedNodes = [...edits.values()].map((e) => {
    carryJunctionSettings(e.before, e.after, e.renamed, { base, after: afterSeg });
    return { before: e.before, after: e.after };
  });
  const cs: Changeset = {
    nodes: { added: addedNodes, removed: removedNodes, modified: modifiedNodes },
    segments: { added: addedSegs, removed: [cloneSegment(k as RoadSegment)], modified: modifiedSegs },
    ...(tempId !== null ? { splits: [{ whole: trunk, pieces, at: cutAt }], tempSegments: [tempId] } : {}),
  };
  if (!seams.length) return cs;
  const merge = mergeSeams(new OverlayView(base, cs), seams.sort((x, y) => x - y), extendBase(base, cs).peekNextSegmentId());
  return combineChangesets(cs, merge);
}

/**
 * 组合路段 trunk 两端都是只接这条组合路段和各幅的合幅点（或一端是组合路段的断头）时，拆回各条平行路：
 * 每条路补上中间一截，与两端的路在新的接缝上接上，能无损合成的合成一段。不能拆回时返回 null。
 */
export function splitBackRun(base: PlanBase, trunk: SegmentId): Changeset | null {
  const k = base.getSegment(trunk);
  if (!k || !isCombinedSectionId(k.crossSectionId)) return null;
  const kinds = [k.start, k.end].map((nid) => trunkEndKind(base, trunk, nid));
  if (!kinds.every((x) => x === 'fuse' || x === 'dead') || !kinds.includes('fuse')) return null;
  return uncombineRange(base, trunk, 0, base.getCurve(trunk)!.length);
}

/** 组合路段一端的节点：以它为主干的合幅点、断头、路口，或别的（不能接缝合并的接缝等）。 */
export function trunkEndKind(view: NetworkView, trunk: SegmentId, nid: NodeId): 'fuse' | 'dead' | 'junction' | 'other' {
  if (view.getNode(nid)!.segments.length === 1) return 'dead';
  if (dualSplitNode(view, nid)?.trunk === trunk) return 'fuse';
  return isIntersectionNode(view, nid) ? 'junction' : 'other';
}

/**
 * 组合路段 trunk 沿两端的路口一直走下去（路口另一侧同方向的组合路段算延续），能不能走到合幅点。
 * 走得到的是路口前后局部合幅的一段，拆路后要按路口缩短或拆回；走不到的（两头是断头或地图边）是平行开关修出的整条主辅路，不拆。
 */
function reachesFuse(view: NetworkView, trunk: SegmentId): boolean {
  const seen = new Set<SegmentId>([trunk]);
  const stack = [trunk];
  while (stack.length) {
    const sid = stack.pop()!;
    const seg = view.getSegment(sid)!;
    for (const nid of [seg.start, seg.end]) {
      const kind = trunkEndKind(view, sid, nid);
      if (kind === 'fuse') return true;
      if (kind !== 'junction') continue;
      const mine = outwardTangent(view, sid, nid);
      for (const other of view.getNode(nid)!.segments) {
        if (seen.has(other) || !isCombinedSectionId(view.getSegment(other)!.crossSectionId)) continue;
        if (dot(outwardTangent(view, other, nid), mine) > -PARALLEL_DOT) continue;
        seen.add(other);
        stack.push(other);
      }
    }
  }
  return false;
}

/** 路段在节点 nid 处离开节点的单位切向。 */
function outwardTangent(view: NetworkView, sid: SegmentId, nid: NodeId): Vec2 {
  const c = view.getCurve(sid)!.bezier;
  return view.getSegment(sid)!.start === nid ? bezierTangent(c, 0) : neg(bezierTangent(c, 1));
}

/** 合幅点离进口道展宽上游端（渐变段起点）的余量，与离对方红线时"进口道实线 + 10 m"的余量相同。 */
export const APPROACH_MARGIN = COMBINE_REACH - SOLID_APPROACH_LENGTH;
/** 组合路段比路口需要的长出这么多以上才缩短：合幅时合幅点为避开接缝可能往外挪过 CUT_SHIFT_MAX，不能把这一段缩回去。 */
const SHRINK_MIN = CUT_SHIFT_MAX + 2;

/**
 * 组合路段 trunk 在 end 一端的路口需要它有多长（从路口节点量起的弧长）：与合幅时相同，
 * 相交道路红线在组合路段方向上的投影加 COMBINE_REACH；这一端有进口道展宽时，还要放得下展宽段、渐变段加 APPROACH_MARGIN。
 */
export function junctionReach(view: NetworkView, trunk: SegmentId, end: SegmentEnd): number {
  const k = view.getSegment(trunk)!;
  const kc = view.getCurve(trunk)!;
  const nid = end === 'start' ? k.start : k.end;
  // 从路口指向组合路段内部的方向
  const inward = end === 'start' ? bezierTangent(kc.bezier, 0) : neg(bezierTangent(kc.bezier, 1));
  const half = totalWidth(view.getCrossSection(k.crossSectionId)!) / 2;
  let reach = 0;
  for (const sid of view.getNode(nid)!.segments) {
    if (sid === trunk) continue;
    const s = view.getSegment(sid)!;
    const c = view.getCurve(sid)!;
    const out = s.start === nid ? bezierTangent(c.bezier, 0) : neg(bezierTangent(c.bezier, 1));
    // 组合路段在路口另一侧的延续不算相交道路
    if (Math.abs(dot(out, inward)) >= PARALLEL_DOT) continue;
    const sin = Math.max(Math.abs(cross(out, inward)), MIN_SIN);
    // 相交道路中线斜着穿过组合路段的路面带，朝组合路段内部多走的一段，加上它的半宽在组合路段方向上的投影
    reach = Math.max(reach, (Math.max(0, dot(out, inward)) * half + totalWidth(view.getCrossSection(s.crossSectionId)!) / 2) / sin);
  }
  const need = reach + COMBINE_REACH;
  const w = approachOf(k, end);
  return w ? Math.max(need, endUsed(view, k, end) + w.length + w.taper + APPROACH_MARGIN) : need;
}

/**
 * 组合路段 trunk 按两端的路口重新定长度（拆路、改进口道展宽之后调用）：
 * - 两端都不是路口（合幅点或断头，至少一端是合幅点）：整段拆回；
 * - 一端路口、一端合幅点：比路口需要的长出 SHRINK_MIN 以上时，合幅点缩回到需要的位置；
 * - 两端都是路口：沿路口走得到合幅点（局部合幅的一段）、中间多出的部分不短于 COMBINE_MIN_RUN 时拆回，两侧各留一个新合幅点；走不到的（整条主辅路）不拆。
 * 没有要改的返回 null。
 */
export function fitTrunk(base: PlanBase, trunk: SegmentId): Changeset | null {
  const k = base.getSegment(trunk);
  if (!k || !isCombinedSectionId(k.crossSectionId)) return null;
  const L = base.getCurve(trunk)!.length;
  const a = trunkEndKind(base, trunk, k.start);
  const b = trunkEndKind(base, trunk, k.end);
  if (a !== 'junction' && b !== 'junction') return splitBackRun(base, trunk);
  if (a === 'junction' && b === 'junction') {
    if (!reachesFuse(base, trunk)) return null;
    const ra = junctionReach(base, trunk, 'start');
    const rb = junctionReach(base, trunk, 'end');
    return L - ra - rb >= COMBINE_MIN_RUN ? uncombineRange(base, trunk, ra, L - rb) : null;
  }
  if ((a === 'junction' ? b : a) !== 'fuse') return null;
  const r = junctionReach(base, trunk, a === 'junction' ? 'start' : 'end');
  if (L - r < SHRINK_MIN) return null;
  return a === 'junction' ? uncombineRange(base, trunk, r, L) : uncombineRange(base, trunk, 0, L - r);
}

/** 组合路段 trunk 在 end 一端对面的合幅点上各幅路链的最短长度；对面不是以它为主干的合幅点时 null。 */
function farPartsRoom(view: NetworkView, trunk: SegmentId, end: SegmentEnd): { far: NodeId; length: number } | null {
  const k = view.getSegment(trunk)!;
  const far = end === 'start' ? k.end : k.start;
  const split = dualSplitNode(view, far);
  if (!split || split.trunk !== trunk) return null;
  return { far, length: Math.min(...split.parts.map((sid) => chainOf(view, sid, false).length)) };
}

/**
 * 把合幅点往外推、组合路段加长，大约还能加长多少（米）：对面合幅点上各幅的路链至少留 COMBINE_MIN_RUN，并扣掉展宽时多推的 APPROACH_MARGIN。
 * 只是给界面的可调上限，实际推不推得开由 growTrunk 判断。
 */
export function trunkGrowRoom(view: NetworkView, trunk: SegmentId, end: SegmentEnd): number {
  const seg = view.getSegment(trunk)!;
  if (!isCombinedSectionId(seg.crossSectionId)) return 0;
  const r = farPartsRoom(view, trunk, end);
  return r ? Math.max(0, r.length - COMBINE_MIN_RUN - APPROACH_MARGIN) : 0;
}

/** 把组合路段 trunk 在 end 一端对面的合幅点往外推 by 米（接长组合路段）；对面不是合幅点时 null。 */
export function growTrunk(base: PlanBase, trunk: SegmentId, end: SegmentEnd, by: number, ignore: ReadonlySet<SegmentId> = new Set()): CombineResult | null {
  const r = farPartsRoom(base, trunk, end);
  if (!r) return null;
  const p = base.getSegment(dualSplitNode(base, r.far)!.parts[0]!)!;
  const pc = base.getCurve(p.id)!;
  const s = p.start === r.far ? Math.min(1, pc.length / 2) : Math.max(pc.length - 1, pc.length / 2);
  const run = groupAt(base, p.id, bezierPoint(pc.bezier, tAtLength(pc.table, s)), ignore);
  if (!run) return null;
  const ch = chainOf(base, run.ref, false);
  // 切点要离合幅点不少于最短路段长
  const d = Math.max(by, MIN_SEGMENT_LENGTH);
  if (ch.nodes[0] === r.far) return combineRun(base, run, -1, d);
  if (ch.nodes[ch.nodes.length - 1] === r.far) return combineRun(base, run, ch.length - d, ch.length + 1);
  return null;
}

/** 变更集里臂变少的节点上的组合路段按路口重新定长度：没有路口的拆回，路口少了的缩短（拆路、拆路后合接缝之后调用）。 */
export function splitBackAfter(base: PlanBase, cs: Changeset): Changeset {
  let out = cs;
  const tried = new Set<SegmentId>();
  for (;;) {
    const view = extendBase(base, out);
    const nodes = new Set<NodeId>();
    for (const m of out.nodes.modified) nodes.add(m.after.id);
    for (const s of out.segments.added) {
      nodes.add(s.start);
      nodes.add(s.end);
    }
    let done = false;
    for (const nid of [...nodes].sort((x, y) => x - y)) {
      const node = view.getNode(nid);
      if (!node) continue;
      for (const sid of node.segments) {
        if (tried.has(sid)) continue;
        tried.add(sid);
        const back = fitTrunk(view, sid);
        if (!back) continue;
        out = combineChangesets(out, back);
        done = true;
        break;
      }
      if (done) break;
    }
    if (!done) return out;
  }
}
