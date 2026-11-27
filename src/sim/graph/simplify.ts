import type { Vec3 } from '../../core/math/types';

/**
 * 去掉与相邻保留点几乎共线的采样点（Douglas–Peucker，三维距离）。
 * 几何层按固定间距采样，直路上的车道和直行连接全是共线点；去掉后车道图的点数降到约五分之一，
 * 编译、转移给 Worker 和沿边查位置都更快。偏差不超过 1 cm，对车辆位置没有可见影响。
 */
export const SIMPLIFY_TOLERANCE = 0.01;
/**
 * 掉头连接路径的偏差上限。几何层按每 5° 一个点采样掉头的圆弧（半径 3–6 m，点距 0.26–0.52 m），是其他连接的两倍密，
 * 按 1 cm 几乎去不掉点，40 × 40 网格的车道图采样点是没有掉头时的两倍多，每次编译新分配的数组随之翻倍，
 * 全量编译几乎每次都引起一次整堆的垃圾回收（--trace-gc 实测）。按 3 cm 每条掉头约 40 个点，与左转的点距相当。
 */
export const UTURN_SIMPLIFY_TOLERANCE = 0.03;

/** 保留下来的点的下标（升序，总是包含首尾）。 */
export function keptIndices(pts: readonly Vec3[], tol = SIMPLIFY_TOLERANCE): number[] {
  const n = pts.length;
  if (n <= 2) return Array.from({ length: n }, (_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: number[] = [0, n - 1];
  const tol2 = tol * tol;
  while (stack.length > 0) {
    const hi = stack.pop()!;
    const lo = stack.pop()!;
    const a = pts[lo]!;
    const b = pts[hi]!;
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abz = b.z - a.z;
    const l2 = abx * abx + aby * aby + abz * abz;
    let worst = -1;
    let worstD2 = tol2;
    for (let i = lo + 1; i < hi; i++) {
      const p = pts[i]!;
      const px = p.x - a.x;
      const py = p.y - a.y;
      const pz = p.z - a.z;
      let u = l2 > 0 ? (px * abx + py * aby + pz * abz) / l2 : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const dx = px - abx * u;
      const dy = py - aby * u;
      const dz = pz - abz * u;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > worstD2) {
        worstD2 = d2;
        worst = i;
      }
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    stack.push(lo, worst, worst, hi);
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}
