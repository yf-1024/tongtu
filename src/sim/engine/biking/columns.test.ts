import { describe, expect, it } from 'vitest';
import { signalTemplate } from '../../../core/geometry/junctionControl';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import { columnCount, columnOffset, targetColumn } from '../../graph/bikeColumns';
import { compileNetwork, junctionNode } from '../../graph/testing';
import { EDGE_CONNECTION, EDGE_LANE, TURN_LEFT, TURN_RIGHT } from '../../graph/types';
import { Simulation } from '../Simulation';
import { withControl } from '../signals/testing';
import { nodeAt, segmentBetween } from '../testing';

// 非机动车道切成多列（docs/modules/bikes-columns.md）：列数、列间变道和超车、停止线前并排等。

describe('非机动车道的列', () => {
  it('列数 = floor(宽度 ÷ 1.0 m)，至少一列；各列等分车道宽度；列数不同时按横向比例连', () => {
    expect(columnCount(0.8)).toBe(1);
    expect(columnCount(1.5)).toBe(1);
    expect(columnCount(2.5)).toBe(2);
    expect(columnCount(3.5)).toBe(3);
    expect(columnOffset(2.5, 2, 0)).toBeCloseTo(-0.625);
    expect(columnOffset(2.5, 2, 1)).toBeCloseTo(0.625);
    expect(targetColumn(1, 2, 2)).toBe(1);
    expect(targetColumn(0, 1, 3)).toBe(1);
    expect(targetColumn(2, 3, 2)).toBe(1);
  });

  it('车道图：每列一条车道边，相邻列互为左右相邻，指向同一个第 0 列', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0));
    const { g } = compileNetwork(net);
    const lanes = [...Array(g.edgeCount).keys()].filter((e) => e >= g.bikeEdgeStart && g.edgeKind[e] === EDGE_LANE);
    // 默认横断面两侧各一条 2.5 m 的非机动车道
    expect(lanes.length).toBe(4);
    for (const e of lanes) {
      const first = g.edgeFirstColumn[e]!;
      if (first === e) expect(g.edgeRight[e]).toBe(e + 1);
      else expect(g.edgeLeft[e]).toBe(first);
    }
  });

  it('快的自行车换到旁边的列超过前面慢的', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 1);
    const lane = [...Array(g.edgeCount).keys()].find((e) => e >= g.bikeEdgeStart && g.edgeKind[e] === EDGE_LANE)!;
    const { store, biking, laneChanger } = sim.engine;
    expect(biking.addTrip(lane, 60, lane, 380, 3, 1)).toBe(true);
    sim.step();
    expect(biking.addTrip(lane, 10, lane, 380, 6, 1)).toBe(true);
    sim.step();
    const bikes = [...Array(store.highWater).keys()].filter((s) => store.alive[s] === 1 && store.type[s] === VEHICLE_BIKE);
    expect(bikes.length).toBe(2);
    const [slow, fast] = [bikes.find((s) => store.maxSpeed[s] === 3)!, bikes.find((s) => store.maxSpeed[s] === 6)!];
    // 都在最右一列出发
    expect(store.edge[fast]).toBe(store.edge[slow]);
    let passed = false;
    for (let k = 0; k < 400 && !passed; k++) {
      sim.step();
      passed = store.alive[fast] === 1 && store.alive[slow] === 1 && store.s[fast]! > store.s[slow]! + 3;
    }
    expect(passed).toBe(true);
    expect(laneChanger.changes).toBeGreaterThan(0);
    expect(sim.stats().invariantViolations).toBe(0);
  });

  it('信号路口红灯时，停止线前的自行车在几列里并排等', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(0, -200), v(0, 200), { cs: 'arterial-4board-6' });
    const c = compileNetwork(net);
    const node = junctionNode(c);
    const g = withControl(c, node, { kind: 'signal', plan: signalTemplate('fourPhase', c.cache.getJunction(node)!)! });
    const sim = new Simulation(g, { demandPerMinute: 60, bikeMultiplier: 3, debugInvariants: true }, 3);
    const { store } = sim.engine;
    let sideBySide = 0;
    for (let k = 0; k < 6000; k++) {
      sim.step();
      if (k % 10 !== 0) continue;
      // 每条进口非机动车道：停止线前 3 m 内停着的车占了几列
      const columns = new Map<number, Set<number>>();
      for (let x = 0; x < store.highWater; x++) {
        if (store.alive[x] !== 1 || store.type[x] !== VEHICLE_BIKE || store.v[x]! > 0.1) continue;
        const e = store.edge[x]!;
        if (e < g.bikeEdgeStart || g.edgeKind[e] !== EDGE_LANE || g.edgeLength[e]! - store.s[x]! > 3) continue;
        const first = g.edgeFirstColumn[e]!;
        if (!columns.has(first)) columns.set(first, new Set());
        columns.get(first)!.add(e);
      }
      for (const set of columns.values()) if (set.size >= 2) sideBySide++;
    }
    expect(sideBySide).toBeGreaterThan(0);
    expect(sim.stats().invariantViolations).toBe(0);
    expect(sim.stats().redLightEntries).toBe(0);
  });

  it('选中自行车时的路线折线：从车的当前位置起，沿实际走的列和连接边到终点，长度等于剩余路程', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-4board-6' });
    addRoad(net, v(0, -200), v(0, 200), { cs: 'arterial-4board-6' });
    const c = compileNetwork(net);
    const node = junctionNode(c);
    const g = withControl(c, node, { kind: 'signal', plan: signalTemplate('fourPhase', c.cache.getJunction(node)!)! });
    const sim = new Simulation(g, { demandPerMinute: 60, bikeMultiplier: 3 }, 3);
    const { store, biking } = sim.engine;
    let checked = 0;
    let twoStage = 0;
    for (let k = 0; k < 6000; k++) {
      sim.step();
      if (k % 20 !== 0) continue;
      for (let x = 0; x < store.highWater; x++) {
        if (store.alive[x] !== 1 || store.type[x] !== VEHICLE_BIKE) continue;
        const info = sim.vehicleInfo(store.id[x]!)!;
        if (info.routeInvalid) continue;
        const p = info.path;
        const e = store.edge[x]!;
        expect(Math.hypot(p[0]! - biking.routes.pointX(e, store.s[x]!), p[1]! - biking.routes.pointY(e, store.s[x]!))).toBeLessThan(0.05);
        let len = 0;
        for (let i = 3; i < p.length; i += 3) len += Math.hypot(p[i]! - p[i - 3]!, p[i + 1]! - p[i - 2]!);
        expect(Math.abs(len - info.remainingDistance!)).toBeLessThan(0.02 * info.remainingDistance! + 0.5);
        expect(info.nearPoints).toBeGreaterThan(0);
        expect(info.nearPoints).toBeLessThanOrEqual(p.length / 3);
        if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeFirstMovement[e]! >= 0) twoStage++;
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
    // 在二次过街路线上的车也查到了
    expect(twoStage).toBeGreaterThan(0);
  });

  it('路口前按转向换列：左转的车靠左（第 0 列），右转的车留在最右一列', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0));
    addRoad(net, v(0, -300), v(0, 300));
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 1);
    const { store, biking } = sim.engine;
    const west = segmentBetween(net, nodeAt(net, v(-300, 0)), nodeAt(net, v(0, 0)));
    const lane = (seg: number, direction: number) =>
      [...Array(g.edgeCount).keys()].find((e) => biking.routes.lane[e] === 1 && g.edgeSegment[e] === seg && g.edgeDirection[e] === direction && g.edgeUturnZone[e] === 0)!;
    // 向东骑到路口：左转去北路向北的非机动车道，右转去南路向南的
    const entry = lane(west, 0);
    const north = segmentBetween(net, nodeAt(net, v(0, 0)), nodeAt(net, v(0, 300)));
    const south = segmentBetween(net, nodeAt(net, v(0, -300)), nodeAt(net, v(0, 0)));
    // 两辆车错开出发位置，都从最右一列起步
    expect(biking.addTrip(entry, 20, lane(north, 0), 250, 4, 1)).toBe(true);
    expect(biking.addTrip(entry, 80, lane(south, 1), 250, 4, 1)).toBe(true);
    sim.step();
    const bikes = [...Array(store.highWater).keys()].filter((x) => store.alive[x] === 1 && store.type[x] === VEHICLE_BIKE);
    expect(bikes.length).toBe(2);
    const columnOf = (x: number) => store.edge[x]! - g.edgeFirstColumn[store.edge[x]!]!;
    const turnAhead = (x: number) => {
      const via = sim.engine.nav.next(x, store.edge[x]!, store.cursor[x]!);
      expect(g.edgeKind[via]).toBe(EDGE_CONNECTION);
      return g.edgeTurn[via]!;
    };
    const leftBike = bikes.find((x) => turnAhead(x) === TURN_LEFT)!;
    const rightBike = bikes.find((x) => turnAhead(x) === TURN_RIGHT)!;
    // 默认横断面的非机动车道 2 列
    const lastColumn = 1;
    expect(columnOf(rightBike)).toBe(lastColumn);
    for (let k = 0; k < 600 && g.edgeKind[store.edge[leftBike]!] === EDGE_LANE && store.edge[leftBike]! === entry + lastColumn; k++) sim.step();
    // 离开这条边前左转的车已换到第 0 列，右转的车仍在最右一列
    expect(store.alive[leftBike]).toBe(1);
    expect(g.edgeKind[store.edge[rightBike]!]).toBe(EDGE_LANE);
    expect(columnOf(leftBike)).toBe(0);
    expect(columnOf(rightBike)).toBe(lastColumn);
    expect(sim.stats().invariantViolations).toBe(0);
  });
});
