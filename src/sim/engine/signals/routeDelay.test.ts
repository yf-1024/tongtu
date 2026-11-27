import { describe, expect, it } from 'vitest';
import { v } from '../../../core/testing/scenarios';
import { cycleLength } from '../../../core/network/signals';
import { armSegment, compileScenario, compileShortArmCross, junctionNode } from '../../graph/testing';
import { SIGN_STOP, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from '../../graph/types';
import { Simulation } from '../Simulation';
import { nodeAt, sideRoutes } from '../testing';
import { SignalController } from './controller';
import { withControl, withSign } from './testing';
import { isBikeRide } from '../../graph/bikeRide';

// 寻路里的路口等待（docs/modules/junction-signals.md"寻路里的路口等待"）：信号路口加平均红灯等待 (C − g)² / (2C)，不受灯控的右转为 0；停车让行加 3 s。

describe('路口等待', () => {
  it('次干路十字路口自动配时：直行、左转、掉头按各自的绿灯算，右转不受灯控为 0', () => {
    // 短臂十字路口：掉头在路口里，跟随左转的灯
    const c = compileShortArmCross();
    const j = c.cache.getJunction(junctionNode(c))!;
    if (j.control?.kind !== 'signal') throw new Error('应当是信号路口');
    const plan = j.control.plan;
    const C = cycleLength(plan);
    const g = c.g;
    const delay = new SignalController(g, true).routeDelays(3);
    const seen = new Set<number>();
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      const turn = g.edgeTurn[e]!;
      seen.add(turn);
      if (turn === TURN_RIGHT) {
        expect(delay[e]).toBe(0);
        continue;
      }
      // 两相位：直行、左转都只在自己那对臂的相位亮绿灯；掉头跟随左转
      const from = g.edgeSegment[e]!;
      const lead = turn === TURN_UTURN ? j.movements.find((m) => m.from === from && m.turn === 'left')! : null;
      const to = lead ? lead.to : g.edgeSegment[g.edgeOutLane[e]!]!;
      const green = plan.phases.filter((p) => p.movements.some((m) => m.from === from && m.to === to)).reduce((a, p) => a + p.green, 0);
      expect(green).toBeGreaterThan(0);
      expect(delay[e]).toBeCloseTo(((C - green) * (C - green)) / (2 * C), 10);
    }
    for (const t of [TURN_LEFT, TURN_STRAIGHT, TURN_RIGHT, TURN_UTURN]) expect(seen.has(t)).toBe(true);
    // autoSignals 为 false：全是 0
    expect(new SignalController(g, false).routeDelays(3).every((x) => x === 0)).toBe(true);
    // 掉头段里的掉头不受灯控：为 0
    const cross = compileScenario('cross').g;
    const crossDelay = new SignalController(cross, true).routeDelays(3);
    const zone = [...Array(cross.edgeCount).keys()].filter((e) => cross.edgeTurn[e] === TURN_UTURN && !isBikeRide(cross, e));
    expect(zone).toHaveLength(4);
    for (const e of zone) expect(crossDelay[e]).toBe(0);
  });

  it('停车让行的进口加 3 s，其余为 0', () => {
    const c = compileScenario('mixedClass');
    const node = junctionNode(c);
    const g = withSign(c, node, armSegment(c.net, node, 0, -1), 'stop');
    const delay = new SignalController(g, true).routeDelays(3);
    let stops = 0;
    for (let e = 0; e < g.edgeCount; e++) {
      expect(delay[e]).toBe(g.edgeSign[e] === SIGN_STOP ? 3 : 0);
      if (g.edgeSign[e] === SIGN_STOP) stops++;
    }
    expect(stops).toBeGreaterThan(0);
  });

  it('两条对称路线（北侧在两端路口左转、折角右转，南侧相反）：南侧两个折角改成无信号后，寻路时大多数车选南侧', () => {
    const share = (southFree: boolean) => {
      const r = sideRoutes(200, 200);
      let g = r.g;
      if (southFree) {
        withControl(r, nodeAt(r.net, v(0, -200)), { kind: 'unsignalized', signs: [] });
        g = withControl(r, nodeAt(r.net, v(600, -200)), { kind: 'unsignalized', signs: [] });
      }
      const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
      const st = sim.engine;
      const lane = [...Array(g.laneEdgeCount).keys()].find((e) => g.edgeFromNode[e] === r.west)!;
      const src = st.rg.edgeDs[lane]!;
      const goal = st.gateways.inDs[st.gateways.byNode.get(r.east)!]!;
      let south = 0;
      for (let seed = 1; seed <= 200; seed++) {
        expect(st.search.search(src, goal, st.edgeStats.dsTime, seed, -1)).toBe(true);
        const path = Array.from(st.search.path.subarray(0, st.search.pathLength));
        if (path.some((d) => st.rg.dsSegment[d] === r.south)) south++;
      }
      return south / 200;
    };
    const both = share(false);
    const free = share(true);
    console.log(`南侧路线占比：折角都有信号灯 ${(both * 100).toFixed(0)}%，南侧折角无信号 ${(free * 100).toFixed(0)}%`);
    expect(both).toBeGreaterThan(0.2);
    expect(both).toBeLessThan(0.8);
    expect(free).toBeGreaterThan(0.95);
  });
});
