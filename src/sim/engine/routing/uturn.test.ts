import { describe, expect, it } from 'vitest';
import { planSetSegmentTraffic } from '../../../core/network/laneOperations';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork, compileScenario } from '../../graph/testing';
import { edgeIndexByKey } from '../../graph/query';
import { VEHICLE_CAR, VEHICLE_SMALL_TRUCK, VEHICLE_TRUCK } from '../../../core/vehicleTypes';
import { EDGE_LANE, type LaneGraph, TURN_UTURN } from '../../graph/types';
import { BodyOverlapCounter } from '../junction/testing';
import { Simulation } from '../Simulation';
import { nodeAt, segmentBetween } from '../testing';
import { isBikeRide } from '../../graph/bikeRide';

// 掉头进入模拟（掉头惩罚见 docs/modules/routing.md"代价与 A*"，掉头让行见 docs/modules/sim-graph.md）：终点在身后时在路口掉头，走错车道后掉头回来，大流量下掉头让所有方向。

/** 路段 seg 上驶向节点 node 的车道边，按车道号升序。 */
function inboundLanes(g: LaneGraph, seg: number, node: number): number[] {
  const out: number[] = [];
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === seg && g.edgeToNode[e] === node) out.push(e);
  return out;
}

/** 编号为 id 的车所在的槽位；已到达或被移除时为 -1。 */
function slotOf(sim: Simulation, id: number): number {
  const store = sim.engine.store;
  for (let k = 0; k < store.highWater; k++) if (store.alive[k] === 1 && store.id[k] === id) return k;
  return -1;
}

/** 跟踪一辆车直到它离开路网，返回它经过的边（按顺序，不重复相邻项）。 */
function follow(sim: Simulation, slot: number, maxSteps: number): number[] {
  const store = sim.engine.store;
  const id = store.id[slot]!;
  const edges = [store.edge[slot]!];
  for (let k = 0; k < maxSteps; k++) {
    sim.step();
    const s = slotOf(sim, id);
    if (s === -1) return edges;
    const e = store.edge[s]!;
    if (e !== edges[edges.length - 1]) edges.push(e);
  }
  throw new Error(`车辆 ${id} 在 ${maxSteps} 步内没有离开路网`);
}

/** 东西向主路 (-300,0)–(300,0)，在 x = 0、150 处各有一条南北向的路穿过（J1、J2），所有路的端点都是出入口。 */
function twoJunctions(noLaneChangeWestArm: boolean) {
  const net = new RoadNetwork();
  addRoad(net, v(-300, 0), v(300, 0));
  addRoad(net, v(0, -100), v(0, 100));
  addRoad(net, v(150, -100), v(150, 100));
  const w = nodeAt(net, v(-300, 0));
  const j1 = nodeAt(net, v(0, 0));
  const j2 = nodeAt(net, v(150, 0));
  const westArm = segmentBetween(net, w, j1);
  if (noLaneChangeWestArm) {
    const r = planSetSegmentTraffic(net, westArm, { noLaneChange: true });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
  }
  return { ...compileNetwork(net), w, j1, j2, westArm, middle: segmentBetween(net, j1, j2) };
}

describe('掉头按车型（M5-P61）', () => {
  it('路口掉头半径不超过 6 m，只有小客车能走；终点只能靠掉头到达时小客车掉头，大货车、小货车找不到路线', () => {
    const { g, w, j1, westArm } = twoJunctions(false);
    let uturns = 0;
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeTurn[e] !== TURN_UTURN) continue;
      uturns++;
      expect(g.edgeVehicleTypes[e]).toBe(1 << VEHICLE_CAR);
    }
    expect(uturns).toBeGreaterThan(0);
    const lane = inboundLanes(g, westArm, j1)[0]!;
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 3);
    expect(sim.insertVehicle(lane, 10, 8, w, VEHICLE_TRUCK)).toBe(-1);
    expect(sim.insertVehicle(lane, 10, 8, w, VEHICLE_SMALL_TRUCK)).toBe(-1);
    const slot = sim.insertVehicle(lane, 10, 8, w, VEHICLE_CAR);
    expect(slot).toBeGreaterThanOrEqual(0);
    const edges = follow(sim, slot, 3000);
    expect(edges.filter((e) => g.edgeTurn[e] === TURN_UTURN)).toHaveLength(1);
  });

  it('路口选连接不给大货车选掉头连接：路线经过掉头时按走错车道处理', () => {
    const { g, w, j1, westArm } = twoJunctions(false);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 3);
    const lanes = inboundLanes(g, westArm, j1);
    const leftmost = lanes.find((e) => g.edgeLeft[e] === -1)!;
    const slot = sim.insertVehicle(leftmost, 10, 8, w, VEHICLE_CAR);
    const st = sim.engine;
    const nav = st.nav;
    const cursor = st.store.cursor[slot]!;
    const forCar = nav.next(slot, leftmost, cursor);
    expect(g.edgeTurn[forCar]).toBe(TURN_UTURN);
    expect(nav.offRoute).toBe(false);
    st.store.type[slot] = VEHICLE_TRUCK;
    // 车型只在生成时定，下一条边缓存按路线版本号失效；测试中途改车型要手动让缓存失效
    st.store.routeVersion[slot]!++;
    const forTruck = nav.next(slot, leftmost, cursor);
    expect(g.edgeTurn[forTruck]).not.toBe(TURN_UTURN);
    expect(nav.offRoute).toBe(true);
  });
});

describe('终点在身后', () => {
  it('从最右侧车道出发，变到最左侧车道，在路口掉头回到出发方向的出入口', () => {
    const c = twoJunctions(false);
    const { g, w, j1, westArm } = c;
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 3);
    const lanes = inboundLanes(g, westArm, j1);
    const rightmost = lanes.find((e) => g.edgeRight[e] === -1)!;
    const slot = sim.insertVehicle(rightmost, 10, 8, w);
    expect(slot).toBeGreaterThanOrEqual(0);
    const edges = follow(sim, slot, 3000);
    const uturns = edges.filter((e) => g.edgeTurn[e] === TURN_UTURN);
    expect(uturns).toHaveLength(1);
    expect(g.edgeFromNode[uturns[0]!]).toBe(j1);
    // 掉头之后回到同一条路段的反方向，开到出发的出入口
    const last = edges[edges.length - 1]!;
    expect(g.edgeKind[last]).toBe(EDGE_LANE);
    expect(g.edgeSegment[last]).toBe(westArm);
    expect(g.edgeToNode[last]).toBe(w);
    const s = sim.stats();
    expect(s.completedTrips).toBe(1);
    expect(s.wrongLaneReroutes).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(sim.invariants.offRoute).toBe(0);
  });

  it('整段禁止变道、只能直行出路口时按走错车道处理，到下一个路口掉头回来', () => {
    const c = twoJunctions(true);
    const { g, w, j1, j2, westArm, middle } = c;
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 3);
    // 禁止变道后所有车道都没有相邻车道，按没有禁止变道的同一路网找最右侧车道
    const plain = twoJunctions(false).g;
    const key = plain.keys[inboundLanes(plain, westArm, j1).find((e) => plain.edgeRight[e] === -1 && plain.edgeLeft[e] !== -1)!]!;
    const rightmost = edgeIndexByKey(g).get(key)!;
    expect(inboundLanes(g, westArm, j1)).toContain(rightmost);
    expect(g.edgeLeft[rightmost]).toBe(-1);
    const slot = sim.insertVehicle(rightmost, 10, 8, w);
    const edges = follow(sim, slot, 4000);
    // 只在本车道上走：在西段上没有换过车道
    // （有掉头段的进口车道由前一段和掉头段车道边两条边组成，车道号相同）
    const onWest = edges.filter((e) => g.edgeKind[e] === EDGE_LANE && g.edgeSegment[e] === westArm && g.edgeToNode[e] === j1);
    expect(new Set(onWest.map((e) => g.edgeLane[e]))).toEqual(new Set([g.edgeLane[rightmost]]));
    const uturns = edges.filter((e) => g.edgeTurn[e] === TURN_UTURN);
    expect(uturns.map((e) => g.edgeFromNode[e])).toEqual([j2]);
    expect(edges.some((e) => g.edgeSegment[e] === middle)).toBe(true);
    expect(g.edgeToNode[edges[edges.length - 1]!]).toBe(w);
    const s = sim.stats();
    expect(s.wrongLaneReroutes).toBe(1);
    expect(s.completedTrips).toBe(1);
    expect(s.lostVehicles).toBe(0);
  });
});

describe('十字路口大流量，有掉头', () => {
  it('每分钟 90 次出行另加每分钟 15 次掉头出行，运行 10 分钟：掉头车通过路口，交叉冲突不变量成立，防重叠、防死锁、车身相交为 0', () => {
    const { net, g } = compileScenario('cross');
    const gateways = net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1);
    expect(gateways).toHaveLength(4);
    // 掉头让所有方向：与掉头连接边的冲突里，另一方都优先（两条都是掉头的除外）
    for (let k = 0; k < g.conflictCount; k++) {
      const ua = g.edgeTurn[g.conflictA[k]!] === TURN_UTURN && !isBikeRide(g, g.conflictA[k]!);
      const ub = g.edgeTurn[g.conflictB[k]!] === TURN_UTURN && !isBikeRide(g, g.conflictB[k]!);
      if (ua !== ub && !isBikeRide(g, g.conflictA[k]!) && !isBikeRide(g, g.conflictB[k]!)) expect(g.conflictWinner[k]).toBe(ua ? 1 : 0);
    }
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 90, debugInvariants: true }, 7);
    const uturned = new Set<number>();
    const body = new BodyOverlapCounter();
    const store = sim.engine.store;
    for (let k = 0; k < 6000; k++) {
      // 每 4 s 一次从出入口出发、回到同一个出入口的出行，只能在路口掉头
      if (k % 40 === 0) {
        const gw = gateways[(k / 40) % 4]!;
        sim.addTrip(gw, gw);
      }
      sim.step();
      body.update(sim.engine);
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] === 1 && g.edgeTurn[store.edge[v]!] === TURN_UTURN) uturned.add(store.id[v]!);
      }
    }
    const s = sim.stats();
    console.log(
      `十字路口每分钟 90 + 15 次（掉头）出行、10 分钟：掉头 ${uturned.size} 辆，完成 ${s.completedTrips}，车辆 ${s.vehicles}，排队 ${s.queued}，` +
        `防重叠 ${s.antiOverlap}，防死锁 ${s.deadlockBreaks}，车身相交 ${body.hits}，平均延误 ${s.junctionDelay[2]!.toFixed(1)} s，通过 ${s.junctionPasses[2]}`,
    );
    // 没有让行标志的路口按转向分主次的合流排队时严格交替（M5-P224）后是 40 辆，之前 41 辆
    expect(uturned.size).toBeGreaterThan(30);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(sim.invariants.conflictOccupied).toBe(0);
    // 掉头与右转靠近而不相交、与横穿路径相交两次的都记了冲突（conflicts.ts）
    expect(body.hits).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  }, 60000);
});
