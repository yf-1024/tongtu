import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../../core/geometry/GeometryCache';
import { buildScenario } from '../../../core/testing/scenarios';
import { ACCEPT } from '../../../core/testing/tier';
import { compileLaneGraph } from '../../graph/compile';
import { BodyOverlapCounter } from '../junction/testing';
import { syncNetworkParcels } from '../../parcelDoorSync';
import { Simulation } from '../Simulation';

// 示例城市只开自行车：红灯不驶入路口，路口里自行车与别的车、自行车与自行车车身基本不相交
// （M5-P243：修之前种子 1 红灯驶入 1 次、自行车对自行车相交 268 对，最深 1.14 m）。
describe('自行车路口里的避让', () => {
  it.runIf(ACCEPT)('示例城市只开自行车，种子 1，10 分钟：红灯驶入 0，车身相交只剩相邻列左转收拢的少数几对', () => {
    const net = buildScenario('demo');
    const cache = new GeometryCache(net);
    const g = compileLaneGraph(net, cache, { bikes: true });
    const sim = new Simulation(g, { demandPerMinute: 300, pedestrians: false, bikeMultiplier: 0.5, debugInvariants: true }, 1);
    syncNetworkParcels(sim, net, cache);
    const body = new BodyOverlapCounter();
    for (let k = 0; k < 6000; k++) {
      sim.step();
      body.update(sim.engine);
    }
    expect(sim.stats().redLightEntries).toBe(0);
    expect(body.pairsByKind.vehicleVehicle).toBe(0);
    expect(body.pairsByKind.bikeVehicle).toBe(0);
    // 门槛 30：相邻两列左转自行车拐进待行区时路线交叉，产生少量车身重叠；项目负责人 11-25 决定接受，不为此缩短待行区
    // （决策记录 2026-11-24-待行区错开并排.md）
    expect(body.pairsByKind.bikeBike).toBeLessThanOrEqual(30);
  }, 120000);
});
