import type { CubicBezier } from './bezier';
import type { Vec2 } from './types';
import { add, cross, rightNormal, scale, sub } from './vec';

/**
 * 三次贝塞尔的近似等距线：控制多边形每条边沿自己的右法向平移 d（d < 0 向左），
 * 首末控制点取首末边平移后的端点，中间两个控制点取相邻两条平移后的边所在直线的交点（Tiller–Hanson）。
 * 直线（控制点共线）时结果精确。长度为 0 的边借用相邻边的方向。
 */
export function offsetBezier(c: CubicBezier, d: number): CubicBezier {
  const pts = [c.p0, c.p1, c.p2, c.p3];
  const dirs: (Vec2 | null)[] = [0, 1, 2].map((i) => {
    const e = sub(pts[i + 1]!, pts[i]!);
    const len = Math.hypot(e.x, e.y);
    return len > 1e-12 ? { x: e.x / len, y: e.y / len } : null;
  });
  // 退化的边用相邻边的方向（先向后找，再向前找）
  for (let i = 0; i < 3; i++) {
    if (dirs[i]) continue;
    dirs[i] = dirs[i + 1] ?? dirs[i + 2] ?? dirs[i - 1] ?? dirs[i - 2] ?? null;
  }
  if (!dirs[0]) return c;
  const e = dirs as Vec2[];
  const moved = (p: Vec2, dir: Vec2) => add(p, scale(rightNormal(dir), d));
  const meet = (p: Vec2, e0: Vec2, e1: Vec2): Vec2 => {
    // p 是两条边的公共顶点：平移后两条直线 a + s·e0 与 b + u·e1 的交点
    const a = moved(p, e0);
    const b = moved(p, e1);
    const den = cross(e0, e1);
    if (Math.abs(den) < 1e-9) return a;
    const s = cross(sub(b, a), e1) / den;
    return add(a, scale(e0, s));
  };
  return {
    p0: moved(c.p0, e[0]!),
    p1: meet(c.p1, e[0]!, e[1]!),
    p2: meet(c.p2, e[1]!, e[2]!),
    p3: moved(c.p3, e[2]!),
  };
}
