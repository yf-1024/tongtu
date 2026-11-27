import { describe, expect, it } from 'vitest';
import { UndoStack } from '../../core/commands/UndoStack';
import type { ControlEditResult } from '../../core/network/controlOperations';
import { planSetApproachSign, planSetJunctionControl } from '../../core/network/controlOperations';
import type { SignalPlan } from '../../core/network/types';
import type { LaneGraph } from './types';
import { LaneGraphCompiler, compileLaneGraph } from './compile';
import { armSegment, compileScenario, compileScenarioWithoutSigns, compileShortArmMixed, conflictBetween, conflictWinnerEdge, connectionsBetween, junctionNode, laneGraphDiff, zoneSuccessor } from './testing';
import { RULE_SIGN, SIGN_NONE, SIGN_STOP, SIGN_YIELD, TURN_UTURN } from './types';

// 路口控制进车道图（docs/modules/sim-graph.md"语义"的"路口控制"）：受控的连接边、不受灯控的右转、掉头跟随、让行标志、增量编译。

function ok(r: ControlEditResult) {
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r.changeset;
}

describe('信号路口', () => {
  it('次干路十字路口自动装灯：方案、流向与几何一致，每条连接边属于自己进出路段的流向', () => {
    const c = compileScenario('cross');
    const { g } = c;
    const node = junctionNode(c);
    const j = c.cache.getJunction(node)!;
    expect(j.control?.kind).toBe('signal');
    if (j.control?.kind !== 'signal') return;
    expect(g.signalCount).toBe(1);
    expect(g.signalNode[0]).toBe(node);
    expect(g.signalAuto[0]).toBe(1);
    // 自动配时是感应控制
    expect(g.signalActuated[0]).toBe(1);
    expect(g.signalOffset[0]).toBe(j.control.plan.offset);
    const phases = j.control.plan.phases;
    expect(g.signalPhaseStart[1]! - g.signalPhaseStart[0]!).toBe(phases.length);
    phases.forEach((p, i) => {
      expect(g.phaseGreen[i]).toBe(p.green);
      const list = Array.from(g.phaseMovements.subarray(g.phaseMovementStart[i]!, g.phaseMovementStart[i + 1]!));
      expect(list.map((m) => `${g.movementFrom[m]}>${g.movementTo[m]}`)).toEqual(p.movements.map((m) => `${m.from}>${m.to}`));
    });
    expect(g.signalMovementStart[1]).toBe(j.movements.length);
    // 掉头段里的掉头（从进口车道接掉头段车道边的前一段出发）不属于任何流向、不受灯控
    const zoneUturns = [...Array(g.edgeCount).keys()].filter((e) => e >= g.laneEdgeCount && g.edgeTurn[e] === TURN_UTURN && zoneSuccessor(g, g.edgeInLane[e]!) >= 0);
    expect(zoneUturns).toHaveLength(4);
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      expect(g.edgeSignal[e]).toBe(0);
      const m = g.edgeMovement[e]!;
      if (zoneUturns.includes(e)) {
        expect(m).toBe(-1);
        continue;
      }
      expect(m).toBeGreaterThanOrEqual(0);
      expect(g.movementFrom[m]).toBe(g.edgeSegment[e]);
      expect(g.movementTo[m]).toBe(g.edgeSegment[g.edgeOutLane[e]!]);
      expect(g.movementTurn[m]).toBe(g.edgeTurn[e]);
      expect(g.edgeSign[e]).toBe(SIGN_NONE);
    }
    for (let e = 0; e < g.laneEdgeCount; e++) expect(g.edgeSignal[e]).toBe(-1);
  });

  it('同时放行的冲突按转向让行，不看道路等级；掉头让所有方向；右转改为受灯控后仍按转向', () => {
    // 主干路 × 支路默认无信号，设成信号灯（自动配时）后比较两套优先方
    // 掉头在路口里的主干路 × 支路（臂长放得下掉头段时掉头在掉头段里，不进信号灯和路口冲突）
    const c = compileShortArmMixed();
    const node = junctionNode(c);
    const [w, e, s, n] = [armSegment(c.net, node, -1, 0), armSegment(c.net, node, 1, 0), armSegment(c.net, node, 0, -1), armSegment(c.net, node, 0, 1)];
    const stack = new UndoStack(c.net);
    stack.execute('信号灯', ok(planSetJunctionControl(c.net, node, { kind: 'signal' })));
    const winnerOf = (g: LaneGraph, a: number, b: number, signal: boolean) => {
      const k = conflictBetween(g, a, b);
      expect(k).toBeGreaterThanOrEqual(0);
      return (signal ? g.conflictSignalWinner[k] : g.conflictWinner[k]) === 0 ? g.conflictA[k] : g.conflictB[k];
    };
    const check = (g: LaneGraph) => {
      expect(g.signalCount).toBe(1);
      const right = connectionsBetween(g, e, n)[0]!; // 主干路东进口右转
      const minorStraight = connectionsBetween(g, s, n)[0]!; // 支路南进口直行，与它汇入同一出口
      const left = connectionsBetween(g, w, n)[0]!; // 主干路西进口左转，与它汇入同一出口
      const uturn = connectionsBetween(g, n, n)[0]!; // 支路北进口掉头
      // 无信号时主干路右转按道路等级优先；信号灯下按转向，支路直行优先
      expect(winnerOf(g, right, minorStraight, false)).toBe(right);
      expect(winnerOf(g, right, minorStraight, true)).toBe(minorStraight);
      expect(winnerOf(g, right, left, true)).toBe(left);
      expect(winnerOf(g, right, uturn, true)).toBe(right);
    };
    check(compileLaneGraph(c.net, c.cache));
    const j = c.cache.getJunction(node)!;
    if (j.control?.kind !== 'signal') throw new Error('应当是信号路口');
    const plan = j.control.plan;
    const withRight: SignalPlan = {
      ...plan,
      controlledRight: [e],
      phases: plan.phases.map((p) => (p.movements.some((m) => m.from === e && m.to === w) ? { ...p, movements: [...p.movements, { from: e, to: n }] } : p)),
    };
    stack.execute('受灯控右转', ok(planSetJunctionControl(c.net, node, { kind: 'signal', plan: withRight })));
    const g2 = compileLaneGraph(c.net, c.cache);
    expect(g2.signalAuto[0]).toBe(0);
    expect(Array.from(g2.signalRight)).toEqual([e]);
    check(g2);
  });
});

describe('让行标志', () => {
  it('主干路 × 支路：支路设停车让行，支路的连接边带标志，与主干路的冲突全部由支路让行', () => {
    // 从玩家设的"无信号、没有标志"开始，只给南进口设标志
    const c = compileScenarioWithoutSigns('mixedClass');
    const node = junctionNode(c);
    expect(c.cache.getJunction(node)!.control?.kind).toBe('unsignalized');
    expect(c.g.signalCount).toBe(0);
    const south = armSegment(c.net, node, 0, -1);
    new UndoStack(c.net).execute('标志', ok(planSetApproachSign(c.net, node, south, 'stop')));
    const g = compileLaneGraph(c.net, c.cache);
    let signed = 0;
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      const fromSouth = g.edgeSegment[e] === south;
      // 掉头段里的掉头连接边（汇入点在驶出车道中间）不带标志
      expect(g.edgeSign[e]).toBe(fromSouth && g.edgeEntryS[e] === 0 ? SIGN_STOP : SIGN_NONE);
      expect(g.edgeSignal[e]).toBe(-1);
      if (!fromSouth) continue;
      for (let i = g.edgeConflictStart[e]!; i < g.edgeConflictStart[e + 1]!; i++) {
        const k = g.edgeConflicts[i]!;
        const other = g.conflictA[k] === e ? g.conflictB[k]! : g.conflictA[k]!;
        if (g.edgeSegment[other] === south) continue;
        expect(g.conflictRule[k]).toBe(RULE_SIGN);
        expect(conflictWinnerEdge(g, k)).toBe(other);
        signed++;
      }
    }
    expect(signed).toBeGreaterThan(0);
  });

  it('减速让行编码为 SIGN_YIELD；两个进口都有标志时它们之间按原来的规则', () => {
    const c = compileScenario('mixedClass');
    const node = junctionNode(c);
    const south = armSegment(c.net, node, 0, -1);
    const north = armSegment(c.net, node, 0, 1);
    const before = c.g;
    const stack = new UndoStack(c.net);
    stack.execute('南', ok(planSetApproachSign(c.net, node, south, 'yield')));
    stack.execute('北', ok(planSetApproachSign(c.net, node, north, 'yield')));
    const g = compileLaneGraph(c.net, c.cache);
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      const signed = (g.edgeSegment[e] === south || g.edgeSegment[e] === north) && g.edgeEntryS[e] === 0;
      expect(g.edgeSign[e]).toBe(signed ? SIGN_YIELD : SIGN_NONE);
    }
    for (let k = 0; k < g.conflictCount; k++) {
      const sa = g.edgeSign[g.conflictA[k]!] !== SIGN_NONE;
      const sb = g.edgeSign[g.conflictB[k]!] !== SIGN_NONE;
      if (sa === sb) {
        expect(g.conflictRule[k]).toBe(before.conflictRule[k]);
        expect(g.conflictWinner[k]).toBe(before.conflictWinner[k]);
      } else expect(g.conflictRule[k]).toBe(RULE_SIGN);
    }
  });
});

describe('增量编译', () => {
  it('改控制方式、设标志、撤销、重做：每次增量编译与全量编译逐字段相同', () => {
    const c = compileScenario('cross');
    const node = junctionNode(c);
    const compiler = new LaneGraphCompiler(c.net, c.cache);
    const same = () => expect(laneGraphDiff(compiler.compile(), compileLaneGraph(c.net, c.cache))).toBeNull();
    same();
    const stack = new UndoStack(c.net);
    stack.execute('无信号', ok(planSetJunctionControl(c.net, node, { kind: 'unsignalized', signs: [] })));
    same();
    expect(compiler.compile().signalCount).toBe(0);
    stack.execute('停车让行', ok(planSetApproachSign(c.net, node, armSegment(c.net, node, 0, -1), 'stop')));
    same();
    stack.undo();
    stack.undo();
    same();
    expect(compiler.compile().signalCount).toBe(1);
    stack.redo();
    stack.redo();
    same();
    compiler.dispose();
  });
});
