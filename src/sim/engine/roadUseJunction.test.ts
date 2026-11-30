import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork } from '../graph/testing';
import { Simulation } from './Simulation';
import { nodeAt, segmentBetween } from './testing';

// Simulation.roadUse / junctionStats（docs/modules/sim-engine.md"路段用车与路口统计"）。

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

describe('Simulation.roadUse', () => {
  it('按起终点分组计数，路线含已走过的路段；不经过的路段没有方向', () => {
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
    sim.addTrip(west, east);
    sim.addTrip(east, west);
    for (let k = 0; k < 200; k++) sim.step();
    const use = sim.roadUse(direct);
    expect(use.segment).toBe(direct);
    expect(use.totalVehicles).toBe(3);
    const total = use.directions.reduce((s, d) => s + d.count, 0);
    expect(total).toBe(3);
    const forward = use.directions.find((d) => d.groups.some((x) => x.originNode === west))!;
    expect(forward.count).toBe(2);
    expect(forward.groups).toHaveLength(1);
    expect(forward.groups[0]!.destNode).toBe(east);
    expect(forward.groups[0]!.route.map((r) => r.segment)).toEqual([westSeg, direct, eastSeg]);
    const back = use.directions.find((d) => d.groups.some((x) => x.originNode === east))!;
    expect(back.count).toBe(1);
    expect(back.direction).not.toBe(forward.direction);

    expect(sim.roadUse(detour).directions).toEqual([]);
  });
});

describe('Simulation.junctionStats', () => {
  it('十字路口：四个进口，直行车流计入对应进口的直行流量，红灯时有排队', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(0, 0));
    addRoad(net, v(0, 0), v(300, 0));
    addRoad(net, v(0, -300), v(0, 0));
    addRoad(net, v(0, 0), v(0, 300));
    const { g } = compileNetwork(net);
    const west = nodeAt(net, v(-300, 0));
    const east = nodeAt(net, v(300, 0));
    const center = nodeAt(net, v(0, 0));
    const sim = new Simulation(g, { demandPerMinute: 0 }, 7);
    let maxQueue = 0;
    let queueLength = 0;
    for (let k = 0; k < 1200; k++) {
      if (k % 10 === 0) sim.addTrip(west, east);
      sim.step();
      if (k % 10 === 0) {
        for (const a of sim.junctionStats(center).approaches) {
          maxQueue = Math.max(maxQueue, a.queueCount);
          queueLength = Math.max(queueLength, a.queueLength);
        }
      }
    }
    expect(maxQueue).toBeGreaterThan(0);
    expect(queueLength).toBeGreaterThan(0);
    const stats = sim.junctionStats(center);
    expect(stats.node).toBe(center);
    expect(stats.approaches).toHaveLength(4);
    const withFlow = stats.approaches.filter((a) => a.straight > 0);
    expect(withFlow).toHaveLength(1);
    expect(withFlow[0]!.left).toBe(0);
    expect(withFlow[0]!.delay).not.toBeNull();
    for (const a of stats.approaches) {
      expect(a.queueCount).toBeGreaterThanOrEqual(0);
      expect(a.queueLength).toBeGreaterThanOrEqual(0);
    }
  });
});
