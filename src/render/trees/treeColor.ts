// 树的实例颜色：树的顶点色是树种色，实例颜色乘在顶点色上。
// 三个通道给同一个值只改明度；改色相要让红、蓝通道反向偏移（树冠是绿色，加红偏黄绿、加蓝偏蓝绿）。
// 这里是纯函数，TreeLayer 只负责把它写进实例颜色。

/** hue 为 ±1 时红、蓝通道的偏移幅度。 */
const HUE_RED = 0.15;
const HUE_BLUE = 0.18;

/** 一棵树乘在顶点色上的实例颜色（线性 RGB），tint 是明度、hue 是色相偏移（−1 偏黄绿，1 偏蓝绿）。 */
export function instanceColorOf(tint: number, hue: number): [number, number, number] {
  return [tint * (1 - HUE_RED * hue), tint, tint * (1 + HUE_BLUE * hue)];
}
