import { type Changeset, cloneNode, cloneSegment, combineChangesets } from '../commands/Changeset';
import { type CubicBezier, bezierPoint, bezierTangent, subBezier, tAtLength } from '../math/bezier';
import { type SampledCurve, buildSampledCurve } from '../math/curve';
import { insideMap } from '../mapBounds';
import { projectOnPolyline } from '../math/polyline';
import type { Vec2 } from '../math/types';
import { cross, dot, normalize, rightNormal, sub } from '../math/vec';
import { COMBINE_MAX_GAP, COMBINE_MIN_RUN, COMBINE_REACH } from './autoCombine';
import { canCombineAll, combinedSectionId, oppositeShift, partOffsets } from './combinedSection';
import { controlResetBy } from './controlLinkage';
import { type CrossingChoice, type CrossingMark, type CrossingMode, detectCrossingRoad, planCrossingRoad } from './crossingRoad';
import { totalWidth } from './crossSections';
import { laneLinksResetBy } from './laneLinks';
import { type SnapTarget, finishPlannedChange, planAddRoad } from './operations';
import type { PlanBlocker } from './planBlocker';
import type { ParallelLine, ParallelPlanResult, ParallelRequest, ParallelRoadResult } from './parallelRoad';
import { type PlanBase, extendBase, urbanRunWarnings } from './planBase';
import { AT_GRADE_MAX_DZ } from './rules';
import { canHugTerrain, isTerrainSegment } from './terrainSegment';
import type { NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { OverlayView, segmentElevationAt } from './view';

// 平行修路遇到平交时的分段规划（合并路口决策记录"什么情况下合并"）：沿笔线找出与已有道路平交的范围，
// 交点前后各 COMBINE_REACH 修成一条组合路段（横断面是这一组拼起来的组合横断面），其余部分各条分开修，
// 最后在合幅点上把各条接到组合路段的端点上（带端点偏移）。各段先只出变更集，拼好后整体校验一次。

/** 交角下限（同 autoCombine.ts）。 */
const MIN_SIN = Math.sin((15 * Math.PI) / 180);
/** 已有道路的采样点到笔线的垂足落在笔线端点外时，沿笔线方向允许的距离（米）。 */
const END_ALONG_TOL = 0.5;
/** 合幅点上各条路端点与组合路段端点法向的偏差上限（米）。 */
const FUSE_TOL = 0.05;

/** 首尾相接的几段曲线连成一条折线：弧长、所在的段和段内参数。 */
interface Path {
  readonly curves: readonly SampledCurve[];
  /** 每段起点的累计弧长。 */
  readonly starts: readonly number[];
  readonly length: number;
}

function buildPath(pieces: readonly CubicBezier[]): Path {
  const curves = pieces.map((p) => buildSampledCurve(p));
  const starts: number[] = [];
  let acc = 0;
  for (const c of curves) {
    starts.push(acc);
    acc += c.length;
  }
  return { curves, starts, length: acc };
}

/** 弧长 u 处所在的段和段内参数。 */
function locate(path: Path, u: number): { k: number; t: number } {
  let k = path.curves.length - 1;
  while (k > 0 && path.starts[k]! > u) k--;
  const c = path.curves[k]!;
  return { k, t: tAtLength(c.table, Math.max(0, Math.min(c.length, u - path.starts[k]!))) };
}

/** 点 p 在路径上的最近点：弧长、点、单位切向。 */
function project(path: Path, p: Vec2): { u: number; point: Vec2; tangent: Vec2; k: number; t: number } {
  let best: { u: number; point: Vec2; tangent: Vec2; k: number; t: number; d: number } | null = null;
  path.curves.forEach((c, k) => {
    const pr = projectOnPolyline(c.points, c.stations, p);
    if (best && pr.distance >= best.d) return;
    const t = tAtLength(c.table, pr.s);
    best = { u: path.starts[k]! + pr.s, point: pr.point, tangent: bezierTangent(c.bezier, t), k, t, d: pr.distance };
  });
  return best!;
}

/** 路径上 (k0, t0) 到 (k1, t1) 之间的几段曲线（不含长度为 0 的）。 */
function cutPath(path: Path, a: { k: number; t: number }, b: { k: number; t: number }): CubicBezier[] {
  const out: CubicBezier[] = [];
  for (let k = a.k; k <= b.k; k++) {
    const t0 = k === a.k ? a.t : 0;
    const t1 = k === b.k ? b.t : 1;
    if (t1 - t0 < 1e-9) continue;
    out.push(subBezier(path.curves[k]!.bezier, t0, t1));
  }
  return out;
}

/** 一条路一段的规划结果：在笔线起点一侧、终点一侧的节点，路段（按这条路的行车方向）。 */
interface Leg {
  readonly penStart: NodeId;
  readonly penEnd: NodeId;
  readonly segmentIds: SegmentId[];
}

/**
 * 一组平行路的分段规划。各条都能合幅（canCombineAll）、相邻间距不超过 COMBINE_MAX_GAP、笔线与已有道路有平交时用它；
 * 不需要时返回 null，由 planParallelRoads 按原来的办法逐条规划。
 */
export function planParallelCombined(
  base: PlanBase,
  req: ParallelRequest,
  lines: readonly ParallelLine[],
  penMarks: readonly CrossingMark[] = [],
): ParallelPlanResult | null {
  const sections = req.roads.map((r) => base.getCrossSection(r.crossSectionId)!);
  if (!canCombineAll(sections)) return null;
  if (!req.pieces.every((p) => insideMap(p.p0) && insideMap(p.p3))) return null;
  const widths = sections.map(totalWidth);
  const gaps: number[] = [];
  for (let i = 0; i + 1 < req.roads.length; i++) {
    const g = req.roads[i + 1]!.offset - req.roads[i]!.offset - (widths[i]! + widths[i + 1]!) / 2;
    if (g < -0.05 || g > COMBINE_MAX_GAP) return null;
    gaps.push(Math.max(0, Math.round(g * 100) / 100));
  }
  const left = req.roads[0]!.offset - widths[0]! / 2;
  const right = req.roads[req.roads.length - 1]!.offset + widths[widths.length - 1]! / 2;
  const half = Math.max(Math.abs(left), Math.abs(right));
  const pen = buildPath(req.pieces);
  const L = pen.length;
  // 选了立体交叉的笔线交点（按被交路段和沿笔线位置）；对应的已有道路在笔线范围内的这一段不合并
  const liftedPen: { segmentId: SegmentId; u: number }[] = [];
  for (const m of penMarks) {
    if (m.water !== undefined || m.segmentId === undefined || m.mode === 'level') continue;
    liftedPen.push({ segmentId: m.segmentId, u: project(pen, m.position).u });
  }
  const startNodes = req.roads.flatMap((r) => (r.startNode !== undefined ? [r.startNode] : []));
  const z0 = startNodes.length ? base.getNode(startNodes[0]!)!.elevation : req.startElevation;
  const z1 = req.endElevation;
  // 贴地：笔线两端和接上的已有节点都在地面上时，各段端点取地面高程，各段写 profile
  const hug =
    req.profile === 'terrain' &&
    canHugTerrain(base.ground, [{ position: req.pieces[0]!.p0, elevation: z0 }, { position: req.pieces[req.pieces.length - 1]!.p3, elevation: z1 }, ...startNodes.map((id) => base.getNode(id)!)]);
  const groundAt = (p: Vec2) => base.ground.heightAt(p.x, p.y);
  const zAt = hug
    ? (u: number) => {
        const at = locate(pen, u);
        return groundAt(bezierPoint(pen.curves[at.k]!.bezier, at.t));
      }
    : (u: number) => z0 + ((z1 - z0) * u) / L;

  // ---- 与已有道路平交的范围（笔线弧长） ----
  const own = new Set<SegmentId>();
  for (const nid of startNodes) for (const sid of base.getNode(nid)!.segments) own.add(sid);
  const bounds = pen.curves.reduce(
    (b, c) => ({ minX: Math.min(b.minX, c.bounds.minX), minY: Math.min(b.minY, c.bounds.minY), maxX: Math.max(b.maxX, c.bounds.maxX), maxY: Math.max(b.maxY, c.bounds.maxY) }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  );
  const box = { minX: bounds.minX - half, minY: bounds.minY - half, maxX: bounds.maxX + half, maxY: bounds.maxY + half };
  const spans: [number, number][] = [];
  for (const sid of base.querySegments(box)) {
    if (own.has(sid)) continue;
    const seg = base.getSegment(sid)!;
    const c = base.getCurve(sid)!;
    const hw = totalWidth(base.getCrossSection(seg.crossSectionId)!) / 2;
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k < c.points.length; k++) {
      const q = c.points[k]!;
      const pr = project(pen, q);
      const rel = sub(q, pr.point);
      if (Math.abs(dot(rel, pr.tangent)) > END_ALONG_TOL) continue;
      const lat = dot(rel, rightNormal(pr.tangent));
      if (lat < left || lat > right) continue;
      const kk = Math.min(k, c.points.length - 2);
      const tq = normalize(sub(c.points[kk + 1]!, c.points[kk]!));
      const sin = Math.max(Math.abs(cross(tq, pr.tangent)), MIN_SIN);
      const cot = Math.abs(dot(tq, pr.tangent)) / sin;
      if (liftedPen.some((l) => l.segmentId === sid && Math.abs(pr.u - l.u) <= half * cot + 2)) continue;
      const zq = isTerrainSegment(base, seg)
        ? segmentElevationAt(base, seg, c.stations[k]!, c.length)
        : base.getNode(seg.start)!.elevation + ((base.getNode(seg.end)!.elevation - base.getNode(seg.start)!.elevation) * c.stations[k]!) / c.length;
      if (Math.abs(zq - zAt(pr.u)) >= AT_GRADE_MAX_DZ) continue;
      const ext = hw / sin;
      lo = Math.min(lo, pr.u - ext);
      hi = Math.max(hi, pr.u + ext);
    }
    if (lo <= hi) spans.push([lo - COMBINE_REACH, hi + COMBINE_REACH]);
  }
  if (spans.length === 0) return null;
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] - last[1] < COMBINE_MIN_RUN) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  for (const m of merged) {
    if (m[0] < COMBINE_MIN_RUN) m[0] = 0;
    if (m[1] > L - COMBINE_MIN_RUN) m[1] = L;
  }

  // ---- 分段：分开段、组合段交替 ----
  const stretches: { a: number; b: number; combined: boolean }[] = [];
  let at = 0;
  for (const [a, b] of merged) {
    if (a > at) stretches.push({ a: at, b: a, combined: false });
    stretches.push({ a, b, combined: true });
    at = b;
  }
  if (at < L) stretches.push({ a: at, b: L, combined: false });

  const errors: string[] = [];
  const warnings: string[] = [];
  let blocker: PlanBlocker | undefined;
  const fail = (): ParallelPlanResult => ({ ok: false, errors: [...new Set(errors)], warnings: [...new Set(warnings)], ...(blocker ? { blocker } : {}) });
  const linePaths = lines.map((l) => buildPath(l.pieces));
  const comboParts = req.roads.map((r, i) => ({ crossSectionId: r.crossSectionId, reversed: lines[i]!.reversed }));
  const comboId = combinedSectionId(comboParts, gaps);
  // 合幅点上各条路的端点偏移（按各自的行车方向）
  const shifts = partOffsets((id) => base.getCrossSection(id), comboParts, gaps).map((o, i) => (lines[i]!.reversed ? oppositeShift(o) : o));
  let current: PlanBase = base;
  let changeset: Changeset | null = null;
  const ignoreSegs = new Set<SegmentId>(own);
  const ignoreNodes = new Set<NodeId>(startNodes);
  const allIds: SegmentId[] = [];

  /** 按 pieces 逐段规划一条路（行车方向），两端目标给定。 */
  const planLeg = (pieces: readonly CubicBezier[], crossSectionId: string, start: SnapTarget, end: SnapTarget, zs: readonly number[], label: string): { start: NodeId; end: NodeId; ids: SegmentId[] } | null => {
    const legReq = {
      start,
      end,
      path: pieces,
      crossSectionId,
      startElevation: zs[0]!,
      endElevation: zs[zs.length - 1]!,
      ...(hug ? { profile: 'terrain' as const } : {}),
    };
    const choices = liftedChoicesFor(current, penMarks, legReq);
    if (choices.length > 0) {
      const res = planCrossingRoad(current, { ...legReq, choices, mergeSeams: false, ignoreSegments: ignoreSegs, ignoreNodes, deferCheck: true });
      if (res) {
        warnings.push(...res.warnings);
        if (!res.ok) {
          errors.push(...res.errors.map((e) => `${label}：${e}`));
          blocker = res.blocker;
          return null;
        }
        changeset = changeset ? combineChangesets(changeset, res.changeset) : res.changeset;
        current = extendBase(current, res.changeset);
        for (const n of res.changeset.nodes.added) ignoreNodes.add(n.id);
        for (const s of res.changeset.segments.added) ignoreSegs.add(s.id);
        allIds.push(...res.newSegmentIds);
        return { start: res.startNodeId, end: res.endNodeId, ids: res.newSegmentIds };
      }
    }
    let prev: NodeId | null = null;
    let first: NodeId | null = null;
    let ids: SegmentId[] = [];
    for (let k = 0; k < pieces.length; k++) {
      const c = pieces[k]!;
      const res = planAddRoad(current, {
        start: prev !== null ? { kind: 'node', nodeId: prev } : k === 0 ? start : { kind: 'point', position: c.p0 },
        end: k === pieces.length - 1 ? end : { kind: 'point', position: c.p3 },
        cubic: [c.p1, c.p2],
        crossSectionId,
        startElevation: zs[k]!,
        endElevation: zs[k + 1]!,
        mergeSeams: false,
        lineWarnings: false,
        ignoreSegments: ignoreSegs,
        ignoreNodes,
        deferCheck: true,
        ...(hug ? { profile: 'terrain' as const } : {}),
      });
      warnings.push(...res.warnings);
      if (!res.ok) {
        errors.push(...res.errors.map((e) => `${label}：${e}`));
        blocker = res.blocker;
        return null;
      }
      changeset = changeset ? combineChangesets(changeset, res.changeset) : res.changeset;
      current = extendBase(current, res.changeset);
      for (const n of res.changeset.nodes.added) ignoreNodes.add(n.id);
      for (const s of res.changeset.segments.added) ignoreSegs.add(s.id);
      first ??= res.startNodeId;
      prev = res.endNodeId;
      ids = ids.filter((id) => current.getSegment(id) && !res.newSegmentIds.includes(id));
      ids.push(...res.newSegmentIds);
    }
    allIds.push(...ids);
    return { start: first!, end: prev!, ids };
  };
  /** 各段端点的高程：投影到笔线上按笔线弧长插值。 */
  const zsOf = (pieces: readonly CubicBezier[]) =>
    hug ? [groundAt(pieces[0]!.p0), ...pieces.map((p) => groundAt(p.p3))] : [zAt(project(pen, pieces[0]!.p0).u), ...pieces.map((p) => zAt(project(pen, p.p3).u))];

  // 每条路各分开段的结果；组合段的结果
  const legs: (Leg | null)[][] = stretches.map(() => req.roads.map(() => null));
  const comb: (Leg | null)[] = stretches.map(() => null);
  for (let si = 0; si < stretches.length; si++) {
    const st = stretches[si]!;
    const pa = bezierPoint(pen.curves[locate(pen, st.a).k]!.bezier, locate(pen, st.a).t);
    const pb = bezierPoint(pen.curves[locate(pen, st.b).k]!.bezier, locate(pen, st.b).t);
    if (st.combined) {
      const pieces = cutPath(pen, locate(pen, st.a), locate(pen, st.b));
      const r = planLeg(pieces, comboId, { kind: 'point', position: pieces[0]!.p0 }, { kind: 'point', position: pieces[pieces.length - 1]!.p3 }, zsOf(pieces), '主辅路合幅段');
      if (!r) return fail();
      comb[si] = { penStart: r.start, penEnd: r.end, segmentIds: r.ids };
      continue;
    }
    for (let i = 0; i < req.roads.length; i++) {
      const line = lines[i]!;
      const path = linePaths[i]!;
      // 这条路自己方向上的起点、终点对应笔线的哪一端
      const [fromP, toP] = line.reversed ? [pb, pa] : [pa, pb];
      const from = project(path, fromP);
      const to = project(path, toP);
      const pieces = cutPath(path, from, to);
      if (pieces.length === 0) {
        errors.push(`第 ${i + 1} 条平行路：合幅点之间的分开段过短`);
        return fail();
      }
      const startNode = req.roads[i]!.startNode;
      const atPenStart = st.a === 0 && startNode !== undefined;
      const startT: SnapTarget = !line.reversed && atPenStart ? { kind: 'node', nodeId: startNode } : { kind: 'point', position: pieces[0]!.p0 };
      const endT: SnapTarget = line.reversed && atPenStart ? { kind: 'node', nodeId: startNode } : { kind: 'point', position: pieces[pieces.length - 1]!.p3 };
      const r = planLeg(pieces, req.roads[i]!.crossSectionId, startT, endT, zsOf(pieces), `第 ${i + 1} 条平行路`);
      if (!r) return fail();
      legs[si]![i] = line.reversed ? { penStart: r.end, penEnd: r.start, segmentIds: r.ids } : { penStart: r.start, penEnd: r.end, segmentIds: r.ids };
    }
  }

  // ---- 合幅点：各条路在分界处的断头接到组合路段的端点上 ----
  for (let si = 0; si < stretches.length; si++) {
    const c = comb[si];
    if (!c) continue;
    const st = stretches[si]!;
    for (const side of ['a', 'b'] as const) {
      const trunkNode = side === 'a' ? c.penStart : c.penEnd;
      let parts: NodeId[] | null = null;
      if (side === 'a' && si > 0) parts = legs[si - 1]!.map((l) => l!.penEnd);
      else if (side === 'b' && si + 1 < stretches.length) parts = legs[si + 1]!.map((l) => l!.penStart);
      else if (side === 'a' && st.a === 0 && startNodes.length === req.roads.length) parts = startNodes;
      if (!parts) continue;
      const fuse = fuseAt(extendBase(base, changeset!), trunkNode, parts, shifts);
      if (typeof fuse === 'string') {
        errors.push(fuse);
        return fail();
      }
      changeset = combineChangesets(changeset!, fuse);
    }
  }

  const done = finishPlannedChange(base, changeset!, allIds);
  warnings.push(...done.warnings);
  if (done.errors.length) {
    errors.push(...done.errors);
    blocker = done.blocker;
    return fail();
  }
  const cs = done.changeset;
  const view = new OverlayView(base, cs);
  const results: ParallelRoadResult[] = req.roads.map((_, i) => {
    const ids: SegmentId[] = [];
    let first: NodeId | null = null;
    let last: NodeId | null = null;
    stretches.forEach((st, si) => {
      const leg = st.combined ? comb[si]! : legs[si]![i]!;
      first ??= leg.penStart;
      last = leg.penEnd;
      ids.push(...(lines[i]!.reversed && !st.combined ? [...leg.segmentIds].reverse() : leg.segmentIds));
    });
    // 各段已按笔的方向排列（反向的路逐段倒过来了）
    return { startNodeId: first!, endNodeId: last!, segmentIds: done.remap(ids).filter((id) => view.getSegment(id)), reversed: lines[i]!.reversed, ramp: false };
  });
  for (const r of results) warnings.push(...urbanRunWarnings(view, r.segmentIds));
  return { ok: true, changeset: cs, warnings: [...new Set(warnings)], roads: results, laneLinksReset: laneLinksResetBy(cs), controlReset: controlResetBy(cs) };
}

/** 这一段路上的交点里选了立体交叉的（按笔线交点的选择，同一被交路段取位置最近的笔线交点）。 */
function liftedChoicesFor(
  current: PlanBase,
  penMarks: readonly CrossingMark[],
  req: { readonly start: SnapTarget; readonly end: SnapTarget; readonly path: readonly CubicBezier[]; readonly crossSectionId: string; readonly startElevation: number; readonly endElevation: number; readonly profile?: 'terrain' },
): CrossingChoice[] {
  if (!penMarks.some((m) => m.water === undefined && m.mode !== 'level')) return [];
  const marks = detectCrossingRoad(current, { ...req, choices: [] })?.marks ?? [];
  const choices: CrossingChoice[] = [];
  for (const rm of marks) {
    if (rm.water !== undefined || rm.segmentId === undefined) continue;
    let mode: CrossingMode = 'level';
    let bestD = Infinity;
    for (const pm of penMarks) {
      if (pm.water !== undefined || pm.segmentId !== rm.segmentId) continue;
      const d = Math.hypot(pm.position.x - rm.position.x, pm.position.y - rm.position.y);
      if (d < bestD) {
        bestD = d;
        mode = pm.mode;
      }
    }
    if (mode !== 'level') choices.push({ segmentId: rm.segmentId, index: rm.index, mode });
  }
  return choices;
}

/**
 * 合幅点：各条路在 parts 节点上的断头（每个节点只接一条路段）改接到组合路段的端点 trunkNode 上，端点偏移取组合横断面给出的值 shifts
 * （与实际位置只差偏移线的求解误差），原来的断头节点删掉。端点不在组合路段端点的法向上、或离给定偏移超过 FUSE_TOL 时返回错误。
 */
function fuseAt(view: PlanBase, trunkNode: NodeId, parts: readonly NodeId[], shifts: readonly number[]): Changeset | string {
  const trunk = cloneNode(view.getNode(trunkNode)! as RoadNode);
  const after: RoadNode = cloneNode(trunk);
  const removed: RoadNode[] = [];
  const modified: { before: RoadSegment; after: RoadSegment }[] = [];
  for (const nid of parts) {
    const node = view.getNode(nid)!;
    if (node.segments.length !== 1) return '合幅点只能接在断头的路端上';
    const seg = cloneSegment(view.getSegment(node.segments[0]!)! as RoadSegment);
    const end = seg.start === nid ? 'start' : 'end';
    const p = node.position;
    const dir = normalize(end === 'start' ? sub(seg.c1, p) : sub(p, seg.c2));
    const rel = sub(p, trunk.position);
    if (Math.abs(dot(rel, dir)) > FUSE_TOL) return `这条路对不上合幅点的位置`;
    const shift = shifts[parts.indexOf(nid)]!;
    if (Math.abs(dot(rel, rightNormal(dir)) - shift) > FUSE_TOL) return `这条路对不上合幅点的横断面`;
    const next = cloneSegment(seg);
    if (end === 'start') {
      next.start = trunkNode;
      next.startShift = shift;
    } else {
      next.end = trunkNode;
      next.endShift = shift;
    }
    modified.push({ before: seg, after: next });
    removed.push(cloneNode(node as RoadNode));
    after.segments.push(seg.id);
  }
  after.segments.sort((a, b) => a - b);
  return {
    nodes: { added: [], removed, modified: [{ before: trunk, after }] },
    segments: { added: [], removed: [], modified },
  };
}
