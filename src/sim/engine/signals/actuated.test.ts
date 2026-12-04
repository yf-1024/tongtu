import { describe, expect, it } from 'vitest';
import { signalTemplate } from '../../../core/geometry/junctionControl';
import type { SignalPlan } from '../../../core/network/types';
import { compileNetwork, compileScenario, junctionNode } from '../../graph/testing';
import { ROAD_CLASS_RANK, TURN_STRAIGHT } from '../../graph/types';
import { SnapshotView } from '../../snapshot';
import { Simulation } from '../Simulation';
import { gridWithGateways, nodeAt } from '../testing';
import { LIGHT_GREEN, STAGE_GREEN } from './controller';
import { withControl } from './testing';

// 感应控制（docs/modules/junction-signals.md"感应控制"）：支路没有车时主干路一直绿灯，来车后切换；低流量时延误低于同样绿灯的定时控制；
// 快照照常给出相位、阶段和绿灯以来的秒数；换图时按节点 id 继承状态。

function actuatedOf(plan: SignalPlan, minGreen = 5): SignalPlan {
  return { ...plan, actuated: true, phases: plan.phases.map((p) => ({ ...p, minGreen: Math.min(minGreen, p.green) })) };
}

/** mixedClass（主干路东西向 × 支路南北向）用四相位模板、感应控制。 */
function mixedActuated() {
  const c = compileScenario('mixedClass');
  const node = junctionNode(c);
  const plan = signalTemplate('fourPhase', c.cache.getJunction(node)!)!;
  const g = withControl(c, node, { kind: 'signal', plan: actuatedOf(plan) });
  return { c, g, node };
}

describe('感应控制', () => {
  it('支路没有车：主干路两个方向的直行一直绿灯；支路来车后切换，车通过', () => {
    const { c, g } = mixedActuated();
    // 关掉行人：支路横道上等的人也会呼叫支路相位（pedestrians.test.ts）
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true, pedestrians: false }, 1);
    const west = nodeAt(c.net, { x: -150, y: 0 });
    const east = nodeAt(c.net, { x: 150, y: 0 });
    const south = nodeAt(c.net, { x: 0, y: -120 });
    const north = nodeAt(c.net, { x: 0, y: 120 });
    const mainStraight: number[] = [];
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeTurn[e] === TURN_STRAIGHT && g.edgeClassRank[e] === ROAD_CLASS_RANK.arterial) mainStraight.push(e);
    }
    expect(mainStraight.length).toBeGreaterThan(0);
    for (let k = 0; k < 3000; k++) {
      if (k % 40 === 0) sim.addTrip(west, east);
      if (k % 40 === 20) sim.addTrip(east, west);
      sim.step();
      for (const e of mainStraight) expect(sim.engine.signals.edgeLight(e)).toBe(LIGHT_GREEN);
    }
    const passed = sim.stats().junctionPasses[ROAD_CLASS_RANK.arterial]!;
    expect(passed).toBeGreaterThan(100);
    // 支路来一辆车：之后主干路断开时切到支路的相位，车在一个最长绿灯周期内通过
    sim.addTrip(south, north);
    const before = sim.stats().junctionPasses[ROAD_CLASS_RANK.local]!;
    let sideGreen = false;
    for (let k = 0; k < 1200; k++) {
      if (k % 40 === 0) sim.addTrip(west, east);
      sim.step();
      for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
        if (g.edgeClassRank[e] === ROAD_CLASS_RANK.local && g.edgeTurn[e] === TURN_STRAIGHT && sim.engine.signals.edgeLight(e) === LIGHT_GREEN) sideGreen = true;
      }
    }
    const s = sim.stats();
    console.log(`感应控制、支路没有车：主干路通过 ${passed}；支路来车后支路亮过绿灯 ${sideGreen}，支路通过 ${s.junctionPasses[ROAD_CLASS_RANK.local]! - before}`);
    expect(sideGreen).toBe(true);
    expect(s.junctionPasses[ROAD_CLASS_RANK.local]! - before).toBe(1);
    expect(s.redLightEntries).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0 });
  });

  it('低流量（cross 每分钟 20 次出行 10 分钟）：平均延误低于同样绿灯时长的定时控制；快照的相位、阶段与控制器一致', () => {
    const delay = (actuated: boolean) => {
      const c = compileScenario('cross');
      const node = junctionNode(c);
      const plan = signalTemplate('fourPhase', c.cache.getJunction(node)!)!;
      const g = withControl(c, node, { kind: 'signal', plan: actuated ? actuatedOf(plan) : plan });
      const sim = new Simulation(g, { demandPerMinute: 20, debugInvariants: true }, 7);
      const seen = new Set<string>();
      for (let k = 0; k < 6000; k++) {
        sim.step();
        if (k % 50 === 0) {
          const buf = new ArrayBuffer(sim.snapshotBytes());
          sim.writeSnapshot(buf);
          const view = new SnapshotView(buf);
          const sig = sim.engine.signals;
          expect(view.signalPhase(0)).toBe(sig.phase[0]);
          expect(view.signalStage(0)).toBe(sig.stageName(0));
          expect(view.signalElapsed(0)).toBeCloseTo(sig.elapsed[0]!, 9);
          expect(sig.elapsed[0]).toBeGreaterThanOrEqual(0);
          seen.add(`${sig.phase[0]}/${sig.stage[0]}`);
        }
      }
      const s = sim.stats();
      expect(s.redLightEntries).toBe(0);
      expect(s.antiOverlap).toBe(0);
      expect(s.deadlockBreaks).toBe(0);
      expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0 });
      return { d: s.junctionDelay[ROAD_CLASS_RANK.collector]!, n: s.junctionPasses[ROAD_CLASS_RANK.collector]!, seen: seen.size };
    };
    const fixed = delay(false);
    const act = delay(true);
    console.log(`cross 四相位每分钟 20 次：定时 ${fixed.d.toFixed(1)} s / 通过 ${fixed.n}；感应 ${act.d.toFixed(1)} s / 通过 ${act.n}`);
    expect(act.d).toBeLessThan(fixed.d);
    expect(act.seen).toBeGreaterThan(3);
  });

  it('换图时按节点 id 继承相位、阶段和绿灯开始时刻', () => {
    const { c, g, node } = mixedActuated();
    const sim = new Simulation(g, { demandPerMinute: 60 }, 2);
    let changed = false;
    for (let k = 0; k < 3000 && !changed; k++) {
      sim.step();
      const sig = sim.engine.signals;
      if (sig.phase[0] !== 0 && sig.stage[0] === STAGE_GREEN && sig.elapsed[0]! > 1) {
        const before = { phase: sig.phase[0], stage: sig.stage[0], elapsed: sig.elapsed[0] };
        sim.setGraph(compileNetwork(c.net).g);
        const after = sim.engine.signals;
        expect(after.node[0]).toBe(node);
        expect({ phase: after.phase[0], stage: after.stage[0], elapsed: after.elapsed[0] }).toEqual(before);
        changed = true;
      }
    }
    expect(changed).toBe(true);
    // 继承之后照常推进
    sim.advance(60, 600);
    expect(sim.stats().redLightEntries).toBe(0);
  });
});

describe('感应控制的横道检查', () => {
  it('每步只查本路口的横道：检查的横道数不随 路口数 × 横道数 增长', () => {
    // #211：曾经对每个感应控制路口扫一遍全图横道，40 × 40 网格每步约 1020 万次。
    // 上限按"全图横道数"给：每条横道只属于一个路口，每步合计最多检查一遍；改回每个路口扫全图就会超。
    const { g } = gridWithGateways(6, 100, 100);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const signals = sim.engine.signals;
    expect(signals.count).toBeGreaterThan(1);
    expect(g.crosswalkCount).toBeGreaterThan(0);
    const steps = 20;
    const before = signals.crosswalkChecks;
    for (let k = 0; k < steps; k++) sim.step();
    const checks = signals.crosswalkChecks - before;
    // 场景要真的在查，不是没跑到这段
    expect(checks).toBeGreaterThan(0);
    expect(checks).toBeLessThanOrEqual(steps * g.crosswalkCount);
  });
});

describe('感应控制的行人专用相位', () => {
  it('没有流向的相位一直有请求：主干路一直来车、支路没有车时也每个周期放行，绿灯持续到最短绿灯', () => {
    const c = compileScenario('mixedClass');
    const node = junctionNode(c);
    const four = actuatedOf(signalTemplate('fourPhase', c.cache.getJunction(node)!)!);
    const plan: SignalPlan = { ...four, phases: [...four.phases, { movements: [], green: 30, minGreen: 30 }] };
    const walk = plan.phases.length - 1;
    const g = withControl(c, node, { kind: 'signal', plan });
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 1);
    const west = nodeAt(c.net, { x: -150, y: 0 });
    const east = nodeAt(c.net, { x: 150, y: 0 });
    const signals = sim.engine.signals;
    let walkSteps = 0;
    let walkStarts = 0;
    let prev = -1;
    for (let k = 0; k < 3000; k++) {
      if (k % 40 === 0) sim.addTrip(west, east);
      sim.step();
      const p = signals.phase[0]!;
      if (p === walk && signals.stageName(0) === 'green') walkSteps++;
      if (p === walk && prev !== walk) walkStarts++;
      prev = p;
    }
    // 300 s 里至少放行两次，除最后一次可能没跑完，每次绿灯 30 s（0.1 s 一步）
    expect(walkStarts).toBeGreaterThanOrEqual(2);
    expect(walkSteps).toBeGreaterThanOrEqual((walkStarts - 1) * 299);
  });
});
