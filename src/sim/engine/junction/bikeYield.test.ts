import { describe, expect, it } from 'vitest';
import { type Compiled, armSegment, compileScenario, junctionNode } from '../../graph/testing';
import { EDGE_LANE } from '../../graph/types';
import { Simulation } from '../Simulation';

// 无信号路口里机动车为冲突等满 junctionBikeWait 后，自行车让它先走（docs/modules/junction-yield.md"机动车等自行车"）：
// T 形路口（支路默认停车让行）：支路上一辆车左转驶向东，东向西的自行车沿主干路连续不断通过。

/** 进入路口的非机动车道第 0 列：从 from 方向的臂来。 */
function bikeLaneIn(c: Compiled, dx: number, dy: number): number {
  const { g } = c;
  const seg = armSegment(c.net, junctionNode(c), dx, dy);
  const far = c.net.getSegment(seg)!;
  const farNode = far.start === junctionNode(c) ? far.end : far.start;
  for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) {
    if (g.edgeKind[e] === EDGE_LANE && g.edgeFirstColumn[e] === e && g.edgeFromNode[e] === farNode && g.edgeToNode[e] === junctionNode(c)) return e;
  }
  throw new Error('没有非机动车道');
}

function bikeLaneOut(c: Compiled, dx: number, dy: number): number {
  const { g } = c;
  const seg = armSegment(c.net, junctionNode(c), dx, dy);
  const far = c.net.getSegment(seg)!;
  const farNode = far.start === junctionNode(c) ? far.end : far.start;
  for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) {
    if (g.edgeKind[e] === EDGE_LANE && g.edgeFirstColumn[e] === e && g.edgeFromNode[e] === junctionNode(c) && g.edgeToNode[e] === farNode) return e;
  }
  throw new Error('没有非机动车道');
}

/** 车从北臂驶入时在停止线前等了多久（秒）；没通过返回 Infinity。 */
function carWait(bikeWait: number): number {
  const c = compileScenario('tee');
  const { g } = c;
  const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, junctionBikeWait: bikeWait, junctionSignShrinkStart: 1e9, junctionSignShrinkEnd: 2e9, junctionSignTurnWait: 1e9, junctionSignMaxWait: 1e9 }, 1);
  const bikeIn = bikeLaneIn(c, 1, 0);
  const bikeOut = bikeLaneOut(c, -1, 0);
  const north = armSegment(c.net, junctionNode(c), 0, 1);
  const south = armSegment(c.net, junctionNode(c), 1, 0);
  const southEnd = c.net.getSegment(south)!;
  const dest = southEnd.start === junctionNode(c) ? southEnd.end : southEnd.start;
  const northEnd = c.net.getSegment(north)!;
  const northNode = northEnd.start === junctionNode(c) ? northEnd.end : northEnd.start;
  let lane = -1;
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeKind[e] === EDGE_LANE && g.edgeFromNode[e] === northNode && g.edgeToNode[e] === junctionNode(c)) lane = e;
  let slot = -1;
  let id = -1;
  let t0 = 0;
  const len = g.edgeLength[bikeIn]!;
  let entered = -1;
  for (let k = 0; k < 3000; k++) {
    if (k % 5 === 0) sim.engine.biking.addTrip(bikeIn, len - 30, bikeOut, 40, 4.5, 1);
    if (k === 300) {
      slot = sim.insertVehicle(lane, g.edgeLength[lane]! - 3, 0, dest);
      expect(slot).toBeGreaterThanOrEqual(0);
      id = sim.engine.store.id[slot]!;
      t0 = sim.time;
    }
    sim.step();
    const st = sim.engine.store;
    if (slot >= 0 && entered < 0 && (st.alive[slot] !== 1 || st.id[slot] !== id || g.edgeKind[st.edge[slot]!] !== EDGE_LANE)) entered = sim.time;
  }
  return entered < 0 ? Infinity : entered - t0;
}

describe('机动车等自行车', () => {
  it('连续的自行车流里机动车等满 junctionBikeWait 后通过，关掉这条规则时 50 s 都过不去', () => {
    // 关掉让行余量随等待减小和主路慢行时的交替，只留本规则，才看得出自行车流连续时机动车没有别的办法过去
    expect(carWait(1e9)).toBe(Infinity);
    const wait = carWait(30);
    expect(wait).toBeGreaterThanOrEqual(30);
    expect(wait).toBeLessThan(50);
  });
});
