import type { Vec2 } from '../core/math/types';
import { CELL_SIZE } from '../core/units';

/** 负数用真正的减号，和数字等宽对齐。 */
function signed(n: number): string {
  return n < 0 ? `−${-n}` : String(n);
}

/**
 * 状态栏的光标坐标："x 5 m · y −121 m（0, −16 格）"。
 * 米数向下取整，与格坐标 floor(米 / 格宽) 的取法一致：floor(floor(x) / 8) 恒等于 floor(x / 8)，两者不会看起来对不上。
 */
export function coordText(cursor: Vec2 | null): string {
  if (!cursor) return 'x — · y —';
  const x = Math.floor(cursor.x);
  const y = Math.floor(cursor.y);
  return `x ${signed(x)} m · y ${signed(y)} m（${signed(Math.floor(x / CELL_SIZE))}, ${signed(Math.floor(y / CELL_SIZE))} 格）`;
}
