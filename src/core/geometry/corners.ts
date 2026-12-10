import type { Vec2 } from '../math/types';
import { pushDistinct } from '../math/polygon';
import { offsetPolyline, segmentIntersection } from '../math/polyline';
import { cross, dot, neg, normalize, normalizeAngle, sub } from '../math/vec';
import {
  CORNER_MIN_LENGTH,
  CORNER_SAMPLE_SPACING,
  CORNER_SAMPLE_TURN,
  CORNER_STRAIGHT_ANGLE,
  CROSSWALK_OFFSET,
  CROSSWALK_SETBACK,
  RING_CROSSWALK_SETBACK,
  CROSSWALK_SETBACK_MAX_EXTRA,
  CROSSWALK_SETBACK_STEP,
  crosswalkWidthFor,
  curbRadius,
} from './constants';
import { bezierPoint } from '../math/bezier';
import { blendCurve, endFrame, endStation, lateralPoint, sampleBezier } from './frames';
import { sampleStations } from './segment';
import { frameAt } from '../math/curve';
import type { ArmContext } from './junctionArms';

// ≥ 3 条臂的路口的转角路缘弧和人行横道位置（docs/modules/geometry.md"转角路缘弧与端口位置"）。
// 坐标：station 是沿臂离节点的中心线弧长；"左、右"按离开节点的方向看。

// ---------- 臂的边缘线 ----------

export interface EdgeLine {
  readonly points: Vec2[];
  /** 每个顶点对应的离开节点的中心线弧长。 */
  readonly dist: number[];
}

const EXTENSION = 1e4;

/**
 * 臂的一条边缘线（offsetPolyline 的偏移，离开方向看向右为正），从节点向外，只取到 limit 附近，末端沿切向延长很远；
 * 起点也沿切向向节点后方延长（dist < 0）。
 * 延长段用来判断"需要的退让超过上限"：交点落在延长段上就说明路段太短。宽窄不同的两条臂斜着相接时，宽路的边缘线
 * 要延长穿过节点才能与窄路的边缘相交，那个交点决定了渐变段的长度。
 */
export function edgeLine(arm: ArmContext, offset: number, limit: number): EdgeLine {
  const { curve } = arm;
  const st = curve.stations;
  const pts = curve.points;
  const n = st.length;
  const center: Vec2[] = [];
  const dist: number[] = [];
  if (arm.end === 'start') {
    for (let i = 0; i < n; i++) {
      center.push(pts[i]!);
      dist.push(st[i]!);
      if (st[i]! >= limit) break;
    }
  } else {
    const L = curve.length;
    for (let i = n - 1; i >= 0; i--) {
      center.push(pts[i]!);
      dist.push(L - st[i]!);
      if (L - st[i]! >= limit) break;
    }
  }
  const edge = offsetPolyline(center, offset);
  const k = edge.length;
  const a = edge[k - 2]!;
  const b = edge[k - 1]!;
  const d = normalize({ x: b.x - a.x, y: b.y - a.y });
  edge.push({ x: b.x + d.x * EXTENSION, y: b.y + d.y * EXTENSION });
  dist.push(dist[dist.length - 1]! + EXTENSION);
  const e0 = edge[0]!;
  const e1 = edge[1]!;
  const d0 = normalize({ x: e1.x - e0.x, y: e1.y - e0.y });
  edge.unshift({ x: e0.x - d0.x * EXTENSION, y: e0.y - d0.y * EXTENSION });
  dist.unshift(-EXTENSION);
  return { points: edge, dist };
}

/** 取臂的边缘线；同一路口布局里同一条边缘会被多处读到，用 edgeLineMemo 只算一次。 */
export type EdgeLineOf = (arm: ArmContext, offset: number, limit: number) => EdgeLine;

/** 按（臂、偏移、上限）缓存的 edgeLine，只在一次路口布局计算里用；返回的边缘线是共享的，调用方不得修改。 */
export function edgeLineMemo(): EdgeLineOf {
  const memo = new Map<ArmContext, Map<string, EdgeLine>>();
  return (arm, offset, limit) => {
    let byArm = memo.get(arm);
    if (!byArm) {
      byArm = new Map();
      memo.set(arm, byArm);
    }
    const key = `${offset}|${limit}`;
    let e = byArm.get(key);
    if (!e) {
      e = edgeLine(arm, offset, limit);
      byArm.set(key, e);
    }
    return e;
  };
}

/** 臂的外边缘（含人行道）、车行道边缘在 edgeLine 里的偏移。 */
export const outerOffset = (arm: ArmContext, side: 'left' | 'right'): number => (side === 'left' ? -arm.halfWidth : arm.halfWidth);
export function carriageOffset(arm: ArmContext, side: 'left' | 'right'): number {
  // carriageLeftOffset 是路段自身坐标系的偏移；end 端的折线反向，向右为正的方向也反过来
  const off = side === 'left' ? arm.carriageLeftOffset : arm.carriageRightOffset;
  return arm.end === 'start' ? off : -off;
}

export interface EdgeHits {
  /** 两条边缘都在节点外侧（正常的转角）。 */
  forward: { da: number; db: number } | null;
  /** 一侧在节点外、另一侧在延长线上。 */
  mixed: { da: number; db: number } | null;
}

/** 两条边缘线的全部交点，da、db 是交点在各自边缘线上对应的中心线距离（负数 = 落在节点后方的延长线上）。 */
function allHits(a: EdgeLine, b: EdgeLine): { da: number; db: number }[] {
  const out: { da: number; db: number }[] = [];
  const pa = a.points;
  const pb = b.points;
  for (let i = 0; i < pa.length - 1; i++) {
    const a0 = pa[i]!;
    const a1 = pa[i + 1]!;
    const minX = Math.min(a0.x, a1.x);
    const maxX = Math.max(a0.x, a1.x);
    const minY = Math.min(a0.y, a1.y);
    const maxY = Math.max(a0.y, a1.y);
    for (let j = 0; j < pb.length - 1; j++) {
      const b0 = pb[j]!;
      const b1 = pb[j + 1]!;
      if (Math.max(b0.x, b1.x) < minX || Math.min(b0.x, b1.x) > maxX) continue;
      if (Math.max(b0.y, b1.y) < minY || Math.min(b0.y, b1.y) > maxY) continue;
      const hit = segmentIntersection(a0, a1, b0, b1);
      if (hit === null || hit.kind !== 'point') continue;
      out.push({ da: a.dist[i]! + (a.dist[i + 1]! - a.dist[i]!) * hit.u, db: b.dist[j]! + (b.dist[j + 1]! - b.dist[j]!) * hit.v });
    }
  }
  return out;
}

/** 两条边缘线的交点，按类别各取距离最小的。 */
export function edgeIntersection(a: EdgeLine, b: EdgeLine): EdgeHits {
  const out: EdgeHits = { forward: null, mixed: null };
  for (const { da, db } of allHits(a, b)) {
    if (da >= 0 && db >= 0) {
      if (out.forward === null || da + db < out.forward.da + out.forward.db) out.forward = { da, db };
    } else if (da >= 0 || db >= 0) {
      const m = Math.max(da, db);
      if (out.mixed === null || m < Math.max(out.mixed.da, out.mixed.db)) out.mixed = { da, db };
    }
  }
  return out;
}

// ---------- 转角路缘弧 ----------

/** 转角 c（臂 c 的左侧到臂 c+1 的右侧）的路缘弧：半径和弧两端离各自节点的距离。 */
export interface CornerCurb {
  readonly radius: number;
  /** 弧起点在臂 c 上离节点的距离。 */
  readonly from: number;
  /** 弧终点在臂 c+1 上离节点的距离。 */
  readonly to: number;
}

/** 臂这一侧车行道外面有人行道（最外侧人行道内缘不是路面外缘）。 */
export function hasWalk(arm: ArmContext, side: 'left' | 'right'): boolean {
  return side === 'left' ? arm.outerLeftOffset !== arm.carriageLeftOffset : arm.outerRightOffset !== arm.carriageRightOffset;
}

/** 臂在离开方向的这一侧（车行道以内）有没有非机动车道。 */
function hasBikeLane(arm: ArmContext, side: 'left' | 'right'): boolean {
  // 离开方向的左侧：start 端是路段左侧（偏移为负），end 端是路段右侧
  const segLeft = (side === 'left') === (arm.end === 'start');
  return arm.spans.some((sp) => sp.element.kind === 'lane' && sp.element.use === 'bike' && (segLeft ? sp.right <= 0 : sp.left >= 0));
}

/**
 * 每个转角的路缘弧（与 arms 对应，转角 c 在臂 c 与臂 c+1 之间）。两条车行道边缘在节点前方相交、夹角小于 π − CORNER_STRAIGHT_ANGLE
 * 且两条臂这一侧都有人行道才有弧；弧从交点往两条臂各量切线长 R / tan(夹角/2)，R 按 curbRadius（两条臂在这一侧都有非机动车道时取有非机动车道一列）。
 */
export function cornerCurbs(arms: readonly ArmContext[], limits: readonly number[], edgeOf: EdgeLineOf = edgeLine): (CornerCurb | null)[] {
  const n = arms.length;
  return arms.map((a, i) => {
    const j = (i + 1) % n;
    const b = arms[j]!;
    const gap = normalizeAngle(b.angle - a.angle);
    if (gap <= 1e-6 || gap >= Math.PI - CORNER_STRAIGHT_ANGLE) return null;
    // 路缘石转角只在两条臂这一侧都有人行道时成立；匝道、快速路一侧没有人行道，按端口到端口圆角
    if (!hasWalk(a, 'left') || !hasWalk(b, 'right')) return null;
    const hit = edgeIntersection(edgeOf(a, carriageOffset(a, 'left'), limits[i]!), edgeOf(b, carriageOffset(b, 'right'), limits[j]!)).forward;
    if (!hit) return null;
    const radius = curbRadius(Math.max(a.crossSection.speedLimitKmh, b.crossSection.speedLimitKmh), hasBikeLane(a, 'left') && hasBikeLane(b, 'right'));
    const tangent = radius / Math.tan(gap / 2);
    return { radius, from: hit.da + tangent, to: hit.db + tangent };
  });
}

// ---------- 人行横道位置与端口 ----------

/**
 * 每条臂横道带靠路口一侧的边离节点的距离，取下面两者较大的：
 * - 相交道路（左右相邻、夹角小于 π − CORNER_STRAIGHT_ANGLE 的臂）朝向本臂一侧的车行道边缘沿切向延长，与本臂两侧车行道边缘
 *   相交，离节点较远的交点再加 CROSSWALK_SETBACK；
 * - 两侧转角路缘弧离节点最近的点（沿臂在节点处的方向量）：横道两端要落在路缘上。直角、钝角转角这一项不大于前一项，
 *   锐角转角的弧离节点远，横道要退到弧上。
 * 没有相交道路时为 0。
 */
export function crosswalkSetbacks(
  arms: readonly ArmContext[],
  limits: readonly number[],
  curbs: readonly (CornerCurb | null)[],
  edgeOf: EdgeLineOf = edgeLine,
  ringEdges?: (number | null)[],
): number[] {
  const n = arms.length;
  return arms.map((a, i) => {
    const own = (['left', 'right'] as const).map((s) => edgeOf(a, carriageOffset(a, s), limits[i]!));
    // 每个相交道路给出的位置 = 路缘石延长线交点 + 后退距离；环道的后退距离是 RING_CROSSWALK_SETBACK
    let reach = -Infinity;
    // 环道路缘石延长线的交点离节点的距离（环岛进口臂用来画分向岛导流线）
    let ringFar = -Infinity;
    for (const [k, side, gapOf] of [
      [(i + 1) % n, 'right', (o: ArmContext) => normalizeAngle(o.angle - a.angle)],
      [(i + n - 1) % n, 'left', (o: ArmContext) => normalizeAngle(a.angle - o.angle)],
    ] as const) {
      if (k === i) continue;
      const o = arms[k]!;
      const gap = gapOf(o);
      if (gap <= 1e-6 || gap >= Math.PI - CORNER_STRAIGHT_ANGLE) continue;
      const curb = straightLine(edgeOf(o, carriageOffset(o, side), limits[k]!));
      const ring = o.segment.ring !== undefined && a.segment.ring === undefined;
      for (const e of own) {
        for (const h of allHits(e, curb)) {
          reach = Math.max(reach, h.da + (ring ? RING_CROSSWALK_SETBACK : CROSSWALK_SETBACK));
          if (ring) ringFar = Math.max(ringFar, h.da);
        }
      }
    }
    if (!Number.isFinite(reach)) return 0;
    if (ringEdges) ringEdges[i] = Number.isFinite(ringFar) ? ringFar : null;
    const base = armPoint(a, 0, 0);
    for (const c of [i, (i + n - 1) % n]) {
      const curb = curbs[c];
      if (!curb) continue;
      const arc = curbArc(arms[c]!, arms[(c + 1) % n]!, curb);
      reach = Math.max(reach, Math.min(...arc.map((p) => dot(sub(p, base.point), base.outward))));
    }
    return Math.max(0, reach);
  });
}

/** 相交道路的路缘石延长线：臂这一侧车行道边缘 e 在节点处的切线（两头都延长很远）。 */
function straightLine(e: EdgeLine): EdgeLine {
  // edgeLine 的第 1、2 点是节点处的边缘点和它的下一个采样点
  const p = e.points[1]!;
  const d = normalize(sub(e.points[2]!, p));
  return {
    points: [
      { x: p.x - d.x * EXTENSION, y: p.y - d.y * EXTENSION },
      { x: p.x + d.x * EXTENSION, y: p.y + d.y * EXTENSION },
    ],
    dist: [-EXTENSION, EXTENSION],
  };
}

/** 端口离节点的距离由横道带位置反推：横道带靠路口一侧的边 + 人行横道宽 + CROSSWALK_OFFSET（crossings.ts）。 */
export function crosswalkPort(arms: readonly ArmContext[], i: number, setback: number): number {
  return setback + crosswalkWidthFor(arms[i]!.crossSection.roadClass) + CROSSWALK_OFFSET;
}

// ---------- 转角的形状 ----------

/** 臂上离节点 station 处、横向偏移 offset（路段自身坐标系）的点，和离开节点的方向。 */
function armPoint(arm: ArmContext, station: number, offset: number): { point: Vec2; outward: Vec2 } {
  const f = endFrame(arm.curve, arm.end, station);
  return { point: lateralPoint(f, offset, null), outward: arm.end === 'start' ? f.tangent : neg(f.tangent) };
}

/** 有路缘弧的转角的 CornerShape.inner：臂 a 端口沿边缘到弧起点、弧、臂 b 弧终点沿边缘到端口，去掉相邻重复点。 */
function curbInner(aRun: readonly Vec2[], arc: readonly Vec2[], bRun: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const part of [aRun, arc, bRun]) for (const p of part) pushDistinct(out, p);
  return out;
}

/** 一个转角的路缘、外缘和人行道转角。 */
export interface CornerShape {
  /** 车行道边缘：臂 a 端口的车行道左缘点 →（沿臂到弧起点）→ 弧 →（沿臂 b 到端口）→ 臂 b 端口的车行道右缘点。 */
  readonly inner: Vec2[];
  /** 外缘（街坊红线）：臂 a 这一侧路段最外条带的起点 → … → 臂 b 的。 */
  readonly outer: Vec2[];
  /** 人行道转角的环（外缘 + 路缘反向，未定方向）；两条臂这一侧都没有人行道时为 null。 */
  readonly ring: Vec2[] | null;
  /** 两条臂这一侧路段最外条带起点离节点的距离：有人行道且弧起点在端口外时是弧起点，否则是端口。 */
  readonly startA: number;
  readonly startB: number;
}

/**
 * 转角 a（左侧）→ b（右侧）的形状；aWalk、bWalk 是两条臂这一侧有没有人行道。curb 为 null 时是端口到端口的圆角
 *（2 条臂的路口、直行贯通的一侧）。转角曲线用 blendCurve + sampleBezier，沿臂的边缘用 edgeRun（与路段几何逐点相同）。
 */
export function cornerShape(
  a: ArmContext,
  cutA: number,
  aWalk: boolean,
  b: ArmContext,
  cutB: number,
  bWalk: boolean,
  curb: CornerCurb | null,
  aBreaks: readonly number[] = [],
  bBreaks: readonly number[] = [],
): CornerShape {
  const sample = (p: { point: Vec2; outward: Vec2 }, q: { point: Vec2; outward: Vec2 }) =>
    sampleBezier(blendCurve(p.point, neg(p.outward), q.point, q.outward), CORNER_SAMPLE_SPACING, CORNER_SAMPLE_TURN);
  const aInner = (s: number) => armPoint(a, s, a.carriageLeftOffset);
  const aOuter = (s: number) => armPoint(a, s, a.outerLeftOffset);
  const bInner = (s: number) => armPoint(b, s, b.carriageRightOffset);
  const bOuter = (s: number) => armPoint(b, s, b.outerRightOffset);
  const join = (...parts: Vec2[][]) => {
    const out: Vec2[] = [];
    for (const part of parts) for (const p of part) pushDistinct(out, p);
    return out;
  };
  const walk = aWalk || bWalk;
  if (!curb) {
    const inner = sample(aInner(cutA), bInner(cutB));
    const outer = sample(aOuter(cutA), bOuter(cutB));
    return { inner, outer, ring: walk ? join(outer, [...inner].reverse()) : null, startA: cutA, startB: cutB };
  }
  const { startA, startB } = cornerStarts(cutA, aWalk, cutB, bWalk, curb);
  const arc = curbArc(a, b, curb);
  const outerArc = sample(aOuter(curb.from), bOuter(curb.to));
  // 端口、人行道起点与弧端点之间沿臂的边缘走：臂是弯道时直线弦会压进路段路面
  const aIn = (s0: number, s1: number) => edgeRun(a, a.carriageLeftOffset, s0, s1, aBreaks);
  const aOut = (s0: number, s1: number) => edgeRun(a, a.outerLeftOffset, s0, s1, aBreaks);
  const bIn = (s0: number, s1: number) => edgeRun(b, b.carriageRightOffset, s0, s1, bBreaks);
  const bOut = (s0: number, s1: number) => edgeRun(b, b.outerRightOffset, s0, s1, bBreaks);
  const inner = curbInner(aIn(cutA, curb.from), arc, bIn(curb.to, cutB));
  const outer = join(aOut(startA, curb.from), outerArc, bOut(curb.to, startB));
  // 没有人行道的一侧外缘就是路缘，环在弧的端点处闭合
  const ring = walk
    ? join(
        aWalk ? aOut(startA, curb.from) : [],
        outerArc,
        bWalk ? [...bOut(curb.to, startB), ...bIn(startB, curb.to)] : [],
        [...arc].reverse(),
        aWalk ? aIn(curb.from, startA) : [],
      )
    : null;
  return { inner, outer, ring, startA, startB };
}

/**
 * 臂上横向偏移 offset 的边缘从离节点 s0 到 s1 的折线。采样点与路段几何相同（segment.ts 的 sampleStations，
 * breaks 是这一端路段的分段点，离节点的距离），路口边界与路段边缘逐点重合，不会互相压到。
 */
function edgeRun(arm: ArmContext, offset: number, s0: number, s1: number, breaks: readonly number[]): Vec2[] {
  const u0 = endStation(arm.curve, arm.end, s0);
  const u1 = endStation(arm.curve, arm.end, s1);
  if (Math.abs(u1 - u0) < 1e-9) return [lateralPoint(frameAt(arm.curve, u0), offset, null)];
  const us = sampleStations(arm.curve, Math.min(u0, u1), Math.max(u0, u1), breaks.map((d) => endStation(arm.curve, arm.end, d)));
  if (u0 > u1) us.reverse();
  return us.map((u) => lateralPoint(frameAt(arm.curve, u), offset, null));
}

/** 转角 a → b 两条臂这一侧路段最外条带起点离节点的距离（CornerShape 的 startA、startB）。 */
export function cornerStarts(cutA: number, aWalk: boolean, cutB: number, bWalk: boolean, curb: CornerCurb | null): { startA: number; startB: number } {
  if (!curb) return { startA: cutA, startB: cutB };
  return { startA: aWalk ? Math.max(cutA, curb.from) : cutA, startB: bWalk ? Math.max(cutB, curb.to) : cutB };
}

/** 转角 a → b 的路缘弧（车行道边缘上，从臂 a 的弧起点到臂 b 的）。 */
function curbArc(a: ArmContext, b: ArmContext, curb: CornerCurb): Vec2[] {
  const p = armPoint(a, curb.from, a.carriageLeftOffset);
  const q = armPoint(b, curb.to, b.carriageRightOffset);
  return sampleBezier(blendCurve(p.point, neg(p.outward), q.point, q.outward), CORNER_SAMPLE_SPACING, CORNER_SAMPLE_TURN);
}

/** 转角路缘弧（没有弧时是端口到端口的圆角）的中点：贝塞尔参数 0.5 处。 */
export function cornerMid(a: ArmContext, cutA: number, b: ArmContext, cutB: number, curb: CornerCurb | null): Vec2 {
  const p = armPoint(a, curb ? curb.from : cutA, a.carriageLeftOffset);
  const q = armPoint(b, curb ? curb.to : cutB, b.carriageRightOffset);
  return bezierPoint(blendCurve(p.point, neg(p.outward), q.point, q.outward), 0.5);
}

/**
 * 人行横道远边的横线与转角路缘 inner 第一次相交处沿 inner 的弧长；fromEnd 为真时从 inner 末端往回找，
 * 返回值仍按从起点量。没有交点时为 null。
 */
function crossingAt(inner: readonly Vec2[], origin: Vec2, along: Vec2, fromEnd: boolean): number | null {
  const n = inner.length;
  const step = (k: number) => Math.hypot(inner[k + 1]!.x - inner[k]!.x, inner[k + 1]!.y - inner[k]!.y);
  for (let m = 0; m < n - 1; m++) {
    const k = fromEnd ? n - 2 - m : m;
    const p = inner[k]!;
    const e = sub(inner[k + 1]!, p);
    // 直线 origin + t·along 与线段 p + s·e 的交点：两边与 along 叉乘消去 t，得 s = cross(origin − p, along) / cross(e, along)
    const den = cross(e, along);
    if (Math.abs(den) < 1e-12) continue;
    const s = cross(sub(origin, p), along) / den;
    if (s < 0 || s > 1) continue;
    // 弧长只在找到交点后累加到交点为止：这个函数在加大后退距离的循环里对每个转角反复调用
    let acc = 0;
    for (let q = 0; q < k; q++) acc += step(q);
    return acc + (acc + step(k) - acc) * s;
  }
  return null;
}

/**
 * 相邻两条人行横道之间沿转角路缘的长度：两条臂人行横道远边的横线与转角路缘的交点之间的弧长。
 * 交点顺序反了（两条横线在路缘之前就交叉）时为负；找不到交点时为 Infinity（这个转角不限制）。
 */
export function cornerLength(a: ArmContext, setbackA: number, b: ArmContext, setbackB: number, shape: Pick<CornerShape, 'inner'>): number {
  const lineOf = (arm: ArmContext, setback: number) => {
    const f = endFrame(arm.curve, arm.end, setback);
    return { origin: f.point, along: { x: -f.tangent.y, y: f.tangent.x } };
  };
  const la = lineOf(a, setbackA);
  const lb = lineOf(b, setbackB);
  const sa = crossingAt(shape.inner, la.origin, la.along, false);
  const sb = crossingAt(shape.inner, lb.origin, lb.along, true);
  if (sa === null || sb === null) return Infinity;
  return sb - sa;
}

/**
 * 按转角部分不小于 CORNER_MIN_LENGTH 加大后退距离：两条臂都画人行横道（hasCrosswalk）的转角不够长时，两条臂的后退距离
 * 同时加 CROSSWALK_SETBACK_STEP，直到够长或加满 CROSSWALK_SETBACK_MAX_EXTRA。转角长度按横道带随端口所在的实际位置量。返回加大后的后退距离。
 */
export function widenCorners(
  arms: readonly ArmContext[],
  setbacks: readonly number[],
  curbs: readonly (CornerCurb | null)[],
  portOf: (i: number, setback: number) => number,
  hasCrosswalk: readonly boolean[],
): number[] {
  const n = arms.length;
  const out = [...setbacks];
  const maxOf = setbacks.map((s) => s + CROSSWALK_SETBACK_MAX_EXTRA);
  // 横道带实际的位置：端口由路面不重叠所需的退让决定时，横道带随端口外移，比后退距离远
  const drawnAt = (i: number) => portOf(i, out[i]!) - (crosswalkPort(arms, i, out[i]!) - out[i]!);
  // 转角长度只取决于两条臂的后退距离：每轮只有加了一步的臂相邻的转角要重算，其余沿用上一轮的结果。
  // 转角路缘（cornerShape 的 inner）里弧不随后退距离变，沿臂的两段按端口位置缓存（端口常由路面不重叠所需的退让决定，不随后退距离变）
  const lengths = new Map<number, { a: number; b: number; ok: boolean }>();
  const arcs = new Map<number, Vec2[]>();
  const runs = new Map<string, Vec2[]>();
  const run = (key: string, make: () => Vec2[]) => {
    let r = runs.get(key);
    if (!r) {
      r = make();
      runs.set(key, r);
    }
    return r;
  };
  const longEnough = (i: number, j: number, curb: CornerCurb): boolean => {
    const last = lengths.get(i);
    if (last && last.a === out[i] && last.b === out[j]) return last.ok;
    const a = arms[i]!;
    const b = arms[j]!;
    const cutA = portOf(i, out[i]!);
    const cutB = portOf(j, out[j]!);
    let arc = arcs.get(i);
    if (!arc) {
      arc = curbArc(a, b, curb);
      arcs.set(i, arc);
    }
    const inner = curbInner(
      run(`${i}a${cutA}`, () => edgeRun(a, a.carriageLeftOffset, cutA, curb.from, [])),
      arc,
      run(`${i}b${cutB}`, () => edgeRun(b, b.carriageRightOffset, curb.to, cutB, [])),
    );
    const ok = cornerLength(a, drawnAt(i), b, drawnAt(j), { inner }) >= CORNER_MIN_LENGTH - 1e-9;
    lengths.set(i, { a: out[i]!, b: out[j]!, ok });
    return ok;
  };
  // 每一轮先按当前后退距离找出全部不够长的转角，再把涉及的臂同时加一步，结果与臂的编号顺序无关（对称的路口结果对称）
  for (let guard = 0; guard <= CROSSWALK_SETBACK_MAX_EXTRA / CROSSWALK_SETBACK_STEP + 1; guard++) {
    const grow = new Set<number>();
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const curb = curbs[i];
      if (!curb || !hasCrosswalk[i] || !hasCrosswalk[j]) continue;
      if (longEnough(i, j, curb)) continue;
      for (const k of [i, j]) if (out[k]! + CROSSWALK_SETBACK_STEP <= maxOf[k]! + 1e-9) grow.add(k);
    }
    if (grow.size === 0) break;
    for (const k of grow) out[k] = out[k]! + CROSSWALK_SETBACK_STEP;
  }
  return out;
}
