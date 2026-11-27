/**
 * 格子边长（米）。道路红线宽度、街坊尺寸和格点吸附都以它为单位。
 * 世界网格以原点为格点，格线与 x、y 轴平行。
 */
export const CELL_SIZE = 8;

/** 米 → 格（不取整）。 */
export function metersToCells(meters: number): number {
  return meters / CELL_SIZE;
}
