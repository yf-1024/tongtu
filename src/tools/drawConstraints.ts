import type { Vec2 } from '../core/math/types';

/**
 * p 在射线 origin + t·dir（dir 为单位向量）上的投影，t 不小于 minT。
 * 平行路组续画（直线模式）的终点、曲线·自由的控制点都要落在已有路的切线上，接点处才能相切。
 */
export function projectOntoRay(origin: Vec2, dir: Vec2, p: Vec2, minT: number): Vec2 {
  const t = Math.max(minT, (p.x - origin.x) * dir.x + (p.y - origin.y) * dir.y);
  return { x: origin.x + dir.x * t, y: origin.y + dir.y * t };
}
