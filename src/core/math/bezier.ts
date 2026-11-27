import type { Vec2 } from './types';
import { add, cross, length, lerp, sub } from './vec';

/** 三次贝塞尔曲线：p0 起点，p1、p2 控制点，p3 终点。 */
export interface CubicBezier {
  readonly p0: Vec2;
  readonly p1: Vec2;
  readonly p2: Vec2;
  readonly p3: Vec2;
}

export function cubic(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2): CubicBezier {
  return { p0, p1, p2, p3 };
}

/** 直线：控制点放在三等分点，这样参数 t 与弧长成正比。 */
export function straightBezier(a: Vec2, b: Vec2): CubicBezier {
  return { p0: a, p1: lerp(a, b, 1 / 3), p2: lerp(a, b, 2 / 3), p3: b };
}

/** 二次贝塞尔（控制点 q）精确升阶为三次。 */
export function quadraticToCubic(a: Vec2, q: Vec2, b: Vec2): CubicBezier {
  return {
    p0: a,
    p1: { x: a.x + (2 / 3) * (q.x - a.x), y: a.y + (2 / 3) * (q.y - a.y) },
    p2: { x: b.x + (2 / 3) * (q.x - b.x), y: b.y + (2 / 3) * (q.y - b.y) },
    p3: b,
  };
}

export function bezierPoint(c: CubicBezier, t: number): Vec2 {
  const u = 1 - t;
  const b0 = u * u * u;
  const b1 = 3 * u * u * t;
  const b2 = 3 * u * t * t;
  const b3 = t * t * t;
  return {
    x: b0 * c.p0.x + b1 * c.p1.x + b2 * c.p2.x + b3 * c.p3.x,
    y: b0 * c.p0.y + b1 * c.p1.y + b2 * c.p2.y + b3 * c.p3.y,
  };
}

/** 一阶导数 B'(t)。 */
export function bezierDerivative(c: CubicBezier, t: number): Vec2 {
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const d = 3 * t * t;
  return {
    x: a * (c.p1.x - c.p0.x) + b * (c.p2.x - c.p1.x) + d * (c.p3.x - c.p2.x),
    y: a * (c.p1.y - c.p0.y) + b * (c.p2.y - c.p1.y) + d * (c.p3.y - c.p2.y),
  };
}

/** 二阶导数 B''(t)。 */
export function bezierSecondDerivative(c: CubicBezier, t: number): Vec2 {
  const u = 1 - t;
  return {
    x: 6 * u * (c.p2.x - 2 * c.p1.x + c.p0.x) + 6 * t * (c.p3.x - 2 * c.p2.x + c.p1.x),
    y: 6 * u * (c.p2.y - 2 * c.p1.y + c.p0.y) + 6 * t * (c.p3.y - 2 * c.p2.y + c.p1.y),
  };
}

/**
 * 单位切向。导数为零（控制点与端点重合）时退化到用相邻控制点的方向，
 * 保证路段端点处总有确定的方向。
 */
export function bezierTangent(c: CubicBezier, t: number): Vec2 {
  const d = bezierDerivative(c, t);
  const len = length(d);
  if (len > 1e-9) return { x: d.x / len, y: d.y / len };
  // 端点处导数为零时，方向由更远的控制点决定
  const fallback = t < 0.5 ? sub(c.p2, c.p0) : sub(c.p3, c.p1);
  const fl = length(fallback);
  if (fl > 1e-12) return { x: fallback.x / fl, y: fallback.y / fl };
  const chord = sub(c.p3, c.p0);
  const cl = length(chord);
  return cl > 0 ? { x: chord.x / cl, y: chord.y / cl } : { x: 1, y: 0 };
}

/** 有符号曲率，逆时针弯为正。 */
export function bezierCurvature(c: CubicBezier, t: number): number {
  const d1 = bezierDerivative(c, t);
  const d2 = bezierSecondDerivative(c, t);
  const sp = length(d1);
  if (sp < 1e-9) return 0;
  return cross(d1, d2) / (sp * sp * sp);
}

/** de Casteljau 分割，返回 [0, t] 和 [t, 1] 两段，形状与原曲线完全一致。 */
export function splitBezier(c: CubicBezier, t: number): [CubicBezier, CubicBezier] {
  const p01 = lerp(c.p0, c.p1, t);
  const p12 = lerp(c.p1, c.p2, t);
  const p23 = lerp(c.p2, c.p3, t);
  const p012 = lerp(p01, p12, t);
  const p123 = lerp(p12, p23, t);
  const mid = lerp(p012, p123, t);
  return [
    { p0: c.p0, p1: p01, p2: p012, p3: mid },
    { p0: mid, p1: p123, p2: p23, p3: c.p3 },
  ];
}

/**
 * 在多个参数处（升序、在 (0,1) 内）一次性分割，返回 ts.length + 1 段。
 */
export function splitBezierMulti(c: CubicBezier, ts: readonly number[]): CubicBezier[] {
  const out: CubicBezier[] = [];
  let rest = c;
  let consumed = 0;
  for (const t of ts) {
    const local = (t - consumed) / (1 - consumed);
    const [a, b] = splitBezier(rest, local);
    out.push(a);
    rest = b;
    consumed = t;
  }
  out.push(rest);
  return out;
}

/** 取 [t0, t1]（t0 < t1）一段，与原曲线逐点重合。 */
export function subBezier(c: CubicBezier, t0: number, t1: number): CubicBezier {
  if (t0 <= 0 && t1 >= 1) return c;
  const parts = splitBezierMulti(
    c,
    [t0, t1].filter((t) => t > 0 && t < 1),
  );
  return t0 > 0 ? parts[1]! : parts[0]!;
}

export function reverseBezier(c: CubicBezier): CubicBezier {
  return { p0: c.p3, p1: c.p2, p2: c.p1, p3: c.p0 };
}

/** 平移端点时同步平移相邻控制点，保持端点切向不变（用于把分割点对齐到节点）。 */
export function moveBezierStart(c: CubicBezier, p: Vec2): CubicBezier {
  const d = sub(p, c.p0);
  return { p0: p, p1: add(c.p1, d), p2: c.p2, p3: c.p3 };
}

export function moveBezierEnd(c: CubicBezier, p: Vec2): CubicBezier {
  const d = sub(p, c.p3);
  return { p0: c.p0, p1: c.p1, p2: add(c.p2, d), p3: p };
}

export function controlPolygonLength(c: CubicBezier): number {
  return length(sub(c.p1, c.p0)) + length(sub(c.p2, c.p1)) + length(sub(c.p3, c.p2));
}

// 5 点 Gauss-Legendre 积分节点和权重（区间 [-1, 1]）
const GL_X = [0, -0.5384693101056831, 0.5384693101056831, -0.906179845938664, 0.906179845938664];
const GL_W = [0.5688888888888889, 0.47862867049936647, 0.47862867049936647, 0.23692688505618908, 0.23692688505618908];

/** ∫_{ta}^{tb} |B'(t)| dt，5 点高斯积分。 */
export function bezierArcLength(c: CubicBezier, ta: number, tb: number): number {
  const half = (tb - ta) / 2;
  const mid = (ta + tb) / 2;
  let sum = 0;
  for (let i = 0; i < 5; i++) {
    sum += GL_W[i]! * length(bezierDerivative(c, mid + half * GL_X[i]!));
  }
  return sum * half;
}

/**
 * 弧长查找表：t 均匀分段，每段用高斯积分求弧长。
 * 由 tAtLength 用二分 + 牛顿迭代反查。
 */
export interface ArcLengthTable {
  readonly bezier: CubicBezier;
  /** 均匀的 t 值，ts[0] = 0，ts[n] = 1。 */
  readonly ts: Float64Array;
  /** 累计弧长，lengths[0] = 0，lengths[n] = 总长。 */
  readonly lengths: Float64Array;
  readonly totalLength: number;
}

export function buildArcLengthTable(c: CubicBezier, intervals?: number): ArcLengthTable {
  const n = intervals ?? Math.min(256, Math.max(8, Math.ceil(controlPolygonLength(c) / 4)));
  const ts = new Float64Array(n + 1);
  const lengths = new Float64Array(n + 1);
  let acc = 0;
  for (let i = 1; i <= n; i++) {
    const t0 = (i - 1) / n;
    const t1 = i / n;
    ts[i] = t1;
    acc += bezierArcLength(c, t0, t1);
    lengths[i] = acc;
  }
  return { bezier: c, ts, lengths, totalLength: acc };
}

/** 按弧长求 t（s 会被夹到 [0, 总长]）。 */
export function tAtLength(table: ArcLengthTable, s: number): number {
  const { ts, lengths, totalLength, bezier } = table;
  if (s <= 0) return 0;
  if (s >= totalLength) return 1;
  // 二分找到所在区间
  let lo = 0;
  let hi = lengths.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (lengths[m]! <= s) lo = m;
    else hi = m;
  }
  const s0 = lengths[lo]!;
  const s1 = lengths[hi]!;
  const t0 = ts[lo]!;
  const t1 = ts[hi]!;
  let t = s1 > s0 ? t0 + ((s - s0) / (s1 - s0)) * (t1 - t0) : t0;
  // 牛顿迭代修正线性插值的误差；固定次数保证确定性
  for (let k = 0; k < 3; k++) {
    const f = s0 + bezierArcLength(bezier, t0, t) - s;
    const sp = length(bezierDerivative(bezier, t));
    if (sp < 1e-9) break;
    const nt = t - f / sp;
    t = nt < t0 ? t0 : nt > t1 ? t1 : nt;
    if (Math.abs(f) < 1e-10) break;
  }
  return t;
}

/** t 处的弧长（从 0 开始）。 */
export function lengthAtT(table: ArcLengthTable, t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return table.totalLength;
  const n = table.ts.length - 1;
  const i = Math.min(n - 1, Math.floor(t * n));
  return table.lengths[i]! + bezierArcLength(table.bezier, table.ts[i]!, t);
}

