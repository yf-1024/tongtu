import { describe, expect, it } from 'vitest';
import { MAP_HALF_SIZE, MAP_SIDES } from '../../../core/mapBounds';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork } from '../../graph/testing';
import { Random } from '../random';
import { buildRouteGraph } from '../routing/routeGraph';
import { Simulation } from '../Simulation';
import { DemandGenerator, TripQueues } from './demand';
import { findGateways } from './gateways';

const H = MAP_HALF_SIZE;
const C = v(0, H - 600);

/** 十字路口：北臂次干路修到北边界外（截在边界上），南臂次干路、东西两臂支路是内部断头。 */
function crossToBorder(): { net: RoadNetwork; north: number } {
  const net = new RoadNetwork();
  const north = addRoad(net, C, v(0, H + 100), { cs: 'collector-4' }).endNodeId;
  addRoad(net, C, v(0, H - 1200), { cs: 'collector-4' });
  addRoad(net, C, v(300, H - 600), { cs: 'local-2' });
  addRoad(net, C, v(-300, H - 600), { cs: 'local-2' });
  return { net, north };
}

describe('对外出入口', () => {
  it('边界上的断头是对外出入口，记下所在的边；其余断头是内部出入口', () => {
    const { net, north } = crossToBorder();
    const { g } = compileNetwork(net);
    const gw = findGateways(g, buildRouteGraph(g));
    expect(gw.count).toBe(4);
    expect(gw.borderCount).toBe(1);
    for (let i = 0; i < gw.count; i++) expect(gw.side[i]).toBe(gw.node[i] === north ? MAP_SIDES.indexOf('north') : -1);
  });

  it('起点、终点按等级和车道数加权：次干路对外出入口（2 车道 × 系数 2）占起点的一半、从南口出发的终点的 2/3', () => {
    const { net, north } = crossToBorder();
    const { g } = compileNetwork(net);
    const gw = findGateways(g, buildRouteGraph(g));
    const demand = new DemandGenerator(gw, new Random(7));
    const queues = new TripQueues(gw.count, 100000);
    demand.setRate(6000, 0);
    demand.generate(600, queues);
    const n = gw.byNode.get(north)!;
    expect(queues.length[n]! / queues.total).toBeCloseTo(4 / 8, 1);
    // 南口：起点权重 2，终点里北口权重 4、东西各 1
    const south = Array.from(gw.node).findIndex((id, i) => i !== n && gw.outLaneStart[i + 1]! - gw.outLaneStart[i]! === 2);
    let toNorth = 0;
    for (let k = 0; k < queues.length[south]!; k++) if (queues.at(south, k) === n) toNorth++;
    expect(toNorth / queues.length[south]!).toBeCloseTo(4 / 6, 1);
  });

  it('累计进出车数：车流开起来后对外出入口有驶入、驶出；换图后保留', () => {
    const { net, north } = crossToBorder();
    const sim = new Simulation(compileNetwork(net).g, { demandPerMinute: 60, autoSignals: false }, 3);
    for (let k = 0; k < 3000; k++) sim.step();
    const [before] = sim.borderTraffic();
    expect(before!.node).toBe(north);
    expect(before!.departed).toBeGreaterThan(0);
    expect(before!.arrived).toBeGreaterThan(0);
    addRoad(net, v(1000, 0), v(1200, 0));
    sim.setGraph(compileNetwork(net).g);
    const [after] = sim.borderTraffic();
    expect(after).toEqual(before);
  });

  it('内部断头折着续修到边界成为对外出入口（旧断头对应到新断头）：进出车数从零开始', () => {
    const { net } = crossToBorder();
    const sim = new Simulation(compileNetwork(net).g, { demandPerMinute: 60, autoSignals: false }, 3);
    for (let k = 0; k < 3000; k++) sim.step();
    const east = addRoad(net, v(300, H - 600), v(H + 100, H - 300), { cs: 'local-2' }).endNodeId;
    sim.setGraph(compileNetwork(net).g);
    expect(sim.borderTraffic().find((b) => b.node === east)).toEqual({ node: east, departed: 0, arrived: 0 });
  });
});
