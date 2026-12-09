import type { PlanBlocker } from './planBlocker';
import { type Changeset, cloneNode, cloneSegment, emptyChangeset } from '../commands/Changeset';
import { type CubicBezier, bezierPoint, bezierTangent, reverseBezier } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { type TangentCandidate, pickTangentCandidate, tangentCandidates, vertexArc } from '../math/tangentPath';
import type { Vec2 } from '../math/types';
import { add, cross, distance, scale, sub } from '../math/vec';
import { rampCurveRadius, urbanCurveRadius } from './alignment';
import { rampCodeOf } from './rampCode';
import { carryJunctionSettings } from './controlLinkage';
import { totalWidth } from './crossSections';
import { type PlanBase, checkPlannedChange, extendBase, toPlanBase, urbanRunWarnings } from './planBase';
import { rampDesignSpeed } from './rampChain';
import { type RoadChain, chainBeziers } from './roadChain';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_RADIUS_MARGIN, MIN_SEGMENT_LENGTH } from './rules';
import type { NodeId, RoadNode, RoadSegment, SegmentId } from './types';

// 重画整条路链：两端位置不动，可保持两端切向；中间按"弯点"求相切圆弧链，用同一批路段 id（多出的新建、多余的删除）。
// 路段 id 尽量复用，端点节点上的路口设定和模拟里的车辆因此保留；理由和规则见 docs/modules/road-planning.md"路链重画"。

export interface RedrawRequest {
  readonly chain: RoadChain;
  /** 弯点，沿路链方向排列；空时按两端直接求线形。 */
  readonly vias: readonly Vec2[];
  /** 锁定半径（米）；不给时每段取能放下的最大半径。 */
  readonly radius?: number;
  /** 最后一段的候选序号（Tab 切换，默认候选为 0）。 */
  readonly candidate?: number;
  /** 保持起点、终点处的切向；缺省时该端节点还连着别的路就保持，断头不保持。 */
  readonly lockStart?: boolean;
  readonly lockEnd?: boolean;
  /** 交点（两端切线的交点）：给定时按交点法圆弧（vertexArc）重画，此时 vias、candidate 不用；锁定切向的一端，交点要在它的切线射线上。 */
  readonly vertex?: Vec2;
}

export type RedrawResult =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 新路链的路段，沿路链方向排列。 */
      readonly segmentIds: SegmentId[];
      /** 新路链沿路链方向的贝塞尔分段（与 segmentIds 一一对应）。 */
      readonly pieces: readonly CubicBezier[];
      /** 最后一段的候选个数、实际用的序号。 */
      readonly candidateCount: number;
      readonly candidateIndex: number;
      /** 各段圆弧的最小半径（米），直线为 Infinity。 */
      readonly radius: number;
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[]; readonly blocker?: PlanBlocker };

const fail = (error: string): RedrawResult => ({ ok: false, errors: [error], warnings: [] });

/** 路链是否有不能按普通路重画的内容：附加车道、端点偏移（匝道和主线）。返回原因。 */
export function chainRedrawBlocker(
  view: { getSegment(id: SegmentId): { crossSectionId: string; auxLanes?: unknown; startShift?: number; endShift?: number } | undefined },
  chain: RoadChain,
): string | null {
  for (const sid of chain.segments) {
    const s = view.getSegment(sid)!;
    if ((s.auxLanes as unknown[] | undefined)?.length || s.startShift !== undefined || s.endShift !== undefined) return '带变速车道或匝道偏移的路段不能按普通路重画（先拆了重修，或在匝道上重画整条匝道）';
  }
  return null;
}

export interface PathSolveInput {
  readonly start: Vec2;
  readonly startDirection?: Vec2;
  readonly vias: readonly Vec2[];
  readonly end: Vec2;
  readonly endDirection?: Vec2;
  readonly minRadius: number;
  readonly floorRadius: number;
  readonly radius?: number;
  readonly candidate?: number;
}

export type PathSolve = { ok: true; pieces: CubicBezier[]; count: number; index: number; radius: number } | { ok: false; error: string };

/**
 * 按"相切圆弧链"求线形：起点 → 弯点 → … → 终点，每段起向接上一段的终向；起向、终向可缺；
 * 只有最后一段按 candidate 在候选间切换（Tab）。
 */
export function solvePath(input: PathSolveInput): PathSolve {
  const points: Vec2[] = [input.start, ...input.vias, input.end];
  const common = { minRadius: input.minRadius, floorRadius: input.floorRadius, ...(input.radius !== undefined ? { radius: input.radius } : {}), minPieceLength: MIN_SEGMENT_LENGTH };
  const pieces: CubicBezier[] = [];
  let dir: Vec2 | undefined = input.startDirection;
  let count = 1;
  let index = 0;
  let radius = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const isLast = i + 2 === points.length;
    const list: TangentCandidate[] = tangentCandidates({
      start: points[i]!,
      ...(dir ? { startDirection: dir } : {}),
      end: points[i + 1]!,
      ...(isLast && input.endDirection ? { endDirection: input.endDirection } : {}),
      ...common,
    });
    const pick = pickTangentCandidate(list);
    if (!pick) {
      const where = input.vias.length > 0 ? `第 ${i + 1} 段` : '这条路';
      return { ok: false, error: input.radius !== undefined ? `锁定半径 ${input.radius.toFixed(0)} m 放不下（${where}）` : `${where}两端太近或方向相背，接不上` };
    }
    let chosen = pick;
    if (isLast) {
      const ordered = [pick, ...list.filter((c) => c !== pick)];
      count = ordered.length;
      index = (input.candidate ?? 0) % count;
      chosen = ordered[index]!;
    }
    pieces.push(...chosen.pieces);
    radius = Math.min(radius, chosen.radius);
    dir = chosen.endDirection;
  }
  return { ok: true, pieces, count, index, radius };
}

/** 沿路链求线形：返回按路链方向的贝塞尔分段和最后一段的候选信息。 */
export function solveChain(base: PlanBase, chain: RoadChain, req: Pick<RedrawRequest, 'vias' | 'radius' | 'candidate' | 'lockStart' | 'lockEnd' | 'vertex'>): PathSolve {
  const old = chainBeziers(base, chain);
  const startNode = base.getNode(chain.nodes[0]!)!;
  const endNode = base.getNode(chain.nodes[chain.nodes.length - 1]!)!;
  const lockStart = req.lockStart ?? startNode.segments.length >= 2;
  const lockEnd = req.lockEnd ?? endNode.segments.length >= 2;
  const cs = base.getCrossSection(base.getSegment(chain.segments[0]!)!.crossSectionId)!;
  const limit = cs.roadClass === 'ramp' ? rampCurveRadius(rampDesignSpeed(base, chain.segments), rampCodeOf(base, chain.segments)) : urbanCurveRadius(cs.speedLimitKmh);
  if (req.vertex) {
    const floor = totalWidth(cs) / 2 + MIN_RADIUS_MARGIN;
    const cand = vertexArc({ start: startNode.position, vertex: req.vertex, end: endNode.position, minRadius: limit.general, ...(req.radius !== undefined ? { radius: req.radius } : {}), minPieceLength: MIN_SEGMENT_LENGTH });
    if (!cand) return { ok: false, error: req.radius !== undefined ? `锁定半径 ${req.radius.toFixed(0)} m 放不下` : '交点在两端的后面，接不上' };
    if (cand.radius < floor) return { ok: false, error: `半径 ${cand.radius.toFixed(0)} m 太小，路面放不下（至少 ${floor.toFixed(0)} m）` };
    return { ok: true, pieces: [...cand.pieces], count: 1, index: 0, radius: cand.radius };
  }
  return solvePath({
    start: startNode.position,
    ...(lockStart ? { startDirection: bezierTangent(old[0]!, 0) } : {}),
    vias: req.vias,
    end: endNode.position,
    ...(lockEnd ? { endDirection: bezierTangent(old[old.length - 1]!, 1) } : {}),
    minRadius: limit.general,
    floorRadius: totalWidth(cs) / 2 + MIN_RADIUS_MARGIN,
    ...(req.radius !== undefined ? { radius: req.radius } : {}),
    ...(req.candidate !== undefined ? { candidate: req.candidate } : {}),
  });
}

/** 路链各节点处的高程按弧长占比的折线：重画后的内部节点按同一占比取高程。 */
function elevationProfile(base: PlanBase, chain: RoadChain): (f: number) => number {
  const lengths = chain.segments.map((sid) => base.getCurve(sid)!.length);
  const total = lengths.reduce((a, b) => a + b, 0);
  const fs = [0];
  for (const l of lengths) fs.push(fs[fs.length - 1]! + l / total);
  const zs = chain.nodes.map((nid) => base.getNode(nid)!.elevation);
  return (f) => {
    for (let k = 1; k < fs.length; k++) {
      if (f <= fs[k]! + 1e-12) {
        const span = fs[k]! - fs[k - 1]!;
        const u = span > 0 ? (f - fs[k - 1]!) / span : 0;
        return zs[k - 1]! + (zs[k]! - zs[k - 1]!) * u;
      }
    }
    return zs[zs.length - 1]!;
  };
}

export function planRedrawChain(network: RoadNetwork | PlanBase, req: RedrawRequest): RedrawResult {
  const base = toPlanBase(network);
  const { chain } = req;
  if (chain.nodes[0] === chain.nodes[chain.nodes.length - 1]) return fail('环形的路不能重画');
  const blocked = chainRedrawBlocker(base, chain);
  if (blocked) return fail(blocked);
  const solved = solveChain(base, chain, req);
  if (!solved.ok) return fail(solved.error);
  const pieces = solved.pieces;
  const N = chain.segments.length;
  const M = pieces.length;

  // 路段 id：首段、末段沿用原来的首末路段，中间按顺序沿用原中间路段，多出的新建
  let nextSeg = base.peekNextSegmentId();
  const ids: SegmentId[] = pieces.map((_, j) => {
    if (j === 0) return chain.segments[0]!;
    if (j === M - 1 && N > 1) return chain.segments[N - 1]!;
    return j < N - 1 ? chain.segments[j]! : nextSeg++;
  });
  const keptIds = new Set(ids);
  const removedSegs = chain.segments.filter((sid) => !keptIds.has(sid));
  // 节点：内部节点沿用原内部节点，多出的新建，多余的删除
  const oldInner = chain.nodes.slice(1, -1);
  let nextNode = base.peekNextNodeId();
  const innerIds: NodeId[] = [];
  for (let k = 1; k < M; k++) innerIds.push(k - 1 < oldInner.length ? oldInner[k - 1]! : nextNode++);
  const removedNodes = oldInner.slice(M - 1);

  const lengths = pieces.map((p) => buildSampledCurve(p).length);
  const total = lengths.reduce((a, b) => a + b, 0);
  const z = elevationProfile(base, chain);
  const cs = emptyChangeset();
  const nodesAdded: RoadNode[] = [];
  const nodesModified: { before: RoadNode; after: RoadNode }[] = [];
  const segAdded: RoadSegment[] = [];
  const segModified: { before: RoadSegment; after: RoadSegment }[] = [];

  const nodeIdAt = (k: number): NodeId => (k === 0 ? chain.nodes[0]! : k === M ? chain.nodes[N]! : innerIds[k - 1]!);
  // 内部节点
  let acc = 0;
  for (let k = 1; k < M; k++) {
    acc += lengths[k - 1]!;
    const id = innerIds[k - 1]!;
    const position = { x: pieces[k - 1]!.p3.x, y: pieces[k - 1]!.p3.y };
    const next: RoadNode = { id, position, elevation: z(acc / total), segments: [ids[k - 1]!, ids[k]!] };
    const prev = base.getNode(id);
    if (prev) nodesModified.push({ before: cloneNode(prev as RoadNode), after: next });
    else nodesAdded.push(next);
  }
  // 路段
  for (let j = 0; j < M; j++) {
    // 与上面的 id 复用规则一致：末段沿用原末路段，方向也取原末路段的
    const srcIndex = j === M - 1 && N > 1 ? N - 1 : Math.min(j, N - 1);
    const src = base.getSegment(chain.segments[srcIndex]!)! as RoadSegment;
    const fwd = chain.forward[srcIndex]!;
    const bz = pieces[j]!;
    const oriented = fwd ? bz : reverseBezier(bz);
    const a = nodeIdAt(j);
    const b = nodeIdAt(j + 1);
    const existing = base.getSegment(ids[j]!) as RoadSegment | undefined;
    const next: RoadSegment = existing ? cloneSegment(existing) : cloneSegment(src);
    next.start = fwd ? a : b;
    next.end = fwd ? b : a;
    next.c1 = { x: oriented.p1.x, y: oriented.p1.y };
    next.c2 = { x: oriented.p2.x, y: oriented.p2.y };
    if (!existing) {
      // 新建的路段只继承横断面和交通设定，不带进口道展宽
      delete next.startApproach;
      delete next.endApproach;
    }
    // 原来只有一段、现在重画成多段：首段的终点变成内部节点，进口道展宽设定去掉（末端路口恢复默认）
    if (existing && N === 1 && M > 1 && j === 0) delete next.endApproach;
    const nextWithId = { ...next, id: ids[j]! } as RoadSegment;
    if (existing) segModified.push({ before: cloneSegment(existing), after: nextWithId });
    else segAdded.push(nextWithId);
  }
  // 端点节点：路段 id 变了的（只有原来一段、重画成多段时末端）改指新 id，路口设定跟着改指
  const endFix = (nid: NodeId, from: SegmentId, to: SegmentId) => {
    if (from === to) return;
    const n = base.getNode(nid)! as RoadNode;
    const after: RoadNode = { ...cloneNode(n), segments: n.segments.map((s) => (s === from ? to : s)) };
    const created = new Map(segAdded.map((x) => [x.id, x]));
    carryJunctionSettings(n, after, new Map([[from, to]]), { base, after: (x) => created.get(x) ?? segModified.find((m) => m.after.id === x)?.after ?? base.getSegment(x) });
    nodesModified.push({ before: cloneNode(n), after });
  };
  endFix(chain.nodes[N]!, chain.segments[N - 1]!, ids[M - 1]!);

  const changeset: Changeset = {
    ...cs,
    nodes: { added: nodesAdded, removed: removedNodes.map((id) => cloneNode(base.getNode(id)! as RoadNode)), modified: nodesModified },
    segments: { added: segAdded, removed: removedSegs.map((id) => cloneSegment(base.getSegment(id)! as RoadSegment)), modified: segModified },
  };
  const errors: string[] = [];
  const warnings: string[] = [];
  const blockers: PlanBlocker[] = [];
  checkPlannedChange(base, changeset, ids, errors, warnings, blockers);
  if (errors.length > 0) return { ok: false, errors, warnings, ...(blockers[0] ? { blocker: blockers[0] } : {}) };
  warnings.push(...urbanRunWarnings(extendBase(base, changeset), ids));
  return { ok: true, changeset, warnings: [...new Set(warnings)], segmentIds: ids, pieces, candidateCount: solved.count, candidateIndex: solved.index, radius: solved.radius };
}

export interface ChainVertex {
  /** 两端切线的交点。 */
  readonly vertex: Vec2;
  /** 起点、终点处的切向（路链方向），锁定的一端交点只能沿它的射线移动。 */
  readonly startDirection: Vec2;
  readonly endDirection: Vec2;
  readonly lockStart: boolean;
  readonly lockEnd: boolean;
}

/** 重画出的曲线与原路各分段端点的最大偏差（米）以内算同一条线。 */
const SAME_CURVE_TOLERANCE = 0.05;

/**
 * 路链的"交点"：路链是一段直线—单圆弧—直线（交点法圆弧 vertexArc 能原样重现的形状）时，两端切线的交点；否则 null。
 * 两端切线平行（直线、S 形、半圆）或交点在端点后方时没有交点。
 */
export function chainVertex(network: RoadNetwork | PlanBase, chain: RoadChain): ChainVertex | null {
  const base = toPlanBase(network);
  const old = chainBeziers(base, chain);
  const startNode = base.getNode(chain.nodes[0]!)!;
  const endNode = base.getNode(chain.nodes[chain.nodes.length - 1]!)!;
  const d0 = bezierTangent(old[0]!, 0);
  const d1 = bezierTangent(old[old.length - 1]!, 1);
  const denom = cross(d0, d1);
  if (Math.abs(denom) < 1e-6) return null;
  const w = sub(endNode.position, startNode.position);
  const t0 = cross(w, d1) / denom;
  const t1 = -cross(w, d0) / denom;
  if (t0 <= 0 || t1 <= 0) return null;
  const vertex = add(startNode.position, scale(d0, t0));
  // 先按"取能放下的最大半径"重现；对不上时（锁定半径画的路，两侧都有直线）按路上圆弧的实际半径再试
  const same = (radius?: number): boolean => {
    const cand = vertexArc({ start: startNode.position, vertex, end: endNode.position, minRadius: 0, minPieceLength: MIN_SEGMENT_LENGTH, ...(radius !== undefined ? { radius } : {}) });
    if (!cand || cand.pieces.length !== old.length) return false;
    return old.every((o, i) => distance(cand.pieces[i]!.p3, o.p3) <= SAME_CURVE_TOLERANCE && distance(cand.pieces[i]!.p1, o.p1) <= SAME_CURVE_TOLERANCE);
  };
  if (!same() && !same(arcRadius(old))) return null;
  return { vertex, startDirection: d0, endDirection: d1, lockStart: startNode.segments.length >= 2, lockEnd: endNode.segments.length >= 2 };
}

/** 分段里弯着的那一段的半径（p0、中点、p3 三点的外接圆）；没有弯着的分段时为 undefined。 */
function arcRadius(pieces: readonly CubicBezier[]): number | undefined {
  for (const bz of pieces) {
    const m = bezierPoint(bz, 0.5);
    const a = sub(m, bz.p0);
    const b = sub(bz.p3, bz.p0);
    const area2 = Math.abs(cross(a, b));
    if (area2 < 1e-3) continue;
    return (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y) * Math.hypot(b.x - a.x, b.y - a.y)) / (2 * area2);
  }
  return undefined;
}
