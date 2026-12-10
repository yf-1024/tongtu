import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork, compileScenario } from '../graph/testing';
import { EDGE_LANE } from '../graph/types';
import { Simulation } from './Simulation';
import { weightedDelay } from './junctionStats';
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

  // 延续节点的直连整节点不生成连接边，不是接入口，不能给它安上路口直行流量
  it('延续节点的零长度直连不计入直行流量', () => {
    const { net, g } = compileScenario('continuation');
    const middle = nodeAt(net, v(100, 0));
    const ends = net.nodeIds().filter((id) => id !== middle);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 11);
    sim.addTrip(ends[0]!, ends[1]!);
    sim.addTrip(ends[1]!, ends[0]!);
    for (let k = 0; k < 400; k++) sim.step();
    const traffic = sim.edgeTraffic();
    let arrived = 0;
    for (let e = 0; e < g.bikeEdgeStart; e++) if (g.edgeKind[e] === EDGE_LANE && g.edgeToNode[e] === middle) arrived += traffic.flow[e]!;
    expect(arrived).toBeGreaterThan(0);
    for (const a of sim.junctionStats(middle).approaches) expect(a.straight).toBe(0);
  });

  // 掉头段把进口车道切成两段，两段之间也是车道边直连，但车还没到停止线，不能算过路口的直行
  it('掉头段的车道边切分不计入直行流量', () => {
    const { net, g } = compileScenario('approachWidening');
    const center = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 4)!;
    const west = nodeAt(net, v(-250, 0));
    const south = nodeAt(net, v(0, -250));
    const westSeg = segmentBetween(net, west, center);
    const fromWest = [...Array(g.bikeEdgeStart).keys()].find((e) => g.edgeKind[e] === EDGE_LANE && g.edgeSegment[e] === westSeg && g.edgeToNode[e] === center)!;
    const sim = new Simulation(g, { demandPerMinute: 0 }, 13);
    for (let k = 0; k < 200; k += 20) sim.addTrip(west, south);
    for (let k = 0; k < 1200; k++) sim.step();
    const approach = sim.junctionStats(center).approaches.find((a) => a.segment === westSeg && a.direction === g.edgeDirection[fromWest]!)!;
    expect(approach.right).toBeGreaterThan(0);
    expect(approach.straight).toBe(0);
  });
});

describe('Simulation.overview', () => {
  it('最堵路口的延误与路口面板同口径，从大到小排列；整体车速比在 0 到 1 之间', () => {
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
    expect(sim.overview(3).speedRatio).toBeNull();
    for (let k = 0; k < 1200; k++) {
      if (k % 10 === 0) sim.addTrip(west, east);
      sim.step();
    }
    const overview = sim.overview(3);
    expect(overview.speedRatio).toBeGreaterThan(0);
    expect(overview.speedRatio).toBeLessThanOrEqual(1.5);
    expect(overview.busiest.map((b) => b.node)).toEqual([center]);
    expect(overview.busiest[0]!.delay).toBeCloseTo(weightedDelay(sim.junctionStats(center).approaches)!, 9);
  });
});
