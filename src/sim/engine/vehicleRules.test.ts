import { describe, expect, it } from 'vitest';
import { type SegmentTrafficPatch, planSetSegmentTraffic } from '../../core/network/laneOperations';
import type { RoadNetwork } from '../../core/network/RoadNetwork';
import { MOTOR_TYPES, TRUCK_TYPES, VEHICLE_BUS, VEHICLE_CAR, VEHICLE_SMALL_TRUCK, VEHICLE_TRUCK } from '../../core/vehicleTypes';
import { compileNetwork } from '../graph/testing';
import { EDGE_CONNECTION, type LaneGraph, TURN_UTURN } from '../graph/types';
import { Simulation } from './Simulation';
import { FLAG_ROUTE_INVALID } from './vehicles';
import { nodeAt, segmentBetween, sideRoutes, straightRoad } from './testing';
import { v } from '../../core/testing/scenarios';

// 按车型的行为（docs/modules/vehicles.md"按车型的行为"）：限行、分车型限速、货车靠右。

function setTraffic(net: RoadNetwork, sid: number, patch: SegmentTrafficPatch): void {
  const r = planSetSegmentTraffic(net, sid, patch);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
}

/** 编号为 id 的车所在的槽位；已到达或被移除时为 -1。 */
function slotOf(sim: Simulation, id: number): number {
  const store = sim.engine.store;
  for (let k = 0; k < store.highWater; k++) if (store.alive[k] === 1 && store.id[k] === id) return k;
  return -1;
}

/** 跟踪一辆车直到离开路网，返回它经过的路段（车道边所在的路段，按顺序不重复相邻项）。 */
function segmentsVisited(sim: Simulation, slot: number, maxSteps: number): number[] {
  const { store, g } = sim.engine;
  const id = store.id[slot]!;
  const out: number[] = [];
  for (let k = 0; k < maxSteps; k++) {
    const s = slotOf(sim, id);
    if (s === -1) return out;
    const e = store.edge[s]!;
    if (e < g.laneEdgeCount && out[out.length - 1] !== g.edgeSegment[e]) out.push(g.edgeSegment[e]!);
    sim.step();
  }
  throw new Error(`车辆 ${id} 在 ${maxSteps} 步内没有离开路网`);
}

/** 路段 sid 上驶离节点 from 的第一条车道边。 */
function laneFrom(g: LaneGraph, sid: number, from: number): number {
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === sid && g.edgeFromNode[e] === from) return e;
  throw new Error(`路段 ${sid} 没有从节点 ${from} 驶出的车道`);
}

describe('限行（车型掩码）', () => {
  it('禁货车的路段：车道边和驶入它的连接边不让货车走，其余边不变；货车绕行，小客车和大客车照走近路', () => {
    const r = sideRoutes(100, 300);
    setTraffic(r.net, r.north, { bannedVehicleTypes: TRUCK_TYPES });
    const { g } = compileNetwork(r.net);
    const allowed = MOTOR_TYPES & ~TRUCK_TYPES;
    let into = 0;
    for (let e = 0; e < g.bikeEdgeStart; e++) {
      const onNorth = e < g.laneEdgeCount ? g.edgeSegment[e] === r.north : g.edgeSegment[g.edgeOutLane[e]!] === r.north;
      if (onNorth) {
        if (g.edgeTurn[e] !== TURN_UTURN) expect(g.edgeVehicleTypes[e]! & allowed).toBe(allowed);
        expect(g.edgeVehicleTypes[e]! & TRUCK_TYPES).toBe(0);
        if (g.edgeKind[e] === EDGE_CONNECTION) into++;
      } else if (g.edgeTurn[e] !== TURN_UTURN) {
        expect(g.edgeVehicleTypes[e]! & MOTOR_TYPES).toBe(MOTOR_TYPES);
      }
    }
    expect(into).toBeGreaterThan(0);

    const west = laneFrom(g, segmentBetween(r.net, r.west, nodeAt(r.net, v(0, 0))), r.west);
    for (const [type, viaNorth] of [
      [VEHICLE_CAR, true],
      [VEHICLE_BUS, true],
      [VEHICLE_SMALL_TRUCK, false],
      [VEHICLE_TRUCK, false],
    ] as const) {
      const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true }, 5);
      const slot = sim.insertVehicle(west, 20, 10, r.east, type);
      expect(slot).toBeGreaterThanOrEqual(0);
      const visited = segmentsVisited(sim, slot, 4000);
      expect(visited.includes(r.north)).toBe(viaNorth);
      expect(visited.includes(r.south)).toBe(!viaNorth);
      expect(sim.stats().completedTrips).toBe(1);
    }
  });

  it('路上的货车路线经过刚被禁的路段时：换图时路线作废，重新寻路绕行', () => {
    const r = sideRoutes(100, 300);
    const g0 = compileNetwork(r.net).g;
    const west = laneFrom(g0, segmentBetween(r.net, r.west, nodeAt(r.net, v(0, 0))), r.west);
    const run = (ban: boolean) => {
      const sim = new Simulation(g0, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true }, 5);
      const slot = sim.insertVehicle(west, 20, 10, r.east, VEHICLE_TRUCK);
      for (let k = 0; k < 10; k++) sim.step();
      if (ban) {
        setTraffic(r.net, r.north, { bannedVehicleTypes: TRUCK_TYPES });
        sim.setGraph(compileNetwork(r.net).g);
        expect(sim.engine.store.flags[slot]! & FLAG_ROUTE_INVALID).not.toBe(0);
      }
      const visited = segmentsVisited(sim, slot, 4000);
      expect(sim.stats().completedTrips).toBe(1);
      return visited.includes(r.north);
    };
    expect(run(false)).toBe(true);
    expect(run(true)).toBe(false);
  });

  it('起点路段禁止的车型不放车，计入找不到路线；别的车型照常', () => {
    const c = straightRoad(400, 'collector-4');
    const sid = c.net.segmentIds()[0]!;
    setTraffic(c.net, sid, { bannedVehicleTypes: 1 << VEHICLE_TRUCK });
    const { g } = compileNetwork(c.net);
    const trucks = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 300, vehicleMix: [0, 0, 1, 0] }, 7);
    for (let k = 0; k < 600; k++) trucks.step();
    expect(trucks.stats().vehicles).toBe(0);
    expect(trucks.stats().unroutable).toBeGreaterThan(0);
    const mixed = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 300, vehicleMix: [0, 1, 0, 0] }, 7);
    for (let k = 0; k < 600; k++) mixed.step();
    expect(mixed.stats().vehicles).toBeGreaterThan(0);
    expect(mixed.stats().unroutable).toBe(0);
  });
});

describe('分车型限速', () => {
  it('"除小客车外" 30 km/h：货车、大客车不超过 30 × 个体系数，小客车按路段限速', () => {
    const c = straightRoad(1500, 'collector-4');
    const sid = c.net.segmentIds()[0]!;
    setTraffic(c.net, sid, { speedLimitKmh: 60, otherSpeedLimitKmh: 30 });
    const { g } = compileNetwork(c.net);
    for (let e = 0; e < g.laneEdgeCount; e++) {
      expect(g.edgeSpeed[e]).toBeCloseTo(60 / 3.6, 12);
      expect(g.edgeSpeedOther[e]).toBeCloseTo(30 / 3.6, 12);
    }
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 120, vehicleMix: [0.25, 0.25, 0.25, 0.25], debugInvariants: true }, 11);
    const top = [0, 0, 0, 0];
    const { store } = sim.engine;
    for (let k = 0; k < 3000; k++) {
      sim.step();
      for (let s = 0; s < store.highWater; s++) if (store.alive[s] === 1) top[store.type[s]!] = Math.max(top[store.type[s]!]!, store.v[s]!);
    }
    const cap = (30 / 3.6) * 1.1 + 1e-9;
    expect(top[VEHICLE_SMALL_TRUCK]).toBeLessThanOrEqual(cap);
    expect(top[VEHICLE_TRUCK]).toBeLessThanOrEqual(cap);
    expect(top[VEHICLE_BUS]).toBeLessThanOrEqual(cap);
    expect(top[VEHICLE_SMALL_TRUCK]).toBeGreaterThan((30 / 3.6) * 0.85);
    expect(top[VEHICLE_CAR]).toBeGreaterThan(50 / 3.6);
    expect(sim.stats().invariantViolations).toBe(0);
  });

  it('连接边的分车型限速取进口、出口车道和转弯限速的最小值，没设的路段等于路段限速', () => {
    const r = sideRoutes(100, 300);
    setTraffic(r.net, r.north, { otherSpeedLimitKmh: 20 });
    const { g } = compileNetwork(r.net);
    let into = 0;
    for (let e = 0; e < g.bikeEdgeStart; e++) {
      if (e < g.laneEdgeCount) {
        expect(g.edgeSpeedOther[e]).toBeCloseTo(g.edgeSegment[e] === r.north ? 20 / 3.6 : g.edgeSpeed[e]!, 12);
        continue;
      }
      const a = g.edgeInLane[e]!;
      const b = g.edgeOutLane[e]!;
      expect(g.edgeSpeedOther[e]).toBeLessThanOrEqual(Math.min(g.edgeSpeedOther[a]!, g.edgeSpeedOther[b]!, g.edgeSpeed[e]!) + 1e-12);
      if (g.edgeSegment[a] !== r.north && g.edgeSegment[b] !== r.north) expect(g.edgeSpeedOther[e]).toBe(g.edgeSpeed[e]);
      else into++;
    }
    expect(into).toBeGreaterThan(0);
  });

  it('不低于路段限速的分车型限速不保存；路段限速调到不高于它时一起清掉', () => {
    const c = straightRoad(300, 'collector-4');
    const sid = c.net.segmentIds()[0]!;
    setTraffic(c.net, sid, { speedLimitKmh: 60, otherSpeedLimitKmh: 60 });
    expect(c.net.getSegment(sid)!.otherSpeedLimitKmh).toBeUndefined();
    setTraffic(c.net, sid, { otherSpeedLimitKmh: 40 });
    expect(c.net.getSegment(sid)!.otherSpeedLimitKmh).toBe(40);
    setTraffic(c.net, sid, { speedLimitKmh: 40 });
    expect(c.net.getSegment(sid)!.otherSpeedLimitKmh).toBeUndefined();
  });
});

describe('货车靠右', () => {
  it('同向两车道的长路上，货车在右侧车道的时间比例明显高于小客车', () => {
    const c = straightRoad(2000, 'collector-4');
    const { g } = c;
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 20, vehicleMix: [0.5, 0.25, 0.25, 0], debugInvariants: true }, 13);
    const { store } = sim.engine;
    const right = [0, 0, 0, 0];
    const total = [0, 0, 0, 0];
    for (let k = 0; k < 6000; k++) {
      sim.step();
      if (k < 1200 || k % 10 !== 0) continue;
      for (let s = 0; s < store.highWater; s++) {
        if (store.alive[s] !== 1) continue;
        const e = store.edge[s]!;
        // 只数车身已离开入口、还没到出口附近的：入口选车道、出口没有变道的影响
        if (e >= g.laneEdgeCount || store.s[s]! < 300 || store.s[s]! > g.edgeLength[e]! - 300) continue;
        const t = store.type[s]!;
        total[t]!++;
        if (g.edgeRight[e] === -1) right[t]!++;
      }
    }
    const share = (t: number) => right[t]! / total[t]!;
    // 车流密时 12 m 的大货车在右侧车道找不到空当，比例会降下来；这里取较低的出行率看偏好本身
    expect(total[VEHICLE_TRUCK]).toBeGreaterThan(100);
    expect(share(VEHICLE_TRUCK)).toBeGreaterThan(0.8);
    expect(share(VEHICLE_SMALL_TRUCK)).toBeGreaterThan(0.8);
    expect(share(VEHICLE_TRUCK)).toBeGreaterThan(share(VEHICLE_CAR) + 0.15);
    expect(sim.stats().invariantViolations).toBe(0);
  });
});
