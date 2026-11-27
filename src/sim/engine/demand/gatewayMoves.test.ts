import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork } from '../../graph/testing';
import { Simulation } from '../Simulation';
import { nodeAt } from '../testing';
import { FLAG_ROUTE_INVALID } from '../vehicles';
import type { Changeset } from '../../../core/commands/Changeset';
import type { SplitRecord } from '../segmentSplits';

// 延长出入口所在的路（docs/modules/demand.md"换图时的出入口"）。

function vehiclesTo(sim: Simulation, node: number): number[] {
  const st = sim.engine;
  const gw = st.gateways.byNode.get(node)!;
  const out: number[] = [];
  for (let s = 0; s < st.store.highWater; s++) if (st.store.alive[s] === 1 && st.store.dest[s] === gw) out.push(s);
  return out;
}

describe('延长出入口所在的路', () => {
  it('排队约 100 次出行时从断头端延长 100 m：出行全部保留，从新的断头端出发；去这里的车终点跟着搬，路线不作废', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), { cs: 'local-2' });
    const a = nodeAt(net, v(0, 0));
    const b = nodeAt(net, v(300, 0));
    const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 3);
    for (let k = 0; k < 300; k++) {
      if (k % 20 === 0) sim.addTrip(b, a);
      sim.step();
    }
    const heading = vehiclesTo(sim, a).length;
    expect(heading).toBeGreaterThan(5);
    for (let k = 0; k < 100; k++) sim.addTrip(a, b);
    const queued = sim.stats().queued;
    expect(sim.engine.queues.length[sim.engine.gateways.byNode.get(a)!]).toBe(100);
    const vehicles = sim.stats().vehicles;
    let maxId = 0;
    for (let s = 0; s < sim.engine.store.highWater; s++) if (sim.engine.store.alive[s] === 1) maxId = Math.max(maxId, sim.engine.store.id[s]!);

    // 保留接缝（不自动合成一段）：旧断头节点还在；合成一段的情况见下面的测试
    const ext = addRoad(net, v(0, 0), v(-100, 0), { cs: 'local-2', mergeSeams: false });
    const e = nodeAt(net, v(-100, 0));
    const newSeg = ext.newSegmentIds[0]!;
    sim.setGraph(compileNetwork(net).g);
    const st = sim.engine;
    expect(st.gateways.byNode.has(a)).toBe(false);
    expect(sim.stats().editDroppedTrips).toBe(0);
    expect(sim.stats().editRemovedVehicles).toBe(0);
    expect(sim.stats().vehicles).toBe(vehicles);
    expect(sim.stats().queued).toBe(queued);
    expect(st.queues.length[st.gateways.byNode.get(e)!]).toBe(100);
    const moved = vehiclesTo(sim, e);
    expect(moved).toHaveLength(heading);
    for (const s of moved) {
      expect(st.store.flags[s]! & FLAG_ROUTE_INVALID).toBe(0);
      const last = st.pool.get(st.store.routeStart[s]!, st.store.routeLength[s]! - 1);
      expect(st.rg.dsSegment[last]).toBe(newSeg);
    }

    // 从这个出入口新出发的车从新的断头端驶出
    sim.advance(5, 100000);
    const gwE = st.gateways.byNode.get(e)!;
    let fresh = 0;
    for (let s = 0; s < st.store.highWater; s++) {
      if (st.store.alive[s] !== 1 || st.store.id[s]! <= maxId || st.store.origin[s] !== gwE) continue;
      fresh++;
      expect(st.g.edgeSegment[st.store.edge[s]!]).toBe(newSeg);
      expect(st.g.edgeFromNode[st.store.edge[s]!]).toBe(e);
    }
    expect(fresh).toBeGreaterThan(0);
    sim.advance(600, 100000);
    const s = sim.stats();
    expect(s.vehicles + s.queued).toBe(0);
    expect(s.unroutable + s.lostVehicles + s.antiOverlap + s.droppedTrips).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('撤销延长：排队的出行搬回原来的断头端；接到路口上时没有对应的出入口，排队的出行丢弃', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), { cs: 'local-2' });
    const ext = addRoad(net, v(0, 0), v(-100, 0), { cs: 'local-2', mergeSeams: false });
    const a = nodeAt(net, v(0, 0));
    const e = nodeAt(net, v(-100, 0));
    const b = nodeAt(net, v(300, 0));
    const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, demandPerMinute: 0 }, 4);
    for (let k = 0; k < 40; k++) sim.addTrip(e, b);
    net.applyChangeset(ext.changeset, 'backward');
    sim.setGraph(compileNetwork(net).g);
    expect(sim.engine.queues.length[sim.engine.gateways.byNode.get(a)!]).toBe(40);
    expect(sim.stats().editDroppedTrips).toBe(0);

    // 断头端接到另一条路的中间（成了丁字路口），不再有断头端
    addRoad(net, v(-100, -100), v(-100, 100), { cs: 'local-2' });
    sim.setGraph(compileNetwork(net).g);
    addRoad(net, v(0, 0), v(-100, 0), { cs: 'local-2', mergeSeams: false });
    sim.setGraph(compileNetwork(net).g);
    expect(sim.stats().editDroppedTrips).toBe(40);
  });

  it('笔直延长合成一段：旧断头节点没了，出行和去这里的车搬到新的断头端；撤销后搬回', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), { cs: 'local-2' });
    const a = nodeAt(net, v(0, 0));
    const b = nodeAt(net, v(300, 0));
    const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 3);
    for (let k = 0; k < 300; k++) {
      if (k % 20 === 0) sim.addTrip(b, a);
      sim.step();
    }
    const heading = vehiclesTo(sim, a).length;
    expect(heading).toBeGreaterThan(5);
    for (let k = 0; k < 50; k++) sim.addTrip(a, b);
    const vehicles = sim.stats().vehicles;

    const ext = addRoad(net, v(0, 0), v(-100, 0), { cs: 'local-2' });
    expect(net.getNode(a)).toBeUndefined();
    expect(net.segmentCount).toBe(1);
    const e = nodeAt(net, v(-100, 0));
    const merged = ext.newSegmentIds[0]!;
    sim.setGraph(compileNetwork(net).g, recordsOf(ext.changeset, 'forward'));
    const st = sim.engine;
    expect(sim.stats().editDroppedTrips).toBe(0);
    expect(sim.stats().editRemovedVehicles).toBe(0);
    expect(sim.stats().vehicles).toBe(vehicles);
    expect(st.queues.length[st.gateways.byNode.get(e)!]).toBe(50);
    const moved = vehiclesTo(sim, e);
    expect(moved).toHaveLength(heading);
    for (const s of moved) {
      expect(st.store.flags[s]! & FLAG_ROUTE_INVALID).toBe(0);
      const last = st.pool.get(st.store.routeStart[s]!, st.store.routeLength[s]! - 1);
      expect(st.rg.dsSegment[last]).toBe(merged);
    }

    net.applyChangeset(ext.changeset, 'backward');
    sim.setGraph(compileNetwork(net).g, recordsOf(ext.changeset, 'backward'));
    expect(sim.engine.queues.length[sim.engine.gateways.byNode.get(a)!]).toBe(50);
    expect(sim.stats().editDroppedTrips).toBe(0);
    sim.advance(600, 100000);
    const s = sim.stats();
    expect(s.vehicles + s.queued).toBe(0);
    expect(s.unroutable + s.lostVehicles + s.antiOverlap + s.droppedTrips).toBe(0);
  });
});

function recordsOf(cs: Changeset, direction: 'forward' | 'backward'): SplitRecord[] {
  const [splits, merges] = direction === 'forward' ? [cs.splits, cs.merges] : [cs.merges, cs.splits];
  return [...(splits ?? []).map((s) => ({ ...s, merge: false })), ...(merges ?? []).map((s) => ({ ...s, merge: true }))];
}
