// 按方位角给进口道命名（界面和修改操作的原因文字共用）。

const DIRECTIONS = ['东', '东北', '北', '西北', '西', '西南', '南', '东南'] as const;

/** 方位角（从正东起逆时针）落在哪个八方位。 */
export function compassName(angle: number): string {
  const sector = Math.round(angle / (Math.PI / 4));
  return DIRECTIONS[((sector % 8) + 8) % 8]!;
}

/**
 * 进口道按车辆驶来的方向命名，如"南进口"：界面（车道连接、让行标志、进口设置、时间条）和原因文字都用这种写法。
 * angle 是臂离开节点方向的方位角，车辆从这条臂驶来，所以就是这个方向。
 */
export function approachShortName(angle: number): string {
  return `${compassName(angle)}进口`;
}
