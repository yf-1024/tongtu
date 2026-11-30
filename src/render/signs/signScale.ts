import type { Camera } from 'three';
import { Vector3 } from 'three';

// 禁行、让行标志、信号灯头和限速标志随镜头距离（相机到地面目标点）的大小。默认镜头距离及更远时与原来一样：
// 禁行圆牌放大到 2.6 m，限速标志屏幕上固定大小；拉近时缩小，免得几十米外看路口时标志挡住路口。

/** 这个距离及更远时保持原来的大小；与 CameraController 的初始距离相同。 */
export const SIGN_FULL_DISTANCE = 400;
/** 禁行圆牌在默认距离下的直径（米）：俯视的游戏镜头下实物尺寸几乎看不见，所以放大。 */
export const TURN_BAN_SIGN_SIZE = 2.6;
/** 拉近时禁行圆牌最小的直径，接近实物（约 0.8 m）。 */
export const TURN_BAN_SIGN_MIN = 0.9;
/** 限速标志在默认距离及更远时的屏幕大小：占视口高度的比例约为它 / 0.83（45° 视角）。 */
export const SPEED_LIMIT_SCREEN_SIZE = 0.032;
/** 这个距离及更近时，限速标志与禁行圆牌一样大。 */
export const SPEED_LIMIT_NEAR = 60;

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

/** 默认距离到 SPEED_LIMIT_NEAR 之间屏幕大小按距离的幂次缩小，指数取让两端接上的值（约 0.34）。 */
const SPEED_EXPONENT =
  Math.log((SPEED_LIMIT_SCREEN_SIZE * SPEED_LIMIT_NEAR) / turnBanSignSize(SPEED_LIMIT_NEAR)) /
  Math.log(SIGN_FULL_DISTANCE / SPEED_LIMIT_NEAR);

/**
 * 限速标志的屏幕大小（不随深度衰减的精灵的 scale）。乘以距离约等于它在目标点处相当的世界尺寸。
 * 默认距离下相当于 12.8 m，比禁行圆牌大得多（限速模式下要一眼看清每段路的数字）；
 * 拉近时缩得比禁行圆牌快，SPEED_LIMIT_NEAR 及更近时与禁行圆牌一样大。
 */
export function speedLimitScreenSize(distance: number): number {
  if (distance >= SIGN_FULL_DISTANCE) return SPEED_LIMIT_SCREEN_SIZE;
  if (distance >= SPEED_LIMIT_NEAR) return SPEED_LIMIT_SCREEN_SIZE * (distance / SIGN_FULL_DISTANCE) ** SPEED_EXPONENT;
  return turnBanSignSize(distance) / Math.max(distance, 1);
}

const _dir = new Vector3();
const ORBIT_DISTANCE_KEY = 'orbitDistance';

/** 渲染器每帧把 CameraController 的镜头距离记在相机上，orbitDistanceOf 读它：目标点在起伏地面上时，相机高度不等于离地高度。 */
export function recordOrbitDistance(camera: Camera, distance: number): void {
  camera.userData[ORBIT_DISTANCE_KEY] = distance;
}

/**
 * 镜头距离，给拿不到 CameraController 的对象（工具里建的限速标志）用。
 * 记过镜头距离（recordOrbitDistance）就用它；没有时从相机推：目标点在 Three.js 的 y = 0 平面上，距离 = 相机高度 / 视线向下的分量（只适用于平地）。
 */
export function orbitDistanceOf(camera: Camera): number {
  const recorded = camera.userData[ORBIT_DISTANCE_KEY];
  if (typeof recorded === 'number') return recorded;
  camera.getWorldDirection(_dir);
  const down = -_dir.y;
  return down > 1e-3 ? camera.position.y / down : SIGN_FULL_DISTANCE;
}
