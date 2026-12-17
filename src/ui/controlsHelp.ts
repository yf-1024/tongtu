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
    ['E', '进入 / 退出道路编辑'],
    ['B', '拆除'],
    ['点道路（编辑时）', '选中整条路或一段；点圆盘修改属性'],
    ['Shift + 点击（编辑时）', '多选 / 取消多选'],
    ['拖实心方块（编辑时）', '重画选中的路（拖动中 Tab 换线形）'],
    ['拖菱形（编辑时）', '改弯道半径'],
    ['V', '在光标处加弯点（编辑时）'],
    ['Delete', '删除选中的弯点或道路'],
    ['R', '输入弯道半径（编辑时选中一条路；留空回车取消锁定）'],
    ['拖节点旁箭头 / Alt+滚轮', '改节点高度（编辑时选中节点）'],
    ['U', '地下视图（修隧道或选中隧道时自动透视）'],
    ['空格', '暂停 / 继续'],
    ['?', '打开或关闭快捷键清单'],
    ['1 / 2', '直线 / 曲线（修路时）'],
    ['3', '点交点标签或按 3 切换：平交 / 下穿 / 上跨（修路时）'],
    ['4', '切换出入口车道数（修匝道时）'],
    ['Tab / R / G', '换线形 / 输入半径 / 输入坡度（修路、修匝道时）'],
    ['Backspace', '删除上一个中间点（修匝道时）'],
    ['PageUp / PageDown', '调高度（Shift ±5 m）'],
    ['按住 ⌥ / Alt', '自由放置（只吸附已有道路；修匝道时不对齐）'],
    ['Shift', '本笔折角（自由曲线、曲线终点，修路时）'],
    ['[ / ]', '调环岛中心岛半径（Shift ±5 m）'],
    ['Enter / 双击', '完成本笔或分支（修匝道时）'],
    ['Backspace', '退回上一个折点（画切分线时）'],
    ['Delete', '删除光标指向的切分线（区划时）'],
    ['Ctrl+Z / Ctrl+Y', '撤销 / 重做'],
    [CANCEL_KEY[device], '取消当前操作或选中；再按一次回到浏览'],
    ['Esc', '没选中时：关闭信息视图，再按打开菜单'],
  ];
}

/** 浏览工具的操作提示：只写这个工具独有的操作，相机和其他快捷键在快捷键清单（按 ?）里。 */
export const BROWSE_HINT = '点车查看路线 · 按 E 进入编辑';
