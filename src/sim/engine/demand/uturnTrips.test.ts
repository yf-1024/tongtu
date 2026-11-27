import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { Rerouter } from '../routing/rerouter';
import { Simulation } from '../Simulation';
import { BodyOverlapCounter } from '../junction/testing';

// 掉头出行（SimConfig.uturnShare，docs/modules/demand.md"掉头出行"）。

function crossSim(share: number, seed = 5, demand = 60) {
  const { g } = compileScenario('cross');
  return new Simulation(g, { autoSignals: false, demandPerMinute: demand, uturnShare: share, debugInvariants: true }, seed);
}

describe('掉头出行', () => {
  it('比例为 0（模拟默认值）：没有掉头出行，出行序列与未加这项功能时相同', () => {
    const sim = crossSim(0);
    for (let k = 0; k < 3000; k++) sim.step();
    expect(sim.engine.uturnTrips).toBe(0);
    expect(sim.engine.uturnPasses).toBe(0);
    expect(sim.stats().completedTrips).toBeGreaterThan(10);
  });

  it('十字路口比例 0.3：掉头出行都在路口掉头并到达，没有重叠、死锁、丢车', () => {
    const sim = crossSim(0.3, 5, 90);
    const body = new BodyOverlapCounter();
    for (let k = 0; k < 6000; k++) {
      sim.step();
      body.update(sim.engine);
    }
    const st = sim.engine;
    const s = sim.stats();
    expect(st.uturnTrips).toBeGreaterThan(20);
    // 每辆掉头出行的车恰好掉头一次；车辆还在路上时尚未掉头，所以通过次数不超过出发数，且差不多
    expect(st.uturnPasses).toBeLessThanOrEqual(st.uturnTrips);
    expect(st.uturnPasses).toBeGreaterThan(st.uturnTrips * 0.8);
    expect(s.completedTrips).toBeGreaterThan(st.uturnTrips);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(s.unroutable).toBe(0);
    expect(body.hits).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0, conflictOccupied: 0 });
  }, 60000);

  it('重新寻路保持掉头对：路线仍经过 viaFrom → viaTo', () => {
    const sim = crossSim(1, 5, 120);
    const st = sim.engine;
    const { store, pool } = st;
    const rerouter = new Rerouter(st);
    let checked = 0;
    for (let k = 0; k < 1500 && checked < 5; k++) {
      sim.step();
      for (let v = 0; v < store.highWater && checked < 5; v++) {
        if (store.alive[v] !== 1 || store.viaTo[v]! < 0) continue;
        st.routeBudget = 10;
        const a = store.viaFrom[v]!;
        const b = store.viaTo[v]!;
        if (!rerouter.routeVehicle(v) || store.viaTo[v]! < 0) continue;
        const route = Array.from({ length: store.routeLength[v]! }, (_, i) => pool.get(store.routeStart[v]!, i));
        const i = route.indexOf(a);
        expect(i).toBeGreaterThanOrEqual(0);
        expect(route[i + 1]).toBe(b);
        checked++;
      }
    }
    expect(checked).toBe(5);
  });

  it('换图后还没掉头的车改按普通出行：掉头对清除，车辆继续到达终点', () => {
    const sim = crossSim(1, 5, 120);
    for (let k = 0; k < 600; k++) sim.step();
    const { store } = sim.engine;
    let before = 0;
    for (let v = 0; v < store.highWater; v++) if (store.alive[v] === 1 && store.viaTo[v]! >= 0) before++;
    expect(before).toBeGreaterThan(0);
    sim.setGraph(compileScenario('cross').g);
    for (let v = 0; v < store.highWater; v++) if (store.alive[v] === 1) expect(store.viaTo[v]).toBe(-1);
    for (let k = 0; k < 3000; k++) sim.step();
    const s = sim.stats();
    expect(s.lostVehicles).toBe(0);
    expect(s.completedTrips).toBeGreaterThan(30);
  });
});
