// 禁行、让行标志和信号灯头随镜头距离（相机到地面目标点）的大小。默认镜头距离及更远时禁行圆牌放大到 2.6 m；
// 拉近时缩小，免得几十米外看路口时标志挡住路口。

/** 这个距离及更远时保持原来的大小；与 CameraController 的初始距离相同。 */
export const SIGN_FULL_DISTANCE = 400;
/** 禁行圆牌在默认距离下的直径（米）：俯视的游戏镜头下实物尺寸几乎看不见，所以放大。 */
export const TURN_BAN_SIGN_SIZE = 2.6;
/** 拉近时禁行圆牌最小的直径，接近实物（约 0.8 m）。 */
export const TURN_BAN_SIGN_MIN = 0.9;
/**
 * 禁行圆牌直径：随距离的平方根缩小（屏幕上的大小随距离的平方根变大，拉近时仍然变大，只是没有原来那么快），
 * 约 48 m 时到最小值。
 */
export function turnBanSignSize(distance: number): number {
  const s = TURN_BAN_SIGN_SIZE * Math.sqrt(Math.max(distance, 0) / SIGN_FULL_DISTANCE);
  return Math.min(TURN_BAN_SIGN_SIZE, Math.max(TURN_BAN_SIGN_MIN, s));
}

/** 信号灯一个灯位的间距与禁行圆牌直径之比；实际灯头大小在 SignalLights.ts 里再乘一个系数。 */
export const SIGNAL_LAMP_RATIO = 0.65;

/** 信号灯头上一盏灯的间距（米），随镜头距离按禁行圆牌的曲线缩放，两者在画面上的比例不变。 */
export function signalLampSize(distance: number): number {
  return turnBanSignSize(distance) * SIGNAL_LAMP_RATIO;
}
