import { describe, expect, it } from 'vitest';
import type { Changeset } from '../../../core/commands/Changeset';
import { planRemoveSegment } from '../../../core/network/operations';
import type { RoadNetwork } from '../../../core/network/RoadNetwork';
import { planRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork } from '../../graph/testing';
import { DIR_FORWARD } from '../../graph/types';
import { Simulation } from '../Simulation';
import { checkInvariants, gridWithGateways, newReport, nodeAt, segmentBetween, straightRoad } from '../testing';

// 门（docs/modules/doors.md）：车从路段中间的门出发、到门前驶离路网，只进出门所在方向的最右车道。

/** 600 m 双向 4 车道直路，正向（向东）中点放一个门；两端是出入口。 */
function scene(seed = 3) {
  const c = straightRoad(600, 'collector-4');
  const sim = new Simulation(c.g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, seed);
  const west = nodeAt(c.net, v(0, 0));
  const east = nodeAt(c.net, v(600, 0));
  const seg = c.g.edgeSegment[0]!;
  const door = sim.addDoor({ segment: seg, direction: DIR_FORWARD, x: 300, y: 0 });
  return { c, sim, west, east, seg, door };
}

describe('门', () => {
  it('门在这个方向的最右车道上', () => {
    const { sim, door } = scene();
    const g = sim.engine.g;
    const lane = sim.engine.doors.lane(door);
    expect(g.edgeRight[lane]).toBe(-1);
    expect(g.edgeLeft[lane]).not.toBe(-1);
    expect(sim.engine.doors.s(door)).toBeCloseTo(300 - (600 - g.edgeLength[lane]!) / 2, 0);
  });

  it('门内排队的车依次汇入最右车道，开到对外出入口', () => {
    const { sim, east, door } = scene();
    for (let k = 0; k < 20; k++) sim.addDoorTrip({ door }, { node: east });
    expect(sim.doors()[0]!.queued).toBe(20);
    const doorS = sim.engine.doors.s(door);
    const store = sim.engine.store;
    // 每辆车第一次出现时车头离门的距离：出发那一步可能已经变道，弧长按比例不变
    let entered = 0;
    const seen = new Set<number>();
    for (let k = 0; k < 3000 && sim.stats().completedTrips < 20; k++) {
      sim.step();
      for (let s = 0; s < store.highWater; s++) {
        if (store.alive[s] !== 1 || seen.has(store.id[s]!)) continue;
        seen.add(store.id[s]!);
        if (Math.abs(store.s[s]! - doorS) < 1) entered++;
      }
    }
    const s = sim.stats();
    expect(s.completedTrips).toBe(20);
    expect(entered).toBe(20);
    expect(sim.doors()[0]).toMatchObject({ queued: 0, departed: 20, arrived: 0 });
    expect(s.antiOverlap).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('从出入口开来的车换到最右车道，在门前驶离路网', () => {
    const { sim, west, door } = scene();
    const doors = sim.engine.doors;
    const lane = doors.lane(door);
    const store = sim.engine.store;
    // 每辆车最后一次出现时所在的车道和弧长
    const last = new Map<number, { edge: number; s: number }>();
    // 每 3 s 放一辆：同时放出的车在两条车道上排成密集车队，左车道的车找不到空当换进最右车道
    for (let k = 0; k < 3000 && sim.stats().completedTrips < 30; k++) {
      if (k < 900 && k % 30 === 0) sim.addDoorTrip({ node: west }, { door });
      sim.step();
      for (let s = 0; s < store.highWater; s++) {
        if (store.alive[s] !== 1) continue;
        last.set(store.id[s]!, { edge: store.edge[s]!, s: store.s[s]! });
      }
    }
    expect(sim.stats().completedTrips).toBe(30);
    expect(sim.doors()[0]).toMatchObject({ arrived: 30 });
    expect(doors.missed).toBe(0);
    // 一部分车从左车道出发，为门换到最右车道（提前换道计入强制变道）
    expect(sim.stats().mandatoryLaneChanges).toBeGreaterThan(0);
    for (const p of last.values()) {
      expect(p.edge).toBe(lane);
      expect(p.s).toBeLessThan(doors.s(door));
    }
  });

  it('车道上车流密时门内排队增长，等到空隙才汇入，后车不急刹', () => {
    const { sim, west, east, door } = scene(5);
    const lane = sim.engine.doors.lane(door);
    const store = sim.engine.store;
    const report = newReport();
    for (let k = 0; k < 15; k++) sim.addDoorTrip({ door }, { node: east });
    let maxQueue = 0;
    let minAcc = 0;
    for (let k = 0; k < 3000; k++) {
      // 前 120 s 西口持续放车，门所在车道车流密
      if (k < 1200 && k % 15 === 0) sim.addTrip(west, east);
      sim.step();
      checkInvariants(sim, report);
      maxQueue = Math.max(maxQueue, sim.doors()[0]!.queued);
      for (let s = 0; s < store.highWater; s++) if (store.alive[s] === 1 && store.edge[s] === lane) minAcc = Math.min(minAcc, store.acc[s]!);
    }
    expect(maxQueue).toBeGreaterThan(5);
    expect(sim.doors()[0]).toMatchObject({ queued: 0, departed: 15 });
    expect(minAcc).toBeGreaterThan(-sim.config.idmDecel - 0.5);
    expect(sim.stats().antiOverlap).toBe(0);
    expect(report).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0 });
  });
});

/** 修改路网并换图（切分、合并记录按方向取）。 */
function apply(sim: Simulation, net: RoadNetwork, cs: Changeset, direction: 'forward' | 'backward'): void {
  const [splits, merges] = direction === 'forward' ? [cs.splits, cs.merges] : [cs.merges, cs.splits];
  net.applyChangeset(cs, direction);
  sim.setGraph(compileNetwork(net).g, [...(splits ?? []).map((x) => ({ ...x, merge: false })), ...(merges ?? []).map((x) => ({ ...x, merge: true }))]);
}

describe('门：右进右出', () => {
  // 2 × 2 网格（间距 300 m，伸出 100 m）：南边那条路中段（向东）放门，西口在门的身后
  function grid() {
    const c = gridWithGateways(2, 300, 100);
    const sim = new Simulation(c.g, { autoSignals: false, demandPerMinute: 0 }, 7);
    const seg = segmentBetween(c.net, nodeAt(c.net, v(-150, -150)), nodeAt(c.net, v(150, -150)));
    const fwdEast = c.net.getNode(c.net.getSegment(seg)!.start)!.position.x < 0;
    const door = sim.addDoor({ segment: seg, direction: fwdEast ? DIR_FORWARD : 1, x: 0, y: -150 });
    return { c, sim, door, west: nodeAt(c.net, v(-250, -150)), east: nodeAt(c.net, v(250, -150)) };
  }

  it('去门身后的车先向前开再绕回；从对向来的车绕到同向再进门', () => {
    const { sim, door, west, east } = grid();
    const ds = sim.engine.doors.ds(door);
    for (let k = 0; k < 5; k++) sim.addDoorTrip({ door }, { node: west });
    for (let k = 0; k < 5; k++) sim.addDoorTrip({ node: east }, { door });
    const { store, pool } = sim.engine;
    const first = new Set<number>();
    const last = new Set<number>();
    for (let k = 0; k < 6000 && sim.stats().completedTrips < 10; k++) {
      sim.step();
      for (let s = 0; s < store.highWater; s++) {
        if (store.alive[s] !== 1) continue;
        const route = Array.from({ length: store.routeLength[s]! }, (_, i) => pool.get(store.routeStart[s]!, i));
        if (store.originDoor[s] === door) first.add(route[0]!);
        if (store.destDoor[s] === door) last.add(route[route.length - 1]!);
      }
    }
    expect(sim.stats().completedTrips).toBe(10);
    expect(sim.doors()[0]).toMatchObject({ departed: 5, arrived: 5 });
    // 出门、进门都只在门所在的有向路段上（不跨对向车道）
    expect([...first]).toEqual([ds]);
    expect([...last]).toEqual([ds]);
  });
});

describe('门：路网修改', () => {
  it('门所在路段被切开时门留在原位置；路段删掉后门找不到位置，撤销后恢复', () => {
    const { c, sim, west, east, door } = scene();
    const x0 = sim.engine.doors.readings()[0]!;
    const split = planRoad(c.net, v(200, -150), v(200, 150));
    if (!split.ok) throw new Error(split.errors.join());
    apply(sim, c.net, split.changeset, 'forward');
    const after = sim.doors()[0]!;
    expect(after.placed).toBe(true);
    expect(after.segment).not.toBe(x0.segment);
    const seg = c.net.getSegment(after.segment)!;
    expect(Math.min(c.net.getNode(seg.start)!.position.x, c.net.getNode(seg.end)!.position.x)).toBeCloseTo(200);

    for (let k = 0; k < 3; k++) sim.addDoorTrip({ door }, { node: east });
    sim.advance(60, 100000);
    expect(sim.doors()[0]).toMatchObject({ departed: 3, queued: 0 });

    // 去西口的出行：删掉门所在路段后出入口还在，出行留在门里
    for (let k = 0; k < 3; k++) sim.addDoorTrip({ door }, { node: west });
    const removal = planRemoveSegment(c.net, after.segment);
    if (!removal.ok) throw new Error(removal.errors.join());
    apply(sim, c.net, removal.changeset, 'forward');
    expect(sim.doors()[0]).toMatchObject({ placed: false, queued: 3 });
    apply(sim, c.net, removal.changeset, 'backward');
    expect(sim.doors()[0]).toMatchObject({ placed: true, segment: after.segment, queued: 3 });
  });
});
