import { describe, expect, it } from 'vitest';
import { SIGNAL_ALL_RED, SIGNAL_YELLOW } from '../network/signals';
import type { SignalPlan } from '../network/types';
import { armAt, junctionFrom, junctionOf } from '../testing/junctions';
import { pedestrianSetting } from './constants';
import { crosswalksAt } from './crosswalkFlow';
import { autoGreen, signalTemplate } from './junctionControl';
import {
  crosswalkReleased,
  crosswalkRow,
  pedestrianGreenNeed,
  pedestrianLight,
  pedestrianRuns,
  pedestrianTiming,
  raiseForPedestrians,
  releaseTable,
  runWalkTime,
} from './pedestrianSignal';
import { reconcilePlan } from './signalPlanCheck';
import type { JunctionGeometry } from './types';

/** 次干路（东西）× 主干路 arterial-4board-8（南北）十字。 */
const crossArterial = () =>
  junctionFrom([
    [-150, 0, 150, 0, 'collector-4'],
    [0, -150, 0, 150, 'arterial-4board-8'],
  ]);

function signalPlan(j: JunctionGeometry): SignalPlan {
  if (j.control?.kind !== 'signal') throw new Error('不是信号路口');
  return j.control.plan;
}

/** 每条横道每段连续放行的行人绿灯（含绿闪）都不小于行人最短绿灯（起步时间 + L / 步速）。greens 取最长绿灯或最短绿灯。 */
function expectWalkEnough(j: JunctionGeometry, crosswalks: ReturnType<typeof crosswalksAt>, greens: readonly number[]) {
  const plan = signalPlan(j);
  const table = releaseTable(plan.phases, j.movements, crosswalks);
  crosswalks.forEach((c, ci) => {
    const runs = pedestrianRuns(table[ci]!);
    expect(runs).not.toHaveLength(0);
    if (runs === 'always') return;
    for (const r of runs) expect(runWalkTime(r, greens)).toBeGreaterThanOrEqual(pedestrianGreenNeed(c.walkLength) - 1e-9);
  });
}

describe('自动配时的行人最短绿灯', () => {
  it('次干路 × 主干路 8 车道：每条横道的行人绿灯（含绿闪）按最长、最短绿灯算都 ≥ 起步时间 + L / 1.0 m/s', () => {
    const { net, j } = crossArterial();
    const cws = crosswalksAt(net, j.nodeId);
    expect(cws).toHaveLength(4);
    // 横穿主干路 46 m，横穿次干路 19 m（提案第 2 节）
    expect(cws.find((c) => c.segmentId === armAt(j, 90))!.length).toBeCloseTo(46, 0);
    const plan = signalPlan(j);
    expect(plan.actuated).toBe(true);
    expectWalkEnough(j, cws, plan.phases.map((p) => p.green));
    expectWalkEnough(j, cws, plan.phases.map((p) => p.minGreen!));
    for (const p of plan.phases) expect(p.minGreen!).toBeLessThanOrEqual(p.green);
    // 主干路有实体中央分隔带：横道画方框，最短绿灯按较长的半段算，比整条横道短
    const main = cws.find((c) => c.segmentId === armAt(j, 90))!;
    expect(main.refuges.length).toBeGreaterThan(0);
    expect(main.walkLength).toBeLessThan(main.length * 0.6);
  });

  it('最短绿灯按 walkLength 算：46 m 整条横道要加长绿灯，有方框时按 23 m 的半段，加得少', () => {
    const { j } = crossArterial();
    const plan = signalPlan(j);
    const east = armAt(j, 0);
    const released = releaseTable(plan.phases, j.movements, [{ segmentId: east, walkLength: 1 }]);
    const greens = plan.phases.map(() => 3);
    const whole = raiseForPedestrians(greens, released, [{ segmentId: east, walkLength: 46 }]);
    const half = raiseForPedestrians(greens, released, [{ segmentId: east, walkLength: 23 }]);
    const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);
    expect(sum(whole)).toBeGreaterThan(sum(half));
    expect(sum(half)).toBeGreaterThan(sum(greens));
  });

  it('行人开关关掉时与不考虑行人的规则相同：绿灯 = autoGreen，最短绿灯 10 s', () => {
    pedestrianSetting.enabled = false;
    try {
      const { j } = crossArterial();
      for (const p of signalPlan(j).phases) {
        expect(p.green).toBe(autoGreen(p.movements, j));
        expect(p.minGreen).toBe(10);
      }
    } finally {
      pedestrianSetting.enabled = true;
    }
  });

  it('模板给出横道时加长绿灯，不给时不变', () => {
    const { net, j } = crossArterial();
    const cws = crosswalksAt(net, j.nodeId);
    const plain = signalTemplate('twoPhase', j)!;
    const timed = signalTemplate('twoPhase', j, { crosswalks: cws })!;
    for (const p of plain.phases) expect(p.green).toBe(autoGreen(p.movements, j));
    const table = releaseTable(timed.phases, j.movements, cws);
    cws.forEach((c, ci) => {
      const runs = pedestrianRuns(table[ci]!);
      if (runs === 'always') return;
      for (const r of runs) expect(runWalkTime(r, timed.phases.map((p) => p.green))).toBeGreaterThanOrEqual(c.walkLength - 1e-9);
    });
  });
});

describe('行人灯', () => {
  it('两相位：南北相位放行横穿东西两条臂的横道，东西相位放行横穿南北的；黄灯绿闪，全红红灯', () => {
    const { j } = junctionOf('cross');
    const plan = signalTemplate('twoPhase', j)!;
    const east = armAt(j, 0);
    const north = armAt(j, 90);
    const nsPhase = plan.phases.findIndex((p) => p.movements.some((m) => m.from === north));
    const ewPhase = 1 - nsPhase;
    expect(crosswalkReleased(plan.phases[nsPhase]!, j.movements, east)).toBe(true);
    expect(crosswalkReleased(plan.phases[nsPhase]!, j.movements, north)).toBe(false);
    expect(crosswalkReleased(plan.phases[ewPhase]!, j.movements, north)).toBe(true);
    const at = (stage: 'green' | 'yellow' | 'allRed') => pedestrianLight(j.movements, plan, { phase: nsPhase, stage, elapsed: 0 }, east);
    expect([at('green'), at('yellow'), at('allRed')]).toEqual(['green', 'flash', 'red']);
    expect(pedestrianLight(j.movements, plan, { phase: ewPhase, stage: 'green', elapsed: 0 }, east)).toBe('red');
  });

  it('四相位：左转相位里出口横道亮红灯；直行相位放行，它的黄灯绿闪', () => {
    const { j } = junctionOf('cross');
    const plan = signalTemplate('fourPhase', j)!;
    const east = armAt(j, 0);
    // 第一对是南北还是东西取决于车道数，按放行情况找：横穿 east 的横道放行的相位
    const runs = pedestrianRuns(releaseTable(plan.phases, j.movements, [{ segmentId: east, walkLength: 1 }])[0]!);
    expect(runs).toHaveLength(1);
    const run = (runs as { first: number; count: number }[])[0]!;
    expect(run.count).toBe(1);
    const light = (phase: number, stage: 'green' | 'yellow' | 'allRed') => pedestrianLight(j.movements, plan, { phase, stage, elapsed: 0 }, east);
    expect([light(run.first, 'green'), light(run.first, 'yellow'), light(run.first, 'allRed')]).toEqual(['green', 'flash', 'red']);
    // 接着的是同一对臂的左转相位：左转驶出到 east，受保护，出口横道红灯
    const leftPhase = plan.phases[(run.first + 1) % plan.phases.length]!;
    expect(leftPhase.movements.some((m) => m.to === east && j.movements.find((x) => x.from === m.from && x.to === m.to)?.turn === 'left')).toBe(true);
    expect(light(run.first + 1, 'green')).toBe('red');
  });

  it('保护左转（同一相位没有别的进口道的直行）驶出到这条臂：横道不放行；许可左转和右转放行', () => {
    const { j } = junctionOf('cross');
    const east = armAt(j, 0);
    const north = armAt(j, 90);
    const south = armAt(j, 270);
    const move = (from: number, to: number) => ({ from, to });
    const turnOf = (from: number, to: number) => j.movements.find((x) => x.from === from && x.to === to)!.turn;
    const leftToEast = j.movements.find((m) => m.to === east && m.turn === 'left')!;
    const rightToEast = j.movements.find((m) => m.to === east && m.turn === 'right')!;
    expect(leftToEast).toBeDefined();
    expect(rightToEast).toBeDefined();
    const oppositeStraight = j.movements.find((m) => m.turn === 'straight' && m.from === (leftToEast.from === north ? south : north))!;
    const sameStraight = j.movements.find((m) => m.turn === 'straight' && m.from === leftToEast.from)!;
    expect(turnOf(leftToEast.from, leftToEast.to)).toBe('left');
    const released = (ms: { from: number; to: number }[]) => crosswalkReleased({ movements: ms }, j.movements, east);
    expect(released([move(leftToEast.from, leftToEast.to)])).toBe(false);
    expect(released([move(leftToEast.from, leftToEast.to), move(sameStraight.from, sameStraight.to)])).toBe(false);
    // 对向直行同相位：许可左转，让行人
    expect(oppositeStraight.to).not.toBe(east);
    expect(released([move(leftToEast.from, leftToEast.to), move(oppositeStraight.from, oppositeStraight.to)])).toBe(true);
    expect(released([move(rightToEast.from, rightToEast.to)])).toBe(true);
  });

  it('丁字路口：每条横道至少在一个相位放行（单独放行的左转是某条横道唯一没被挡的相位时，它不挡行人）', () => {
    const { j } = junctionOf('tee');
    const plan = signalTemplate('tee', j)!;
    for (const a of j.arms) expect(crosswalkRow(plan.phases, j.movements, a.segmentId)).toContain(true);
  });

  it('没有流向的相位（行人专用相位）放行所有横道；整理方案时保留它', () => {
    const { j } = junctionOf('cross');
    const two = signalTemplate('twoPhase', j)!;
    const plan: SignalPlan = { ...two, phases: [...two.phases, { movements: [], green: 20 }] };
    for (const a of j.arms) expect(crosswalkReleased(plan.phases[2]!, j.movements, a.segmentId)).toBe(true);
    expect(reconcilePlan(j, plan)?.phases).toHaveLength(3);
    pedestrianSetting.enabled = false;
    try {
      expect(reconcilePlan(j, plan)?.phases).toHaveLength(2);
    } finally {
      pedestrianSetting.enabled = true;
    }
  });

  it('行人灯时段：一段放行的红灯 = 周期 − 绿灯 − 绿闪；每个相位都放行时一直绿灯', () => {
    const t = pedestrianTiming([true, false], [30, 20]);
    const cycle = 30 + 20 + 2 * (SIGNAL_YELLOW + SIGNAL_ALL_RED);
    expect(t.windows).toEqual([{ start: 0, green: 30, flash: SIGNAL_YELLOW }]);
    expect(t.shortestWalk).toBe(30 + SIGNAL_YELLOW);
    expect(t.longestRed).toBe(cycle - 30 - SIGNAL_YELLOW);
    expect(pedestrianTiming([true, true], [30, 20]).longestRed).toBe(0);
    // 跨过周期末尾的一段（最后一个相位接第一个相位）算成一段
    const wrap = pedestrianTiming([true, false, true], [10, 10, 10]);
    expect(wrap.windows).toHaveLength(1);
    expect(wrap.windows[0]!.start).toBe(2 * (10 + SIGNAL_YELLOW + SIGNAL_ALL_RED));
  });
});
