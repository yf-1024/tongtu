import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../core/math/types';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { planRemoveSegment } from '../../core/network/operations';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork } from '../graph/testing';
import type { LaneGraph } from '../graph/types';
import { Simulation } from './Simulation';
import { checkInvariants, gridWithGateways, newReport } from './testing';

// 修改路网（docs/modules/graph-change.md）。场景：W 出发去 E，直达路线 600 m，绕行路线经北侧 1000 m。

function nodeAt(net: RoadNetwork, p: Vec2): number {
  for (const id of net.nodeIds()) {
    const q = net.getNode(id)!.position;
    if (Math.hypot(q.x - p.x, q.y - p.y) < 0.5) return id;
  }
  throw new Error(`(${p.x},${p.y}) 没有节点`);
}

function segmentBetween(net: RoadNetwork, a: number, b: number): number {
  for (const sid of net.getNode(a)!.segments) {
    const seg = net.getSegment(sid)!;
    if ((seg.start === a && seg.end === b) || (seg.start === b && seg.end === a)) return sid;
  }
  throw new Error(`节点 ${a}、${b} 之间没有路段`);
}

function detourNetwork(withDirect: boolean): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(-300, 0), v(0, 0));
  if (withDirect) addRoad(net, v(0, 0), v(600, 0));
  addRoad(net, v(600, 0), v(900, 0));
  addRoad(net, v(0, 0), v(0, 200));
  addRoad(net, v(0, 200), v(600, 200));
  addRoad(net, v(600, 200), v(600, 0));
  return net;
}

/** 车辆槽位 slot 的路线（从游标起）经过的路段 id。 */
function routeSegments(sim: Simulation, slot: number): number[] {
  const { store, pool, rg } = sim.engine;
  const out: number[] = [];
  for (let i = store.cursor[slot]!; i < store.routeLength[slot]!; i++) out.push(rg.dsSegment[pool.get(store.routeStart[slot]!, i)]!);
  return out;
}

function aliveIds(sim: Simulation): Map<number, number> {
  const store = sim.engine.store;
  const out = new Map<number, number>();
  for (let s = 0; s < store.highWater; s++) if (store.alive[s] === 1) out.set(store.id[s]!, s);
  return out;
}

function onSegment(sim: Simulation, g: LaneGraph, slot: number, seg: number): boolean {
  const e = sim.engine.store.edge[slot]!;
  return e < g.laneEdgeCount && g.edgeSegment[e] === seg;
}

describe('修改路网', () => {
  it('删除一条路：路上的车被移除，路线经过它的车重新寻路，其余车辆继续', () => {
    const net = detourNetwork(true);
    const { g } = compileNetwork(net);
    const west = nodeAt(net, v(-300, 0));
    const east = nodeAt(net, v(900, 0));
    const j1 = nodeAt(net, v(0, 0));
    const j2 = nodeAt(net, v(600, 0));
    const direct = segmentBetween(net, j1, j2);
    const westSeg = segmentBetween(net, west, j1);
    const detour = segmentBetween(net, nodeAt(net, v(0, 200)), nodeAt(net, v(600, 200)));

    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true }, 3);
    for (let k = 0; k < 900; k++) {
      if (k % 30 === 0) sim.addTrip(west, east);
      sim.step();
    }
    const before = aliveIds(sim);
    // 删除前：直达路段上有车，西段上有路线经过直达路段的车
    const onDirect = [...before].filter(([, s]) => onSegment(sim, g, s, direct)).map(([id]) => id);
    const approaching = [...before].filter(([, s]) => onSegment(sim, g, s, westSeg)).map(([id]) => id);
    expect(onDirect.length).toBeGreaterThan(3);
    expect(approaching.length).toBeGreaterThan(1);
    for (const id of approaching) expect(routeSegments(sim, before.get(id)!)).toContain(direct);
    // 所在边的键在新图里没有的车都会被移除（直达路段上的、两个路口里的）；掉头段车道边上的车在掉头段没了时搬到同一车道上
    const rm = planRemoveSegment(net, direct);
    if (!rm.ok) throw new Error('删除失败');
    net.applyChangeset(rm.changeset, 'forward');
    const next = compileNetwork(net).g;
    const newKeys = new Set(next.keys);
    const survives = (key: string) => newKeys.has(key) || (key.endsWith('z') && newKeys.has(key.slice(0, -1)));
    const doomed = [...before].filter(([, s]) => !survives(g.keys[sim.engine.store.edge[s]!]!)).map(([id]) => id);
    const completedBefore = sim.stats().completedTrips;

    sim.setGraph(next);
    const after = aliveIds(sim);
    expect(sim.stats().editRemovedVehicles).toBe(doomed.length);
    for (const id of doomed) expect(after.has(id)).toBe(false);
    for (const id of onDirect) expect(after.has(id)).toBe(false);
    expect(after.size).toBe(before.size - doomed.length);
    // 其余车辆的编号和槽位不变
    for (const [id, s] of after) expect(before.get(id)).toBe(s);

    // 西段上的车重新寻路，改走绕行路线
    sim.step();
    for (const id of approaching) {
      const s = after.get(id)!;
      expect(sim.engine.store.id[s]).toBe(id);
      const segs = routeSegments(sim, s);
      expect(segs).not.toContain(direct);
      expect(segs).toContain(detour);
    }
    for (let k = 0; k < 4500; k++) {
      if (k % 30 === 0 && k < 1500) sim.addTrip(west, east);
      sim.step();
    }
    const s = sim.stats();
    expect(s.completedTrips - completedBefore).toBeGreaterThan(after.size + 30);
    expect(s.vehicles).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.unroutable).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('新增一条路：车辆能用上它，已有车辆不受影响', () => {
    const net = detourNetwork(false);
    const { g } = compileNetwork(net);
    const west = nodeAt(net, v(-300, 0));
    const east = nodeAt(net, v(900, 0));
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true }, 4);
    for (let k = 0; k < 900; k++) {
      if (k % 30 === 0) sim.addTrip(west, east);
      sim.step();
    }
    const before = aliveIds(sim);
    expect(before.size).toBeGreaterThan(10);

    addRoad(net, v(0, 0), v(600, 0));
    const next = compileNetwork(net).g;
    const direct = segmentBetween(net, nodeAt(net, v(0, 0)), nodeAt(net, v(600, 0)));
    // 原有的路段都还在，车道边都保留；两个转角由两条臂变成三岔路口，转角里的连接可能换了车道，在这些连接边上的车被移除
    const newKeys = new Set(next.keys);
    for (let e = 0; e < g.laneEdgeCount; e++) expect(newKeys.has(g.keys[e]!)).toBe(true);
    const survives = (key: string) => newKeys.has(key) || (key.endsWith('z') && newKeys.has(key.slice(0, -1)));
    const doomed = [...before].filter(([, s]) => !survives(g.keys[sim.engine.store.edge[s]!]!)).map(([id]) => id);
    sim.setGraph(next);
    expect(sim.stats().editRemovedVehicles).toBe(doomed.length);
    expect(aliveIds(sim).size).toBe(before.size - doomed.length);

    const used = new Set<number>();
    for (let k = 0; k < 4500; k++) {
      if (k % 30 === 0 && k < 1500) sim.addTrip(west, east);
      sim.step();
      const store = sim.engine.store;
      for (let s = 0; s < store.highWater; s++) if (store.alive[s] === 1 && onSegment(sim, next, s, direct)) used.add(store.id[s]!);
    }
    const s = sim.stats();
    expect(used.size).toBeGreaterThan(30);
    expect(s.vehicles).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.unroutable + s.lostVehicles).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('网格上删除中间的路段：统计按稳定键迁移，出入口重建，模拟继续', () => {
    const { net, g } = gridWithGateways(4, 150, 100);
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 120, debugInvariants: true }, 9);
    sim.advance(120, 2000);
    const oldSpeed = new Map(g.keys.map((k, e) => [k, sim.engine.edgeStats.speed[e]!]));
    // 删除一条横穿网格的路中间的一段：两端的路口变成 T 形
    const center = nodeAt(net, v(-75, -75));
    const right = nodeAt(net, v(75, -75));
    const rm = planRemoveSegment(net, segmentBetween(net, center, right));
    if (!rm.ok) throw new Error('删除失败');
    net.applyChangeset(rm.changeset, 'forward');
    const next = compileNetwork(net).g;
    const vehicles = sim.stats().vehicles;
    sim.setGraph(next);
    const st = sim.engine;
    expect(st.g).toBe(next);
    expect(st.gateways.count).toBe(16);
    let kept = 0;
    next.keys.forEach((k, e) => {
      const old = oldSpeed.get(k);
      if (old === undefined || g.edgeLength[g.keys.indexOf(k)] !== next.edgeLength[e]) return;
      expect(st.edgeStats.speed[e]).toBe(old);
      kept++;
    });
    expect(kept).toBeGreaterThan(100);
    expect(sim.stats().vehicles).toBe(vehicles - sim.stats().editRemovedVehicles);
    const report = newReport();
    for (let k = 0; k < 1500; k++) {
      sim.step();
      checkInvariants(sim, report);
    }
    const s = sim.stats();
    expect(s.completedTrips).toBeGreaterThan(100);
    expect(s.antiOverlap).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(report).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });
});
