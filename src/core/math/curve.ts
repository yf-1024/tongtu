import type { Vec2 } from './types';
import {
  type ArcLengthTable,
  type CubicBezier,
  bezierCurvature,
  bezierPoint,
  bezierTangent,
  buildArcLengthTable,
  tAtLength,
} from './bezier';

// 按弧长参数化的贝塞尔曲线，外加一份自适应采样。
// 路网规划（相交、吸附）和几何推导都用它，保证同一条路段在各处算出的点完全一致。

/** 采样间距上限（米）。 */
export const MAX_SAMPLE_SPACING = 2;
/** 相邻采样点之间切向转角的上限（弧度），弯道处据此加密。 */
export const MAX_SAMPLE_TURN = 0.06;

export interface CurveFrame {
  /** 弧长。 */
  readonly s: number;
  readonly t: number;
  readonly point: Vec2;
  /** 单位切向（沿 t 增大的方向）。 */
  readonly tangent: Vec2;
}

export interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface SampledCurve {
  readonly bezier: CubicBezier;
  readonly table: ArcLengthTable;
  readonly length: number;
  /** 查找表每个节点处的累计"采样密度"，用于在任意区间内自适应地分配采样点。 */
  readonly density: Float64Array;
  /** 整条曲线的采样（弧长、点），首尾就是端点。 */
  readonly stations: readonly number[];
  readonly points: readonly Vec2[];
  /** 采样点的包围盒（不含路宽）。 */
  readonly bounds: Bounds;
  /** 最大绝对曲率（1/米）。 */
  readonly maxCurvature: number;
}

export function buildSampledCurve(bezier: CubicBezier): SampledCurve {
  const table = buildArcLengthTable(bezier);
  const n = table.ts.length - 1;
  const density = new Float64Array(n + 1);
  let acc = 0;
  let maxK = 0;
  for (let i = 1; i <= n; i++) {
    const t0 = table.ts[i - 1]!;
    const t1 = table.ts[i]!;
    // 取区间两端和中点的最大曲率，宁可多采样
    const k = Math.max(
      Math.abs(bezierCurvature(bezier, t0)),
      Math.abs(bezierCurvature(bezier, (t0 + t1) / 2)),
      Math.abs(bezierCurvature(bezier, t1)),
    );
    if (k > maxK) maxK = k;
    const rho = Math.max(1 / MAX_SAMPLE_SPACING, k / MAX_SAMPLE_TURN);
    acc += rho * (table.lengths[i]! - table.lengths[i - 1]!);
    density[i] = acc;
  }
  const partial = { bezier, table, length: table.totalLength, density };
  const stations = stationsIn(partial, 0, table.totalLength);
  const points = stations.map((s) => bezierPoint(bezier, tAtLength(table, s)));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    ...partial,
    stations,
    points,
    bounds: { minX, minY, maxX, maxY },
    maxCurvature: maxK,
  };
}

/** 弧长 s 处的位置和切向（s 夹到 [0, 长度]）。 */
export function frameAt(curve: Pick<SampledCurve, 'bezier' | 'table'>, s: number): CurveFrame {
  const t = tAtLength(curve.table, s);
  return { s, t, point: bezierPoint(curve.bezier, t), tangent: bezierTangent(curve.bezier, t) };
}

/**
 * 曲线的转角总量（弧度，非负）：切向沿曲线转过的角度和，相当于圆曲线的圆心角。
 * 直线为 0，S 形曲线是两段方向相反之和（不是净转角），用来和规范里的"平曲线"长度对照（M5-P65）。
 * 采样点的转角上限是 MAX_SAMPLE_TURN，逐段累加足够精确。
 */
export function turningAngle(curve: Pick<SampledCurve, 'bezier' | 'table' | 'stations'>): number {
  let total = 0;
  let prev = bezierTangent(curve.bezier, 0);
  for (let i = 1; i < curve.stations.length; i++) {
    const t = tAtLength(curve.table, curve.stations[i]!);
    const cur = bezierTangent(curve.bezier, t);
    total += Math.abs(Math.atan2(prev.x * cur.y - prev.y * cur.x, prev.x * cur.x + prev.y * cur.y));
    prev = cur;
  }
  return total;
}

/**
 * 区间 [s0, s1] 内的采样弧长，含两端。
 * 采样间距 ≤ MAX_SAMPLE_SPACING，弯道处按曲率加密，使相邻点的转角 ≤ MAX_SAMPLE_TURN。
 */
export function stationsIn(
  curve: Pick<SampledCurve, 'table' | 'density' | 'length'>,
  s0: number,
  s1: number,
): number[] {
  if (s1 <= s0) return [s0, s1];
  const d0 = densityAt(curve, s0);
  const d1 = densityAt(curve, s1);
  const n = Math.max(1, Math.ceil(d1 - d0 - 1e-9));
  const out: number[] = [s0];
  for (let k = 1; k < n; k++) out.push(lengthAtDensity(curve, d0 + ((d1 - d0) * k) / n));
  out.push(s1);
  return out;
}

function densityAt(curve: Pick<SampledCurve, 'table' | 'density'>, s: number): number {
  const L = curve.table.lengths;
  const D = curve.density;
  const last = L.length - 1;
  if (s <= 0) return 0;
  if (s >= L[last]!) return D[last]!;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (L[m]! <= s) lo = m;
    else hi = m;
  }
  const span = L[hi]! - L[lo]!;
  const u = span > 0 ? (s - L[lo]!) / span : 0;
  return D[lo]! + (D[hi]! - D[lo]!) * u;
}

function lengthAtDensity(curve: Pick<SampledCurve, 'table' | 'density'>, d: number): number {
  const L = curve.table.lengths;
  const D = curve.density;
  const last = D.length - 1;
  if (d <= 0) return 0;
  if (d >= D[last]!) return L[last]!;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (D[m]! <= d) lo = m;
    else hi = m;
  }
  const span = D[hi]! - D[lo]!;
  const u = span > 0 ? (d - D[lo]!) / span : 0;
  return L[lo]! + (L[hi]! - L[lo]!) * u;
}
