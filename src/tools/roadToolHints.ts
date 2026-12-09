import type { HintText } from './EditorContext';
import { HEIGHT_KEYS, cancelKeys } from './hints';

export const IDLE_HINT: HintText = (d) =>
  `点击放下起点 · 1 直线 / 2 曲线 · ${HEIGHT_KEYS} · R 半径 · G 按坡度建造 · 按住 Alt 自由放置 · ${cancelKeys(d)} 退出`;
export const CURVE_IDLE_HINT: HintText = (d) =>
  `曲线·自动：点击放下起点 · 1 直线 / 2 切到自由（手放控制点）· ${HEIGHT_KEYS} · R 半径 · G 按坡度建造 · ${cancelKeys(d)} 退出`;
export const FREE_IDLE_HINT: HintText = (d) =>
  `曲线·自由：点击放下起点 · 1 直线 / 2 切回自动 · ${HEIGHT_KEYS} · R 半径 · G 按坡度建造 · ${cancelKeys(d)} 退出`;
export const FREE_CONTROL_HINT: HintText = (d) =>
  `自由曲线：点击放下控制点（两条切线的交点）· 2 切回自动 · R 半径 · Shift 本笔折角 · ${cancelKeys(d)} 撤回起点`;
export const FREE_END_HINT: HintText = (d) => `点击放下终点 · R 半径 · G 坡度 · ${cancelKeys(d)} 撤回控制点`;
export const FREE_FALLBACK_HINT: HintText = (d) => `终点接路端：两端相切，按自动求 · Tab 切线形 · R 半径 · ${cancelKeys(d)} 撤回控制点`;
export const FREE_RAMP_NOTE = '匝道的线形按两端相切自动求，没有自由曲线';
export const CURVE_END_HINT: HintText = (d) =>
  `点击放下终点，按住拖出终点方向 · Tab 切线形 · R 半径 · G 坡度 · Shift 本笔折角 · ${cancelKeys(d)} 结束这条路`;
export const END_HINT: HintText = (d) => `点击放下终点 · 按住 Alt 自由放置 · ${cancelKeys(d)} 取消`;
export const CONTINUE_HINT: HintText = (d) => `继续点击延长 · ${cancelKeys(d)} 结束这条路`;
export const RAMP_IDLE_HINT: HintText = (d) =>
  `匝道：点单幅快速路起点修出口（点左侧是左侧出口）；点空地起点、终点点快速路修入口；两点分别在两处主线上修连接匝道；点双车道匝道的断头修分岔 · ${HEIGHT_KEYS} · ${cancelKeys(d)} 退出`;
export const COLLECTOR_IDLE_HINT: HintText = (d) =>
  `集散车道：在单幅快速路右侧先点起点（从这里分出），再在同一条主线右侧下游点终点（从这里汇回）· ${HEIGHT_KEYS} · ${cancelKeys(d)} 退出`;
export const PARALLEL_IDLE_HINT: HintText = (d) =>
  `平行：点击放下整组中心线的起点，靠近一组平行路的路端时整组续画 · 1 直线 / 2 曲线 · ${HEIGHT_KEYS} · G 按坡度建造 · ${cancelKeys(d)} 退出`;

