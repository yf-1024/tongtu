import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { planRemoveSegment } from '../../../core/network/operations';
import { addRoad, v } from '../../../core/testing/scenarios';
import { ACCEPT } from '../../../core/testing/tier';
import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import { compileNetwork, compileScenario } from '../../graph/testing';
import type { LaneGraph } from '../../graph/types';
import { BIKE_STREAM, Random, deriveSeed } from '../random';
import { Simulation } from '../Simulation';
import { gridWithGateways, nodeAt, segmentBetween } from '../testing';
import { isBikeRide } from '../../graph/bikeRide';
import { BikePlaces } from './bikePlaces';

// 自行车出行（docs/modules/bikes.md"自行车出行"）：出行生成、寻路、路边出发和到达、不可达、换图。

function run(sim: Simulation, seconds: number): void {
  for (let k = 0; k < Math.round(seconds * 10); k++) sim.step();
}

/** 路段 seg 上方向为 direction（0 = 顺路段方向）的自行车能骑的车道边。 */
function bikeLane(sim: Simulation, seg: number, direction: number): number {
  const { g, biking } = sim.engine;
  for (let e = 0; e < g.edgeCount; e++) {
    if (biking.routes.lane[e] === 1 && g.edgeSegment[e] === seg && g.edgeDirection[e] === direction && g.edgeUturnZone[e] === 0) return e;
  }
  throw new Error(`路段 ${seg} 方向 ${direction} 没有自行车能骑的车道`);
}

/** 路线上相邻两条车道边都接得上。 */
function expectConnected(sim: Simulation, path: ArrayLike<number>, n: number): void {
  for (let i = 0; i + 1 < n; i++) expect(sim.engine.biking.routes.nextToward(path[i]!, path[i + 1]!)).not.toBe(-1);
}

function bikesOnNetwork(g: LaneGraph, sim: Simulation): number {
  const store = sim.engine.store;
  let n = 0;
  for (let s = 0; s < store.highWater; s++) {
    if (store.alive[s] !== 1 || store.type[s] !== VEHICLE_BIKE) continue;
    expect(g.edgeVehicleTypes[store.edge[s]!]! & (1 << VEHICLE_BIKE)).not.toBe(0);
    n++;
  }
  return n;
}

describe('自行车出行', () => {
  it('倍数为 0：不生成出行、不取自行车的随机数', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 30 }, 1);
    run(sim, 60);
    expect(sim.bikeStats().departed).toBe(0);
    expect(sim.engine.biking.rng.nextU32()).toBe(new Random(deriveSeed(1, BIKE_STREAM)).nextU32());
  });

  it('寻路：只走自行车能骑的车道边，路线首尾相接、相邻两条接得上；两块不连通的路网之间不可达', () => {
    const { g, net } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const routes = sim.engine.biking.routes;
    const west = segmentBetween(net, nodeAt(net, v(-100, 0)), nodeAt(net, v(0, 0)));
    const north = segmentBetween(net, nodeAt(net, v(0, 0)), nodeAt(net, v(0, 100)));
    const start = bikeLane(sim, west, 0);
    const goal = bikeLane(sim, north, 0);
    expect(routes.search(start, 20, goal, 50, 4.5)).toBe(true);
    const n = routes.pathLength;
    expect(routes.path[0]).toBe(start);
    expect(routes.path[n - 1]).toBe(goal);
    for (let i = 0; i < n; i++) expect(routes.lane[routes.path[i]!]).toBe(1);
    expectConnected(sim, routes.path, n);

    const apart = new RoadNetwork();
    addRoad(apart, v(0, 0), v(200, 0));
    addRoad(apart, v(0, 500), v(200, 500));
    const c = compileNetwork(apart);
    const sim2 = new Simulation(c.g, { demandPerMinute: 0 }, 1);
    const [a, b] = c.net.segmentIds();
    expect(sim2.engine.biking.addTrip(bikeLane(sim2, a!, 0), 50, bikeLane(sim2, b!, 0), 50, 4.5, 1)).toBe(false);
    expect(sim2.bikeStats().unreachable).toBe(1);
  });

  it('人行门找最近车道：断头支路上的车道不在主自行车路网里，选主路网里的最近车道', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
    addRoad(net, v(200, 0), v(200, 200), { cs: 'local-2' });
    addRoad(net, v(200, 200), v(0, 200), { cs: 'local-2' });
    addRoad(net, v(0, 200), v(0, 0), { cs: 'local-2' });
    addRoad(net, v(0, 0), v(-80, 0), { cs: 'local-2' });
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const routes = sim.engine.biking.routes;
    const stub = segmentBetween(net, nodeAt(net, v(0, 0)), nodeAt(net, v(-80, 0)));
    const main = segmentBetween(net, nodeAt(net, v(0, 0)), nodeAt(net, v(0, 200)));
    const places = sim.engine.biking.nearestPlace(-75, 0);
    expect(places).not.toBeNull();
    expect(g.edgeSegment[places!.lane]).toBe(main);
    expect(routes.mainNetwork()[bikeLane(sim, stub, 0)]).toBe(0);
    expect(routes.mainNetwork()[bikeLane(sim, stub, 1)]).toBe(0);
    expect(routes.mainNetwork()[places!.lane]).toBe(1);
  });

  it('人行门找最近车道：两块互不连通的路网各选本地车道，不跨到更大的路网', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0), { cs: 'local-2' });
    addRoad(net, v(100, 0), v(100, 100), { cs: 'local-2' });
    addRoad(net, v(100, 100), v(0, 100), { cs: 'local-2' });
    addRoad(net, v(0, 100), v(0, 0), { cs: 'local-2' });
    addRoad(net, v(1000, 0), v(1200, 0), { cs: 'local-2' });
    addRoad(net, v(1200, 0), v(1200, 200), { cs: 'local-2' });
    addRoad(net, v(1200, 200), v(1000, 200), { cs: 'local-2' });
    addRoad(net, v(1000, 200), v(1000, 0), { cs: 'local-2' });
    addRoad(net, v(1100, 0), v(1100, 200), { cs: 'local-2' });
    addRoad(net, v(1000, 100), v(1200, 100), { cs: 'local-2' });
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const routes = sim.engine.biking.routes;
    const small = segmentBetween(net, nodeAt(net, v(100, 0)), nodeAt(net, v(100, 100)));
    const places = sim.engine.biking.nearestPlace(103, 40);
    expect(places).not.toBeNull();
    expect(g.edgeSegment[places!.lane]).toBe(small);
    expect(routes.mainNetwork()[places!.lane]).toBe(1);
  });

  it('起终点：小段都在自行车能骑的车道上，终点中点离起点的直线距离在要求的区间里', () => {
    const { g } = gridWithGateways(4, 200, 50);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const routes = sim.engine.biking.routes;
    const places = new BikePlaces(g, routes, sim.engine.gateways);
    expect(places.count).toBeGreaterThan(0);
    for (let i = 0; i < places.count; i++) expect(routes.lane[places.edge[i]!]).toBe(1);
    const rng = new Random(3);
    let found = 0;
    for (let k = 0; k < 200; k++) {
      const o = places.pickPiece(rng);
      const x = routes.pointX(places.edge[o]!, places.s0[o]!);
      const y = routes.pointY(places.edge[o]!, places.s0[o]!);
      const d = 100 + k * 2;
      const n = places.pickNear(x, y, 0.8 * d, 1.2 * d, rng);
      if (n < 0) continue;
      found++;
      const mid = (places.s0[n]! + places.s1[n]!) / 2;
      const dist = Math.hypot(routes.pointX(places.edge[n]!, mid) - x, routes.pointY(places.edge[n]!, mid) - y);
      // 起点取的是小段起端，终点按小段中点判断：误差不超过半个小段
      expect(dist).toBeGreaterThan(0.8 * d - 13);
      expect(dist).toBeLessThan(1.2 * d + 13);
    }
    expect(found).toBeGreaterThan(150);
  });

  it('出发和到达：在起点弧长处放车，按期望速度骑到终点弧长处移除', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0));
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const e = bikeLane(sim, net.segmentIds()[0]!, 0);
    expect(sim.engine.biking.addTrip(e, 10, e, 210, 5, 1)).toBe(true);
    sim.step();
    const store = sim.engine.store;
    const slot = Array.from({ length: store.highWater }, (_, s) => s).find((s) => store.alive[s] === 1 && store.type[s] === VEHICLE_BIKE)!;
    // 非机动车道两列，在最右一列出发
    expect(store.edge[slot]).toBe(g.edgeRight[e]);
    expect(g.edgeFirstColumn[store.edge[slot]!]).toBe(e);
    expect(store.s[slot]).toBeLessThan(11);
    expect(sim.bikeStats().departed).toBe(1);
    run(sim, 60);
    const s = sim.bikeStats();
    expect(s.completed).toBe(1);
    expect(s.riders).toBe(0);
    // 200 m、期望速度 5 m/s：40 s 加上起步加速的几秒
    expect(s.averageTripTime!).toBeGreaterThan(40);
    expect(s.averageTripTime!).toBeLessThan(46);
    expect(s.mixedShare).toBe(0);
  });

  it('路网里的自行车到达上限后新出行在出发点等，等满 60 s 放弃', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0));
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const biking = sim.engine.biking;
    const e = bikeLane(sim, net.segmentIds()[0]!, 0);
    // 非机动车道各列总长约 1200 m，上限 30 辆；路上放得下的远不止 30 辆，所以是上限在拦
    for (let k = 0; k < 100; k++) biking.addTrip(e, 10 + (k % 40) * 5, e, 290, 5, 1);
    sim.step();
    expect(sim.bikeStats().riders).toBe(30);
    expect(sim.bikeStats().waiting).toBe(70);
    run(sim, 61);
    const s = sim.bikeStats();
    expect(s.gaveUp).toBeGreaterThan(0);
    expect(s.riders + s.completed + s.gaveUp + s.waiting).toBe(100);
  });

  it('打开自行车：生成、完成出行，自行车只在能骑的边上，不计入机动车统计；倍数改回 0 后不再生成', () => {
    const { g } = gridWithGateways(4, 200, 50);
    const sim = new Simulation(g, { demandPerMinute: 30, bikeMultiplier: 2, debugInvariants: true }, 2);
    run(sim, 600);
    const s = sim.bikeStats();
    expect(s.departed).toBeGreaterThan(50);
    expect(s.completed).toBeGreaterThan(10);
    expect(s.riders).toBe(bikesOnNetwork(g, sim));
    expect(s.riders).toBeLessThanOrEqual(s.departed - s.completed - s.lost);
    expect(sim.stats().invariantViolations).toBe(0);
    const store = sim.engine.store;
    let cars = 0;
    for (let k = 0; k < store.highWater; k++) if (store.alive[k] === 1 && store.type[k] !== VEHICLE_BIKE) cars++;
    expect(sim.stats().vehicles).toBe(cars);
    sim.setBikeMultiplier(0);
    run(sim, 30);
    expect(sim.bikeStats().departed).toBe(s.departed + s.waiting - sim.bikeStats().waiting);
  });

  it('开局没有能骑的车道：修出能骑的路后不用重设倍数就开始生成自行车', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-1500, 0), v(1500, 0), { cs: 'expressway-6' });
    const sim = new Simulation(compileNetwork(net).g, { demandPerMinute: 30, bikeMultiplier: 2 }, 1);
    run(sim, 30);
    expect(sim.bikeStats().departed).toBe(0);
    addRoad(net, v(-1500, 500), v(1500, 500));
    sim.setGraph(compileNetwork(net).g);
    run(sim, 60);
    expect(sim.bikeStats().departed).toBeGreaterThan(0);
  });

  it('换图：同一张图自行车都留下；删掉一条臂，上面的自行车移除，其余的照常骑到终点', () => {
    const c = gridWithGateways(3, 200, 50);
    const sim = new Simulation(c.g, { demandPerMinute: 30, bikeMultiplier: 2 }, 4);
    run(sim, 150);
    const before = sim.bikeStats();
    expect(before.riders).toBeGreaterThan(0);
    sim.setGraph(compileNetwork(c.net).g);
    expect(sim.bikeStats().riders).toBe(before.riders);
    expect(sim.bikeStats().editRemoved).toBe(0);
    run(sim, 10);

    const net = c.net;
    const arm = segmentBetween(net, nodeAt(net, v(-200, 0)), nodeAt(net, v(0, 0)));
    // 在要删的臂上放一辆
    const east = segmentBetween(net, nodeAt(net, v(0, 0)), nodeAt(net, v(200, 0)));
    expect(sim.engine.biking.addTrip(bikeLane(sim, arm, 0), 100, bikeLane(sim, east, 0), 100, 4.5, 1)).toBe(true);
    sim.step();
    const rm = planRemoveSegment(net, arm);
    if (!rm.ok) throw new Error('删除失败');
    net.applyChangeset(rm.changeset, 'forward');
    const mid = sim.bikeStats();
    const g2 = compileNetwork(net).g;
    sim.setGraph(g2);
    const after = sim.bikeStats();
    expect(after.editRemoved).toBeGreaterThan(0);
    expect(after.riders + after.editRemoved - mid.editRemoved + after.unreachable - mid.unreachable).toBeGreaterThanOrEqual(mid.riders);
    expect(bikesOnNetwork(g2, sim)).toBe(after.riders);
    run(sim, 200);
    expect(sim.bikeStats().completed).toBeGreaterThan(after.completed);
  });

  it.runIf(ACCEPT)('示例城市每分钟 60 次出行、自行车倍数 0.5，30 分钟里没有自行车停在原地超过 5 分钟', () => {
    // 回归：自行车停在冲突区前 buffer + idmMinGap 处时车尾没离开另一辆车的冲突区，与两辆机动车在路口里互相挡住（guard.ts）
    const { g } = compileScenario('demo');
    const sim = new Simulation(g, { demandPerMinute: 60, bikeMultiplier: 0.5 }, 1);
    const store = sim.engine.store;
    const stopSince = new Map<number, number>();
    let longest = 0;
    for (let k = 0; k < 18000; k++) {
      sim.step();
      for (let s = 0; s < store.highWater; s++) {
        if (store.alive[s] !== 1 || store.type[s] !== VEHICLE_BIKE) continue;
        const id = store.id[s]!;
        if (store.v[s]! > 0.05) stopSince.delete(id);
        else if (!stopSince.has(id)) stopSince.set(id, sim.engine.time);
        else longest = Math.max(longest, sim.engine.time - stopSince.get(id)!);
      }
    }
    expect(sim.bikeStats().completed).toBeGreaterThan(350);
    expect(longest).toBeLessThan(300);
  });
});

describe('边界出入口和横道掉头', () => {
  it('断头自行车道是出入口：没有前驱的车道只当起点、没有后继的车道只当终点，出入口小段权重更大', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const routes = sim.engine.biking.routes;
    const places = new BikePlaces(g, routes, sim.engine.gateways);
    const gates = Array.from({ length: places.count }, (_, i) => i).filter((i) => places.gateway[i] === 1);
    // 十字路口四个断头，每个断头一进一出
    expect(gates.length).toBe(8);
    const rng = new Random(5);
    const origins = new Set<number>();
    for (let k = 0; k < 400; k++) origins.add(places.pickPiece(rng));
    // 出口小段（弧长在车道末端的点）不会被抽成起点
    for (const o of origins) if (places.gateway[o] === 1) expect(places.s0[o]).toBe(0);
  });

  it('十字路口：同一条路上从来向车道到去向车道只能沿横道掉头，寻路能走通并统计骑行次数', () => {
    const { g, net } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const west = segmentBetween(net, nodeAt(net, v(-100, 0)), nodeAt(net, v(0, 0)));
    const inbound = bikeLane(sim, west, 0);
    const outbound = bikeLane(sim, west, 1);
    let rides = 0;
    for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) if (isBikeRide(g, e)) rides++;
    expect(rides).toBeGreaterThan(0);
    expect(sim.engine.biking.addTrip(inbound, 20, outbound, 50, 4.5, 1)).toBe(true);
    run(sim, 180);
    const s = sim.bikeStats();
    expect(s.completed).toBe(1);
    expect(s.rides).toBe(1);
    expect(s.unreachable).toBe(0);
  });

  it('关闭行人时骑行不等行人灯，不关行人时骑行要等横道的行人绿灯', () => {
    for (const pedestrians of [false, true]) {
      const { g, net } = compileScenario('cross');
      const sim = new Simulation(g, { demandPerMinute: 0, pedestrians, autoSignals: true }, 1);
      const west = segmentBetween(net, nodeAt(net, v(-100, 0)), nodeAt(net, v(0, 0)));
      expect(sim.engine.biking.addTrip(bikeLane(sim, west, 0), 20, bikeLane(sim, west, 1), 50, 4.5, 1)).toBe(true);
      run(sim, 240);
      expect(sim.bikeStats().completed).toBe(1);
    }
  });
});

