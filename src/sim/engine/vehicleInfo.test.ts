import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { planRemoveSegment } from '../../core/network/operations';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork } from '../graph/testing';
import { Simulation } from './Simulation';
import { nodeAt, segmentBetween } from './testing';

// Simulation.vehicleInfo（docs/modules/sim-engine.md"对外契约"）。场景：W 出发去 E，直达路线经 J1–J2，绕行路线经北侧。

function detourNetwork(): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(-300, 0), v(0, 0));
  addRoad(net, v(0, 0), v(600, 0));
  addRoad(net, v(600, 0), v(900, 0));
  addRoad(net, v(0, 0), v(0, 200));
  addRoad(net, v(0, 200), v(600, 200));
  addRoad(net, v(600, 200), v(600, 0));
  return net;
}

describe('Simulation.vehicleInfo', () => {
  it('行驶中的车：起终点、路线首尾、剩余路程随时间减少；到达后为 null；改路网后按新图给出路线', () => {
    const net = detourNetwork();
    const { g } = compileNetwork(net);
    const west = nodeAt(net, v(-300, 0));
    const east = nodeAt(net, v(900, 0));
    const j1 = nodeAt(net, v(0, 0));
    const j2 = nodeAt(net, v(600, 0));
    const westSeg = segmentBetween(net, west, j1);
    const direct = segmentBetween(net, j1, j2);
    const eastSeg = segmentBetween(net, j2, east);
    const detour = segmentBetween(net, nodeAt(net, v(0, 200)), nodeAt(net, v(600, 200)));

    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 5);
    sim.addTrip(west, east);
    for (let k = 0; k < 50; k++) sim.step();
    const store = sim.engine.store;
    expect(store.count).toBe(1);
    let slot = 0;
    while (store.alive[slot] !== 1) slot++;
    const id = store.id[slot]!;

    const a = sim.vehicleInfo(id)!;
    expect(a.id).toBe(id);
    expect(a.originNode).toBe(west);
    expect(a.destNode).toBe(east);
    expect(a.routeInvalid).toBe(false);
    expect(a.speed).toBeGreaterThan(0);
    expect(a.departTime).toBeGreaterThanOrEqual(0);
    expect(a.departTime).toBeLessThan(sim.time);
    // 第一段是所在的有向路段，最后一段是终点出入口的驶入路段
    const e = store.edge[slot]!;
    expect(g.edgeSegment[e]).toBe(westSeg);
    expect(a.route[0]).toEqual({ segment: westSeg, direction: g.edgeDirection[e] });
    const inDs = sim.engine.gateways.inDs[sim.engine.gateways.byNode.get(east)!]!;
    expect(a.route[a.route.length - 1]).toEqual({ segment: sim.engine.rg.dsSegment[inDs], direction: sim.engine.rg.dsDirection[inDs] });
    expect(a.route.map((r) => r.segment)).toEqual([westSeg, direct, eastSeg]);
    expect(a.remainingDistance!).toBeGreaterThan(800);
    expect(a.remainingDistance!).toBeLessThan(1200);

    for (let k = 0; k < 50; k++) sim.step();
    const b = sim.vehicleInfo(id)!;
    expect(b.remainingDistance!).toBeLessThan(a.remainingDistance!);

    // 不存在的编号
    expect(sim.vehicleInfo(id + 1000)).toBeNull();

    // 删掉直达路段：路线先作废，重新寻路后改走绕行路线
    const rm = planRemoveSegment(net, direct);
    if (!rm.ok) throw new Error('删除失败');
    net.applyChangeset(rm.changeset, 'forward');
    sim.setGraph(compileNetwork(net).g);
    const c = sim.vehicleInfo(id)!;
    expect(c.routeInvalid).toBe(true);
    expect(c.route).toEqual([]);
    expect(c.remainingDistance).toBeNull();
    sim.step();
    const d = sim.vehicleInfo(id)!;
    expect(d.routeInvalid).toBe(false);
    const segs = d.route.map((r) => r.segment);
    expect(segs[0]).toBe(westSeg);
    expect(segs).toContain(detour);
    expect(segs).not.toContain(direct);
    expect(segs[segs.length - 1]).toBe(eastSeg);

    // 到达终点后为 null
    for (let k = 0; k < 3000 && store.count > 0; k++) sim.step();
    expect(store.count).toBe(0);
    expect(sim.stats().completedTrips).toBe(1);
    expect(sim.vehicleInfo(id)).toBeNull();
  });

  it('在连接边上时路线第一段是出口车道所属的有向路段', () => {
    const net = detourNetwork();
    const { g } = compileNetwork(net);
    const west = nodeAt(net, v(-300, 0));
    const east = nodeAt(net, v(900, 0));
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 5);
    sim.addTrip(west, east);
    const store = sim.engine.store;
    let checked = false;
    for (let k = 0; k < 3000 && !checked; k++) {
      sim.step();
      for (let s = 0; s < store.highWater; s++) {
        if (store.alive[s] !== 1 || store.edge[s]! < g.laneEdgeCount) continue;
        const e = store.edge[s]!;
        const out = g.edgeOutLane[e]!;
        const info = sim.vehicleInfo(store.id[s]!)!;
        expect(info.route[0]).toEqual({ segment: g.edgeSegment[out], direction: g.edgeDirection[out] });
        expect(info.remainingDistance!).toBeGreaterThan(g.edgeLength[out]!);
        checked = true;
      }
    }
    expect(checked).toBe(true);
  });

  it('驶过路口的全过程中剩余路程不增加超过 2 m（直行和左转）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(0, 0));
    addRoad(net, v(0, 0), v(300, 0));
    addRoad(net, v(0, 0), v(0, 300));
    const { g } = compileNetwork(net);
    const west = nodeAt(net, v(-300, 0));
    for (const dest of [nodeAt(net, v(300, 0)), nodeAt(net, v(0, 300))]) {
      const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 5);
      sim.addTrip(west, dest);
      const store = sim.engine.store;
      let id = -1;
      let last: number | null = null;
      let sawConnection = false;
      for (let k = 0; k < 3000; k++) {
        sim.step();
        if (id < 0) {
          for (let s = 0; s < store.highWater; s++) if (store.alive[s] === 1) id = store.id[s]!;
          if (id < 0) continue;
        }
        const info = sim.vehicleInfo(id);
        if (!info) break;
        for (let s = 0; s < store.highWater; s++) {
          if (store.alive[s] === 1 && store.id[s] === id && store.edge[s]! >= g.laneEdgeCount) sawConnection = true;
        }
        const r = info.remainingDistance!;
        if (last !== null) expect(r).toBeLessThanOrEqual(last + 2);
        last = r;
      }
      expect(sawConnection).toBe(true);
      expect(sim.stats().completedTrips).toBe(1);
    }
  });
});
