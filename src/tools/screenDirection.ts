import type { Vec2 } from '../core/math/types';
import type { ToolContext } from './Tool';

/** 屏幕上的方向（单位向量，右、下为正）。 */
export type ScreenDir = { readonly x: number; readonly y: number };

/**
 * 屏幕位置 p 处的一个地面位移（dx, dy，米，地图坐标）在屏幕上朝哪个方向（单位向量，右、下为正）。
 * 用 p 处屏幕右、下各 40 像素在高程 elevation 的水平面上的位移换算；取不到地面点或位移为零时为 null。
 */
export function screenDirection(ctx: Pick<ToolContext, 'pickGround'> | null, p: { x: number; y: number }, elevation: number, dx: number, dy: number): { x: number; y: number } | null {
  if (!ctx) return null;
  const o = ctx.pickGround(p.x, p.y, elevation);
  const ex = ctx.pickGround(p.x + 40, p.y, elevation);
  const ey = ctx.pickGround(p.x, p.y + 40, elevation);
  if (!o || !ex || !ey) return null;
  // 解 d = a * (ex - o) + b * (ey - o)，(a, b) 就是屏幕方向
  const ax = ex.x - o.x;
  const ay = ex.y - o.y;
  const bx = ey.x - o.x;
  const by = ey.y - o.y;
  const det = ax * by - ay * bx;
  if (Math.abs(det) < 1e-9) return null;
  const a = (dx * by - dy * bx) / det;
  const b = (ax * dy - ay * dx) / det;
  const len = Math.hypot(a, b);
  return len < 1e-9 ? null : { x: a / len, y: b / len };
}

/** 屏幕位置 p 处指向地面点 target 的屏幕方向。 */
export function screenDirectionTo(ctx: Pick<ToolContext, 'pickGround'> | null, p: { x: number; y: number }, elevation: number, target: Vec2): { x: number; y: number } | null {
  const o = ctx?.pickGround(p.x, p.y, elevation);
  return o ? screenDirection(ctx, p, elevation, target.x - o.x, target.y - o.y) : null;
}
