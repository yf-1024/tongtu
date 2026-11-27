import type { Vec3 } from '../../core/math/types';

// 车道图编译用到的折线计算，直接读车道图的扁平点数组。路口内的连接路径高程恒定，所以按平面计算。
// 40 × 40 网格有约 2.4 万条连接边、17 万对需要求交，所以用分块包围盒排除，并且不逐点分配对象。

/** 每块包含的线段数。块包围盒越窄，越多的块对一次比较就能排除。 */
const CHUNK = 4;

/** 车道图里的路径：点 3 个数一组（x, y, z），pointS 是每个点在所属边上的弧长。 */
export interface FlatPaths {
  readonly pointStart: Uint32Array;
  readonly points: Float64Array;
  readonly pointS: Float64Array;
}

/** 每条边的分块包围盒：第 e 条边的块是 chunkStart[e] … chunkStart[e+1]-1，每块 [minX, minY, maxX, maxY]。 */
export interface ChunkIndex {
  readonly chunkStart: Uint32Array;
  readonly boxes: Float64Array;
}

export function buildChunkIndex(g: FlatPaths, edgeCount: number): ChunkIndex {
  const chunkStart = new Uint32Array(edgeCount + 1);
  let total = 0;
  for (let e = 0; e < edgeCount; e++) {
    chunkStart[e] = total;
    total += Math.ceil(Math.max(0, g.pointStart[e + 1]! - g.pointStart[e]! - 1) / CHUNK);
  }
  chunkStart[edgeCount] = total;
  const boxes = new Float64Array(total * 4);
  const pts = g.points;
  for (let e = 0; e < edgeCount; e++) {
    const p0 = g.pointStart[e]!;
    const segs = g.pointStart[e + 1]! - p0 - 1;
    for (let c = 0; c * CHUNK < segs; c++) {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      const last = Math.min(segs, (c + 1) * CHUNK);
      for (let i = c * CHUNK; i <= last; i++) {
        const x = pts[(p0 + i) * 3]!;
        const y = pts[(p0 + i) * 3 + 1]!;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
      const k = (chunkStart[e]! + c) * 4;
      boxes[k] = x0;
      boxes[k + 1] = y0;
      boxes[k + 2] = x1;
      boxes[k + 3] = y1;
    }
  }
  return { chunkStart, boxes };
}

/**
 * 折线的最小转弯半径：相邻三个采样点的外接圆半径的最小值。
 * 直线或点数不足 3 时返回 Infinity。
 */
export function minTurnRadius(pts: readonly Vec3[]): number {
  // 比较半径的平方，最后只开一次方
  let best2 = Infinity;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const c = pts[i + 1]!;
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const acx = c.x - a.x;
    const acy = c.y - a.y;
    const bcx = c.x - b.x;
    const bcy = c.y - b.y;
    const ab2 = abx * abx + aby * aby;
    const bc2 = bcx * bcx + bcy * bcy;
    const ca2 = acx * acx + acy * acy;
    const twiceArea = abx * acy - aby * acx;
    const area2 = twiceArea * twiceArea;
    // 共线（或有重合点）时外接圆不存在，按直线处理
    if (ab2 === 0 || bc2 === 0 || area2 < 1e-18 * ab2 * bc2) continue;
    const r2 = (ab2 * bc2 * ca2) / (4 * area2);
    if (r2 < best2) best2 = r2;
  }
  return Math.sqrt(best2);
}

function boxesHit(b: Float64Array, i: number, j: number): boolean {
  return b[i * 4]! <= b[j * 4 + 2]! && b[i * 4 + 2]! >= b[j * 4]! && b[i * 4 + 1]! <= b[j * 4 + 3]! && b[i * 4 + 3]! >= b[j * 4 + 1]!;
}

/**
 * 边 ea 与边 eb 的第一个交点（按在 ea 上的弧长最小，相同时按 eb 上的弧长最小），返回两边上的弧长；
 * 不相交返回 null。平行（含共线重叠）的线段对不算相交。只找 ea 上弧长大于 minSa 的交点。
 */
export function firstCrossing(g: FlatPaths, idx: ChunkIndex, ea: number, eb: number, minSa = -Infinity): { sa: number; sb: number } | null {
  const pts = g.points;
  const s = g.pointS;
  const pa = g.pointStart[ea]!;
  const pb = g.pointStart[eb]!;
  const segA = g.pointStart[ea + 1]! - pa - 1;
  const segB = g.pointStart[eb + 1]! - pb - 1;
  const ca0 = idx.chunkStart[ea]!;
  const ca1 = idx.chunkStart[ea + 1]!;
  const cb0 = idx.chunkStart[eb]!;
  const cb1 = idx.chunkStart[eb + 1]!;
  let bestSa = Infinity;
  let bestSb = Infinity;
  for (let ca = ca0; ca < ca1; ca++) {
    for (let cb = cb0; cb < cb1; cb++) {
      if (!boxesHit(idx.boxes, ca, cb)) continue;
      const i1 = Math.min(segA, (ca - ca0 + 1) * CHUNK);
      const j1 = Math.min(segB, (cb - cb0 + 1) * CHUNK);
      for (let i = (ca - ca0) * CHUNK; i < i1; i++) {
        const px = pts[(pa + i) * 3]!;
        const py = pts[(pa + i) * 3 + 1]!;
        const rx = pts[(pa + i + 1) * 3]! - px;
        const ry = pts[(pa + i + 1) * 3 + 1]! - py;
        for (let j = (cb - cb0) * CHUNK; j < j1; j++) {
          const qx = pts[(pb + j) * 3]!;
          const qy = pts[(pb + j) * 3 + 1]!;
          const sx = pts[(pb + j + 1) * 3]! - qx;
          const sy = pts[(pb + j + 1) * 3 + 1]! - qy;
          const denom = rx * sy - ry * sx;
          if (denom * denom <= 1e-24 * (rx * rx + ry * ry) * (sx * sx + sy * sy)) continue;
          const wx = qx - px;
          const wy = qy - py;
          const u = (wx * sy - wy * sx) / denom;
          const v = (wx * ry - wy * rx) / denom;
          if (u < -1e-12 || u > 1 + 1e-12 || v < -1e-12 || v > 1 + 1e-12) continue;
          const uc = Math.min(1, Math.max(0, u));
          const vc = Math.min(1, Math.max(0, v));
          const sa = s[pa + i]! + (s[pa + i + 1]! - s[pa + i]!) * uc;
          const sb = s[pb + j]! + (s[pb + j + 1]! - s[pb + j]!) * vc;
          if (sa <= minSa) continue;
          if (sa < bestSa || (sa === bestSa && sb < bestSb)) {
            bestSa = sa;
            bestSb = sb;
          }
        }
      }
    }
  }
  return bestSa === Infinity ? null : { sa: bestSa, sb: bestSb };
}

/**
 * 沿边 ea 从起点走，第一个离边 eb 的路径超过 dist 的采样点的弧长；一直没有超过时返回 ea 的总长。
 * 逐点对 eb 的每条线段求距离，只用于少数几对路径。
 */
export function firstDeparture(g: FlatPaths, ea: number, eb: number, dist: number): number {
  const pts = g.points;
  const p1 = g.pointStart[ea + 1]!;
  const q0 = g.pointStart[eb]!;
  const q1 = g.pointStart[eb + 1]!;
  const d2 = dist * dist;
  for (let k = g.pointStart[ea]!; k < p1; k++) {
    const x = pts[k * 3]!;
    const y = pts[k * 3 + 1]!;
    let near = false;
    for (let j = q0; j + 1 < q1 && !near; j++) {
      const qx = pts[j * 3]!;
      const qy = pts[j * 3 + 1]!;
      const sx = pts[(j + 1) * 3]! - qx;
      const sy = pts[(j + 1) * 3 + 1]! - qy;
      const l2 = sx * sx + sy * sy;
      const t = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((x - qx) * sx + (y - qy) * sy) / l2));
      const dx = qx + t * sx - x;
      const dy = qy + t * sy - y;
      near = dx * dx + dy * dy <= d2;
    }
    if (!near) return g.pointS[k]!;
  }
  return g.pointS[p1 - 1] ?? 0;
}

/**
 * 线段 P(t) = A + t·D（t ∈ [0, 1]）第一次进入以 C 为圆心、半径 r 的圆的参数；不进入返回 Infinity。
 * (px, py) = A - C。
 */
function circleEntry(px: number, py: number, dx: number, dy: number, r: number): number {
  const c = px * px + py * py - r * r;
  if (c <= 0) return 0;
  const a = dx * dx + dy * dy;
  if (a === 0) return Infinity;
  const b = 2 * (px * dx + py * dy);
  const disc = b * b - 4 * a * c;
  if (disc < 0) return Infinity;
  // 起点在圆外时两根同号，较小的根就是进入点
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t >= 0 && t <= 1 ? t : Infinity;
}

/**
 * 线段 P(t) = A + t·D（t ∈ [0, 1]）第一次进入"到线段 Q→Q+S 的距离 ≤ r"区域的参数；不进入返回 Infinity。
 * 这个区域是两端两个圆加中间一个矩形，分别求进入参数再取最小。
 */
function capsuleEntry(ax: number, ay: number, dx: number, dy: number, qx: number, qy: number, sx: number, sy: number, r: number): number {
  let best = Math.min(circleEntry(ax - qx, ay - qy, dx, dy, r), circleEntry(ax - qx - sx, ay - qy - sy, dx, dy, r));
  const l2 = sx * sx + sy * sy;
  if (l2 === 0) return best;
  const l = Math.sqrt(l2);
  // 矩形部分：垂直距离 h(t) = h0 + t·hd 在 [-r, r] 内，投影参数 u(t) = u0 + t·ud 在 [0, 1] 内
  const h0 = (-(ax - qx) * sy + (ay - qy) * sx) / l;
  const hd = (-dx * sy + dy * sx) / l;
  const u0 = ((ax - qx) * sx + (ay - qy) * sy) / l2;
  const ud = (dx * sx + dy * sy) / l2;
  let lo = 0;
  let hi = 1;
  const clip = (v0: number, vd: number, min: number, max: number) => {
    if (vd === 0) {
      if (v0 < min || v0 > max) hi = -1;
      return;
    }
    const t1 = (min - v0) / vd;
    const t2 = (max - v0) / vd;
    lo = Math.max(lo, Math.min(t1, t2));
    hi = Math.min(hi, Math.max(t1, t2));
  };
  clip(h0, hd, -r, r);
  clip(u0, ud, 0, 1);
  if (lo <= hi && lo < best) best = lo;
  return best;
}

/**
 * 沿边 ea 从起点走，第一次离边 eb 的路径不超过 dist 的弧长（逐段精确求解，不依赖采样间距）。
 * 一直没有进入时返回 ea 的总长。
 */
export function firstApproach(g: FlatPaths, idx: ChunkIndex, ea: number, eb: number, dist: number): number {
  const pts = g.points;
  const s = g.pointS;
  const p0 = g.pointStart[ea]!;
  const p1 = g.pointStart[ea + 1]!;
  const q0 = g.pointStart[eb]!;
  const segB = g.pointStart[eb + 1]! - q0 - 1;
  const c0 = idx.chunkStart[eb]!;
  const c1 = idx.chunkStart[eb + 1]!;
  const b = idx.boxes;
  for (let k = p0; k + 1 < p1; k++) {
    const ax = pts[k * 3]!;
    const ay = pts[k * 3 + 1]!;
    const dx = pts[(k + 1) * 3]! - ax;
    const dy = pts[(k + 1) * 3 + 1]! - ay;
    const minX = Math.min(ax, ax + dx) - dist;
    const maxX = Math.max(ax, ax + dx) + dist;
    const minY = Math.min(ay, ay + dy) - dist;
    const maxY = Math.max(ay, ay + dy) + dist;
    let best = Infinity;
    for (let c = c0; c < c1; c++) {
      if (b[c * 4]! > maxX || b[c * 4 + 2]! < minX || b[c * 4 + 1]! > maxY || b[c * 4 + 3]! < minY) continue;
      const j1 = Math.min(segB, (c - c0 + 1) * CHUNK);
      for (let j = (c - c0) * CHUNK; j < j1; j++) {
        const qx = pts[(q0 + j) * 3]!;
        const qy = pts[(q0 + j) * 3 + 1]!;
        const t = capsuleEntry(ax, ay, dx, dy, qx, qy, pts[(q0 + j + 1) * 3]! - qx, pts[(q0 + j + 1) * 3 + 1]! - qy, dist);
        if (t < best) best = t;
      }
    }
    if (best <= 1) return s[k]! + (s[k + 1]! - s[k]!) * best;
  }
  return s[p1 - 1] ?? 0;
}
