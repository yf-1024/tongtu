import { describe, expect, it } from 'vitest';
import { MOTOR_TYPES } from '../../../core/vehicleTypes';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { planAddRoundabout } from '../../../core/network/roundabout';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork } from '../../graph/testing';
import { EDGE_CONNECTION, TURN_UTURN } from '../../graph/types';
import { Simulation } from '../Simulation';

// 环岛（docs/modules/roundabout.md）：环道是单向弧段，臂进口让行。
// 环道每段车道边只有十几米：入环要求环道出口车道基本空着（ringEntryReserve），环上继续走的连接每条车道都有（laneConnections.ts 的 ringRoles）。

function run(lanes: 1 | 2, ratePerMinute: number, minutes: number) {
  const net = new RoadNetwork();
  addRoad(net, v(-150, 0), v(150, 0), { cs: 'local-2' });
  addRoad(net, v(0, -150), v(0, 150), { cs: 'local-2' });
  const plan = planAddRoundabout(net, { center: v(0, 0), islandRadius: 20, lanes });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, pedestrians: false, demandPerMinute: ratePerMinute, debugInvariants: true }, 1);
  for (let k = 0; k < minutes * 600; k++) sim.step();
  return sim;
}

function ringGraph(lanes: 1 | 2) {
  const net = new RoadNetwork();
  addRoad(net, v(-150, 0), v(150, 0), { cs: 'local-2' });
  addRoad(net, v(0, -150), v(0, 150), { cs: 'local-2' });
  const plan = planAddRoundabout(net, { center: v(0, 0), islandRadius: 20, lanes });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  return compileNetwork(net).g;
}

describe('环岛车道图', () => {
  it('环上继续走的连接每条车道都有：2 车道环道每个接环处 2 条，出环只从最外侧车道', () => {
    const g = ringGraph(2);
    const through: number[] = [];
    const exits: number[] = [];
    for (let e = 0; e < g.edgeCount; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION || (g.edgeVehicleTypes[e]! & MOTOR_TYPES) === 0) continue;
      if (g.edgeRing[e] === 3) through.push(e);
      if (g.edgeRing[e] === 1) exits.push(e);
    }
    expect(through).toHaveLength(8);
    expect(exits).toHaveLength(4);
    expect(new Set(through.map((e) => g.edgeInLane[e])).size).toBe(8);
    expect(new Set(exits.map((e) => g.edgeInLane[e])).size).toBe(4);
  });

  it('接环处没有掉头连接', () => {
    for (const lanes of [1, 2] as const) {
      const g = ringGraph(lanes);
      for (let e = 0; e < g.edgeCount; e++) if (g.edgeRing[e] !== 0 && g.edgeKind[e] === EDGE_CONNECTION) expect(g.edgeTurn[e]).not.toBe(TURN_UTURN);
    }
  });
});

describe('环岛通行', () => {
  it('1 车道、每分钟 20 次：通畅，没有车被防死锁兜底移除', () => {
    const sim = run(1, 20, 6);
    expect(sim.stats().gridlockRemovals).toBe(0);
    expect(sim.stats().completedTrips).toBeGreaterThan(90);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('2 车道、每分钟 60 次：没有车被防死锁兜底移除，没有车身重叠', () => {
    const sim = run(2, 60, 6);
    expect(sim.stats().gridlockRemovals).toBe(0);
    expect(sim.stats().completedTrips).toBeGreaterThan(100);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });

  // 环道一圈的车道边很短（每段 11～14 m，其余在路口范围内），没有入环限制时 1 车道环岛环一满就整圈停住
  it('1 车道、每分钟 40 次：不锁死', () => {
    expect(run(1, 40, 6).stats().gridlockRemovals).toBe(0);
  });

  // 2 车道环岛里从臂进环落在最外侧车道的车，环上继续走时不必换到内侧车道
  it('2 车道、每分钟 60 次：车不因为走错车道重新寻路', () => {
    expect(run(2, 60, 6).stats().wrongLaneReroutes).toBe(0);
  });
});
