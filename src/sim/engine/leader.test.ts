import { describe, expect, it } from 'vitest';
import { buildJunctionGeometry } from '../../core/geometry/junction';
import { isMotorUse, laneInfos } from '../../core/network/crossSections';
import { armMotorLanes } from '../../core/network/laneLinks';
import { planSetLaneLinks } from '../../core/network/laneOperations';
import { buildScenario } from '../../core/testing/scenarios';
import { compileNetwork, compileScenario, junctionNode } from '../graph/testing';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph } from '../graph/types';
import { LEADER_STOP } from './leader';
import { Simulation } from './Simulation';

describe('找前车', () => {
  it('停车点在停止线之后时，刚驶入路口、车尾还在停车点之前的前车仍是前车', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1);
    const st = sim.engine;
    // 驶入路口的一条车道边，以及它的一条连接边通向的出口车道终点（出入口）
    let inLane = -1;
    for (let e = 0; e < g.laneEdgeCount && inLane < 0; e++) {
      if (g.edgeKind[e] === EDGE_LANE && g.succStart[e + 1]! > g.succStart[e]! && g.edgeKind[g.succ[g.succStart[e]!]!] !== EDGE_LANE) inLane = e;
    }
    expect(inLane).toBeGreaterThanOrEqual(0);
    const len = g.edgeLength[inLane]!;
    const dest = g.edgeToNode[g.edgeOutLane[g.succ[g.succStart[inLane]!]!]!]!;
    const f = sim.insertVehicle(inLane, len - 5.3, 2, dest);
    expect(f).toBeGreaterThanOrEqual(0);
    const conn = st.nav.next(f, inLane, st.store.cursor[f]!);
    expect(conn).toBeGreaterThanOrEqual(g.laneEdgeCount);
    // 前车（小客车，车长 4.8 m）车头刚过停止线 0.5 m：车尾在停止线前 4.3 m，离后车车头 1 m
    const lead = sim.insertVehicle(conn, 0.5, 0.5, dest);
    expect(lead).toBeGreaterThanOrEqual(0);
    // 后车自己的停车点：路口的停车点在停止线之后 1.5 m（junction/control.ts）
    st.store.stopEdge[f] = inLane;
    st.store.stopS[f] = len + 1.5;
    st.leader.find(f, inLane, st.store.s[f]!, st.store.cursor[f]!, st.leaderRange(f), st.store.ahead[f]!);
    expect(st.leader.leader).toBe(lead);
    expect(st.leader.gap).toBeCloseTo(1, 6);
    // 前车更近时停车点的间距仍单独记下（movement.ts 按它另算减速）
    expect(st.leader.ownStopGap).toBeCloseTo(f >= 0 ? len + 1.5 - (len - 5.3) : 0, 6);

    // 前车已离开到停车点之后：停车点更近
    st.store.s[lead] = 8;
    st.leader.find(f, inLane, st.store.s[f]!, st.store.cursor[f]!, st.leaderRange(f), st.store.ahead[f]!);
    expect(st.leader.leader).toBe(LEADER_STOP);
    expect(st.leader.gap).toBeCloseTo(6.8, 6);
  });
});

/** cross 的臂 arm 上，同一条进口车道再加一条掉头到另一条驶出车道，返回这两条掉头段里的掉头连接边（先默认的、后加的）。 */
function twoZoneUturns(): { g: LaneGraph; conns: number[] } {
  const net = buildScenario('cross');
  const node = junctionNode(compileNetwork(net));
  const arm = armMotorLanes(net, node)[0]!;
  const links = buildJunctionGeometry(net, node)!.connections
    .filter((c) => c.from.segment === arm.segmentId || c.turn !== 'uturn')
    .filter((c) => isMotorUse(laneInfos(net.getCrossSection(net.getSegment(c.from.segment)!.crossSectionId)!)[c.from.laneIndex]!.use))
    .map((c) => ({ from: c.from, to: c.to }));
  const def = links.find((l) => l.from.segment === arm.segmentId && l.to.segment === arm.segmentId)!;
  const extra = { from: def.from, to: { segment: arm.segmentId, laneIndex: arm.outbound.find((l) => l !== def.to.laneIndex)! } };
  const r = planSetLaneLinks(net, node, [...links, extra]);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  const { g } = compileNetwork(net);
  const conns: number[] = [];
  for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
    if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeEntryS[e]! > 0 && g.edgeSegment[g.edgeInLane[e]!] === arm.segmentId) conns.push(e);
  }
  return { g, conns };
}

describe('找前车：同一条臂有几条掉头连接', () => {
  it('每条掉头连接上已过让行点的车，都是它汇入的驶出车道上后车的前车', () => {
    const { g, conns } = twoZoneUturns();
    expect(conns).toHaveLength(2);
    for (const conn of conns) {
      const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1);
      const st = sim.engine;
      const out = g.edgeOutLane[conn]!;
      const dest = g.edgeToNode[out]!;
      // 掉头车在连接边末端前 0.5 m：已过让行点，车头在驶出车道上汇入点之前约 0.5 m
      const turner = sim.insertVehicle(conn, g.edgeLength[conn]! - 0.5, 1, dest);
      const follower = sim.insertVehicle(out, 3, 5, dest);
      expect(turner).toBeGreaterThanOrEqual(0);
      expect(follower).toBeGreaterThanOrEqual(0);
      st.leader.find(follower, out, st.store.s[follower]!, st.store.cursor[follower]!, st.leaderRange(follower), st.store.ahead[follower]!);
      expect(st.leader.leader, `连接边 ${g.keys[conn]}`).toBe(turner);
    }
  });
});

describe('掉头汇入让行：同一条臂的两条掉头连接', () => {
  /** 连接边 conn 上车头到它自己汇入点的距离为 d 的位置。 */
  const at = (g: LaneGraph, conn: number, d: number): number => g.edgeLength[conn]! - d;

  /** 车 y 在连接边 other 上，车头到连接边 conn 的汇入点的距离为 toEntry：它在 other 上的位置。 */
  const atEntryOf = (g: LaneGraph, other: number, conn: number, toEntry: number): number =>
    g.edgeLength[other]! - (toEntry - g.edgeEntryS[conn]! + g.edgeEntryS[other]!);

  function leaderOf(sim: Simulation, v: number, conn: number): { leader: number; gap: number } {
    const st = sim.engine;
    st.leader.find(v, conn, st.store.s[v]!, st.store.cursor[v]!, st.leaderRange(v), st.store.ahead[v]!);
    return { leader: st.leader.leader, gap: st.leader.gap };
  }

  it('另一条掉头连接上的车离汇入点 5 m：本车等它，距离按两条连接各自的汇入点算', () => {
    const { g, conns } = twoZoneUturns();
    const [a, b] = conns as [number, number];
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1);
    const dest = g.edgeToNode[g.edgeOutLane[a]!]!;
    const x = sim.insertVehicle(a, 1, 0, dest);
    const y = sim.insertVehicle(b, atEntryOf(g, b, a, 5), 0, dest);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(leaderOf(sim, x, a).leader).toBe(LEADER_STOP);
    // 离汇入点 12 m，比本车（约 10 m）远：不等
    sim.engine.store.s[y] = atEntryOf(g, b, a, 12);
    expect(leaderOf(sim, x, a).leader).not.toBe(LEADER_STOP);
  });

  it('两辆车的汇入距离不同：近的不等远的，远的等近的', () => {
    const { g, conns } = twoZoneUturns();
    const [a, b] = conns as [number, number];
    const dest = g.edgeToNode[g.edgeOutLane[a]!]!;
    const waits = (dx: number, dy: number): [boolean, boolean] => {
      const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1);
      // 车速 5 m/s：6 m + 5 × 4 s 以内都算挡着，两辆车离汇入点约 11 m，都在范围内；
      // 连接边只有 11 m 和 17 m 长，车都在让行点（汇入点前约 10 m）之前
      const x = sim.insertVehicle(a, at(g, a, dx), 5, dest);
      const y = sim.insertVehicle(b, atEntryOf(g, b, a, dy), 5, dest);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      return [leaderOf(sim, x, a).leader === LEADER_STOP, leaderOf(sim, y, b).leader === LEADER_STOP];
    };
    expect(waits(10.6, 10.9)).toEqual([false, true]);
    expect(waits(10.9, 10.6)).toEqual([true, false]);
  });

  it('普通连接上的来车不按先后让：离汇入点 41 m、车速 10 m/s 的车，比本车离自己汇入点（约 10 m）远，仍然要等它', () => {
    const { g, conns } = twoZoneUturns();
    const a = conns[0]!;
    const out = g.edgeOutLane[a]!;
    let plain = -1;
    for (let k = g.predStart[out]!; k < g.predStart[out + 1]!; k++) {
      const c = g.pred[k]!;
      if (c !== a && g.edgeKind[c] === EDGE_CONNECTION && g.edgeEntryS[c] === 0) plain = c;
    }
    expect(plain).toBeGreaterThanOrEqual(0);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 1);
    const dest = g.edgeToNode[out]!;
    const x = sim.insertVehicle(a, 1, 0, dest);
    const y = sim.insertVehicle(plain, Math.max(0, g.edgeLength[plain]! - 20), 10, dest);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(leaderOf(sim, x, a).leader).toBe(LEADER_STOP);
  });
});
