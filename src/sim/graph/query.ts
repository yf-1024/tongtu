import type { Vec3 } from '../../core/math/types';
import type { LaneGraph } from './types';

// 车道图的常用查询。热循环里需要的版本（不分配对象）由模拟引擎自己写。

/** 稳定键 → 边编号。 */
export function edgeIndexByKey(g: LaneGraph): Map<string, number> {
  const m = new Map<string, number>();
  g.keys.forEach((k, e) => m.set(k, e));
  return m;
}

export function successors(g: LaneGraph, e: number): number[] {
  return Array.from(g.succ.subarray(g.succStart[e]!, g.succStart[e + 1]!));
}

export function predecessors(g: LaneGraph, e: number): number[] {
  return Array.from(g.pred.subarray(g.predStart[e]!, g.predStart[e + 1]!));
}

/** 第 e 条边上弧长 s 处的点（s 夹在 [0, 边长]，相邻采样点之间线性插值）。 */
export function pointAt(g: LaneGraph, e: number, s: number): Vec3 {
  const p0 = g.pointStart[e]!;
  const p1 = g.pointStart[e + 1]! - 1;
  let k = p0;
  while (k < p1 - 1 && g.pointS[k + 1]! < s) k++;
  if (p1 <= p0) return { x: g.points[p0 * 3]!, y: g.points[p0 * 3 + 1]!, z: g.points[p0 * 3 + 2]! };
  const s0 = g.pointS[k]!;
  const s1 = g.pointS[k + 1]!;
  const t = s1 > s0 ? Math.min(1, Math.max(0, (s - s0) / (s1 - s0))) : 0;
  const lerp = (i: number) => g.points[k * 3 + i]! + (g.points[(k + 1) * 3 + i]! - g.points[k * 3 + i]!) * t;
  return { x: lerp(0), y: lerp(1), z: lerp(2) };
}

/** 第 e 条边上离点 (x, y) 最近的点的弧长（只看水平位置）。 */
export function nearestS(g: LaneGraph, e: number, x: number, y: number): number {
  const p0 = g.pointStart[e]!;
  const p1 = g.pointStart[e + 1]! - 1;
  const pts = g.points;
  let best = Infinity;
  let out = 0;
  for (let k = p0; k < p1; k++) {
    const ax = pts[k * 3]!;
    const ay = pts[k * 3 + 1]!;
    const dx = pts[(k + 1) * 3]! - ax;
    const dy = pts[(k + 1) * 3 + 1]! - ay;
    const d2 = dx * dx + dy * dy;
    const t = d2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / d2)) : 0;
    const ex = ax + dx * t - x;
    const ey = ay + dy * t - y;
    const dist = ex * ex + ey * ey;
    if (dist < best) {
      best = dist;
      out = g.pointS[k]! + (g.pointS[k + 1]! - g.pointS[k]!) * t;
    }
  }
  return out;
}

/** postMessage 转移给 Worker 时的转移列表。转移后主线程上的这份车道图不能再用。 */
export function transferList(g: LaneGraph): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  for (const v of Object.values(g)) {
    if (ArrayBuffer.isView(v) && v.buffer instanceof ArrayBuffer && !out.includes(v.buffer)) out.push(v.buffer);
  }
  return out;
}
