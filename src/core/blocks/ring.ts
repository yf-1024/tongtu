import type { Bounds } from '../math/curve';
import { pointInPolygon } from '../math/polygon';
import { segmentIntersection } from '../math/polyline';
import type { Vec2 } from '../math/types';

// 街坊轮廓用到的多边形小工具。

/** 相邻两点距离小于此值视为同一点（米）。路段端点与路口端口逐位相同，这里只是兜底。 */
const SAME_POINT = 1e-7;
/** 点到前后两点连线的距离小于此值、且夹在两点之间时视为共线点，删掉（米）。 */
const COLLINEAR = 1e-6;

/**
 * 清理闭合环：去掉重复点和直线上的中间点。
 * 路段表面每 2 m 一个采样点，直路两侧会有大量共线点；删掉它们输出更小，自相交检查也快得多。
 * 回折（尖刺）不是"夹在两点之间"，不会被删，留给自相交检查发现。
 */
export function cleanRing(pts: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && near(last, p)) continue;
    out.push(p);
    while (out.length >= 3 && isMiddle(out[out.length - 3]!, out[out.length - 2]!, out[out.length - 1]!)) {
      out.splice(out.length - 2, 1);
    }
  }
  // 首尾衔接处：先去掉与起点重合的末尾点，再反复检查跨越首尾的三点
  while (out.length > 1 && near(out[out.length - 1]!, out[0]!)) out.pop();
  let changed = true;
  while (changed && out.length >= 3) {
    changed = false;
    const n = out.length;
    if (isMiddle(out[n - 2]!, out[n - 1]!, out[0]!)) {
      out.pop();
      changed = true;
    } else if (isMiddle(out[n - 1]!, out[0]!, out[1]!)) {
      out.shift();
      changed = true;
    }
  }
  return out;
}

function near(a: Vec2, b: Vec2): boolean {
  return Math.abs(a.x - b.x) <= SAME_POINT && Math.abs(a.y - b.y) <= SAME_POINT;
}

/** b 是否在 a、c 连线上且夹在两者之间。 */
function isMiddle(a: Vec2, b: Vec2, c: Vec2): boolean {
  const dx = c.x - a.x;
  const dy = c.y - a.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len <= SAME_POINT) return false;
  const bx = b.x - a.x;
  const by = b.y - a.y;
  if (Math.abs(dx * by - dy * bx) / len > COLLINEAR) return false;
  const t = (bx * dx + by * dy) / (len * len);
  return t > 0 && t < 1;
}

export function ringBounds(pts: readonly Vec2[]): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function boundsContain(outer: Bounds, inner: Bounds): boolean {
  return inner.minX >= outer.minX && inner.maxX <= outer.maxX && inner.minY >= outer.minY && inner.maxY <= outer.maxY;
}

export function boundsContainPoint(b: Bounds, p: Vec2): boolean {
  return p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
}

/**
 * 简单环 inner 是否严格位于简单环 outer 内部：两者的边互不相交（含接触），并且 inner 的一个顶点在 outer 内。
 * 包围盒先排除绝大多数边对。
 */
export function ringInsideRing(inner: readonly Vec2[], innerBounds: Bounds, outer: readonly Vec2[], outerBounds: Bounds): boolean {
  if (!boundsContain(outerBounds, innerBounds)) return false;
  if (!pointInPolygon(inner[0]!, outer)) return false;
  const n = outer.length;
  const m = inner.length;
  for (let i = 0; i < n; i++) {
    const a0 = outer[i]!;
    const a1 = outer[(i + 1) % n]!;
    // outer 的边只有落在 inner 包围盒附近时才可能与 inner 相交
    if (Math.max(a0.x, a1.x) < innerBounds.minX || Math.min(a0.x, a1.x) > innerBounds.maxX) continue;
    if (Math.max(a0.y, a1.y) < innerBounds.minY || Math.min(a0.y, a1.y) > innerBounds.maxY) continue;
    for (let j = 0; j < m; j++) {
      const b0 = inner[j]!;
      const b1 = inner[(j + 1) % m]!;
      if (Math.max(b0.x, b1.x) < Math.min(a0.x, a1.x) || Math.min(b0.x, b1.x) > Math.max(a0.x, a1.x)) continue;
      if (Math.max(b0.y, b1.y) < Math.min(a0.y, a1.y) || Math.min(b0.y, b1.y) > Math.max(a0.y, a1.y)) continue;
      if (segmentIntersection(a0, a1, b0, b1) !== null) return false;
    }
  }
  return true;
}

