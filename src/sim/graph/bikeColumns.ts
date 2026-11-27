import { polyline3 } from '../../core/geometry/frames';
import type { Polyline3 } from '../../core/geometry/types';
import type { LaneRef } from '../../core/network/types';

// 非机动车道切成多列（docs/modules/bikes-columns.md）：按 CJJ 37 第 5.3.3 条一条自行车道宽 1.0 m，
// 一条非机动车道切成 floor(宽度 ÷ 1.0) 列，每列一条车道边，等间距排在车道内。
// 车道图里列用"编码车道号" = 车道号 + 列号 × COLUMN_STRIDE 表示：稳定键、连接的进出车道、零长度直连都沿用 (路段, 车道号) 的写法，
// 第 0 列的编码车道号就是车道号，所以只有一列的非机动车道与切列之前逐项相同。

/** 一列自行车道的宽度（米）。 */
export const BIKE_COLUMN_WIDTH = 1.0;
/** 编码车道号里列号的倍数：大于任何车道号；nodePart.ts 的 laneId 要求编码车道号小于 32768，所以最多 31 列。 */
export const COLUMN_STRIDE = 1024;

/** 宽 width 的非机动车道切成几列（至少 1 列）。 */
export function columnCount(width: number): number {
  return Math.max(1, Math.floor(width / BIKE_COLUMN_WIDTH + 1e-6));
}

/** 宽 width、切成 count 列的非机动车道里第 c 列（面向行驶方向从左数，从 0 起）中线离车道中线的横向距离，向右为正。 */
export function columnOffset(width: number, count: number, c: number): number {
  return -width / 2 + ((c + 0.5) * width) / count;
}

/** 车道 ref 的第 c 列。 */
export function columnRef(ref: LaneRef, c: number): LaneRef {
  return { segment: ref.segment, laneIndex: ref.laneIndex + c * COLUMN_STRIDE };
}

/** 编码车道号里的车道号。 */
export function laneOfColumn(code: number): number {
  return code % COLUMN_STRIDE;
}

/** 编码车道号里的列号。 */
export function columnOf(code: number): number {
  return Math.floor(code / COLUMN_STRIDE);
}

/** 进口 inCount 列、出口 outCount 列时，进口第 c 列连到出口的哪一列：列数相同一一对应，不同时按横向比例取最近的一列。 */
export function targetColumn(c: number, inCount: number, outCount: number): number {
  if (inCount === outCount) return c;
  if (inCount === 1) return Math.round((outCount - 1) / 2);
  return Math.round((c * (outCount - 1)) / (inCount - 1));
}

/**
 * 路径 p 向行驶方向右侧平移：起点平移 d0、终点平移 d1，中间按弧长线性过渡（米，向左为负）。
 * 每个点沿前后两点连线的法向平移，转弯半径大于平移量的平滑路径不会自交。两端平移都为 0 时原样返回。
 */
export function shiftPath(p: Polyline3, d0: number, d1: number): Polyline3 {
  if (d0 === 0 && d1 === 0) return p;
  const pts = p.points;
  const n = pts.length;
  const total = p.lengths[n - 1]!;
  return polyline3(
    pts.map((q, i) => {
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[Math.min(n - 1, i + 1)]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      const d = total > 0 ? d0 + ((d1 - d0) * p.lengths[i]!) / total : d0;
      return len > 0 ? { x: q.x + (dy / len) * d, y: q.y - (dx / len) * d, z: q.z } : q;
    }),
  );
}
