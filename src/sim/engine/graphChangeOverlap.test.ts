import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, buildGrid, v } from '../../core/testing/scenarios';
import { compileNetwork } from '../graph/testing';
import { Simulation } from './Simulation';

// 修路使路段变短时，放不下的车移除，不叠在边起点（docs/modules/graph-change.md"车辆的映射"）。
// 试玩里的复现：3 × 3 网格加断头路，出行率很高、出入口那几段排满后，在一个路口接一条 8 车道主干路。

describe('修路使路段变短', () => {
  it('放不下的车移除，之后防重叠计数保持 0', () => {
    const net = new RoadNetwork();
    buildGrid(net, 3, 150, 'collector-4', 100);
    const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, demandPerMinute: 3000 }, 5);
    sim.advance(120, 2000);
    expect(sim.stats().antiOverlap).toBe(0);
    const vehicles = sim.stats().vehicles;
    addRoad(net, v(150, 150), v(400, 400), { cs: 'arterial-4board-8' });
    sim.setGraph(compileNetwork(net).g);
    const removed = sim.stats().editRemovedVehicles;
    // 换图后同一条边上前后两车不重叠
    const { g, store, lists } = sim.engine;
    for (let e = 0; e < g.edgeCount; e++) {
      for (let a = lists.front[e]!, b = a === -1 ? -1 : store.behind[a]!; b !== -1; a = b, b = store.behind[b]!) {
        expect(store.s[b]!).toBeLessThanOrEqual(store.s[a]! - store.length[a]! + 1e-9);
      }
    }
    expect(sim.stats().vehicles).toBe(vehicles - removed);
    sim.advance(60, 1000);
    expect(sim.stats().antiOverlap).toBe(0);
  });
});
