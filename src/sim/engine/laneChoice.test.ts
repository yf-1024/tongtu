import { describe, expect, it } from 'vitest';
import { ALL_VEHICLE_TYPES } from '../../core/vehicleTypes';
import { edgeIndexByKey } from '../graph/query';
import { compileScenario } from '../graph/testing';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT } from '../graph/types';
import { NO_TARGET, Navigator } from './navigator';
import type { RouteGraph } from './routing/routeGraph';
import { RoutePool } from './routing/routePool';
import { Simulation } from './Simulation';
import { FLAG_ROUTE_INVALID, VehicleStore } from './vehicles';

// 路口里选连接、走错车道（navigator.ts）。

/**
 * 手工搭的小图，只填 Navigator 用到的字段。
 * 车道边：0 = A（有向路段 0），1 = B1、2 = B2（有向路段 1），3 = D（有向路段 2），4 = E（有向路段 3）。
 * 连接边：5 = A→B1（直行），6 = A→B2（直行），7 = B2→D（右转），8 = B1→E（直行），9 = A→E（左转）。
 */
function tinyGraph(): { g: LaneGraph; rg: RouteGraph } {
  const kind = [EDGE_LANE, EDGE_LANE, EDGE_LANE, EDGE_LANE, EDGE_LANE, EDGE_CONNECTION, EDGE_CONNECTION, EDGE_CONNECTION, EDGE_CONNECTION, EDGE_CONNECTION];
  const out = [-1, -1, -1, -1, -1, 1, 2, 3, 4, 4];
  const turn = [0, 0, 0, 0, 0, TURN_STRAIGHT, TURN_STRAIGHT, TURN_RIGHT, TURN_STRAIGHT, TURN_LEFT];
  const succ: number[][] = [[5, 6, 9], [8], [7], [], [], [1], [2], [3], [4], [4]];
  const succStart = [0];
  for (const s of succ) succStart.push(succStart[succStart.length - 1]! + s.length);
  const g = {
    edgeCount: 10,
    laneEdgeCount: 5,
    edgeKind: Uint8Array.from(kind),
    edgeOutLane: Int32Array.from(out),
    edgeTurn: Uint8Array.from(turn),
    edgeVehicleTypes: new Uint8Array(10).fill(ALL_VEHICLE_TYPES),
    edgeLength: new Float64Array(10).fill(100),
    edgeLeft: new Int32Array(10).fill(-1),
    edgeRight: new Int32Array(10).fill(-1),
    // 节点：A 从 9 到 0，B1、B2 从 0 到 1，D、E 从 1 出发（只给前瞻找折角节点用）
    edgeSegment: Int32Array.from([0, 1, 1, 2, 3, 0, 0, 1, 1, 0]),
    edgeDirection: new Uint8Array(10),
    edgeUturnZone: new Uint8Array(10),
    edgeRing: new Uint8Array(10),
    edgeFromNode: Int32Array.from([9, 0, 0, 1, 1, 0, 0, 1, 1, 0]),
    edgeToNode: Int32Array.from([0, 1, 1, 8, 7, 0, 0, 1, 1, 0]),
    succStart: Uint32Array.from(succStart),
    succ: Int32Array.from(succ.flat()),
  } as unknown as LaneGraph;
  const rg = { edgeDs: Int32Array.from([0, 1, 1, 2, 3, -1, -1, -1, -1, -1]), dsRing: new Uint8Array(4) } as unknown as RouteGraph;
  return { g, rg };
}

describe('目标车道', () => {
  it('到最近的目标车道要跨越几条车道：负数向左、正数向右，跨不过去为 NO_TARGET', () => {
    const { g, rg } = tinyGraph();
    // B1（边 1）在左、B2（边 2）在右，可以互相变道
    const g2 = { ...g, edgeLeft: Int32Array.from([-1, -1, 1, -1, -1, -1, -1, -1, -1, -1]), edgeRight: Int32Array.from([-1, 2, -1, -1, -1, -1, -1, -1, -1, -1]) };
    const store = new VehicleStore(4);
    const nav = new Navigator(g2, rg, store, new RoutePool(16));
    expect(nav.lanesToTarget(1, 3)).toBe(0);
    expect(nav.lanesToTarget(1, 2)).toBe(1);
    expect(nav.lanesToTarget(2, 3)).toBe(-1);
    expect(nav.lanesToTarget(0, 2)).toBe(NO_TARGET);
  });
});

describe('路口里选连接', () => {
  it('优先选出口车道还能接上再下一个转向的连接', () => {
    const { g, rg } = tinyGraph();
    const store = new VehicleStore(4);
    const pool = new RoutePool(16);
    const nav = new Navigator(g, rg, store, pool);
    const v = store.add();
    pool.assign(store, v, Int32Array.from([0, 1, 2]), 3);
    // 去有向路段 1 的两个连接里，只有 A→B2 的出口车道 B2 能接上去 D 的右转
    expect(nav.next(v, 0, 0)).toBe(6);
    expect(nav.nextCursor).toBe(1);
    expect(nav.offRoute).toBe(false);
    // 下一个转向是 B1→E 时选 A→B1
    pool.assign(store, v, Int32Array.from([0, 1, 3]), 3);
    expect(nav.next(v, 0, 0)).toBe(5);
    // 路线在有向路段 1 结束：两条都行，取边编号小的
    pool.assign(store, v, Int32Array.from([0, 1]), 2);
    expect(nav.next(v, 0, 0)).toBe(5);
    // 路线走完
    expect(nav.next(v, 1, 1)).toBe(-1);
  });

  it('接不上路线时沿本车道直行优先；路线作废时同样', () => {
    const { g, rg } = tinyGraph();
    const store = new VehicleStore(4);
    const pool = new RoutePool(16);
    const nav = new Navigator(g, rg, store, pool);
    const v = store.add();
    // 有向路段 0 之后要去有向路段 2，A 没有连接能直接进入
    pool.assign(store, v, Int32Array.from([0, 2]), 2);
    expect(nav.next(v, 0, 0)).toBe(5);
    expect(nav.offRoute).toBe(true);
    store.flags[v] = FLAG_ROUTE_INVALID;
    expect(nav.next(v, 0, 0)).toBe(5);
    expect(nav.offRoute).toBe(true);
    // 只有右转可走时取右转
    expect(nav.next(v, 2, 0)).toBe(7);
  });
});

// 走错车道（目标车道被堵死）和强制变道的测试在 laneChange/merge.test.ts。
describe('车道与路线一致时', () => {
  it('在右侧车道时直接右转，不计数', () => {
    const { g } = compileScenario('cross');
    const keys = edgeIndexByKey(g);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 4);
    const dest = g.edgeToNode[keys.get('s5:4')!]!;
    expect(sim.insertVehicle(keys.get('s3:1')!, 20, 8, dest)).toBeGreaterThanOrEqual(0);
    for (let k = 0; k < 1500; k++) sim.step();
    const s = sim.stats();
    expect(s.wrongLaneReroutes).toBe(0);
    expect(s.completedTrips).toBe(1);
  });

  it('从出入口出发时选能接上第一个转向的车道', () => {
    const { g } = compileScenario('cross');
    const keys = edgeIndexByKey(g);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 4);
    const origin = g.edgeFromNode[keys.get('s3:1')!]!;
    const right = g.edgeToNode[keys.get('s5:4')!]!;
    const left = g.edgeToNode[keys.get('s5:3')!]!;
    for (let k = 0; k < 10; k++) {
      sim.addTrip(origin, right);
      sim.addTrip(origin, left);
    }
    for (let k = 0; k < 3000; k++) sim.step();
    const s = sim.stats();
    expect(s.completedTrips).toBe(20);
    expect(s.wrongLaneReroutes).toBe(0);
    expect(s.antiOverlap).toBe(0);
  });
});
