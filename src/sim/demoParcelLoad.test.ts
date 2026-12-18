import { describe, expect, it } from 'vitest';
import { ACCEPT } from '../core/testing/tier';
import { DEFAULT_VEHICLE_MIX } from '../core/vehicleTypes';
import { compileScenario } from './graph/testing';
import { Simulation } from './engine/Simulation';
import { OverlapCensus, bodyOverlaps } from './engine/testing';
import { syncNetworkParcels } from './parcelDoorSync';

// 有地块的示例城市（51 个地块，车流由地块出行产生）10 分钟：车行门汇入、驶离、绕行不引起重叠和不可达（#615）。
// demoCityLoad.test.ts 的 demo 不同步地块，守的是去掉地块的路网；这里同步地块，守玩家实际看到的车流。
// 自行车并排骑行的少量重叠可接受，所以防重叠和车身相交只数机动车。

const SEEDS = [1, 2, 3];

describe.runIf(ACCEPT)('有地块的示例城市 10 分钟', () => {
  const { net, cache, g } = ACCEPT ? compileScenario('demo') : { net: null, cache: null, g: null };

  function play(seed: number, autoSignals: boolean) {
    const sim = new Simulation(g!, { demandPerMinute: 60, autoSignals, debugInvariants: seed === 1 }, seed);
    syncNetworkParcels(sim, net!, cache!);
    let overlaps = 0;
    for (let k = 0; k < 6000; k++) {
      sim.step();
      if (seed === 1 && autoSignals && k % 2 === 0) overlaps += bodyOverlaps(sim, 0.05, true).length;
    }
    return { sim, s: sim.stats(), overlaps };
  }

  for (const seed of SEEDS) {
    it(`种子 ${seed} 自动装灯：机动车不重叠、没有不可达和丢车`, () => {
      const { sim, s, overlaps } = play(seed, true);
      const car = s.antiOverlap - s.antiOverlapBikes;
      console.log(`有地块 demo 种子 ${seed}：完成 ${s.completedTrips}，机动车防重叠 ${car}，不可达 ${s.unroutable}，错过门 ${sim.engine.doors.missed}，车身相交 ${overlaps}`);
      expect(car).toBe(0);
      expect(s.unroutable).toBe(0);
      expect(s.lostVehicles).toBe(0);
      expect(s.completedTrips).toBeGreaterThan(400);
      if (seed === 1) {
        expect(overlaps).toBe(0);
        expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
      }
    }, 600_000);
  }

  // 默认交通组成含 12 m 的大货车、大客车：门所在路限行大货车时货运改用小货车，没有不可达
  it('默认交通组成，种子 1：机动车不重叠、没有不可达和丢车', () => {
    const sim = new Simulation(g!, { demandPerMinute: 60, autoSignals: true, debugInvariants: true, vehicleMix: DEFAULT_VEHICLE_MIX }, 1);
    syncNetworkParcels(sim, net!, cache!);
    let overlaps = 0;
    for (let k = 0; k < 6000; k++) {
      sim.step();
      if (k % 2 === 0) overlaps += bodyOverlaps(sim, 0.05, true).length;
    }
    const s = sim.stats();
    console.log(`有地块 demo 默认交通组成 种子 1：完成 ${s.completedTrips}，机动车防重叠 ${s.antiOverlap - s.antiOverlapBikes}，不可达 ${s.unroutable}，车身相交 ${overlaps}`);
    expect(s.antiOverlap - s.antiOverlapBikes).toBe(0);
    expect(s.unroutable).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(overlaps).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  }, 600_000);

  // 路口里和刚出路口的机动车车身相交（含掉头：车行门只能右进右出，要去对向的车在路口掉头，掉头车明显多于无地块时）
  it('种子 1 自动装灯：路口相关的机动车车身相交很少', () => {
    const sim = new Simulation(g!, { demandPerMinute: 60, autoSignals: true }, 1);
    syncNetworkParcels(sim, net!, cache!);
    const census = new OverlapCensus();
    for (let k = 1; k <= 6000; k++) {
      sim.step();
      if (k % 5 === 0) census.update(sim, true);
    }
    const inside = census.total('路口内');
    const lane = census.total('路口-车道');
    const hits = inside.hits + lane.hits;
    const pairs = inside.pairs + lane.pairs;
    console.log(`有地块 demo 路口相关相交 ${hits} 车辆对·步 / ${pairs} 对\n${census.describe()}`);
    // 修之前 441 车辆对·步；无地块的示例城市每分钟 250 次出行 5 分钟的验收（uturnBodyOverlap.test.ts）是 pairs < 10。剩下的是掉头车与相邻车道直行车的擦边
    expect(pairs, census.examples.join('\n')).toBeLessThan(10);
    expect(hits).toBeLessThanOrEqual(20);
  }, 600_000);

  it('种子 1 无信号：机动车不重叠、没有不可达', () => {
    const { s } = play(1, false);
    expect(s.antiOverlap - s.antiOverlapBikes).toBe(0);
    expect(s.unroutable).toBe(0);
  }, 600_000);
});
