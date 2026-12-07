import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { ACCEPT } from '../../core/testing/tier';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork, compileScenario } from '../graph/testing';
import { DIR_FORWARD, EDGE_LANE } from '../graph/types';
import { windowEnd } from './navigator';
import { Simulation } from './Simulation';
import { nodeAt } from './testing';

// 所有路口前跨接缝提前换道（docs/modules/lane-change.md"路口前跨接缝前瞻"）：一条看起来连续的路被看不见的接缝切成几段时，强制变道按到真正路口的
// 总距离起算（navigator.ts 的 lookaheadJunction）。三块板主干路十字路口，东西向分两次画，接缝在西进口停止线前 d 米处。

/** 东西向 arterial-3board-6 在 x = −d 处有接缝（d = 0 时一次画完），南北向一次画完，交于原点。 */
function seamNet(d: number): RoadNetwork {
  const net = new RoadNetwork();
  if (d === 0) addRoad(net, v(-400, 0), v(400, 0), { cs: 'arterial-3board-6' });
  else {
    addRoad(net, v(-400, 0), v(-d, 0), { cs: 'arterial-3board-6', mergeSeams: false });
    addRoad(net, v(-d, 0), v(400, 0), { cs: 'arterial-3board-6', mergeSeams: false });
  }
  addRoad(net, v(0, -400), v(0, 400), { cs: 'arterial-3board-6' });
  return net;
}

/** 每分钟 60 次出行、无信号、跑 10 分钟的走错车道次数。 */
function wrongLanes(d: number, seed: number): number {
  const sim = new Simulation(compileNetwork(seamNet(d)).g, { demandPerMinute: 60, autoSignals: false, pedestrians: false, debugInvariants: true }, seed);
  for (let k = 0; k < 6000; k++) sim.step();
  const s = sim.stats();
  expect(s.antiOverlap).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, negativeSpeed: 0 });
  return s.wrongLaneReroutes;
}

describe('路口前跨接缝提前换道', () => {
  it('没有接缝的路网不启用，结果与改动前逐位相同的前提', () => {
    for (const name of ['cross', 'threeBoard', 'corridor', 'fiveWay'] as const) {
      const sim = new Simulation(compileScenario(name).g, { demandPerMinute: 0 }, 1);
      const g = sim.engine.g;
      for (let e = 0; e < g.laneEdgeCount; e++) expect(sim.engine.nav.hasJunctionAhead(e)).toBe(false);
    }
  });

  it('接缝上游的车按到路口变道窗口终点的总距离强制变道', () => {
    const net = seamNet(40);
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0, autoSignals: false, pedestrians: false }, 1);
    const st = sim.engine;
    // 西边一段（x 从 −400 到 −40）向东的最右车道，路线在原点左转向北
    const west = net.segmentIds().find((id) => net.getNode(net.getSegment(id)!.start)!.position.x === -400)!;
    let e = -1;
    for (let k = 0; k < g.laneEdgeCount; k++) {
      if (g.edgeSegment[k] === west && g.edgeDirection[k] === DIR_FORWARD && g.edgeRight[k] === -1) e = k;
    }
    expect(e).toBeGreaterThanOrEqual(0);
    expect(st.nav.hasJunctionAhead(e)).toBe(true);
    const s = 100;
    const slot = sim.insertVehicle(e, s, 10, nodeAt(net, v(0, 400)));
    expect(st.nav.lookaheadJunction(slot, e, s, st.store.cursor[slot]!)).toBe(true);
    // 接缝之后同一条车道（零长度直连）在路口前，要向左换到最左的车道
    const k0 = g.succStart[e]!;
    expect(g.succStart[e + 1]! - k0).toBe(1);
    const a = g.succ[k0]!;
    expect(g.edgeKind[a]).toBe(EDGE_LANE);
    const need = st.nav.aheadNeed;
    expect(need).toBeLessThan(0);
    let t = a;
    for (let i = 0; i < -need; i++) t = g.edgeLeft[t]!;
    const end = Math.min(windowEnd(g, a), (windowEnd(g, t) * g.edgeLength[a]!) / g.edgeLength[t]!);
    // 进口道实线跨过接缝伸到本路段时（M5-P3），期限取本路段上实线区的起点
    expect(st.nav.aheadDeadline).toBeCloseTo(Math.min(g.edgeLength[e]! - s + end, g.edgeSolidStart[e]! - s), 9);
    // 只看下一条有向路段时不用变道（接缝两侧车道一一对应）
    expect(st.nav.lanesToTarget(e, st.nav.routeDs(slot, st.store.cursor[slot]! + 1))).toBe(0);
  });

  // 改动前种子 1：接缝在 40 m 处 72 次，没有接缝 0 次
  it('接缝在路口前 40 m：走错车道与没有接缝时相当', () => {
    const none = wrongLanes(0, 1);
    const seam = wrongLanes(40, 1);
    console.log(`走错车道（种子 1）：没有接缝 ${none}，接缝在路口前 40 m ${seam}`);
    expect(seam).toBeLessThanOrEqual(none + 2);
  });

  // 改动前种子 1～3 合计：没有接缝 1，120 m 51，80 m 108，60 m 150，40 m 195
  it.runIf(ACCEPT)('验收档：接缝在路口前 40、60、80、120 m，种子 1～3', () => {
    const sum = (d: number) => [1, 2, 3].reduce((acc, seed) => acc + wrongLanes(d, seed), 0);
    const none = sum(0);
    for (const d of [40, 60, 80, 120]) {
      const seam = sum(d);
      console.log(`走错车道（种子 1～3）：没有接缝 ${none}，接缝在路口前 ${d} m ${seam}`);
      expect(seam).toBeLessThanOrEqual(none + 6);
    }
  }, 120_000);
});
