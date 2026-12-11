import { type Changeset, emptyChangeset } from '../commands/Changeset';
import { wideningProblems } from './laneOperations';
import type { RoadNetwork } from './RoadNetwork';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { SPEED_LIMIT_MAX_KMH, SPEED_LIMIT_MIN_KMH } from './rules';
import { sameTrafficRules, settingsChange, withRules } from './trafficSettings';
import type { AutoSignalClass, RoadClass, TrafficRules } from './types';
import { OverlayView } from './view';

// 批量规则的修改操作（docs/design/junctions.md"默认控制"）：各等级默认限速、自动装灯门槛。
// 和 operations.ts 一样是纯规划函数：读取路网，返回变更集或中文错误，由撤销栈执行。

export type RulesEditResult = { readonly ok: true; readonly changeset: Changeset } | { readonly ok: false; readonly errors: string[] };

/** 设定或取消（speedKmh 为 null）一个道路等级的默认限速；只影响没单独设过限速的路段。 */
export function planSetClassSpeedLimit(net: RoadNetwork, roadClass: RoadClass, speedKmh: number | null): RulesEditResult {
  if (speedKmh !== null && (!Number.isInteger(speedKmh) || speedKmh < SPEED_LIMIT_MIN_KMH || speedKmh > SPEED_LIMIT_MAX_KMH)) {
    return { ok: false, errors: [`${ROAD_CLASS_NAMES[roadClass]}的默认限速要是 ${SPEED_LIMIT_MIN_KMH}–${SPEED_LIMIT_MAX_KMH} km/h 的整数`] };
  }
  const speeds: Partial<Record<RoadClass, number>> = { ...net.rules.classSpeedsKmh };
  if (speedKmh === null) delete speeds[roadClass];
  else speeds[roadClass] = speedKmh;
  const rules: TrafficRules = { ...net.rules, classSpeedsKmh: speeds };
  if (sameTrafficRules(net.rules, rules)) return { ok: true, changeset: emptyChangeset() };
  const change = settingsChange(net.settings, withRules(net.settings, rules));
  if (!change) return { ok: true, changeset: emptyChangeset() };
  const changeset: Changeset = { ...emptyChangeset(), ...change };
  // 限速变了侧向净宽、槽宽跟着变，全路网的进口道展宽都可能放不下：先拦下来，免得存档校验不过
  const problem = wideningProblems(net, new OverlayView(net, changeset), '改这个等级的默认限速后一条路的进口道展宽放不下：');
  if (problem) return { ok: false, errors: [problem] };
  return { ok: true, changeset };
}

/** 设定自动装信号灯的道路等级门槛（次干路及以上、主干路及以上）。 */
export function planSetAutoSignalClass(net: RoadNetwork, value: AutoSignalClass): RulesEditResult {
  const rules: TrafficRules = { ...net.rules, autoSignalClass: value };
  if (sameTrafficRules(net.rules, rules)) return { ok: true, changeset: emptyChangeset() };
  const change = settingsChange(net.settings, withRules(net.settings, rules));
  return { ok: true, changeset: change ? { ...emptyChangeset(), ...change } : emptyChangeset() };
}
