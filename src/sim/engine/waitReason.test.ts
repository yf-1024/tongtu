import { describe, expect, it } from 'vitest';
import { compileScenario } from '../graph/testing';
import { J_WAIT_CONTROL, J_WAIT_EXIT, J_WAIT_PED, J_WAIT_QUEUE } from './junction/rules';
import { Simulation } from './Simulation';
import { vehicleWait } from './waitReason';

// 单辆车的停车原因（waitReason.ts）。场景 cross 是自动装灯的十字路口，开行人。

function run(inspect: boolean) {
  const { g } = compileScenario('cross');
  const sim = new Simulation(g, { demandPerMinute: 60 }, 1);
  const st = sim.engine;
  const kinds = new Set<string>();
  let pedestrianWithCrosswalk = 0;
  let pedestrianWaits = 0;
  let stopped = 0;
  let stoppedNone = 0;
  for (let k = 0; k < 6000; k++) {
    sim.step();
    if (!inspect) continue;
    const { store } = st;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const w = vehicleWait(st, v);
      kinds.add(w.kind);
      if (store.v[v]! < 0.1) {
        stopped++;
        if (w.kind === 'none') stoppedNone++;
      }
      const state = store.junctionState[v]!;
      const onLane = store.junctionEdge[v] !== -1 && g.edgeKind[store.edge[v]!] === 0;
      if (!onLane) continue;
      if (state === J_WAIT_CONTROL) expect(w.kind).toBe('signal');
      if (state === J_WAIT_PED) {
        expect(w.kind).toBe('pedestrian');
        pedestrianWaits++;
        if (w.crosswalk) pedestrianWithCrosswalk++;
      }
      if (state === J_WAIT_QUEUE) expect(w.kind).toBe('queue');
      if (state === J_WAIT_EXIT) expect(w.kind).toBe('exit');
    }
  }
  return { sim, kinds, pedestrianWaits, pedestrianWithCrosswalk, stopped, stoppedNone };
}

describe('vehicleWait', () => {
  it('等红灯、等行人、排队：原因与路口状态一致，等行人时给出横道', () => {
    const { kinds, pedestrianWaits, pedestrianWithCrosswalk, stopped, stoppedNone } = run(true);
    // 车速接近 0 的车几乎都有原因：前车在下游的边或路口连接上时 store.ahead 链不到，要按找前车的规则查
    expect(stopped).toBeGreaterThan(0);
    expect(stoppedNone / stopped).toBeLessThan(0.02);
    expect(kinds.has('signal')).toBe(true);
    expect(kinds.has('queue')).toBe(true);
    expect(pedestrianWaits).toBeGreaterThan(0);
    // 查询时行人刚走完的少数几步里找不到横道，其余都应有
    expect(pedestrianWithCrosswalk / pedestrianWaits).toBeGreaterThan(0.8);
  });

  it('只读：每步查询所有车，模拟结果与不查询时完全相同', () => {
    const a = run(true).sim;
    const b = run(false).sim;
    expect(a.time).toBe(b.time);
    expect(a.engine.completedTrips).toBe(b.engine.completedTrips);
    expect(a.engine.store.count).toBe(b.engine.store.count);
    expect(a.engine.junctions.conflictChecks).toBe(b.engine.junctions.conflictChecks);
    const pos = (s: Simulation) => Array.from(s.engine.store.s.subarray(0, s.engine.store.highWater));
    expect(pos(a)).toEqual(pos(b));
  });

  it('累计停车时间和延误：不为负，停车时间随停车增加', () => {
    const { sim } = run(false);
    let stopped = 0;
    for (let v = 0; v < sim.engine.store.highWater; v++) {
      if (sim.engine.store.alive[v] !== 1) continue;
      const info = sim.vehicleInfo(sim.engine.store.id[v]!)!;
      expect(info.delaySeconds).toBeGreaterThanOrEqual(0);
      expect(info.stopSeconds).toBeGreaterThanOrEqual(0);
      expect(info.desiredSpeed).toBeGreaterThan(0);
      expect(info.speedLimit).toBeGreaterThan(0);
      if (info.stopSeconds > 5) stopped++;
    }
    expect(stopped).toBeGreaterThan(0);
  });
});
