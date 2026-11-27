/**
 * 滚轮事件的来源判断和到相机操作的换算。不依赖 DOM，方便在 Node 里测试。
 *
 * 浏览器不提供“这次滚轮来自鼠标还是触控板”的字段，只能按数值特征推测；
 * 推测不准时玩家可以在菜单里手动指定。
 */

/** 滚轮事件的实际来源。 */
export type WheelDevice = 'mouse' | 'trackpad';

/** 菜单里的“滚动操作”：自动识别，或手动指定一种设备。 */
export type ScrollMode = 'auto' | WheelDevice;

/** 判断所需的滚轮事件字段；time 为毫秒（如 WheelEvent.timeStamp）。 */
export interface WheelSample {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly time: number;
}

/** 上一次识别的结果和时间，用于同一次手势内沿用判断。 */
export interface WheelMemory {
  readonly device: WheelDevice;
  readonly time: number;
}

/** 两次滚轮事件间隔小于这个值（毫秒）算同一次手势。触控板惯性滚动的事件间隔约 16 ms。 */
export const GESTURE_GAP_MS = 150;

/** 像素模式下 |deltaY| 不小于这个值的整数增量按鼠标滚轮的一格处理（常见为 100 或 120）。 */
const MOUSE_MIN_STEP_PX = 50;

/**
 * 自动识别一次滚轮事件来自鼠标还是触控板。
 * 捏合（ctrlKey）不在这里判断：不论来源都按缩放处理，见 wheelAction。
 */
export function detectWheelDevice(s: WheelSample, prev: WheelMemory | null): WheelDevice {
  // 按行、按页滚动只有鼠标滚轮会产生
  if (s.deltaMode !== 0) return 'mouse';
  // 触控板一次手势会产生几十个事件，中途某个事件的数值像鼠标也不能切换，否则手势会一半平移一半缩放
  if (prev && s.time - prev.time >= 0 && s.time - prev.time < GESTURE_GAP_MS) return prev.device;
  if (s.deltaX !== 0) return 'trackpad';
  if (!Number.isInteger(s.deltaY)) return 'trackpad';
  return Math.abs(s.deltaY) >= MOUSE_MIN_STEP_PX ? 'mouse' : 'trackpad';
}

/** 一次滚轮事件对应的相机操作；像素量与指针拖动的像素同一单位。 */
export type WheelAction =
  | { readonly kind: 'zoom'; readonly deltaPx: number }
  | { readonly kind: 'pan'; readonly dx: number; readonly dy: number }
  | { readonly kind: 'rotate'; readonly dx: number; readonly dy: number };

/** deltaMode 为行、页时换算成像素的倍数。 */
const LINE_PX = 33;
const PAGE_PX = 400;

/**
 * 捏合的 deltaY 很小（每个事件约 1–10），乘这个倍数后交给与鼠标滚轮相同的指数缩放，
 * 一次完整的捏合约缩放 2–4 倍。
 */
export const PINCH_ZOOM_GAIN = 8;
/** 单个捏合事件换算后的上限：按住 Ctrl 转鼠标滚轮时一格也是 ctrlKey，不能放大 8 倍。 */
export const PINCH_ZOOM_MAX_PX = 150;

/**
 * 滚轮事件 → 相机操作。
 * - 带 ctrlKey（触控板捏合，或按住 Ctrl 转滚轮）：缩放。
 * - 鼠标：缩放。
 * - 触控板：双指滑动平移，按住 Alt 时左右旋转、上下俯仰。
 * 触控板的 delta 是内容滚动的方向，与手指移动方向相反，取反后与指针拖动的方向一致，地图跟着手指走。
 */
export function wheelAction(
  e: { readonly deltaX: number; readonly deltaY: number; readonly deltaMode: number; readonly ctrlKey: boolean; readonly altKey: boolean },
  device: WheelDevice,
): WheelAction {
  const scale = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1;
  const dx = e.deltaX * scale;
  const dy = e.deltaY * scale;
  if (e.ctrlKey) {
    const z = dy * PINCH_ZOOM_GAIN;
    return { kind: 'zoom', deltaPx: Math.max(-PINCH_ZOOM_MAX_PX, Math.min(PINCH_ZOOM_MAX_PX, z)) };
  }
  if (device === 'mouse') return { kind: 'zoom', deltaPx: dy };
  if (e.altKey) return { kind: 'rotate', dx: -dx, dy: -dy };
  return { kind: 'pan', dx: -dx, dy: -dy };
}
