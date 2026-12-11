import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import type { EngineState } from './state';

// 每条机动车边的车速、流量、车数和排队数（车道查询用）。只读引擎状态，不改变模拟。

/** 车速低于它（m/s）算在排队，与路口统计相同。 */
export const QUEUE_SPEED = 1;
/** 流量低于它（辆/小时）且边上没有车时没有观测，与 EdgeStats.traffic 相同。 */
const OBSERVED_FLOW = 1;

/** 下标是边编号 0 … bikeEdgeStart-1。 */
export interface LaneLoad {
  /** 平均车速（m/s，滑动平均）；没有观测的边为 NaN。 */
  readonly speed: Float32Array;
  /** 平均车速 ÷ 限速；没有观测的边为 NaN。 */
  readonly speedRatio: Float32Array;
  /** 流量（辆/小时，滑动平均）。 */
  readonly flow: Float32Array;
  /** 边上现在的车数。 */
  readonly count: Uint16Array;
  /** 边上车速低于 QUEUE_SPEED 的车数。 */
  readonly queued: Uint16Array;
}

export function laneLoad(st: EngineState): LaneLoad {
  const { g, edgeStats, lists, store } = st;
  const n = g.bikeEdgeStart;
  const speed = new Float32Array(n);
  const speedRatio = new Float32Array(n);
  const flow = new Float32Array(n);
  const count = new Uint16Array(n);
  const queued = new Uint16Array(n);
  for (let e = 0; e < n; e++) {
    flow[e] = edgeStats.flow[e]!;
    const observed = edgeStats.flow[e]! >= OBSERVED_FLOW || lists.count[e] !== 0;
    speed[e] = observed ? edgeStats.speed[e]! : NaN;
    speedRatio[e] = observed ? edgeStats.speed[e]! / g.edgeSpeed[e]! : NaN;
    count[e] = lists.count[e]!;
    let q = 0;
    for (let v = lists.front[e]!; v !== -1; v = store.behind[v]!) {
      if (store.type[v] !== VEHICLE_BIKE && store.v[v]! < QUEUE_SPEED) q++;
    }
    queued[e] = q;
  }
  return { speed, speedRatio, flow, count, queued };
}
