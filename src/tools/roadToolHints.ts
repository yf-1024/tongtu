import type { HintText } from './EditorContext';
import { cancelKeys } from './hints';

export const IDLE_HINT: HintText = (d) =>
  `点击放下起点 · 1 直线 / 2 曲线 · ${cancelKeys(d)} 退出`;
export const CURVE_IDLE_HINT: HintText = (d) =>
  `曲线·自动：点击放下起点 · 2 切到自由 · ${cancelKeys(d)} 退出`;
export const FREE_IDLE_HINT: HintText = (d) =>
  `曲线·自由：点击放下起点 · 2 切回自动 · ${cancelKeys(d)} 退出`;
export const FREE_CONTROL_HINT: HintText = (d) =>
  `自由曲线：点击放下控制点 · 2 切回自动 · ${cancelKeys(d)} 撤回`;
export const FREE_END_HINT: HintText = (d) => `点击放下终点 · ${cancelKeys(d)} 撤回`;
export const FREE_FALLBACK_HINT: HintText = (d) => `终点接路端：按自动线形 · Tab 换线形 · ${cancelKeys(d)} 撤回`;
export const FREE_RAMP_NOTE = '匝道线形按两端相切自动求解';
export const CURVE_END_HINT: HintText = (d) =>
  `点击放下终点 · Tab 换线形 · ${cancelKeys(d)} 结束`;
export const END_HINT: HintText = (d) => `点击放下终点 · ${cancelKeys(d)} 取消`;
export const CONTINUE_HINT: HintText = (d) => `继续点击延长 · ${cancelKeys(d)} 结束`;
export const RAMP_IDLE_HINT: HintText = (d) =>
  `点快速路或空地放起点 · ${cancelKeys(d)} 退出`;
export const COLLECTOR_IDLE_HINT: HintText = (d) =>
  `集散车道：点单幅快速路右侧放起点 · ${cancelKeys(d)} 退出`;
export const PARALLEL_IDLE_HINT: HintText = (d) =>
  `平行路：点击放下整组起点 · 1 直线 / 2 曲线 · ${cancelKeys(d)} 退出`;

