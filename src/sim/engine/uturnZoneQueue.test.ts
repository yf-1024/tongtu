import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork } from '../graph/testing';
import { EDGE_CONNECTION, type LaneGraph } from '../graph/types';
import { Simulation } from './Simulation';
import { checkInvariants, newReport, nodeAt, segmentBetween } from './testing';

// 排队车让出等待中掉头车的横穿区（docs/modules/uturn-zone.md"引擎"）。
// 场景取自 M5-P120 项目负责人的存档：节点 33 (-200,-400)、125 (-104,-400) 之间一段 collector-3board-4，两端都有掉头段，
// 两个掉头段上游端只相距约 7.6 m，一个方向的掉头汇入点就在另一个方向掉头起点旁边。

function shortSegment() {
  const net = new RoadNetwork();
  addRoad(net, v(-200, -600), v(-200, -200), { cs: 'arterial-3board-6-barrier' });
  addRoad(net, v(0, -600), v(0, -200), { cs: 'collector-3board-4' });
  addRoad(net, v(-400, -400), v(-200, -400), { cs: 'collector-3board-4' });
  addRoad(net, v(-200, -400), v(-104, -400), { cs: 'collector-3board-4' });
  addRoad(net, v(-104, -400), v(0, -400), { cs: 'collector-3board-4' });
  addRoad(net, v(0, -400), v(200, -400), { cs: 'collector-3board-4' });
  addRoad(net, v(-104, -400), v(-104, -200), { cs: 'local-oneway-2' });
  const { g } = compileNetwork(net);
  const west = nodeAt(net, v(-200, -400));
  const mid = nodeAt(net, v(-104, -400));
  const seg = segmentBetween(net, west, mid);
  /** 路段上节点 node 那一端掉头段里的掉头连接。 */
  const uturnAt = (node: number): number => {
    for (let c = g.laneEdgeCount; c < g.bikeEdgeStart; c++) {
      if (g.edgeKind[c] === EDGE_CONNECTION && g.edgeEntryS[c]! > 0 && g.edgeFromNode[c] === node && g.edgeSegment[g.edgeInLane[c]!] === seg) return c;
    }
    throw new Error(`节点 ${node} 端没有掉头段里的掉头`);
  };
  return {
    g,
    // 东向车在节点 125 端掉头回西，西向车在节点 33 端掉头回东
    east: uturnAt(mid),
    west: uturnAt(west),
    toWest: nodeAt(net, v(-400, -400)),
    toEast: nodeAt(net, v(200, -400)),
    // 东向在节点 125 左转进单行路、西向在节点 33 左转进主干路：都走内侧车道，排在掉头车后面
    eastLeft: nodeAt(net, v(-104, -200)),
    westLeft: nodeAt(net, v(-200, -600)),
  };
}

/** 驶入车道 lane 的最长的一条连接边（上游路口的直行）。 */
function through(g: LaneGraph, lane: number): number {
  let best = -1;
  for (let k = g.predStart[lane]!; k < g.predStart[lane + 1]!; k++) {
    const c = g.pred[k]!;
    if (g.edgeKind[c] === EDGE_CONNECTION && (best === -1 || g.edgeLength[c]! > g.edgeLength[best]!)) best = c;
  }
  return best;
}

function finished(sim: Simulation, ids: readonly number[]): boolean {
  return ids.every((id) => sim.vehicleInfo(id) === null);
}

function ids(sim: Simulation, slots: readonly number[]): number[] {
  return slots.map((x) => {
    expect(x).toBeGreaterThanOrEqual(0);
    return sim.engine.store.id[x]!;
  });
}

describe('排队车让出等待中掉头车的横穿区', () => {
  it('两端掉头段挨得近的路段：对向掉头车等着时，身后驶来的排队车不把对方堵死', () => {
    // 改前：c、d 跟到 a、b 身后停下，车身正好压在对向掉头的横穿区里，a 等 d、d 等 b、b 等 c、c 等 a，四车不动
    const { g, east, west, toWest, toEast, eastLeft, westLeft } = shortSegment();
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const a = sim.insertVehicle(east, 0.5, 0, toWest);
    const b = sim.insertVehicle(west, 0.5, 0, toEast);
    const upC = through(g, g.edgeInLane[east]!);
    const upD = through(g, g.edgeInLane[west]!);
    const c = sim.insertVehicle(upC, g.edgeLength[upC]! - 10, 8, eastLeft);
    const d = sim.insertVehicle(upD, g.edgeLength[upD]! - 10, 8, westLeft);
    const all = ids(sim, [a, b, c, d]);
    const report = newReport();
    for (let k = 0; k < 1200 && !finished(sim, all); k++) {
      sim.step();
      checkInvariants(sim, report);
    }
    expect(finished(sim, all)).toBe(true);
    expect(sim.stats().antiOverlap).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('掉头车和紧跟的排队车一起驶来：两个方向同时到达也不互相等死', () => {
    const { g, east, west, toWest, toEast, eastLeft, westLeft } = shortSegment();
    // 掉头车在进口车道起点后 2 m，排队车在它后面 behind 米，还在上游路口的直行连接上
    for (const [speed, behind] of [[8, 7], [10, 8], [12, 10], [12, 14]] as const) {
      const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true }, 1);
      const inA = g.edgeInLane[east]!;
      const inB = g.edgeInLane[west]!;
      const upA = through(g, inA);
      const upB = through(g, inB);
      const all = ids(sim, [
        sim.insertVehicle(inA, 2, speed, toWest),
        sim.insertVehicle(inB, 2, speed, toEast),
        sim.insertVehicle(upA, g.edgeLength[upA]! + 2 - behind, speed, eastLeft),
        sim.insertVehicle(upB, g.edgeLength[upB]! + 2 - behind, speed, westLeft),
      ]);
      for (let k = 0; k < 1200 && !finished(sim, all); k++) sim.step();
      expect(finished(sim, all), `车速 ${speed}、间距 ${behind}`).toBe(true);
      expect(sim.stats().antiOverlap).toBe(0);
      expect(sim.invariants).toMatchObject({ overlaps: 0, negativeSpeed: 0, offRoute: 0 });
    }
  });

  it('掉头车等在让行点前：驶近的同向排队车停在它的横穿区之前', () => {
    const { g, east, west, toWest } = shortSegment();
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    // 东向掉头车 a 横穿两条西向车道；两条西向车道终点前各停一辆车（障碍挡住），a 只能等着
    const lanes = crossedLanes(g, east);
    for (const l of lanes) {
      sim.setObstacle(l, g.edgeLength[l]! - 0.5);
      ids(sim, [sim.insertVehicle(l, g.edgeLength[l]! - 1, 0, toWest)]);
    }
    const a = sim.insertVehicle(east, 0.5, 0, toWest);
    const upD = through(g, g.edgeInLane[west]!);
    const d = sim.insertVehicle(upD, g.edgeLength[upD]! - 10, 8, toWest);
    const [aId, dId] = ids(sim, [a, d]);
    const entry = g.edgeEntryS[east]!;
    let dMaxHead = 0;
    for (let k = 0; k < 300; k++) {
      sim.step();
      expect(st.store.id[a]).toBe(aId);
      expect(st.store.edge[a]).toBe(east);
      expect(st.store.id[d]).toBe(dId);
      if (lanes.includes(st.store.edge[d]!)) dMaxHead = Math.max(dMaxHead, st.store.s[d]!);
    }
    // d 停在 a 的横穿区之前（车头不越过汇入点 − MERGE_BACK），停稳了
    expect(dMaxHead).toBeGreaterThan(entry - 10);
    expect(dMaxHead).toBeLessThanOrEqual(entry - 6 + 0.05);
    expect(st.store.v[d]).toBeLessThan(0.1);
    // 前面的车走了以后都能走完
    for (const l of lanes) sim.setObstacle(l, null);
    for (let k = 0; k < 1200 && !finished(sim, [aId!, dId!]); k++) sim.step();
    expect(finished(sim, [aId!, dId!])).toBe(true);
    expect(sim.stats().antiOverlap).toBe(0);
  });

  it('掉头车在停止线前等（汇入点排着慢队）：排队车也让出横穿区，掉头车汇入，不被兜底移除（M5.7-P10）', () => {
    const { g, east, west, toWest } = shortSegment();
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 1);
    // 西向两条车道终点堵住、每 30 s 放行 2 s，上游每 2 s 来一辆：汇入点处一直排着慢慢挪的队
    const lanes = crossedLanes(g, east);
    const stop = (open: boolean) => { for (const l of lanes) sim.setObstacle(l, open ? null : g.edgeLength[l]! - 0.5); };
    stop(false);
    const upD = through(g, g.edgeInLane[west]!);
    for (let k = 0; k < 600; k++) {
      if (k % 30 === 0) sim.insertVehicle(upD, 1, 8, toWest);
      sim.step();
    }
    // 东向掉头车停在进口车道停止线前（mergeQueued，P8）
    const inA = g.edgeInLane[east]!;
    const [aId] = ids(sim, [sim.insertVehicle(inA, g.edgeLength[inA]! - 1, 0, toWest)]);
    for (let k = 0; k < 3000 && !finished(sim, [aId!]); k++) {
      stop(k % 300 < 20);
      if (k % 20 === 0) sim.insertVehicle(upD, 1, 6, toWest);
      sim.step();
    }
    // 改前：排队车停进横穿区，汇入点一直有慢车，掉头车等出口 120 s 后被移除
    expect(sim.engine.junctions.gridlockRemovals).toBe(0);
    expect(finished(sim, [aId!])).toBe(true);
  });

  it('没有掉头车等待：排队车照常停进横穿区', () => {
    const { g, east, west, toWest } = shortSegment();
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    const lanes = crossedLanes(g, east);
    for (const l of lanes) {
      sim.setObstacle(l, g.edgeLength[l]! - 0.5);
      ids(sim, [sim.insertVehicle(l, g.edgeLength[l]! - 1, 0, toWest)]);
    }
    const d = sim.insertVehicle(g.edgeInLane[west]!, 2, 8, toWest);
    ids(sim, [d]);
    for (let k = 0; k < 300; k++) sim.step();
    expect(lanes).toContain(st.store.edge[d]);
    expect(st.store.s[d]!).toBeGreaterThan(g.edgeEntryS[east]! - 6 + 1);
  });
});

/** 掉头连接 c 横穿或汇入的车道：驶出车道和它同向的相邻车道。 */
function crossedLanes(g: LaneGraph, c: number): number[] {
  const out = g.edgeOutLane[c]!;
  return [out, g.edgeLeft[out]!, g.edgeRight[out]!].filter((l) => l !== -1);
}
