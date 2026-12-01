import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork } from '../../graph/testing';
import { EDGE_CONNECTION, EDGE_LANE } from '../../graph/types';
import { Simulation } from '../Simulation';

// 等出口太久的车离开（gridlock.ts）：四条边的方环，每个角上有一条通向出入口的支路，
// 每条边顺时针方向的车道排满要继续沿环走的车，队首互相等出口，没有一辆能动。

function ring() {
  const net = new RoadNetwork();
  const corners = [v(-150, -150), v(150, -150), v(150, 150), v(-150, 150)];
  const out = [v(-1, -1), v(1, -1), v(1, 1), v(-1, 1)];
  for (let i = 0; i < 4; i++) addRoad(net, corners[i]!, corners[(i + 1) % 4]!);
  for (let i = 0; i < 4; i++) addRoad(net, corners[i]!, v(corners[i]!.x + out[i]!.x * 80, corners[i]!.y + out[i]!.y * 80));
  const c = compileNetwork(net);
  const at = (p: { x: number; y: number }) => net.nodeIds().find((id) => Math.hypot(net.getNode(id)!.position.x - p.x, net.getNode(id)!.position.y - p.y) < 1)!;
  const cornerNode = corners.map(at);
  const stubNode = corners.map((p, i) => at(v(p.x + out[i]!.x * 80, p.y + out[i]!.y * 80)));
  return { c, cornerNode, stubNode };
}

/** 顺时针方向（corner i → corner i+1）的车道边。 */
function sideLanes(g: ReturnType<typeof ring>['c']['g'], from: number, to: number): number[] {
  const r: number[] = [];
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeKind[e] !== EDGE_CONNECTION && g.edgeFromNode[e] === from && g.edgeToNode[e] === to) r.push(e);
  return r;
}

function fill(sim: Simulation, lanes: number[], dest: number, length: number): number {
  let n = 0;
  for (const e of lanes) {
    const len = sim.engine.g.edgeLength[e]!;
    for (let s = len - 0.5; s > 4.6; s -= length + 1.6) if (sim.insertVehicle(e, s, 0, dest) >= 0) n++;
  }
  return n;
}

function run(gridlockWait: number) {
  const { c, cornerNode, stubNode } = ring();
  const sim = new Simulation(c.g, { autoSignals: false, demandPerMinute: 0, gridlockWait }, 1);
  let total = 0;
  for (let i = 0; i < 4; i++) {
    const lanes = sideLanes(c.g, cornerNode[i]!, cornerNode[(i + 1) % 4]!);
    // 去往下一个角后面那个角上的出入口：必须再沿环走一条边
    total += fill(sim, lanes, stubNode[(i + 2) % 4]!, 4.5);
  }
  return { sim, total };
}

/** 顺时针方向（corner i → corner i+1）的非机动车道第 0 列。 */
function bikeSide(sim: Simulation, from: number, to: number): number {
  const { g, biking } = sim.engine;
  for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) {
    if (g.edgeKind[e] === EDGE_LANE && biking.routes.lane[e] === 1 && g.edgeFirstColumn[e] === e && g.edgeFromNode[e] === from && g.edgeToNode[e] === to) return e;
  }
  throw new Error(`${from} → ${to} 没有非机动车道`);
}

/** 自行车版的方环：四条边顺时针的非机动车道排满要再沿环骑一条边的自行车。返回排进出发队列的辆数。 */
function bikeRun(gridlockWait: number) {
  const { c, cornerNode } = ring();
  const sim = new Simulation(c.g, { autoSignals: false, demandPerMinute: 0, gridlockWait, bikeSpacing: 0.1 }, 1);
  const sides = [0, 1, 2, 3].map((i) => bikeSide(sim, cornerNode[i]!, cornerNode[(i + 1) % 4]!));
  let total = 0;
  for (let i = 0; i < 4; i++) {
    const e = sides[i]!;
    const len = sim.engine.g.edgeLength[e]!;
    // 每处排两辆，出发时各找一列有空位的；排不下的在出发点等，跟着队尾补进去
    for (let s = len - 0.5; s > 2; s -= 2.4) for (let k = 0; k < 2; k++) if (sim.engine.biking.addTrip(e, s, sides[(i + 3) % 4]!, 250, 4.5, 1)) total++;
  }
  return { sim, total };
}

function movingCount(sim: Simulation): number {
  const { store } = sim.engine;
  let n = 0;
  for (let q = 0; q < store.highWater; q++) if (store.alive[q] === 1 && store.v[q]! >= 0.5) n++;
  return n;
}

describe('等出口太久的车离开', () => {
  it('不兜底时 600 s 后全部静止，永远走不完', () => {
    const { sim, total } = run(1e9);
    expect(total).toBeGreaterThan(100);
    for (let k = 0; k < 6000; k++) sim.step();
    expect(movingCount(sim)).toBe(0);
    expect(sim.stats().vehicles).toBeGreaterThan(0);
    expect(sim.engine.junctions.gridlockRemovals).toBe(0);
  });

  it('兜底：环上等出口太久的队首离开，环重新转动，其余车辆都走完', () => {
    const { sim, total } = run(120);
    for (let k = 0; k < 24000; k++) sim.step();
    const removals = sim.engine.junctions.gridlockRemovals;
    expect(removals).toBeGreaterThan(0);
    expect(sim.stats().vehicles).toBe(0);
    expect(sim.stats().completedTrips + removals).toBe(total);
  });

  it('出口车道被障碍堵住：等出口不到 gridlockWait 不移除，超过后队首离开', () => {
    const { c, cornerNode, stubNode } = ring();
    const sim = new Simulation(c.g, { autoSignals: false, demandPerMinute: 0, gridlockWait: 120 }, 1);
    fill(sim, sideLanes(c.g, cornerNode[0]!, cornerNode[1]!), stubNode[2]!, 4.5);
    for (const e of sideLanes(c.g, cornerNode[1]!, cornerNode[2]!)) sim.setObstacle(e, 2);
    for (let k = 0; k < 1100; k++) sim.step();
    expect(sim.engine.junctions.gridlockRemovals).toBe(0);
    for (let k = 0; k < 1000; k++) sim.step();
    expect(sim.engine.junctions.gridlockRemovals).toBeGreaterThan(0);
  });

  it('全是自行车的环（沿横道掉头连起两个方向）：不兜底时全部静止；兜底时等出口太久的自行车离开，环重新转动', () => {
    const stuck = bikeRun(1e9);
    for (let k = 0; k < 6000; k++) stuck.sim.step();
    expect(stuck.sim.bikeStats().riders).toBeGreaterThan(500);
    expect(movingCount(stuck.sim)).toBe(0);
    expect(stuck.sim.bikeStats().completed).toBe(0);

    const { sim, total } = bikeRun(120);
    for (let k = 0; k < 28000; k++) sim.step();
    const removals = sim.engine.junctions.gridlockRemovals;
    const bs = sim.bikeStats();
    expect([bs.riders, bs.waiting, bs.completed, bs.gridlockRemoved]).toEqual([0, 0, total - removals, removals]);
    // 故意排得比环能容纳的多很多，要移除四成上下才转得动
    expect(removals).toBeLessThan(total / 2);
  });
});
