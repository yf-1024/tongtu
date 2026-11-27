import { RoadNetwork } from '../../../core/network/RoadNetwork';
import type { CrossSectionElement } from '../../../core/network/types';
import { addRoad, v } from '../../../core/testing/scenarios';
import { type Compiled, compileNetwork } from '../../graph/testing';
import type { Simulation } from '../Simulation';

// 变道测试共用的工具（只给测试用）。

/** 由西向东的单行直路，两条同向车道；separated 为 true 时两条车道之间隔着路缘带（不能变道）。限速 60 km/h。 */
export function onewayTwoLanes(length: number, separated: boolean): Compiled {
  const lane: CrossSectionElement = { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 };
  const net = new RoadNetwork();
  net.registerCrossSection({
    id: 'test-oneway',
    name: '测试',
    roadClass: 'collector',
    speedLimitKmh: 60,
    elements: separated
      ? [{ kind: 'sidewalk', width: 2.5 }, lane, { kind: 'median', style: 'paint', width: 1 }, lane, { kind: 'sidewalk', width: 5.5 }]
      : [{ kind: 'sidewalk', width: 3 }, lane, lane, { kind: 'sidewalk', width: 6 }],
  });
  addRoad(net, v(0, 0), v(length, 0), { cs: 'test-oneway' });
  return compileNetwork(net);
}

export interface LaneChangeEvent {
  readonly slot: number;
  /** 变道前所在的车道边和车头弧长（本步开始时）。 */
  readonly from: number;
  readonly fromS: number;
  /** 变道后所在的边（本步结束时；同一步里又驶过边终点时是下一条边）。 */
  readonly to: number;
}

/**
 * 推进一步，把这一步里发生的变道追加到 out。变道当步冷却时间恰好等于配置值（冷却只在不判定变道的步里递减），
 * 变道发生在一步的开头，所以本步开始时的边和弧长就是变道前的位置。
 * 变道后同一步里就到达终点被移除的车不会出现在结果里。
 */
export function stepWithLaneChanges(sim: Simulation, out: LaneChangeEvent[]): void {
  const st = sim.engine;
  const store = st.store;
  const n = store.highWater;
  const edge = Array.from(store.edge.subarray(0, n));
  const s = Array.from(store.s.subarray(0, n));
  const id = Array.from(store.id.subarray(0, n));
  sim.step();
  for (let k = 0; k < n; k++) {
    if (store.alive[k] !== 1 || store.id[k] !== id[k]) continue;
    if (store.laneChangeCooldown[k] !== st.config.laneChangeCooldown) continue;
    out.push({ slot: k, from: edge[k]!, fromS: s[k]!, to: store.edge[k]! });
  }
}
