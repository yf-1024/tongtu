// 交通压力场景（浏览器 ?stress=grid、?stress=traffic，scripts/measure.mjs 的 stress-*，性能测试 perf/scenario.ts）的唯一一份常数。
// scripts/measure-load.mjs 写死了 40、100，scripts/measure-sim.mjs 的注释描述了这个场景，改这里时要同步。

/** 网格边长（每边几条路）。 */
export const STRESS_SIZE = 40;
/** 网格间距（米）。 */
export const STRESS_SPACING = 100;
/** 交通压力场景每条线两端伸出的断头路长度（米）。 */
export const STRESS_STUB = 100;
/** 先用大出行率升车辆数。 */
export const STRESS_WARM_DEMAND = 3000;
/** 升到目标车辆数后降到与完成速度大致相当的出行率。 */
export const STRESS_KEEP_DEMAND = 1000;
export const STRESS_TARGET_VEHICLES = 10000;
