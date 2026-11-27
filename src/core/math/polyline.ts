import type { Vec2 } from './types';
import { cross, distance, normalize, rightNormal, sub } from './vec';

// 折线工具。点列用普通数组；累计弧长 cum[i] = 从第 0 点到第 i 点的长度。

export function polylineLength(points: readonly Vec2[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) len += distance(points[i - 1]!, points[i]!);
  return len;
}

export function cumulativeLengths(points: readonly Vec2[]): number[] {
  const out = new Array<number>(points.length);
  let len = 0;
  if (points.length > 0) out[0] = 0;
  for (let i = 1; i < points.length; i++) {
    len += distance(points[i - 1]!, points[i]!);
    out[i] = len;
  }
  return out;
}

/** 找到满足 cum[i] <= s <= cum[i+1] 的 i（s 会被夹到折线范围内）。 */
export function segmentIndexAt(cum: readonly number[], s: number): number {
  const n = cum.length;
  if (n < 2) return 0;
  if (s <= cum[0]!) return 0;
  if (s >= cum[n - 1]!) return n - 2;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (cum[m]! <= s) lo = m;
    else hi = m;
  }
  return lo;
}

export interface PolylineSample {
  readonly point: Vec2;
  /** 单位切向；零长度折线时为 (1, 0)。 */
  readonly tangent: Vec2;
  /** 所在线段的起点下标。 */
  readonly index: number;
}

export function pointAtLength(points: readonly Vec2[], cum: readonly number[], s: number): PolylineSample {
  if (points.length === 0) throw new Error('空折线');
  if (points.length === 1) return { point: points[0]!, tangent: { x: 1, y: 0 }, index: 0 };
  const i = segmentIndexAt(cum, s);
  const a = points[i]!;
  const b = points[i + 1]!;
  const segLen = cum[i + 1]! - cum[i]!;
  const u = segLen > 0 ? Math.min(1, Math.max(0, (s - cum[i]!) / segLen)) : 0;
  const d = normalize(sub(b, a));
  return {
    point: { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u },
    tangent: d.x === 0 && d.y === 0 ? { x: 1, y: 0 } : d,
    index: i,
  };
}

/**
 * 折线偏移，offset > 0 向右（右侧法向 = (d.y, -d.x)）。
 * 拐角处用斜接，斜接长度超过 miterLimit × |offset| 时截断，避免尖角处炸出很长的尖刺。
 */
export function offsetPolyline(points: readonly Vec2[], offset: number, miterLimit = 4): Vec2[] {
  const n = points.length;
  if (n < 2) return points.map((p) => ({ x: p.x, y: p.y }));
  const out: Vec2[] = [];
  const dirs: Vec2[] = [];
  for (let i = 0; i < n - 1; i++) dirs.push(normalize(sub(points[i + 1]!, points[i]!)));
  for (let i = 0; i < n; i++) {
    const p = points[i]!;
    if (i === 0 || i === n - 1) {
      const nrm = rightNormal(dirs[i === 0 ? 0 : n - 2]!);
      out.push({ x: p.x + nrm.x * offset, y: p.y + nrm.y * offset });
      continue;
    }
    const n0 = rightNormal(dirs[i - 1]!);
    const n1 = rightNormal(dirs[i]!);
    const mx = n0.x + n1.x;
    const my = n0.y + n1.y;
    const ml = Math.hypot(mx, my);
    if (ml < 1e-9) {
      out.push({ x: p.x + n1.x * offset, y: p.y + n1.y * offset });
      continue;
    }
    const m = { x: mx / ml, y: my / ml };
    const cosHalf = m.x * n1.x + m.y * n1.y;
    const k = Math.min(1 / Math.max(cosHalf, 1e-9), miterLimit);
    out.push({ x: p.x + m.x * offset * k, y: p.y + m.y * offset * k });
  }
  return out;
}

export interface Projection {
  readonly point: Vec2;
  /** 投影点处沿折线的弧长。 */
  readonly s: number;
  readonly distance: number;
  readonly index: number;
}

/** 一次投影的当前最优：距离、下标、线段参数。 */
interface Nearest {
  d: number;
  /** d² 放大 1e-9 的相对余量：平方距离超过它的线段一定更远，盖住 dx² + dy² 与 hypot 的舍入差。 */
  d2: number;
  i: number;
  u: number;
}

/** 线段 [i0, i1) 逐段投影，更新 best。距离相同时取下标小的，与按下标顺序扫描、严格小于才替换的结果相同。 */
function scanSegments(points: readonly Vec2[], i0: number, i1: number, p: Vec2, best: Nearest): void {
  for (let i = i0; i < i1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const l2 = abx * abx + aby * aby;
    let u = l2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2 : 0;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const dx = p.x - (a.x + abx * u);
    const dy = p.y - (a.y + aby * u);
    if (dx * dx + dy * dy > best.d2) continue;
    // 与 distance(p, q) 同一算式
    const d = Math.hypot(dx, dy);
    if (d < best.d || (d === best.d && i < best.i)) {
      best.d = d;
      best.d2 = d * d * (1 + 1e-9);
      best.i = i;
      best.u = u;
    }
  }
}

function projectionOf(points: readonly Vec2[], cum: readonly number[], p: Vec2, best: Nearest): Projection {
  if (best.i < 0) {
    const q = points[0]!;
    return { point: q, s: 0, distance: distance(p, q), index: 0 };
  }
  const { i, u } = best;
  const a = points[i]!;
  const b = points[i + 1]!;
  return { point: { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, s: cum[i]! + (cum[i + 1]! - cum[i]!) * u, distance: best.d, index: i };
}

/** 点到折线的最近点。等距时取弧长较小者，保证确定性。 */
export function projectOnPolyline(points: readonly Vec2[], cum: readonly number[], p: Vec2): Projection {
  const best: Nearest = { d: Infinity, d2: Infinity, i: -1, u: 0 };
  scanSegments(points, 0, points.length - 1, p, best);
  return projectionOf(points, cum, p, best);
}

/** polylineBlocks 每组的线段数。 */
const BLOCK = 16;

/** 折线每 BLOCK 段一组的包围盒，依次是 minX、minY、maxX、maxY；给 projectOnBlocks 剪枝用，折线不能再改。 */
export function polylineBlocks(points: readonly Vec2[]): Float64Array {
  const n = Math.max(0, Math.ceil((points.length - 1) / BLOCK));
  const out = new Float64Array(4 * n);
  for (let k = 0; k < n; k++) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const end = Math.min(points.length - 1, (k + 1) * BLOCK);
    for (let i = k * BLOCK; i <= end; i++) {
      const q = points[i]!;
      if (q.x < x0) x0 = q.x;
      if (q.x > x1) x1 = q.x;
      if (q.y < y0) y0 = q.y;
      if (q.y > y1) y1 = q.y;
    }
    out.set([x0, y0, x1, y1], 4 * k);
  }
  return out;
}

/**
 * 与 projectOnPolyline 结果相同，用 polylineBlocks 跳过包围盒比当前最优还远的组：先投影包围盒最近的一组得到上界，
 * 再按顺序投影其余可能更近的组。长折线上反复投影（三角区沿匝道逐点投影到主线）时用。
 */
export function projectOnBlocks(points: readonly Vec2[], cum: readonly number[], blocks: Float64Array, p: Vec2): Projection {
  const n = blocks.length / 4;
  const lb = new Float64Array(n);
  let first = 0;
  for (let k = 0; k < n; k++) {
    const dx = Math.max(blocks[4 * k]! - p.x, 0, p.x - blocks[4 * k + 2]!);
    const dy = Math.max(blocks[4 * k + 1]! - p.y, 0, p.y - blocks[4 * k + 3]!);
    lb[k] = Math.sqrt(dx * dx + dy * dy);
    if (lb[k]! < lb[first]!) first = k;
  }
  const best: Nearest = { d: Infinity, d2: Infinity, i: -1, u: 0 };
  const last = points.length - 1;
  if (n > 0) scanSegments(points, first * BLOCK, Math.min(last, (first + 1) * BLOCK), p, best);
  for (let k = 0; k < n; k++) {
    // 投影点由 a + ab·u 算出，可能比包围盒超出一点舍入误差，留余量
    if (k === first || lb[k]! > best.d * (1 + 1e-9) + 1e-9) continue;
    scanSegments(points, k * BLOCK, Math.min(last, (k + 1) * BLOCK), p, best);
  }
  return projectionOf(points, cum, p, best);
}

export type SegmentIntersection =
  | { readonly kind: 'point'; readonly u: number; readonly v: number }
  | { readonly kind: 'collinear'; readonly u0: number; readonly u1: number };

/**
 * 线段 p0p1 与 q0q1 的交点参数（u 在 p 上，v 在 q 上，闭区间 [0,1]）。
 * 平行且共线重叠时返回 collinear（重叠部分在 p 上的参数区间）；不相交返回 null。
 */
export function segmentIntersection(p0: Vec2, p1: Vec2, q0: Vec2, q1: Vec2, eps = 1e-9): SegmentIntersection | null {
  const r = sub(p1, p0);
  const s = sub(q1, q0);
  const denom = cross(r, s);
  const qp = sub(q0, p0);
  const rl = Math.hypot(r.x, r.y);
  const sl = Math.hypot(s.x, s.y);
  if (rl === 0 || sl === 0) return null;
  // 用归一化的叉积判断平行，避免长短不一的线段导致阈值失真
  if (Math.abs(denom) <= eps * rl * sl) {
    // 平行：检查是否共线
    if (Math.abs(cross(qp, r)) > 1e-6 * rl) return null;
    const rr = rl * rl;
    const t0 = (qp.x * r.x + qp.y * r.y) / rr;
    const t1 = t0 + (s.x * r.x + s.y * r.y) / rr;
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(1, Math.max(t0, t1));
    if (hi < lo) return null;
    return { kind: 'collinear', u0: lo, u1: hi };
  }
  const u = cross(qp, s) / denom;
  const v = cross(qp, r) / denom;
  const tol = 1e-12;
  if (u < -tol || u > 1 + tol || v < -tol || v > 1 + tol) return null;
  return { kind: 'point', u: Math.min(1, Math.max(0, u)), v: Math.min(1, Math.max(0, v)) };
}

export interface PolylineCrossing {
  readonly point: Vec2;
  /** 在折线 a 上的弧长。 */
  readonly sa: number;
  /** 在折线 b 上的弧长。 */
  readonly sb: number;
}

/** 两条折线共线重叠的一段：在 a 上是 [sa0, sa1]（sa0 < sa1），对应 b 上的 sb0、sb1（方向相反时 sb0 > sb1）。 */
export interface PolylineOverlap {
  readonly sa0: number;
  readonly sa1: number;
  readonly sb0: number;
  readonly sb1: number;
}

export interface PolylineIntersectResult {
  readonly crossings: PolylineCrossing[];
  /** 两条折线有共线重叠的部分（长度 > 0）。 */
  readonly overlap: boolean;
  /** 共线重叠的弧长区间，按 sa0 升序；首尾相接（在 a、b 上都连续）的合成一段。 */
  readonly overlaps: PolylineOverlap[];
}

/**
 * 两条折线的全部交点，按在 a 上的弧长升序。
 * 交点恰好落在折线顶点时可能重复出现，按距离合并（tol 米）。
 */
export function polylineIntersections(
  a: readonly Vec2[],
  cumA: readonly number[],
  b: readonly Vec2[],
  cumB: readonly number[],
  mergeTol = 1e-6,
): PolylineIntersectResult {
  const raw: PolylineCrossing[] = [];
  const rawOverlaps: PolylineOverlap[] = [];
  const ca = chunkBoxes(a, 0);
  const cb = chunkBoxes(b, 0);
  forEachNearSegmentPair(ca, cb, (i, j) => {
    const p0 = a[i]!;
    const p1 = a[i + 1]!;
    const q0 = b[j]!;
    const q1 = b[j + 1]!;
    const hit = segmentIntersection(p0, p1, q0, q1);
    if (hit === null) return;
    if (hit.kind === 'collinear') {
      const lenA = cumA[i + 1]! - cumA[i]!;
      if ((hit.u1 - hit.u0) * lenA <= 1e-6) return;
      const onB = (u: number) => {
        const x = p0.x + (p1.x - p0.x) * u;
        const y = p0.y + (p1.y - p0.y) * u;
        const dx = q1.x - q0.x;
        const dy = q1.y - q0.y;
        const w = Math.min(1, Math.max(0, ((x - q0.x) * dx + (y - q0.y) * dy) / (dx * dx + dy * dy)));
        return cumB[j]! + (cumB[j + 1]! - cumB[j]!) * w;
      };
      rawOverlaps.push({ sa0: cumA[i]! + lenA * hit.u0, sa1: cumA[i]! + lenA * hit.u1, sb0: onB(hit.u0), sb1: onB(hit.u1) });
      return;
    }
    const sa = cumA[i]! + (cumA[i + 1]! - cumA[i]!) * hit.u;
    const sb = cumB[j]! + (cumB[j + 1]! - cumB[j]!) * hit.v;
    raw.push({ point: { x: p0.x + (p1.x - p0.x) * hit.u, y: p0.y + (p1.y - p0.y) * hit.u }, sa, sb });
  });
  raw.sort((x, y) => x.sa - y.sa || x.sb - y.sb);
  const crossings: PolylineCrossing[] = [];
  for (const c of raw) {
    const prev = crossings[crossings.length - 1];
    if (prev && Math.abs(prev.sa - c.sa) <= mergeTol && Math.abs(prev.sb - c.sb) <= mergeTol) continue;
    crossings.push(c);
  }
  rawOverlaps.sort((x, y) => x.sa0 - y.sa0 || x.sb0 - y.sb0);
  const overlaps: PolylineOverlap[] = [];
  for (const o of rawOverlaps) {
    const prev = overlaps[overlaps.length - 1];
    if (prev && Math.abs(prev.sa1 - o.sa0) <= mergeTol && Math.abs(prev.sb1 - o.sb0) <= mergeTol) {
      overlaps[overlaps.length - 1] = { sa0: prev.sa0, sa1: Math.max(prev.sa1, o.sa1), sb0: prev.sb0, sb1: o.sb1 };
      continue;
    }
    overlaps.push(o);
  }
  return { crossings, overlap: overlaps.length > 0, overlaps };
}

// ---------- 分块包围盒：长折线两两求交 / 求距离时先按块排除 ----------

const CHUNK = 16;

/** 折线按每 16 条线段分块，每块一个包围盒（外扩 pad），外加每条线段自己的包围盒。 */
export interface ChunkBoxes {
  readonly n: number;
  /** 每块 [minX, minY, maxX, maxY]。 */
  readonly chunks: Float64Array;
  readonly segs: Float64Array;
}

export function chunkBoxes(pts: readonly Vec2[], pad: number): ChunkBoxes {
  const n = Math.max(0, pts.length - 1);
  const segs = new Float64Array(n * 4);
  const nc = Math.ceil(n / CHUNK);
  const chunks = new Float64Array(nc * 4);
  for (let c = 0; c < nc; c++) {
    chunks[c * 4] = Infinity;
    chunks[c * 4 + 1] = Infinity;
    chunks[c * 4 + 2] = -Infinity;
    chunks[c * 4 + 3] = -Infinity;
  }
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    const q = pts[i + 1]!;
    const x0 = Math.min(p.x, q.x) - pad;
    const y0 = Math.min(p.y, q.y) - pad;
    const x1 = Math.max(p.x, q.x) + pad;
    const y1 = Math.max(p.y, q.y) + pad;
    segs[i * 4] = x0;
    segs[i * 4 + 1] = y0;
    segs[i * 4 + 2] = x1;
    segs[i * 4 + 3] = y1;
    const c = (i / CHUNK) | 0;
    if (x0 < chunks[c * 4]!) chunks[c * 4] = x0;
    if (y0 < chunks[c * 4 + 1]!) chunks[c * 4 + 1] = y0;
    if (x1 > chunks[c * 4 + 2]!) chunks[c * 4 + 2] = x1;
    if (y1 > chunks[c * 4 + 3]!) chunks[c * 4 + 3] = y1;
  }
  return { n, chunks, segs };
}

function boxHit(a: Float64Array, i: number, b: Float64Array, j: number): boolean {
  return a[i * 4]! <= b[j * 4 + 2]! && a[i * 4 + 2]! >= b[j * 4]! && a[i * 4 + 1]! <= b[j * 4 + 3]! && a[i * 4 + 3]! >= b[j * 4 + 1]!;
}

/** 对包围盒相交的线段对 (i, j) 调用 fn，按 i、j 升序（结果确定）。 */
export function forEachNearSegmentPair(a: ChunkBoxes, b: ChunkBoxes, fn: (i: number, j: number) => void | boolean): void {
  const nca = a.chunks.length / 4;
  const ncb = b.chunks.length / 4;
  for (let ca = 0; ca < nca; ca++) {
    for (let cb = 0; cb < ncb; cb++) {
      if (!boxHit(a.chunks, ca, b.chunks, cb)) continue;
      const i1 = Math.min(a.n, (ca + 1) * CHUNK);
      const j1 = Math.min(b.n, (cb + 1) * CHUNK);
      for (let i = ca * CHUNK; i < i1; i++) {
        for (let j = cb * CHUNK; j < j1; j++) {
          if (!boxHit(a.segs, i, b.segs, j)) continue;
          if (fn(i, j) === true) return;
        }
      }
    }
  }
}
