import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, buildGrid, v } from '../../../core/testing/scenarios';
import { compileNetwork, compileScenario } from '../../graph/testing';
import { edgeIndexByKey } from '../../graph/query';
import { TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT } from '../../graph/types';
import { DEFAULT_CONFIG } from '../config';
import { Random } from '../random';
import { Simulation } from '../Simulation';
import { sideRoutes } from '../testing';
import { RouteSearch, type RouteTimes, directedSegmentKey, routeCostFactor } from './astar';
import { Rerouter } from './rerouter';
import { type RouteGraph, buildRouteGraph } from './routeGraph';

const COSTS = { left: 6, straight: 3, right: 2, uturn: 10, factorMin: 0.85, factorMax: 1.15 };

/** 车辆 seed 对有向路段 d 的代价系数；seed 为 null 时系数恒为 1（不含随机的基础代价）。 */
function factorOf(rg: RouteGraph, seed: number | null, d: number): number {
  return seed === null ? 1 : routeCostFactor(seed, directedSegmentKey(rg, d), COSTS.factorMin, COSTS.factorMax);
}

/** 从 u 转到后继表第 k 项的转向惩罚：两段之间有多种转向时取最小的。 */
function turnPenalty(rg: RouteGraph, k: number): number {
  const mask = rg.succTurns[k]!;
  return Math.min(...[0, COSTS.left, COSTS.straight, COSTS.right, COSTS.uturn].filter((_, t) => mask & (1 << t)));
}

/**
 * 随机通行时间：不低于"长度 / 最高限速"（与启发函数的前提一致），乘 1 到 1 + spread 的随机数；
 * 约三分之一的转向带 0～60 s 的额外代价（一条转向车道在排队）。
 */
function randomTimes(rg: RouteGraph, rng: Random, spread: number): RouteTimes {
  const dsTime = new Float64Array(rg.count);
  for (let d = 0; d < rg.count; d++) dsTime[d] = (rg.dsLength[d]! / rg.dsSpeedLimit[d]!) * (1 + rng.next() * spread);
  const turnExtra = new Float64Array(rg.succ.length);
  for (let k = 0; k < turnExtra.length; k++) if (rng.next() < 1 / 3) turnExtra[k] = rng.next() * 60;
  return { dsTime, turnExtra };
}

/** 进入后继表第 k 项（u → w）的代价，不含路口等待和短进口道惩罚。 */
function stepCost(rg: RouteGraph, times: RouteTimes, seed: number | null, k: number): number {
  const w = rg.succ[k]!;
  return times.dsTime[w]! * factorOf(rg, seed, w) + turnPenalty(rg, k) + times.turnExtra[k]!;
}

/** 测试自己写的 Dijkstra（不用启发函数），与 A* 的实现独立；返回从 src 到 goal 的最小代价。 */
function dijkstra(rg: RouteGraph, time: RouteTimes, seed: number, src: number, goal: number): number {
  const dist = new Float64Array(rg.count).fill(Infinity);
  const done = new Uint8Array(rg.count);
  dist[src] = 0;
  for (;;) {
    let u = -1;
    for (let d = 0; d < rg.count; d++) if (!done[d] && dist[d]! < Infinity && (u === -1 || dist[d]! < dist[u]!)) u = d;
    if (u === -1) return Infinity;
    if (u === goal) return dist[u]!;
    done[u] = 1;
    for (let k = rg.succStart[u]!; k < rg.succStart[u + 1]!; k++) {
      const w = rg.succ[k]!;
      const c = dist[u]! + stepCost(rg, time, seed, k);
      if (c < dist[w]!) dist[w] = c;
    }
  }
}

/** 路线的代价：逐段累加。 */
function pathCost(rg: RouteGraph, time: RouteTimes, seed: number | null, path: ArrayLike<number>, len: number): number {
  let cost = 0;
  for (let i = 1; i < len; i++) {
    const u = path[i - 1]!;
    const w = path[i]!;
    let k = rg.succStart[u]!;
    while (k < rg.succStart[u + 1]! && rg.succ[k] !== w) k++;
    if (k === rg.succStart[u + 1]) throw new Error(`路线里 ${u} → ${w} 不相连`);
    cost += stepCost(rg, time, seed, k);
  }
  return cost;
}

/** 路线经过路段 seg 的有向路段。 */
function passes(rg: RouteGraph, path: ArrayLike<number>, len: number, seg: number): boolean {
  for (let i = 0; i < len; i++) if (rg.dsSegment[path[i]!] === seg) return true;
  return false;
}

describe('寻路图', () => {
  it('十字路口：每个进口的有向路段通向另外三个方向和掉头回去的方向，驶出方向的有向路段没有后继', () => {
    const { g } = compileScenario('cross');
    const rg = buildRouteGraph(g);
    expect(rg.count).toBe(8);
    let inbound = 0;
    for (let d = 0; d < rg.count; d++) {
      const n = rg.succStart[d + 1]! - rg.succStart[d]!;
      if (n > 0) {
        expect(n).toBe(4);
        inbound++;
      }
    }
    expect(inbound).toBe(4);
  });
});

describe('按转向的车道时间', () => {
  it('十字路口：只有左侧车道能左转，它排队时左转加额外代价，右侧车道能走的直行、右转不加', () => {
    const { g } = compileScenario('cross');
    const st = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1).engine;
    const { rg, edgeStats } = st;
    const keys = edgeIndexByKey(g);
    // 路段 3 的 forward 方向：车道 1（右侧）直行、右转，车道 2（左侧）直行、左转
    const left = keys.get('s3:2')!;
    for (let i = 0; i < 40; i++) edgeStats.recordExit(left, 1, 100);
    edgeStats.tick(st.config.edgeStatsInterval, 1, st.store, st.lists);
    const u = rg.edgeDs[left]!;
    const extra = new Map<number, number>();
    for (let k = rg.succStart[u]!; k < rg.succStart[u + 1]!; k++) extra.set(rg.succTurns[k]!, edgeStats.turnExtra[k]!);
    // 左车道约 0.01 m/s，夹到 routeMinSpeed：比平均车速算出的 dsTime 慢得多
    expect(extra.get(1 << TURN_LEFT)!).toBeGreaterThan(edgeStats.dsTime[u]!);
    expect(extra.get(1 << TURN_RIGHT)).toBe(0);
    expect(extra.get(1 << TURN_STRAIGHT)).toBe(0);
  });
});

describe('寻路代价系数', () => {
  it('在 [0.85, 1.15) 内大致均匀；同一种子、同一路段始终相同，不同种子不同', () => {
    const rng = new Random(3);
    let min = Infinity;
    let max = -Infinity;
    const bins = new Int32Array(6);
    const n = 60000;
    for (let i = 0; i < n; i++) {
      const seed = rng.nextU32();
      const d = rng.int(5000);
      const f = routeCostFactor(seed, d, 0.85, 1.15);
      expect(routeCostFactor(seed, d, 0.85, 1.15)).toBe(f);
      min = Math.min(min, f);
      max = Math.max(max, f);
      bins[Math.floor((f - 0.85) / 0.05)]!++;
    }
    expect(min).toBeGreaterThanOrEqual(0.85);
    expect(max).toBeLessThan(1.15);
    // 每档期望 1 万次，二项分布标准差约 91
    for (const b of bins) expect(Math.abs(b - n / 6)).toBeLessThan(600);
    // 同一路段、相邻的种子；同一种子、相邻的路段：系数都不相同
    let same = 0;
    for (let i = 0; i < 1000; i++) {
      if (routeCostFactor(i, 7, 0.85, 1.15) === routeCostFactor(i + 1, 7, 0.85, 1.15)) same++;
      if (routeCostFactor(12345, i, 0.85, 1.15) === routeCostFactor(12345, i + 1, 0.85, 1.15)) same++;
    }
    expect(same).toBe(0);
  });
});

describe('A*', () => {
  // 下界表每轮都按当轮的通行时间重算（maxAge 1、每轮版本加一），这时它不高估，结果仍是最短路线
  it.each([
    ['直线距离启发值', false],
    ['按终点的下界表', true],
  ])('8 × 8 网格、随机通行时间：A*（%s）的代价与 Dijkstra（同一辆车的代价系数）相同，路线连续', (_, withBounds) => {
    const net = new RoadNetwork();
    buildGrid(net, 8, 100);
    const { g } = compileNetwork(net);
    const rg = buildRouteGraph(g);
    const rng = new Random(9);
    const clock = { version: 0 };
    const allGoals = Int32Array.from({ length: rg.count }, (_, d) => d);
    const search = new RouteSearch(g, rg, withBounds ? { ...COSTS, bounds: { goals: allGoals, maxAge: 1, clock } } : COSTS);
    for (let round = 0; round < 40; round++) {
      clock.version++;
      const time = randomTimes(rg, rng, 4);
      const seed = rng.nextU32();
      const src = rng.int(rg.count);
      const goal = rng.int(rg.count);
      const expected = dijkstra(rg, time, seed, src, goal);
      const ok = search.search(src, goal, time, seed, -1);
      expect(ok).toBe(expected < Infinity);
      if (!ok) continue;
      expect(search.path[0]).toBe(src);
      expect(search.path[search.pathLength - 1]).toBe(goal);
      expect(pathCost(rg, time, seed, search.path, search.pathLength)).toBeCloseTo(expected, 6);
    }
  });

  it('通行时间不变时，从路线上任一位置重新寻路，得到的是原路线余下的部分', () => {
    const net = new RoadNetwork();
    buildGrid(net, 8, 100);
    const { g } = compileNetwork(net);
    const rg = buildRouteGraph(g);
    const rng = new Random(17);
    const search = new RouteSearch(g, rg, COSTS);
    // 不带转向额外代价：它让等长路线之间的差别变大，下面"换种子路线一般不同"就量不到了
    const time = { dsTime: randomTimes(rg, rng, 2).dsTime, turnExtra: new Float64Array(rg.succ.length) };
    let checked = 0;
    let differs = 0;
    for (let round = 0; round < 200; round++) {
      const seed = rng.nextU32();
      const src = rng.int(rg.count);
      const goal = rng.int(rg.count);
      if (!search.search(src, goal, time, seed, -1) || search.pathLength < 3) continue;
      const route = Array.from(search.path.subarray(0, search.pathLength));
      for (let k = 1; k < route.length - 1; k++) {
        expect(search.search(route[k]!, goal, time, seed, -1)).toBe(true);
        expect(Array.from(search.path.subarray(0, search.pathLength))).toEqual(route.slice(k));
        checked++;
      }
      // 换一个种子：网格上等长的路线很多，路线一般不同
      search.search(src, goal, time, seed ^ 0x5bd1e995, -1);
      if (search.pathLength !== route.length || search.path.some((d, i) => i < route.length && d !== route[i])) differs++;
    }
    expect(checked).toBeGreaterThan(500);
    expect(differs).toBeGreaterThan(20);
  });

  it('限制第一个转向只能走所在车道的后继', () => {
    const { g } = compileScenario('cross');
    const rg = buildRouteGraph(g);
    const keys = edgeIndexByKey(g);
    const search = new RouteSearch(g, rg, COSTS);
    const time = { dsTime: Float64Array.from(rg.dsLength, (l) => l / 10), turnExtra: new Float64Array(rg.succ.length) };
    // 路段 3 的 forward 方向驶入路口：车道 1（右侧）能直行、右转，车道 2（左侧）能直行、左转
    const right = keys.get('s3:1')!;
    const left = keys.get('s3:2')!;
    const rightTurnDs = rg.edgeDs[keys.get('s5:4')!]!;
    expect(search.search(rg.edgeDs[right]!, rightTurnDs, time, 1, right)).toBe(true);
    expect(search.pathLength).toBe(2);
    expect(search.search(rg.edgeDs[left]!, rightTurnDs, time, 1, left)).toBe(false);
    expect(search.search(rg.edgeDs[left]!, rightTurnDs, time, 1, -1)).toBe(true);
  });
});

describe('两条路线的分流（只寻路，不运行模拟）', () => {
  /** 每个种子从 W 到 E 寻一次路（自由流通行时间），返回走北侧、南侧路线的次数，以及两条路线不含随机系数的代价。 */
  function split(northY: number, southY: number, seeds: number) {
    const r = sideRoutes(northY, southY);
    const st = new Simulation(r.g, { autoSignals: false, demandPerMinute: 0 }, 1).engine;
    const src = st.gateways.outDs[st.gateways.byNode.get(r.west)!]!;
    const goal = st.gateways.inDs[st.gateways.byNode.get(r.east)!]!;
    const time = st.edgeStats;
    const rng = new Random(5);
    let north = 0;
    let south = 0;
    let northBase = 0;
    let southBase = 0;
    for (let i = 0; i < seeds; i++) {
      expect(st.search.search(src, goal, time, rng.nextU32(), -1)).toBe(true);
      const { path, pathLength } = st.search;
      const base = pathCost(st.rg, time, null, path, pathLength);
      if (passes(st.rg, path, pathLength, r.north)) {
        north++;
        northBase = base;
      } else if (passes(st.rg, path, pathLength, r.south)) {
        south++;
        southBase = base;
      }
    }
    return { north, south, northBase, southBase };
  }

  it('两条代价相同的路线：两条都有车走，各占 40%–60%', () => {
    const n = 2000;
    const r = split(200, 200, n);
    console.log(`对称路线：北 ${r.north}、南 ${r.south}；不含随机系数的代价 北 ${r.northBase.toFixed(2)} s、南 ${r.southBase.toFixed(2)} s`);
    expect(r.north + r.south).toBe(n);
    // 前提：两条路线不含随机系数的代价相差不到 1%
    expect(Math.abs(r.northBase - r.southBase)).toBeLessThan(0.01 * r.northBase);
    // 对称时期望各 50%；2000 次的标准差约 1.1%，40%–60% 留出路线代价细微差别的余量
    expect(r.north / n).toBeGreaterThan(0.4);
    expect(r.north / n).toBeLessThan(0.6);
  });

  it('南侧路线短 40%：所有车都走南侧', () => {
    // 北侧中段 600 + 600 + 600 = 1800 m，南侧 240 + 600 + 240 = 1080 m
    const r = split(600, 240, 500);
    expect(r.south).toBe(500);
  });
});

describe('代价最小的终点（nearestGoal）', () => {
  it('8 × 8 网格、随机终点集合：选中的终点代价等于 Dijkstra 的最小值，avoid 只在别的都到不了时选', () => {
    const net = new RoadNetwork();
    buildGrid(net, 8, 100);
    const { g } = compileNetwork(net);
    const rg = buildRouteGraph(g);
    const rng = new Random(21);
    const search = new RouteSearch(g, rg, COSTS);
    let avoidedChosen = 0;
    for (let round = 0; round < 40; round++) {
      const time = randomTimes(rg, rng, 4);
      const seed = rng.nextU32();
      const src = rng.int(rg.count);
      // 前几轮只放一个终点并让它是 avoid：只有它时也要选它
      const nGoals = round < 5 ? 1 : 1 + rng.int(6);
      const goalOf = new Int32Array(rg.count).fill(-1);
      const goalDs: number[] = [];
      for (let i = 0; i < nGoals; i++) {
        const d = rng.int(rg.count);
        if (goalOf[d]! >= 0) continue;
        goalOf[d] = goalDs.length;
        goalDs.push(d);
      }
      const avoid = round < 5 ? 0 : rng.int(goalDs.length + 1) - 1;
      const cost = goalDs.map((d) => dijkstra(rg, time, seed, src, d));
      let best = -1;
      for (let i = 0; i < goalDs.length; i++) if (i !== avoid && cost[i]! < Infinity && (best < 0 || cost[i]! < cost[best]!)) best = i;
      if (best < 0 && avoid >= 0 && cost[avoid]! < Infinity) best = avoid;
      const got = search.nearestGoal(src, goalOf, avoid, time, seed, -1);
      if (best < 0) {
        expect(got).toBe(-1);
        continue;
      }
      expect(got).toBeGreaterThanOrEqual(0);
      if (got === avoid) avoidedChosen++;
      expect(cost[got]!).toBeCloseTo(cost[best]!, 6);
      expect(search.path[0]).toBe(src);
      expect(search.path[search.pathLength - 1]).toBe(goalDs[got]);
      expect(pathCost(rg, time, seed, search.path, search.pathLength)).toBeCloseTo(cost[got]!, 6);
    }
    expect(avoidedChosen).toBeGreaterThan(0);
  });
});

describe('终点不可达', () => {
  it('换一个终点', () => {
    // 双向直路：去 B 方向车道上的车，终点设为 A（不能掉头），换成 B
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(500, 0));
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1);
    const st = sim.engine;
    const keys = edgeIndexByKey(g);
    const lane = keys.get(`s${g.edgeSegment[0]}:3`)!;
    const a = g.edgeFromNode[lane]!;
    const b = g.edgeToNode[lane]!;
    const slot = sim.insertVehicle(lane, 20, 0, b);
    expect(slot).toBeGreaterThanOrEqual(0);
    st.store.dest[slot] = st.gateways.byNode.get(a)!;
    st.routeBudget = DEFAULT_CONFIG.routeBudget;
    expect(new Rerouter(st).routeVehicle(slot)).toBe(true);
    expect(st.store.dest[slot]).toBe(st.gateways.byNode.get(b));
    for (let k = 0; k < 1000; k++) sim.step();
    expect(sim.stats().completedTrips).toBe(1);
    expect(sim.stats().unroutable).toBe(0);
  });

  it('换终点后仍不可达就移除', () => {
    // 一条直路加一个与它不相连的环：环上的车到不了任何出入口
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(500, 0));
    addRoad(net, v(0, 300), v(200, 300));
    addRoad(net, v(200, 300), v(100, 450));
    addRoad(net, v(100, 450), v(0, 300));
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1);
    const st = sim.engine;
    expect(st.gateways.count).toBe(2);
    // 环上的一条车道边：两端节点都不是出入口
    let ring = -1;
    for (let e = 0; e < g.laneEdgeCount && ring < 0; e++) {
      if (!st.gateways.byNode.has(g.edgeFromNode[e]!) && !st.gateways.byNode.has(g.edgeToNode[e]!)) ring = e;
    }
    expect(ring).toBeGreaterThanOrEqual(0);
    expect(sim.insertVehicle(ring, 10, 0, st.gateways.node[0]!)).toBe(-1);

    // 绕过 insertVehicle 直接放一辆车，再让它重新寻路
    const slot = st.store.add();
    st.store.length[slot] = 4.5;
    st.store.dest[slot] = 0;
    st.store.s[slot] = 10;
    st.lists.insert(st.store, slot, ring);
    st.routeBudget = DEFAULT_CONFIG.routeBudget;
    expect(new Rerouter(st).routeVehicle(slot)).toBe(false);
    expect(st.store.count).toBe(0);
    expect(sim.stats().unroutable).toBe(1);
  });
});
