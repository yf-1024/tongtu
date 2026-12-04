import { type Changeset, cloneNode, cloneSegment, combineChangesets } from '../commands/Changeset';
import { bezierPoint, bezierTangent, subBezier, tAtLength } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { add, distance, rightNormal, scale } from '../math/vec';
import { COVER_MIN_DEPTH, TUNNEL_WALL_THICKNESS } from '../geometry/tunnel';
import { hermite } from './autoCombine';
import { type CombinedPart, combinedSectionId, isCombinedSectionId, oppositeShift, parseCombinedSectionId, partOffsets } from './combinedSection';
import { carryJunctionSettings } from './controlLinkage';
import { CROSSING_CLEARANCE, type CrossingKind, crossingProfile } from './crossingProfile';
import { crossingDesign } from './crossingRoad';
import { totalWidth } from './crossSections';
import { mainParts } from './mainSideRange';
import { type PlanBase, checkPlannedChange, extendBase, toPlanBase } from './planBase';
import { dualSplitNode, rampProblems } from './rampRules';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_SEGMENT_LENGTH } from './rules';
import { mergeSeams } from './seamCleanup';
import { partBansOf, partNoLaneChangeOf, partSpeedsOf, storePartBans, storePartNoLaneChange } from './segmentSpeed';
import type { NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { type NetworkView, OverlayView, segmentElevationAt, tangentControlPoint } from './view';

// 主路单独下穿、上跨（docs/modules/main-cross.md）：主辅路与横路平交的路口，主幅在路口前后单独拆出一段下穿或上跨，
// 两侧辅路合成一条组合路段（中间分隔带含主路）与横路成一个普通路口。两端是合幅点，件是主幅和两侧辅路合成的组合路段。

/** 主路下穿、上跨能做的路口：一条组合路段穿过路口（驶入、驶出各一段，横断面相同），主幅两侧都有辅路。 */
export interface MainCrossSite {
  readonly node: NodeId;
  /** 终点、起点在路口上的两段组合路段。 */
  readonly inSeg: SegmentId;
  readonly outSeg: SegmentId;
  /** 主幅（相邻的一幅或几幅）在组合横断面里的幅序范围。 */
  readonly first: number;
  readonly last: number;
}

/** 已经分开的路口：两侧辅路合成的组合路段穿过路口，两端合幅点上另一件（主幅）从路口下面或上面过去。 */
export interface MainSplitSite {
  readonly node: NodeId;
  /** 终点、起点在路口上的两段辅路组合路段。 */
  readonly inSeg: SegmentId;
  readonly outSeg: SegmentId;
  /** 两端合幅点：inSeg 的起点、outSeg 的终点。 */
  readonly a: NodeId;
  readonly b: NodeId;
  /** 两端合幅点上的组合路段（终点在 a、起点在 b）。 */
  readonly trunkIn: SegmentId;
  readonly trunkOut: SegmentId;
  /** 主幅从 a 到 b 的各段，按 a → b 的顺序。 */
  readonly mainChain: readonly SegmentId[];
  /** 主幅从 a 到 b 的中间节点。 */
  readonly mainNodes: readonly NodeId[];
}

export type MainCrossResult =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[] }
  | { readonly ok: false; readonly error: string };

const fail = (error: string): MainCrossResult => ({ ok: false, error });
const fmt = (x: number) => x.toFixed(0);

/** 节点上一条组合路段驶入、一条同横断面的驶出（主辅路穿过这个点）。 */
function throughPair(view: NetworkView, nid: NodeId): { inSeg: SegmentId; outSeg: SegmentId } | null {
  const node = view.getNode(nid);
  if (!node) return null;
  for (const a of node.segments) {
    const sa = view.getSegment(a)!;
    if (sa.end !== nid || sa.start === nid || !isCombinedSectionId(sa.crossSectionId)) continue;
    const b = node.segments.find((x) => x !== a && view.getSegment(x)!.start === nid && view.getSegment(x)!.end !== nid && view.getSegment(x)!.crossSectionId === sa.crossSectionId);
    if (b !== undefined) return { inSeg: a, outSeg: b };
  }
  return null;
}

/** 路口 nid 能做主路下穿、上跨时返回它；不是路口、没有穿过的主辅路、主幅在最外侧时返回 null。 */
export function mainCrossSite(view: NetworkView, nid: NodeId): MainCrossSite | null {
  if ((view.getNode(nid)?.segments.length ?? 0) < 3) return null;
  const pair = throughPair(view, nid);
  if (!pair) return null;
  const main = mainParts(view, view.getSegment(pair.inSeg)!.crossSectionId);
  const first = main.indexOf(true);
  const last = main.lastIndexOf(true);
  if (first <= 0 || last >= main.length - 1 || main.slice(first, last + 1).some((m) => !m)) return null;
  return { node: nid, ...pair, first, last };
}

/** 合幅点 nid 上落在组合路段 pair 中间分隔带里的那一件（以 trunk 为主干）；没有时返回 null。 */
function innerPart(view: NetworkView, nid: NodeId, pair: SegmentId): { trunk: SegmentId; part: SegmentId } | null {
  const split = dualSplitNode(view, nid);
  if (!split || !split.parts.includes(pair) || !isCombinedSectionId(view.getSegment(split.trunk)!.crossSectionId)) return null;
  const inner = split.parts.filter((p) => p !== pair && gapContains(view, nid, split.trunk, pair, p));
  return inner.length === 1 ? { trunk: split.trunk, part: inner[0]! } : null;
}

/** 合幅点 nid 上，件 part 的路面是否整个落在件 pair 的一条分隔带里（主干 trunk 坐标系里比较）。 */
export function gapContains(view: NetworkView, nid: NodeId, trunk: SegmentId, pair: SegmentId, part: SegmentId): boolean {
  const k = view.getSegment(trunk)!;
  const trunkEnd = k.end === nid ? 'end' : 'start';
  const range = (sid: SegmentId): { lo: number; hi: number; seg: ReturnType<NetworkView['getSegment']> & object } => {
    const seg = view.getSegment(sid)!;
    const end = seg.start === nid ? 'start' : 'end';
    const shift = (end === 'start' ? seg.startShift : seg.endShift) ?? 0;
    const sign = (trunkEnd === 'end') === (end === 'start') ? 1 : -1;
    const w = totalWidth(view.getCrossSection(seg.crossSectionId)!);
    const a = sign * (shift - w / 2);
    const b = sign * (shift + w / 2);
    return { lo: Math.min(a, b), hi: Math.max(a, b), seg };
  };
  const p = range(part);
  const q = view.getSegment(pair)!;
  const parsed = parseCombinedSectionId(q.crossSectionId);
  if (!parsed) return false;
  const qEnd = q.start === nid ? 'start' : 'end';
  const qShift = (qEnd === 'start' ? q.startShift : q.endShift) ?? 0;
  const qSign = (trunkEnd === 'end') === (qEnd === 'start') ? 1 : -1;
  const offsets = partOffsets((id) => view.getCrossSection(id), parsed.parts, parsed.gaps);
  const widths = parsed.parts.map((x) => totalWidth(view.getCrossSection(x.crossSectionId)!));
  for (let i = 0; i + 1 < offsets.length; i++) {
    // 第 i、i+1 两幅之间的间距（本路段坐标）
    const x0 = qSign * (qShift + offsets[i]! + widths[i]! / 2);
    const x1 = qSign * (qShift + offsets[i + 1]! - widths[i + 1]! / 2);
    if (Math.min(x0, x1) <= p.lo + 1e-6 && Math.max(x0, x1) >= p.hi - 1e-6) return true;
  }
  return false;
}

/** 从合幅点 a 沿件 first 经过 2 条臂的节点走到另一个合幅点，返回经过的路段、中间节点和终点。 */
function walkPart(view: NetworkView, a: NodeId, first: SegmentId): { segs: SegmentId[]; nodes: NodeId[]; far: NodeId } {
  const segs = [first];
  const nodes: NodeId[] = [];
  let cur = view.getSegment(first)!;
  let at = cur.start === a ? cur.end : cur.start;
  for (;;) {
    const node = view.getNode(at)!;
    if (node.segments.length !== 2) return { segs, nodes, far: at };
    const next = node.segments.find((x) => x !== cur.id);
    if (next === undefined || segs.includes(next)) return { segs, nodes, far: at };
    nodes.push(at);
    segs.push(next);
    cur = view.getSegment(next)!;
    at = cur.start === at ? cur.end : cur.start;
  }
}

/** 路口 nid 已经是主路单独下穿或上跨（两侧辅路合成的组合路段穿过路口，两端合幅点上主幅连成一条）时返回它。 */
export function mainSplitSite(view: NetworkView, nid: NodeId): MainSplitSite | null {
  if ((view.getNode(nid)?.segments.length ?? 0) < 3) return null;
  const pair = throughPair(view, nid);
  if (!pair) return null;
  const sIn = view.getSegment(pair.inSeg)!;
  const sOut = view.getSegment(pair.outSeg)!;
  const ia = innerPart(view, sIn.start, pair.inSeg);
  const ib = innerPart(view, sOut.end, pair.outSeg);
  if (!ia || !ib) return null;
  const tIn = view.getSegment(ia.trunk)!;
  const tOut = view.getSegment(ib.trunk)!;
  if (tIn.end !== sIn.start || tOut.start !== sOut.end || tIn.crossSectionId !== tOut.crossSectionId) return null;
  const walk = walkPart(view, sIn.start, ia.part);
  if (walk.far !== sOut.end || walk.segs[walk.segs.length - 1] !== ib.part) return null;
  return { node: nid, inSeg: pair.inSeg, outSeg: pair.outSeg, a: sIn.start, b: sOut.end, trunkIn: ia.trunk, trunkOut: ib.trunk, mainChain: walk.segs, mainNodes: walk.nodes };
}

/** 主幅和两侧辅路两件的横断面、横向位置（按组合路段方向）和幅序。 */
interface Pieces {
  readonly main: { readonly id: string; readonly reversed: boolean; readonly offset: number; readonly parts: number[] };
  readonly side: { readonly id: string; readonly parts: number[] };
}

function piecesOf(view: NetworkView, comboId: string, first: number, last: number): Pieces {
  const parsed = parseCombinedSectionId(comboId)!;
  const lookup = (id: string) => view.getCrossSection(id);
  const offsets = partOffsets(lookup, parsed.parts, parsed.gaps);
  const widths = parsed.parts.map((p) => totalWidth(lookup(p.crossSectionId)!));
  const mainIdx = parsed.parts.map((_, i) => i).filter((i) => i >= first && i <= last);
  const sideIdx = parsed.parts.map((_, i) => i).filter((i) => i < first || i > last);
  const left = offsets[first]! - widths[first]! / 2;
  const right = offsets[last]! + widths[last]! / 2;
  const main =
    first === last
      ? { id: parsed.parts[first]!.crossSectionId, reversed: parsed.parts[first]!.reversed }
      : { id: combinedSectionId(parsed.parts.slice(first, last + 1), parsed.gaps.slice(first, last)), reversed: false };
  // 两侧辅路合成：跨过主幅的间距 = 主幅左侧间距 + 主幅宽 + 右侧间距
  const sideParts: CombinedPart[] = sideIdx.map((i) => parsed.parts[i]!);
  const sideGaps: number[] = [];
  for (let k = 0; k + 1 < sideIdx.length; k++) {
    const i = sideIdx[k]!;
    const j = sideIdx[k + 1]!;
    sideGaps.push(j === i + 1 ? parsed.gaps[i]! : parsed.gaps[i]! + (right - left) + parsed.gaps[j - 1]!);
  }
  return {
    main: { ...main, offset: (left + right) / 2, parts: mainIdx },
    side: { id: combinedSectionId(sideParts, sideGaps), parts: sideIdx },
  };
}

/** 从组合路段 k 取出幅序 idx 这几幅的限速、限行、禁止变道，写进新路段 seg（seg 是一幅或这几幅合成的组合路段）。 */
function carryPartFields(view: NetworkView, k: RoadSegment, idx: readonly number[], seg: RoadSegment): void {
  const parsed = parseCombinedSectionId(k.crossSectionId)!;
  const speeds = partSpeedsOf(view, k)!;
  const bans = partBansOf(k)!;
  const noChange = partNoLaneChangeOf(k)!;
  for (const key of ['speedLimitKmh', 'partSpeedsKmh', 'bannedVehicleTypes', 'partBannedVehicleTypes', 'noLaneChange', 'partNoLaneChange', 'auxLanes', 'startShift', 'endShift', 'startApproach', 'endApproach', 'profile'] as const) {
    delete seg[key];
  }
  const preset = idx.map((i) => view.getCrossSection(parsed.parts[i]!.crossSectionId)!.speedLimitKmh);
  const mine = idx.map((i) => speeds[i]!);
  if (idx.length === 1) {
    if (mine[0] !== preset[0]) seg.speedLimitKmh = mine[0]!;
    if (bans[idx[0]!] !== 0) seg.bannedVehicleTypes = bans[idx[0]!]!;
    if (noChange[idx[0]!]) seg.noLaneChange = true;
    return;
  }
  if (mine.some((v, i) => v !== preset[i])) seg.partSpeedsKmh = mine;
  storePartBans(seg, idx.map((i) => bans[i]!));
  storePartNoLaneChange(seg, idx.map((i) => noChange[i]!));
}

/** 节点 nid 上路段 sid 那一臂的退让（路口布置里的 cutback）；节点没有布置时为 0。 */
function cutAt(base: PlanBase, nid: NodeId, sid: SegmentId, end: 'start' | 'end'): number {
  const l = base.layout(nid);
  if (!l) return 0;
  const i = l.arms.findIndex((a) => a.segmentId === sid && a.end === end);
  return i < 0 ? 0 : l.cuts[i]!.cutback;
}

/**
 * 主路下穿或上跨路口 nid（路口圆盘"主路下穿""主路上跨"）：主幅在路口前后单独成路段，按交叉方式的默认坡度和净空
 * （crossingDesign，与修路的下穿、上跨相同）下穿或上跨路口，两端合幅点放在主幅离开地面处（第一个变坡点再往外一个竖曲线切线长）；
 * 两侧辅路合成一条组合路段，与横路仍是这个路口。结果是普通节点和路段。路口两侧的组合路段放不下时报错，写明差多少；
 * 中间有进出口时报错，说明是哪个节点。
 */
export function planMainCross(network: RoadNetwork | PlanBase, nid: NodeId, kind: CrossingKind): MainCrossResult {
  const base = toPlanBase(network);
  const site = mainCrossSite(base, nid);
  if (!site) return fail('这个路口没有穿过的主辅路，或主路在最外侧（两侧都要有辅路）');
  const s1 = base.getSegment(site.inSeg)! as RoadSegment;
  const s2 = base.getSegment(site.outSeg)! as RoadSegment;
  const c1 = base.getCurve(site.inSeg)!;
  const c2 = base.getCurve(site.outSeg)!;
  const L1 = c1.length;
  const L2 = c2.length;
  const J = base.getNode(nid)!;
  const pieces = piecesOf(base, s1.crossSectionId, site.first, site.last);
  const speed = Math.min(...pieces.main.parts.map((i) => partSpeedsOf(base, s1)![i]!));
  const design = crossingDesign(kind, false, speed, undefined);
  const way = kind === 'under' ? '下穿' : '上跨';

  // 沿主辅路的弧长 u：从 s1 起点量起，路口在 L1，s2 终点在 L1 + L2
  const at = (u: number): { point: Vec2; tangent: Vec2; elevation: number } => {
    const [seg, c, s] = u <= L1 ? [s1, c1, u] : [s2, c2, u - L1];
    const t = tAtLength(c.table, Math.max(0, Math.min(c.length, s)));
    return { point: bezierPoint(c.bezier, t), tangent: bezierTangent(c.bezier, t), elevation: segmentElevationAt(base, seg, s, c.length) };
  };
  // 两端留给远端节点退让和最短路段
  const u0 = cutAt(base, s1.start, s1.id, 'start') + MIN_SEGMENT_LENGTH + 0.5;
  const u1 = L1 + L2 - cutAt(base, s2.end, s2.id, 'end') - MIN_SEGMENT_LENGTH - 0.5;
  const cut = Math.max(cutAt(base, nid, s1.id, 'end'), cutAt(base, nid, s2.id, 'start'));
  const half = cut + (kind === 'under' ? TUNNEL_WALL_THICKNESS + 0.5 : 0) + 1;
  const solve = (clearance: number) =>
    crossingProfile({
      kind,
      length: u1 - u0,
      startElevation: at(u0).elevation,
      endElevation: at(u1).elevation,
      grade: design.grade,
      tangent: design.tangent,
      clearance,
      constraints: [{ s: L1 - u0, half, elevation: J.elevation }],
    });
  const deep = u1 > u0 ? solve(design.clearance) : null;
  const profile = deep && (deep.ok || design.clearance === CROSSING_CLEARANCE) ? deep : u1 > u0 ? solve(CROSSING_CLEARANCE) : null;
  const sideName = (end: 'start' | 'end') => (end === 'start' ? `驶入一侧（到节点 ${s1.start}）` : `驶出一侧（到节点 ${s2.end}）`);
  if (!profile || !profile.ok) {
    const end = profile && !profile.ok ? profile.end : 'start';
    const extra = profile && !profile.ok ? Math.ceil(profile.extraLength) : 0;
    const far = base.getNode(end === 'start' ? s1.start : s2.end)!;
    const opening = far.sideOpening ? `，那里是进出口（节点 ${far.id}），分开段里不能有进出口` : '';
    return fail(`主路${way}放不下：${sideName(end)}的主辅路至少还要长 ${extra} m${opening}`);
  }
  const pts = profile.points;
  const reach = Math.max(design.tangent, MIN_SEGMENT_LENGTH + 0.5);
  const firstBreak = u0 + pts[1]!.s;
  const lastBreak = u0 + pts[pts.length - 2]!.s;
  const ua = Math.max(u0, firstBreak - reach);
  const ub = Math.min(u1, lastBreak + reach);
  for (const [end, gap] of [['start', firstBreak - ua], ['end', ub - lastBreak]] as const) {
    if (gap < MIN_SEGMENT_LENGTH) {
      const far = base.getNode(end === 'start' ? s1.start : s2.end)!;
      const opening = far.sideOpening ? `，那里是进出口（节点 ${far.id}），分开段里不能有进出口` : '';
      return fail(`主路${way}放不下：${sideName(end)}的主辅路至少还要长 ${fmt(Math.ceil(MIN_SEGMENT_LENGTH - gap))} m${opening}`);
    }
  }
  const zAt = (u: number) => (u <= u0 ? at(u0).elevation : profile.at(u - u0));

  let nextNode = base.peekNextNodeId();
  let nextSeg = base.peekNextSegmentId();
  const addedNodes: RoadNode[] = [];
  const addedSegs: RoadSegment[] = [];
  const modifiedNodes: { before: RoadNode; after: RoadNode }[] = [];

  // 两端合幅点
  const nodeAt = (u: number, lateral: number, elevation: number): RoadNode => {
    const p = at(u);
    const node: RoadNode = { id: nextNode++, position: add(p.point, scale(rightNormal(p.tangent), lateral)), elevation, segments: [] };
    addedNodes.push(node);
    return node;
  };
  const A = nodeAt(ua, 0, at(ua).elevation);
  const B = nodeAt(ub, 0, at(ub).elevation);
  // 路口两侧的组合路段各切成两截：远端一截仍是三幅（换新 id），靠路口一截换成两侧辅路的组合路段
  const ta = tAtLength(c1.table, ua);
  const tb = tAtLength(c2.table, ub - L1);
  const far1: RoadSegment = { ...cloneSegment(s1), id: nextSeg++, end: A.id };
  const sb1 = subBezier(c1.bezier, 0, ta);
  far1.c1 = sb1.p1;
  far1.c2 = sb1.p2;
  delete far1.endApproach;
  const near1: RoadSegment = { ...cloneSegment(s1), id: nextSeg++, start: A.id, crossSectionId: pieces.side.id, startShift: 0 };
  const sn1 = subBezier(c1.bezier, ta, 1);
  near1.c1 = sn1.p1;
  near1.c2 = sn1.p2;
  carryPartFields(base, s1, pieces.side.parts, near1);
  near1.startShift = 0;
  const near2: RoadSegment = { ...cloneSegment(s2), id: nextSeg++, end: B.id, crossSectionId: pieces.side.id, endShift: 0 };
  const sn2 = subBezier(c2.bezier, 0, tb);
  near2.c1 = sn2.p1;
  near2.c2 = sn2.p2;
  carryPartFields(base, s2, pieces.side.parts, near2);
  near2.endShift = 0;
  const far2: RoadSegment = { ...cloneSegment(s2), id: nextSeg++, start: B.id };
  const sb2 = subBezier(c2.bezier, tb, 1);
  far2.c1 = sb2.p1;
  far2.c2 = sb2.p2;
  delete far2.startApproach;
  addedSegs.push(far1, near1, near2, far2);
  A.segments.push(far1.id, near1.id);
  B.segments.push(near2.id, far2.id);

  // 主幅：合幅点、各变坡点之间一段，平面按组合路段的切向用三次曲线连接
  const us = [ua, ...pts.slice(1, -1).map((p) => u0 + p.s), ub];
  const off = pieces.main.offset;
  const mainNodes: RoadNode[] = [A, ...us.slice(1, -1).map((u) => nodeAt(u, off, zAt(u))), B];
  const forward = !pieces.main.reversed;
  const mainIds: SegmentId[] = [];
  for (let i = 0; i + 1 < us.length; i++) {
    const na = mainNodes[i]!;
    const nb = mainNodes[i + 1]!;
    const pa = at(us[i]!);
    const pb = at(us[i + 1]!);
    const ea = add(pa.point, scale(rightNormal(pa.tangent), off));
    const eb = add(pb.point, scale(rightNormal(pb.tangent), off));
    const bez = hermite(ea, pa.tangent, eb, pb.tangent);
    const seg: RoadSegment = { ...cloneSegment(s1), id: nextSeg++, crossSectionId: pieces.main.id, start: 0, end: 0, c1: bez.p1, c2: bez.p2 };
    carryPartFields(base, s1, pieces.main.parts, seg);
    if (forward) {
      seg.start = na.id;
      seg.end = nb.id;
    } else {
      seg.start = nb.id;
      seg.end = na.id;
      seg.c1 = bez.p2;
      seg.c2 = bez.p1;
    }
    // 接合幅点的一端带偏移，控制点按偏移后的端点取
    const shiftEnd = (node: RoadNode, tangent: Vec2, which: 'start' | 'end', handleFrom: Vec2, handleTo: Vec2) => {
      const shift = forward ? off : oppositeShift(off);
      const dir = forward ? tangent : scale(tangent, -1);
      const cp = tangentControlPoint(node.position, dir, shift, distance(handleFrom, handleTo), which);
      if (which === 'start') {
        seg.startShift = shift;
        seg.c1 = cp;
      } else {
        seg.endShift = shift;
        seg.c2 = cp;
      }
    };
    if (i === 0) {
      if (forward) shiftEnd(A, pa.tangent, 'start', bez.p0, bez.p1);
      else shiftEnd(A, pa.tangent, 'end', bez.p0, bez.p1);
    }
    if (i + 1 === us.length - 1) {
      if (forward) shiftEnd(B, pb.tangent, 'end', bez.p3, bez.p2);
      else shiftEnd(B, pb.tangent, 'start', bez.p3, bez.p2);
    }
    addedSegs.push(seg);
    mainIds.push(seg.id);
    na.segments.push(seg.id);
    nb.segments.push(seg.id);
  }
  for (const n of addedNodes) n.segments.sort((x, y) => x - y);

  // 远端节点改指新的远端一截；路口的两条臂换成辅路组合路段，车道变了，车道连接和信号恢复默认
  const afterSeg = (id: SegmentId) => addedSegs.find((x) => x.id === id) ?? base.getSegment(id);
  const rename = (node: NodeId, map: Map<SegmentId, SegmentId>, keep: boolean) => {
    const before = cloneNode(base.getNode(node)! as RoadNode);
    const after = cloneNode(before);
    after.segments = after.segments.map((x) => map.get(x) ?? x).sort((a, b) => a - b);
    carryJunctionSettings(before, after, keep ? map : new Map(), { base, after: afterSeg });
    modifiedNodes.push({ before, after });
  };
  rename(s1.start, new Map([[s1.id, far1.id]]), true);
  if (s2.end !== s1.start) rename(s2.end, new Map([[s2.id, far2.id]]), true);
  rename(nid, new Map([[s1.id, near1.id], [s2.id, near2.id]]), false);

  const cs: Changeset = {
    nodes: { added: addedNodes, removed: [], modified: modifiedNodes },
    segments: { added: addedSegs, removed: [cloneSegment(s1), cloneSegment(s2)], modified: [] },
    splits: [
      { whole: s1.id, pieces: [far1.id, near1.id], at: [ua / L1] },
      { whole: s2.id, pieces: [near2.id, far2.id], at: [(ub - L1) / L2] },
    ],
  };
  return finish(base, cs, [...mainIds, near1.id, near2.id, far1.id, far2.id], [A.id, B.id], s1.endApproach || s2.startApproach ? ['路口这两条臂的进口道展宽取消了（车道变了）'] : []);
}

/** 校验变更集：修路的检查（隧道、坡度、重叠、净空、路口形状）加合幅点的规则。 */
function finish(base: PlanBase, cs: Changeset, segIds: readonly SegmentId[], nodeIds: readonly NodeId[], extra: string[]): MainCrossResult {
  const errors: string[] = [];
  const warnings: string[] = [...extra];
  checkPlannedChange(base, cs, segIds, errors, warnings);
  if (errors.length === 0) errors.push(...rampProblems(new OverlayView(base, cs), segIds, nodeIds));
  if (errors.length) return fail(errors[0]!);
  return { ok: true, changeset: cs, warnings };
}

/**
 * 主路回到地面（路口圆盘"主路回到地面"）：去掉主幅单独的一段和两端合幅点，路口两侧接回组合路段穿过路口。
 * 两侧辅路组合路段上的限速、限行按幅带回；主幅取单独一段里第一段的设定。
 */
export function planMainAtGrade(network: RoadNetwork | PlanBase, nid: NodeId): MainCrossResult {
  const base = toPlanBase(network);
  const site = mainSplitSite(base, nid);
  if (!site) return fail('这个路口的主路没有单独下穿或上跨');
  const tIn = base.getSegment(site.trunkIn)! as RoadSegment;
  const pIn = base.getSegment(site.inSeg)! as RoadSegment;
  const pOut = base.getSegment(site.outSeg)! as RoadSegment;
  let nextSeg = base.peekNextSegmentId();
  // 靠路口的两截换回整组的组合路段，属性取外侧那一截，主幅、辅路的限速按幅拼回
  const parsed = parseCombinedSectionId(tIn.crossSectionId)!;
  const main = mainParts(base, tIn.crossSectionId);
  const first = main.indexOf(true);
  const last = main.lastIndexOf(true);
  const pieces = piecesOf(base, tIn.crossSectionId, first, last);
  const m0 = base.getSegment(site.mainChain[0]!)! as RoadSegment;
  const rebuild = (p: RoadSegment, outer: RoadSegment): RoadSegment => {
    const seg: RoadSegment = { ...cloneSegment(outer), id: nextSeg++, start: p.start, end: p.end, c1: p.c1, c2: p.c2 };
    delete seg.startShift;
    delete seg.endShift;
    if (p.end === nid) delete seg.startApproach;
    else delete seg.endApproach;
    const n = parsed.parts.length;
    const speeds = new Array<number>(n);
    const bans = new Array<number>(n);
    const noChange = new Array<boolean>(n);
    const sideSpeeds = partSpeedsOf(base, p)!;
    const sideBans = partBansOf(p)!;
    const sideNo = partNoLaneChangeOf(p)!;
    pieces.side.parts.forEach((i, k) => {
      speeds[i] = sideSpeeds[k]!;
      bans[i] = sideBans[k]!;
      noChange[i] = sideNo[k]!;
    });
    const mainSpeeds = isCombinedSectionId(m0.crossSectionId) ? partSpeedsOf(base, m0)! : [m0.speedLimitKmh ?? base.getCrossSection(m0.crossSectionId)!.speedLimitKmh];
    const mainBans = isCombinedSectionId(m0.crossSectionId) ? partBansOf(m0)! : [m0.bannedVehicleTypes ?? 0];
    const mainNo = isCombinedSectionId(m0.crossSectionId) ? partNoLaneChangeOf(m0)! : [m0.noLaneChange === true];
    pieces.main.parts.forEach((i, k) => {
      speeds[i] = mainSpeeds[k]!;
      bans[i] = mainBans[k]!;
      noChange[i] = mainNo[k]!;
    });
    delete seg.speedLimitKmh;
    delete seg.partSpeedsKmh;
    if (speeds.some((v, i) => v !== base.getCrossSection(parsed.parts[i]!.crossSectionId)!.speedLimitKmh)) seg.partSpeedsKmh = speeds;
    storePartBans(seg, bans);
    storePartNoLaneChange(seg, noChange);
    return seg;
  };
  const tOut = base.getSegment(site.trunkOut)! as RoadSegment;
  const newIn = rebuild(pIn, tIn);
  const newOut = rebuild(pOut, tOut);
  const removedSegs = [...site.mainChain, site.inSeg, site.outSeg].map((id) => cloneSegment(base.getSegment(id)! as RoadSegment));
  const removedNodes = site.mainNodes.map((id) => cloneNode(base.getNode(id)! as RoadNode));
  const modifiedNodes: { before: RoadNode; after: RoadNode }[] = [];
  const afterSeg = (id: SegmentId) => [newIn, newOut].find((x) => x.id === id) ?? base.getSegment(id);
  const edit = (node: NodeId, map: Map<SegmentId, SegmentId>, drop: readonly SegmentId[], keep: boolean) => {
    const before = cloneNode(base.getNode(node)! as RoadNode);
    const after = cloneNode(before);
    after.segments = after.segments.filter((x) => !drop.includes(x)).map((x) => map.get(x) ?? x).sort((a, b) => a - b);
    carryJunctionSettings(before, after, keep ? map : new Map(), { base, after: afterSeg });
    modifiedNodes.push({ before, after });
  };
  edit(site.a, new Map([[site.inSeg, newIn.id]]), [site.mainChain[0]!], true);
  edit(site.b, new Map([[site.outSeg, newOut.id]]), [site.mainChain[site.mainChain.length - 1]!], true);
  edit(nid, new Map([[site.inSeg, newIn.id], [site.outSeg, newOut.id]]), [], false);
  const cs: Changeset = {
    nodes: { added: [], removed: removedNodes, modified: modifiedNodes },
    segments: { added: [newIn, newOut], removed: removedSegs, modified: [] },
  };
  // 合幅点只剩两段，按接缝合掉
  const merge = mergeSeams(new OverlayView(base, cs), [site.a, site.b].sort((x, y) => x - y), extendBase(base, cs).peekNextSegmentId());
  const all = combineChangesets(cs, merge);
  const view = new OverlayView(base, all);
  const ids = all.segments.added.map((s) => s.id).filter((id) => view.getSegment(id));
  return finish(base, all, ids, [], []);
}

/** 主路离开地面处的深度上限：浅于它的敞开段地面挖开，含主路的分隔带不画（几何层用）。 */
export const MAIN_CROSS_OPEN_DEPTH = COVER_MIN_DEPTH;
