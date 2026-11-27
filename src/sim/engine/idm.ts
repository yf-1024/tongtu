// 智能驾驶模型（IDM）的加速度（docs/modules/vehicles.md"跟车"）。

/**
 * v：本车速度；v0：期望速度；gap：到前车车尾的距离（没有前车为 Infinity）；dv：本车速度 − 前车速度；
 * T：车头时距；a、b：最大加速度、舒适减速度；s0：最小间距；delta：加速度指数。
 */
export function idmAcceleration(
  v: number,
  v0: number,
  gap: number,
  dv: number,
  T: number,
  a: number,
  b: number,
  s0: number,
  delta: number,
): number {
  const free = v0 > 0 ? 1 - Math.pow(v / v0, delta) : -1;
  if (gap === Infinity) return a * free;
  const sStar = s0 + Math.max(0, v * T + (v * dv) / (2 * Math.sqrt(a * b)));
  // 间距为 0 或负时按一个很小的间距算，得到最大程度的制动；真正的重叠由防重叠兜底处理
  const g = Math.max(gap, 0.01);
  return a * (free - (sStar / g) * (sStar / g));
}
