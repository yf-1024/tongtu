import type { Vec2 } from './types';
import { segmentIntersection } from './polyline';

// 多边形：顶点数组，首尾不重复（最后一个点隐式连回第一个点）。

/** 有向面积，逆时针为正。 */
export function signedArea(poly: readonly Vec2[]): number {
  let a = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % n]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/**
 * 是否自相交：任意两条不相邻的边相交（含接触），或相邻边共线回折。
 * O(n²)，路口多边形只有几十个点，够用。
 */
export function isSelfIntersecting(poly: readonly Vec2[], eps = 1e-9): boolean {
  const n = poly.length;
  if (n < 3) return false;
  // 每条边的包围盒先算好：绝大多数边对靠它直接排除，避免 O(n²) 次完整的相交计算
  const bx0 = new Float64Array(n);
  const bx1 = new Float64Array(n);
  const by0 = new Float64Array(n);
  const by1 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    bx0[i] = Math.min(a.x, b.x);
    bx1[i] = Math.max(a.x, b.x);
    by0[i] = Math.min(a.y, b.y);
    by1[i] = Math.max(a.y, b.y);
  }
  for (let i = 0; i < n; i++) {
    const a0 = poly[i]!;
    const a1 = poly[(i + 1) % n]!;
    const ix0 = bx0[i]! - eps;
    const ix1 = bx1[i]! + eps;
    const iy0 = by0[i]! - eps;
    const iy1 = by1[i]! + eps;
    for (let j = i + 1; j < n; j++) {
      if (bx0[j]! > ix1 || bx1[j]! < ix0 || by0[j]! > iy1 || by1[j]! < iy0) continue;
      const b0 = poly[j]!;
      const b1 = poly[(j + 1) % n]!;
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      const hit = segmentIntersection(a0, a1, b0, b1, eps);
      if (hit === null) continue;
      if (adjacent) {
        // 相邻边只在公共顶点处接触是正常的；共线重叠（回折）算自相交
        if (hit.kind === 'collinear' && hit.u1 - hit.u0 > 1e-9) {
          // 共线但同向延伸（三点共线）不算回折：重叠区间只是公共端点
          const shared = j === i + 1 ? a1 : a0;
          const other = j === i + 1 ? b1 : b0;
          const back = j === i + 1 ? a0 : a1;
          const d1x = back.x - shared.x;
          const d1y = back.y - shared.y;
          const d2x = other.x - shared.x;
          const d2y = other.y - shared.y;
          if (d1x * d2x + d1y * d2y > 0) return true;
        }
        continue;
      }
      return true;
    }
  }
  return false;
}

/** 点是否在多边形内部（射线法，边界上的点结果不确定）。 */
export function pointInPolygon(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y) {
      const x = ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
      if (p.x < x) inside = !inside;
    }
  }
  return inside;
}

/** 点到多边形边界的最短距离。 */
export function distanceToPolygonBoundary(p: Vec2, poly: readonly Vec2[]): number {
  let best = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    best = Math.min(best, distanceToSegment(p, a, b));
  }
  return best;
}

export function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const l2 = abx * abx + aby * aby;
  let u = l2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2 : 0;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  return Math.hypot(p.x - (a.x + abx * u), p.y - (a.y + aby * u));
}

/**
 * 两个简单多边形是否有面积重叠（只在边界上接触不算）：重叠面积 > minArea（默认 1 cm²）。
 * 用于"路面互不重叠"的检查。
 */
export function polygonsOverlap(a: readonly Vec2[], b: readonly Vec2[], minArea = 1e-4): boolean {
  return overlapArea(a, b) > minArea;
}

/**
 * 两个简单多边形的重叠面积。
 * 至少一方是凸多边形时直接 Sutherland–Hodgman 裁剪（凸的一方作裁剪窗口，另一方可以是凹的）；
 * 都是凹多边形时把一方三角化后逐个裁剪求和。
 */
export function overlapArea(a: readonly Vec2[], b: readonly Vec2[]): number {
  if (a.length < 3 || b.length < 3) return 0;
  if (!boxesOverlap(a, b)) return 0;
  const ccwA = signedArea(a) >= 0 ? a : [...a].reverse();
  const ccwB = signedArea(b) >= 0 ? b : [...b].reverse();
  if (isConvex(ccwB)) return Math.abs(signedArea(clipConvex(ccwA, ccwB)));
  if (isConvex(ccwA)) return Math.abs(signedArea(clipConvex(ccwB, ccwA)));
  let sum = 0;
  for (const tri of triangulate(ccwB)) sum += Math.abs(signedArea(clipConvex(ccwA, tri)));
  return sum;
}

function boxesOverlap(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  let ax0 = Infinity, ay0 = Infinity, ax1 = -Infinity, ay1 = -Infinity;
  for (const p of a) {
    if (p.x < ax0) ax0 = p.x;
    if (p.x > ax1) ax1 = p.x;
    if (p.y < ay0) ay0 = p.y;
    if (p.y > ay1) ay1 = p.y;
  }
  for (const p of b) if (p.x >= ax0 && p.x <= ax1 && p.y >= ay0 && p.y <= ay1) return true;
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const p of b) {
    if (p.x < bx0) bx0 = p.x;
    if (p.x > bx1) bx1 = p.x;
    if (p.y < by0) by0 = p.y;
    if (p.y > by1) by1 = p.y;
  }
  return !(bx0 > ax1 || bx1 < ax0 || by0 > ay1 || by1 < ay0);
}

/** 逆时针多边形是否为凸（允许共线点）。 */
export function isConvex(poly: readonly Vec2[]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % n]!;
    const c = poly[(i + 2) % n]!;
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) < -1e-12) return false;
  }
  return true;
}

/** 简单多边形（逆时针）的耳切三角化。 */
export function triangulate(poly: readonly Vec2[]): Vec2[][] {
  const idx = poly.map((_, i) => i);
  const out: Vec2[][] = [];
  const area2 = (a: Vec2, b: Vec2, c: Vec2) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  let guard = 0;
  while (idx.length > 3 && guard++ < 10000) {
    let clipped = false;
    for (let k = 0; k < idx.length; k++) {
      const ia = idx[(k + idx.length - 1) % idx.length]!;
      const ib = idx[k]!;
      const ic = idx[(k + 1) % idx.length]!;
      const a = poly[ia]!;
      const b = poly[ib]!;
      const c = poly[ic]!;
      if (area2(a, b, c) <= 1e-12) continue;
      let inside = false;
      for (const j of idx) {
        if (j === ia || j === ib || j === ic) continue;
        const p = poly[j]!;
        if (area2(a, b, p) >= 0 && area2(b, c, p) >= 0 && area2(c, a, p) >= 0) {
          inside = true;
          break;
        }
      }
      if (inside) continue;
      out.push([a, b, c]);
      idx.splice(k, 1);
      clipped = true;
      break;
    }
    // 退化（全是共线点等）时直接按扇形切，面积仍然正确
    if (!clipped) break;
  }
  if (idx.length >= 3) {
    for (let k = 1; k + 1 < idx.length; k++) out.push([poly[idx[0]!]!, poly[idx[k]!]!, poly[idx[k + 1]!]!]);
  }
  return out;
}

/**
 * 两个凸多边形的交集（Sutherland–Hodgman），两者都必须是逆时针。
 * 没有交集时返回空数组。
 */
export function clipConvex(subject: readonly Vec2[], clip: readonly Vec2[]): Vec2[] {
  let out: Vec2[] = [...subject];
  const n = clip.length;
  for (let i = 0; i < n && out.length > 0; i++) {
    const a = clip[i]!;
    const b = clip[(i + 1) % n]!;
    const input = out;
    out = [];
    const side = (p: Vec2) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    for (let k = 0; k < input.length; k++) {
      const p = input[k]!;
      const q = input[(k + 1) % input.length]!;
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    }
  }
  return out;
}

/** 凸包（逆时针，单调链算法）。 */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const cross3 = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross3(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross3(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** 与最后一点（平面坐标）不重合时才追加。 */
export function pushDistinct<T extends Vec2>(out: T[], p: T): void {
  const last = out[out.length - 1];
  if (last && Math.abs(last.x - p.x) < 1e-9 && Math.abs(last.y - p.y) < 1e-9) return;
  out.push(p);
}

/** 去掉末尾与首点重合的点，使环首尾不重复。 */
export function closeRing<T extends Vec2>(ring: T[]): T[] {
  while (ring.length > 1) {
    const a = ring[0]!;
    const b = ring[ring.length - 1]!;
    if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) ring.pop();
    else break;
  }
  return ring;
}
