import {
  type ArcLengthTable,
  type CubicBezier,
  bezierCurvature,
  bezierDerivative,
  bezierSecondDerivative,
  bezierPoint,
  bezierTangent,
  buildArcLengthTable,
  lengthAtT,
  reverseBezier,
  subBezier,
  tAtLength,
} from '../math/bezier';
import type { Vec2 } from '../math/types';
import { add, cross, distance, dot, scale, signedAngle, sub } from '../math/vec';
import { offsetBezier } from '../math/bezierOffset';
import type { NodeId, SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';
import { walkRoad } from './roadWalk';
import type { ParallelRef } from './types';

// 平行偏移求解（docs/modules/snapping.md"平行偏移求解"）：沿已有道路（可跨路段、含曲线）按间距求偏移线，
// 按点定位、按两个位置截取；输出是三次贝塞尔分段，可直接交给 planAlongRoad 的 path。
// 偏移线在行进方向的右侧为正、左侧为负。

/** 偏移曲线到原曲线的距离与间距之差的允许值（米）。 */
const OFFSET_TOLERANCE = 0.02;
/** 二分的最大层数：每层一半，一段最多拆成 2^5 段。 */
const MAX_SUBDIVISION = 5;
/** 相邻路段在节点处的折角超过它就不求偏移（斜接会拉得太长）。 */
const MAX_KINK = (45 * Math.PI) / 180;
/** 偏移线上的最小半径（米）：更小说明内侧偏移已经自交。 */
const MIN_OFFSET_RADIUS = 1;
/** 沿道路向两端串路段时，单侧最多走的弧长（米）。 */
const CHAIN_MAX_DIST = 2000;
/**
 * 吸附求弯路偏移线时，沿道路单侧最多走的弧长（米）：每帧都算，只用来求光标处的点和画线。修路时按 CHAIN_MAX_DIST 求；
 * 远处有弯道让长的偏移线折叠时退回这个范围，与吸附看到的线一致。
 */
export const OFFSET_SNAP_REACH = 400;
/** 位置误差（米）：小于它的间隙、长度当作 0。 */
const EPS = 1e-6;

/** 一串首尾相接的三次贝塞尔，带弧长表。 */
export interface PathLine {
  readonly pieces: readonly CubicBezier[];
  readonly tables: readonly ArcLengthTable[];
  /** 每段起点的累计弧长。 */
  readonly starts: readonly number[];
  readonly length: number;
  /** 最小曲率半径；全是直线时为 Infinity。 */
  readonly minRadius: number;
}

export interface LinePoint {
  readonly point: Vec2;
  /** 单位切向，沿线方向。 */
  readonly tangent: Vec2;
}

/** 点到线的定位结果。 */
export interface LineHit extends LinePoint {
  /** 沿线弧长。 */
  readonly s: number;
  /** 点到线的距离。 */
  readonly distance: number;
  /** 点相对该处切向的横向分量：右侧为正。 */
  readonly lateral: number;
}

/** 截取出的一段：pieces 的方向从起点到终点。 */
export interface LineSlice {
  readonly pieces: readonly CubicBezier[];
  readonly length: number;
  readonly start: LinePoint;
  readonly end: LinePoint;
}

export function buildPathLine(pieces: readonly CubicBezier[]): PathLine {
  const tables = pieces.map((bz) => buildArcLengthTable(bz));
  const starts: number[] = [];
  let acc = 0;
  let maxCurv = 0;
  for (let i = 0; i < pieces.length; i++) {
    starts.push(acc);
    acc += tables[i]!.totalLength;
    for (let k = 0; k <= 32; k++) maxCurv = Math.max(maxCurv, Math.abs(bezierCurvature(pieces[i]!, k / 32)));
  }
  return { pieces, tables, starts, length: acc, minRadius: maxCurv > 1e-9 ? 1 / maxCurv : Infinity };
}

/**
 * 路段 sid 所在的道路：沿延续节点（折角不超过 30°，规则同 walkRoad）向两端串起路段，
 * 返回沿 sid 画线方向的曲线链。环路只走一圈。
 */
export function roadChainPieces(view: NetworkView, sid: SegmentId, maxDist = CHAIN_MAX_DIST): CubicBezier[] {
  const seen = new Set<SegmentId>([sid]);
  const base = view.getCurve(sid)!;
  const forward: CubicBezier[] = [];
  for (const stop of walkRoad(view, sid, base.length, true, maxDist)) {
    if (stop.nextSeg === null || seen.has(stop.nextSeg)) break;
    seen.add(stop.nextSeg);
    forward.push(orient(view, stop.nextSeg, stop.node, 'out'));
  }
  const backward: CubicBezier[] = [];
  for (const stop of walkRoad(view, sid, 0, false, maxDist)) {
    if (stop.nextSeg === null || seen.has(stop.nextSeg)) break;
    seen.add(stop.nextSeg);
    backward.push(orient(view, stop.nextSeg, stop.node, 'in'));
  }
  return [...backward.reverse(), base.bezier, ...forward];
}

/** 路段曲线调成从节点 node 出发（'out'）或到节点 node 结束（'in'）。 */
function orient(view: NetworkView, sid: SegmentId, node: NodeId, mode: 'out' | 'in'): CubicBezier {
  const seg = view.getSegment(sid)!;
  const bz = view.getCurve(sid)!.bezier;
  const startsAtNode = seg.start === node;
  return startsAtNode === (mode === 'out') ? bz : reverseBezier(bz);
}

/** 点 p 到曲线 bz 的最近距离。 */
function distanceToBezier(bz: CubicBezier, p: Vec2): number {
  return distance(bezierPoint(bz, nearestT(bz, p)), p);
}

/** 点 p 在曲线上的最近点参数：先粗采样，再牛顿迭代。 */
function nearestT(bz: CubicBezier, p: Vec2): number {
  const n = 24;
  let t = 0;
  let best = Infinity;
  for (let i = 0; i <= n; i++) {
    const d = distance(bezierPoint(bz, i / n), p);
    if (d < best) {
      best = d;
      t = i / n;
    }
  }
  for (let k = 0; k < 6; k++) {
    const r = sub(bezierPoint(bz, t), p);
    const d1 = bezierDerivative(bz, t);
    const den = dot(d1, d1) + dot(r, bezierSecondDerivative(bz, t));
    if (Math.abs(den) < 1e-12) break;
    const nt = Math.min(1, Math.max(0, t - dot(r, d1) / den));
    if (Math.abs(nt - t) < 1e-10) break;
    t = nt;
  }
  return t;
}

/** 偏移曲线 o 离原曲线 bz 的距离与 |d| 之差的最大值。 */
function offsetError(bz: CubicBezier, o: CubicBezier, d: number): number {
  let worst = 0;
  for (let i = 0; i <= 8; i++) worst = Math.max(worst, Math.abs(distanceToBezier(bz, bezierPoint(o, i / 8)) - Math.abs(d)));
  return worst;
}

function offsetPiece(bz: CubicBezier, d: number, depth: number, out: CubicBezier[]): void {
  const o = offsetBezier(bz, d);
  if (depth >= MAX_SUBDIVISION || offsetError(bz, o, d) <= OFFSET_TOLERANCE) {
    out.push(o);
    return;
  }
  offsetPiece(subBezier(bz, 0, 0.5), d, depth + 1, out);
  offsetPiece(subBezier(bz, 0.5, 1), d, depth + 1, out);
}

/** 沿原曲线取样检查：右偏 d 的半径系数 1 + d·κ 不能到 0，否则偏移线在内侧自交。 */
function flipsInside(bz: CubicBezier, d: number): boolean {
  for (let i = 0; i <= 32; i++) {
    const k = bezierCurvature(bz, i / 32);
    if (Math.abs(k) < 1e-9) continue;
    const f = 1 + d * k;
    if (f <= 0 || f / Math.abs(k) < MIN_OFFSET_RADIUS) return true;
  }
  return false;
}

/**
 * 整条线的偏移。每段用 Tiller–Hanson 近似偏移，误差超限时二分；
 * 原线相邻段在接缝处折角不超过 45° 时，两侧偏移曲线端点挪到各自切线的交点（斜接）。
 * 折角过大、内侧半径小于 1 m 时返回 null。offset 为 0 时返回原线。
 */
export function offsetPathLine(line: PathLine, offset: number): PathLine | null {
  if (offset === 0) return line;
  const groups: CubicBezier[][] = [];
  for (const bz of line.pieces) {
    if (flipsInside(bz, offset)) return null;
    const g: CubicBezier[] = [];
    offsetPiece(bz, offset, 0, g);
    groups.push(g);
  }
  for (let i = 0; i + 1 < groups.length; i++) {
    const a = groups[i]!;
    const b = groups[i + 1]!;
    const kink = signedAngle(bezierTangent(line.pieces[i]!, 1), bezierTangent(line.pieces[i + 1]!, 0));
    if (Math.abs(kink) > MAX_KINK) return null;
    const last = a[a.length - 1]!;
    const first = b[0]!;
    if (distance(last.p3, first.p0) < EPS) continue;
    const e0 = bezierTangent(last, 1);
    const e1 = bezierTangent(first, 0);
    const den = cross(e0, e1);
    const joint = Math.abs(den) < 1e-9 ? scale(add(last.p3, first.p0), 0.5) : add(last.p3, scale(e0, cross(sub(first.p0, last.p3), e1) / den));
    // 内侧交点越过控制点时把控制点收回到交点前；交点越过整段才算这一段被吃掉
    if (dot(sub(joint, last.p0), e0) <= 0 || dot(sub(first.p3, joint), e1) <= 0) return null;
    a[a.length - 1] = { ...last, p2: dot(sub(joint, last.p2), e0) > 0 ? last.p2 : sub(joint, scale(e0, distance(joint, last.p0) / 3)), p3: joint };
    b[0] = { ...first, p1: dot(sub(first.p1, joint), e1) > 0 ? first.p1 : add(joint, scale(e1, distance(first.p3, joint) / 3)), p0: joint };
  }
  const out = buildPathLine(groups.flat());
  return out.minRadius < MIN_OFFSET_RADIUS ? null : out;
}

/** 弧长 s 处（夹在 [0, 总长]）的位置和切向。 */
export function pointAtLength(line: PathLine, s: number): LinePoint {
  const i = pieceAt(line, s);
  const t = tAtLength(line.tables[i]!, s - line.starts[i]!);
  return { point: bezierPoint(line.pieces[i]!, t), tangent: bezierTangent(line.pieces[i]!, t) };
}

function pieceAt(line: PathLine, s: number): number {
  let i = line.pieces.length - 1;
  while (i > 0 && line.starts[i]! > s) i--;
  return i;
}

/** 点 p 在线上的最近点；距离相同取靠前的一段。 */
export function locateOnLine(line: PathLine, p: Vec2): LineHit {
  let bestI = 0;
  let bestT = 0;
  let bestD = Infinity;
  for (let i = 0; i < line.pieces.length; i++) {
    const t = nearestT(line.pieces[i]!, p);
    const d = distance(bezierPoint(line.pieces[i]!, t), p);
    if (d < bestD - EPS) {
      bestD = d;
      bestI = i;
      bestT = t;
    }
  }
  const bz = line.pieces[bestI]!;
  const point = bezierPoint(bz, bestT);
  const tangent = bezierTangent(bz, bestT);
  return {
    s: line.starts[bestI]! + lengthAtT(line.tables[bestI]!, bestT),
    point,
    tangent,
    distance: bestD,
    lateral: dot(sub(p, point), { x: tangent.y, y: -tangent.x }),
  };
}

/** 截取弧长 s0 到 s1 之间的一段（夹在 [0, 总长]）；s1 < s0 时方向反过来。长度为 0 时返回 null。 */
export function sliceLine(line: PathLine, s0: number, s1: number): LineSlice | null {
  const lo = Math.max(0, Math.min(s0, s1));
  const hi = Math.min(line.length, Math.max(s0, s1));
  if (hi - lo < EPS) return null;
  const pieces: CubicBezier[] = [];
  for (let i = 0; i < line.pieces.length; i++) {
    const st = line.starts[i]!;
    const a = Math.max(lo, st);
    const b = Math.min(hi, st + line.tables[i]!.totalLength);
    if (b - a < EPS) continue;
    pieces.push(subBezier(line.pieces[i]!, tAtLength(line.tables[i]!, a - st), tAtLength(line.tables[i]!, b - st)));
  }
  const ordered = s1 < s0 ? pieces.reverse().map(reverseBezier) : pieces;
  const first = ordered[0]!;
  const last = ordered[ordered.length - 1]!;
  return {
    pieces: ordered,
    length: hi - lo,
    start: { point: first.p0, tangent: bezierTangent(first, 0) },
    end: { point: last.p3, tangent: bezierTangent(last, 1) },
  };
}

/** 把两个点各自定位到线上，截取之间的一段（从 a 到 b）。 */
export function sliceLineBetween(line: PathLine, a: Vec2, b: Vec2): LineSlice | null {
  return sliceLine(line, locateOnLine(line, a).s, locateOnLine(line, b).s);
}

/** ref 所指的偏移线：路段所在道路向两端各串 maxDist 米后偏移；偏移线折叠时为 null。 */
export function parallelRefLine(view: NetworkView, ref: ParallelRef, maxDist = CHAIN_MAX_DIST): PathLine | null {
  if (!view.getSegment(ref.segmentId)) return null;
  return offsetPathLine(buildPathLine(roadChainPieces(view, ref.segmentId, maxDist)), ref.offset);
}

/**
 * 把短于 minLength 的分段并进相邻较短的一段，直到没有短段或只剩一段：两段换成一条三次贝塞尔，起点、终点和两端切向不变，
 * 控制柄长取两段弧长之和的三分之一。截取偏移线时首尾常留下很短的一截，修路时每段是一条路段，短于最短路段长度修不成。
 */
export function mergeShortPieces(pieces: readonly CubicBezier[], minLength: number): CubicBezier[] {
  const out = [...pieces];
  const lens = out.map((bz) => buildArcLengthTable(bz).totalLength);
  for (;;) {
    if (out.length < 2) return out;
    const k = lens.findIndex((l) => l < minLength);
    if (k < 0) return out;
    const j = k === 0 ? 1 : k === out.length - 1 ? k - 1 : lens[k - 1]! <= lens[k + 1]! ? k - 1 : k + 1;
    const a = Math.min(j, k);
    const first = out[a]!;
    const second = out[a + 1]!;
    const total = lens[a]! + lens[a + 1]!;
    const merged: CubicBezier = {
      p0: first.p0,
      p1: add(first.p0, scale(bezierTangent(first, 0), total / 3)),
      p2: sub(second.p3, scale(bezierTangent(second, 1), total / 3)),
      p3: second.p3,
    };
    out.splice(a, 2, merged);
    lens.splice(a, 2, buildArcLengthTable(merged).totalLength);
  }
}
