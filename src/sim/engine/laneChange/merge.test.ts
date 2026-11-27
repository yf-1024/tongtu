import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { edgeIndexByKey } from '../../graph/query';
import { type Compiled, armSegment, compileNetwork, compileScenario, connectionsBetween, junctionNode, upPiece, zoneSuccessor } from '../../graph/testing';
import { EDGE_CONNECTION, TURN_RIGHT } from '../../graph/types';
import { J_WAIT_QUEUE } from '../junction/rules';
import { Simulation } from '../Simulation';
import { checkInvariants, newReport } from '../testing';
import { type LaneChangeEvent, stepWithLaneChanges } from './testing';

// 强制变道：需要在路口右转、但在最左车道时，在实线区之前并到右侧车道；目标车道堵死时走错车道、重新寻路。

/** 西进口是 500 m 长的主干路（每个方向 3 条车道），与次干路十字相交。 */
function longApproach(): Compiled {
  const net = new RoadNetwork();
  addRoad(net, v(-500, 0), v(100, 0), { cs: 'arterial-3board-6' });
  addRoad(net, v(0, -100), v(0, 100), { cs: 'collector-4' });
  return compileNetwork(net);
}

/** 由西向东驶入路口的车道边，按从左到右排列；以及右转（向南）的连接边。 */
function westApproach(c: Compiled): { lanes: number[]; rightTurn: number } {
  const { g, net } = c;
  const node = junctionNode(c);
  const west = armSegment(net, node, -1, 0);
  const south = armSegment(net, node, 0, -1);
  const rightTurn = connectionsBetween(g, west, south).find((e) => g.edgeTurn[e] === TURN_RIGHT)!;
  // 进口车道有掉头段时右转连接从掉头段车道边出发，车道之间的左右关系在它上游那一段上
  let lane = upPiece(g, g.edgeInLane[rightTurn]!);
  while (g.edgeLeft[lane] !== -1) lane = g.edgeLeft[lane]!;
  const lanes: number[] = [];
  for (let l = lane; l !== -1; l = g.edgeRight[l]!) lanes.push(l);
  return { lanes, rightTurn };
}

describe('强制变道', () => {
  it('需要右转但在最左车道：跨两条车道，在实线区之前并到能右转的车道', () => {
    const c = longApproach();
    const { g } = c;
    const { lanes, rightTurn } = westApproach(c);
    expect(lanes.length).toBe(3);
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true }, 2);
    const st = sim.engine;
    const dest = g.edgeToNode[g.edgeOutLane[rightTurn]!]!;
    // 另外两条车道上每隔 35 m 有一辆直行车，变道要找间隙
    const east = g.edgeToNode[g.edgeOutLane[connectionsBetween(g, g.edgeSegment[lanes[0]!]!, armSegment(c.net, junctionNode(c), 1, 0))[0]!]!]!;
    for (let s = 20; s < 420; s += 35) {
      sim.insertVehicle(lanes[1]!, s, 12, east);
      sim.insertVehicle(lanes[2]!, s + 17, 12, east);
    }
    const car = sim.insertVehicle(lanes[0]!, 150, 12, dest);
    const id = st.store.id[car]!;
    const events: LaneChangeEvent[] = [];
    let turned = false;
    for (let k = 0; k < 1200; k++) {
      stepWithLaneChanges(sim, events);
      if (st.store.alive[car] === 1 && st.store.id[car] === id && st.store.edge[car] === rightTurn) turned = true;
    }
    const mine = events.filter((e) => e.slot === car);
    const s = sim.stats();
    console.log(`最左车道并到右转车道：本车变道 ${mine.length} 次，位置 ${mine.map((e) => e.fromS.toFixed(0)).join('、')} m（实线区起点 ${g.edgeSolidStart[lanes[0]!]!.toFixed(0)} m）；全部强制变道 ${s.mandatoryLaneChanges} 次`);
    expect(turned).toBe(true);
    expect(mine.length).toBe(2);
    for (const e of mine) expect(e.fromS).toBeLessThan(g.edgeSolidStart[e.from]!);
    expect(s.wrongLaneReroutes).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('目标车道被堵死：沿本车道直行通过路口，走错车道计数，再从新路段重新寻路', () => {
    const c = compileScenario('cross');
    const { g } = c;
    const keys = edgeIndexByKey(g);
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 4);
    const st = sim.engine;
    // 路段 3 的 forward 方向：车道 2 在左侧，只能直行和左转；右转进入路段 5 的车道 4，去节点 5
    const left = keys.get('s3:2')!;
    const right = keys.get('s3:1')!;
    expect(g.edgeRight[left]).toBe(right);
    const dest = g.edgeToNode[keys.get('s5:4')!]!;
    const straight = keys.get('j4:3:2>2:2')!;
    // 右侧车道停满了车：末端有障碍，车辆间距都是 s0；有掉头段时障碍在掉头段车道边的末端，车排到上游那一段
    const zone = zoneSuccessor(g, right);
    const front = zone === -1 ? right : zone;
    const len = g.edgeLength[front]!;
    sim.setObstacle(front, len - 0.5);
    let parked = 0;
    for (let s = len - 0.5 - 2; s >= 6; s -= 8, parked++) sim.insertVehicle(front, s, 0, dest);
    for (let s = g.edgeLength[right]! - 2; zone !== -1 && s >= 6; s -= 8, parked++) sim.insertVehicle(right, s, 0, dest);
    const v = sim.insertVehicle(left, 20, 8, dest);
    expect(v).toBeGreaterThanOrEqual(0);
    const id = st.store.id[v]!;
    const report = newReport();
    let passedStraight = false;
    const events: LaneChangeEvent[] = [];
    // 停着的车 30 s 后会因等待过久重新寻路，只看前 25 s
    for (let k = 0; k < 250; k++) {
      stepWithLaneChanges(sim, events);
      checkInvariants(sim, report);
      if (st.store.alive[v] === 1 && st.store.id[v] === id && st.store.edge[v] === straight) passedStraight = true;
    }
    const s = sim.stats();
    expect(parked).toBeGreaterThan(5);
    expect(passedStraight).toBe(true);
    // 路段 3 上没有变道（驶入新路段后靠右行驶换到右侧车道不算）
    expect(events.filter((ev) => ev.from === left || ev.from === right)).toEqual([]);
    expect(s.wrongLaneReroutes).toBe(1);
    // 驶入的路段通向断头，原终点不可达：改为这条断头路的出入口，到达
    expect(s.completedTrips).toBe(1);
    expect(s.unroutable).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(report.offRoute).toBe(0);
    expect(g.edgeKind[straight]).toBe(EDGE_CONNECTION);
  });

  it('目标车道畅通时同一辆车并线后右转，不走错车道', () => {
    const c = compileScenario('cross');
    const { g } = c;
    const keys = edgeIndexByKey(g);
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 4);
    const dest = g.edgeToNode[keys.get('s5:4')!]!;
    sim.insertVehicle(keys.get('s3:2')!, 20, 8, dest);
    for (let k = 0; k < 1500; k++) sim.step();
    const s = sim.stats();
    expect(s.mandatoryLaneChanges).toBe(1);
    expect(s.wrongLaneReroutes).toBe(0);
    expect(s.completedTrips).toBe(1);
  });

  it('在路口等待中（还没进实线区）变道：原车道上的停车点和路口登记清掉，按新车道重新判定', () => {
    const c = compileScenario('cross');
    const { g } = c;
    const keys = edgeIndexByKey(g);
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 4);
    const st = sim.engine;
    const left = keys.get('s3:2')!;
    const right = keys.get('s3:1')!;
    const dest = g.edgeToNode[keys.get('s5:4')!]!;
    const v = sim.insertVehicle(left, g.edgeSolidStart[left]! - 5, 0, dest);
    // 模拟上一步在路口判定里排队等待：停车点在原车道末端
    st.store.junctionEdge[v] = keys.get('j4:3:2>2:2')!;
    st.store.junctionState[v] = J_WAIT_QUEUE;
    st.store.stopEdge[v] = left;
    st.store.stopS[v] = g.edgeLength[left]! + 1.5;
    sim.step();
    expect(sim.stats().mandatoryLaneChanges).toBe(1);
    expect(st.store.edge[v]).toBe(right);
    expect(st.store.stopEdge[v]).not.toBe(left);
    // 静止的车离停止线 35 m，还没到登记距离；登记了的话也只能是新车道上的连接
    const j = st.store.junctionEdge[v]!;
    expect(j === -1 || g.edgeInLane[j] === right).toBe(true);
    expect(st.store.junctionState[v]).not.toBe(J_WAIT_QUEUE);
  });
});
