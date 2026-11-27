import { describe, expect, it } from 'vitest';
import { UndoStack } from '../../../core/commands/UndoStack';
import { fixedTimeState, movementLight } from '../../../core/geometry/signalState';
import { planSetJunctionControl } from '../../../core/network/controlOperations';
import { SIGNAL_YELLOW, cycleLength } from '../../../core/network/signals';
import { compileLaneGraph } from '../../graph/compile';
import { compileScenario, compileShortArmCross, junctionNode } from '../../graph/testing';
import { TURN_LEFT, TURN_RIGHT, TURN_UTURN } from '../../graph/types';
import { LIGHT_GREEN, LIGHT_NONE, LIGHT_RED, LIGHT_YELLOW, STAGE_ALL_RED, STAGE_GREEN, SignalController, signalPlanOf } from './controller';
import { pinFixedTime } from './testing';
import { isBikeRide } from '../../graph/bikeRide';

// 信号控制器（docs/modules/junction-signals.md"控制器与灯色"）：定时控制的相位、阶段与 fixedTimeState 一致，每条连接边的灯色与 movementLight 一致。

const CODE = { none: LIGHT_NONE, green: LIGHT_GREEN, yellow: LIGHT_YELLOW, red: LIGHT_RED } as const;

describe('信号控制器', () => {
  it('一个周期内每 0.1 s：相位、阶段、绿灯以来的秒数与 fixedTimeState 相同，每条连接边的灯色与 movementLight 相同', () => {
    // 短臂十字路口：掉头在路口里，跟随左转的灯
    const c = pinFixedTime(compileShortArmCross());
    const { g } = c;
    const j = c.cache.getJunction(junctionNode(c))!;
    if (j.control?.kind !== 'signal') throw new Error('应当是信号路口');
    const plan = j.control.plan;
    const ctl = new SignalController(g, true);
    expect(ctl.count).toBe(1);
    expect(ctl.node[0]).toBe(j.nodeId);
    const cycle = cycleLength(plan);
    const seen = new Set<number>();
    for (let k = 0; k <= cycle * 10 + 5; k++) {
      const t = k * 0.1;
      ctl.update(t);
      const s = fixedTimeState(plan, t);
      expect(ctl.phase[0]).toBe(s.phase);
      expect(ctl.stageName(0)).toBe(s.stage);
      expect(ctl.elapsed[0]).toBe(s.elapsed);
      const sinceStage = t - ctl.stageStart[0]!;
      const green = plan.phases[s.phase]!.green;
      const stageLen = s.stage === 'green' ? green : s.stage === 'yellow' ? SIGNAL_YELLOW : 2;
      expect(sinceStage).toBeGreaterThanOrEqual(-1e-9);
      expect(sinceStage).toBeLessThan(stageLen + 1e-9);
      for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
        const m = j.movements.find((x) => x.from === g.edgeSegment[e] && x.to === g.edgeSegment[g.edgeOutLane[e]!])!;
        const light = ctl.edgeLight(e);
        expect(light).toBe(CODE[movementLight(j.movements, plan, s, m)]);
        expect(ctl.held(e)).toBe(light === LIGHT_RED || light === LIGHT_YELLOW);
        seen.add(light * 10 + g.edgeTurn[e]!);
      }
    }
    // 自动配时：右转不受灯控；掉头跟随左转，有绿有红
    expect(seen.has(LIGHT_NONE * 10 + TURN_RIGHT)).toBe(true);
    expect(seen.has(LIGHT_GREEN * 10 + TURN_RIGHT)).toBe(false);
    for (const turn of [TURN_LEFT, TURN_UTURN]) for (const l of [LIGHT_GREEN, LIGHT_YELLOW, LIGHT_RED]) expect(seen.has(l * 10 + turn)).toBe(true);
  });

  it('掉头段里的掉头没有灯色，任何时候都不被灯挡住', () => {
    const c = pinFixedTime(compileScenario('cross'));
    const { g } = c;
    const ctl = new SignalController(g, true);
    const uturns = [...Array(g.edgeCount).keys()].filter((e) => g.edgeTurn[e] === TURN_UTURN && !isBikeRide(g, e));
    expect(uturns).toHaveLength(4);
    for (let k = 0; k < 1200; k++) {
      ctl.update(k * 0.1);
      for (const e of uturns) {
        expect(ctl.edgeLight(e)).toBe(LIGHT_NONE);
        expect(ctl.held(e)).toBe(false);
      }
    }
  });

  it('相位差：t = offset 时第一个相位的绿灯开始', () => {
    const c = pinFixedTime(compileScenario('cross'));
    const node = junctionNode(c);
    const j = c.cache.getJunction(node)!;
    if (j.control?.kind !== 'signal') throw new Error('应当是信号路口');
    const plan = { ...j.control.plan, offset: 17 };
    const r = planSetJunctionControl(c.net, node, { kind: 'signal', plan });
    if (!r.ok) throw new Error(r.errors.join());
    new UndoStack(c.net).execute('相位差', r.changeset);
    const ctl = new SignalController(compileLaneGraph(c.net, c.cache), true);
    ctl.update(16.9);
    expect(ctl.phase[0]).toBe(plan.phases.length - 1);
    expect(ctl.stage[0]).toBe(STAGE_ALL_RED);
    ctl.update(17);
    expect(ctl.phase[0]).toBe(0);
    expect(ctl.stage[0]).toBe(STAGE_GREEN);
    expect(ctl.elapsed[0]).toBe(0);
  });

  it('autoSignals 为 false：自动装的灯不启用，所有连接边不受灯控；玩家设的信号灯照常启用', () => {
    const c = compileScenario('cross');
    const off = new SignalController(c.g, false);
    expect(off.count).toBe(0);
    off.update(5);
    for (let e = 0; e < c.g.edgeCount; e++) {
      expect(off.edgeLight(e)).toBe(LIGHT_NONE);
      expect(off.held(e)).toBe(false);
    }
    const node = junctionNode(c);
    const r = planSetJunctionControl(c.net, node, { kind: 'signal' });
    if (!r.ok) throw new Error(r.errors.join());
    new UndoStack(c.net).execute('信号灯', r.changeset);
    const g = compileLaneGraph(c.net, c.cache);
    expect(g.signalAuto[0]).toBe(0);
    expect(new SignalController(g, false).count).toBe(1);
  });

  it('从车道图还原的方案带着最短绿灯（感应控制按它，不退回默认的 5 s）', () => {
    const c = compileScenario('cross');
    const j = c.cache.getJunction(junctionNode(c))!;
    if (j.control?.kind !== 'signal') throw new Error('应当是信号路口');
    expect(j.control.plan.actuated).toBe(true);
    const { plan } = signalPlanOf(c.g, 0);
    expect(plan.phases.map((p) => p.minGreen)).toEqual(j.control.plan.phases.map((p) => p.minGreen));
  });
});
