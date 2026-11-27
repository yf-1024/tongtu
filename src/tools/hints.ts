import type { WheelDevice } from './wheelInput';

/** 状态栏提示里"取消 / 退出"的操作：触控板的双指轻点就是浏览器的右键单击。 */
export function cancelKeys(device: WheelDevice): string {
  return device === 'trackpad' ? '双指轻点 / Esc' : '右键 / Esc';
}

/**
 * 路口的臂变了、车道连接或信号配时被恢复默认时的状态栏通知（docs/modules/traffic-edit.md"状态栏通知"）；
 * 都没有被恢复时为 null。两种都有时合成一条。
 */
export function resetNotice(r: { readonly laneLinksReset: readonly unknown[]; readonly controlReset: readonly unknown[] }): string | null {
  const links = r.laneLinksReset.length > 0;
  const control = r.controlReset.length > 0;
  if (links && control) return '路口的车道连接和信号配时已恢复默认';
  if (links) return '路口的车道连接已恢复默认';
  if (control) return '路口的信号配时已恢复默认';
  return null;
}

/** 状态栏里调离地高度的按键说明（RoadTool.adjustHeight：一次 1 m，按住 Shift 一次 5 m）。 */
export const HEIGHT_KEYS = 'PageUp/PageDown 离地高度（Shift 一次 5 m）';
