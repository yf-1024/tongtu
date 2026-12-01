import type { WheelDevice } from '../tools/wheelInput';

/** 一行操作说明：[按键或手势, 作用]。 */
export type HelpRow = readonly [string, string];

/** 相机操作说明：键盘部分两种设备共用，指针部分按鼠标 / 触控板分开写。 */
const CAMERA_KEY_ROWS: readonly HelpRow[] = [
  ['WASD / 方向键', '平移'],
  ['Q / E', '旋转'],
  ['R / F', '俯仰'],
];

const CAMERA_POINTER_ROWS: Readonly<Record<WheelDevice, readonly HelpRow[]>> = {
  mouse: [
    ['滚轮', '缩放'],
    ['中键拖动', '旋转'],
    ['右键拖动', '平移'],
  ],
  trackpad: [
    ['双指滑动', '平移'],
    ['双指捏合', '缩放'],
    ['⌥ + 双指左右滑', '旋转'],
    ['⌥ + 双指上下滑', '俯仰'],
  ],
};

const CANCEL_KEY: Readonly<Record<WheelDevice, string>> = {
  mouse: '右键 / Esc',
  trackpad: '双指轻点 / Esc',
};

/** 菜单“快捷键说明”的全部行。 */
export function shortcutRows(device: WheelDevice): readonly HelpRow[] {
  return [
    ...CAMERA_KEY_ROWS,
    ...CAMERA_POINTER_ROWS[device],
    ['左键点车', '查看路线（浏览、交通时）'],
    ['B', '拆除'],
    ['U', '地下视图：整个画面透视，看隧道（修隧道、选中隧道时光标周围或沿线自动透视）'],
    ['空格', '暂停 / 继续'],
    ['1 / 2', '直线 / 曲线（修路时）'],
    ['3', '交叉方式：平交 / 下穿 / 上跨（修路时）'],
    ['4', '出入口单车道 / 双车道（选双车道匝道时）'],
    ['Tab / R / G', '换线形候选（修普通路）/ 输入半径 / 输入坡度（修路、修匝道时）'],
    ['Backspace', '去掉上一个中间点（修匝道时）'],
    ['PageUp / PageDown', '调离地高度（Shift ±5 m）'],
    ['按住 ⌥ / Alt', '自由放置（只吸附已有道路）'],
    ['Ctrl+Z / Ctrl+Y', '撤销 / 重做'],
    [CANCEL_KEY[device], '取消当前操作或选中的东西，再按一次回到浏览'],
    ['Esc', '浏览时什么都没选中：关闭信息视图，再按打开菜单'],
  ];
}

/** 浏览工具的状态栏提示：只写这个工具独有的操作，相机和其他快捷键在菜单“快捷键说明”里。 */
export const BROWSE_HINT = '左键点车查看路线 · E 进入道路编辑 · 快捷键见菜单';
