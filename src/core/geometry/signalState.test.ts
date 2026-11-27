import { describe, expect, it } from 'vitest';
import type { SignalPlan } from '../network/types';
import { type SignalStage, fixedTimeState, movementLight } from './signalState';
import type { JunctionMovement } from './types';

// 两相位：南北（路段 1、3）30 s，东西（路段 2、4）20 s；周期 30+5+20+5 = 60 s
const plan: SignalPlan = {
  phases: [
    { movements: [{ from: 1, to: 3 }, { from: 3, to: 1 }, { from: 1, to: 4 }], green: 30 },
    { movements: [{ from: 2, to: 4 }, { from: 4, to: 2 }], green: 20 },
  ],
  offset: 10,
};

const mv = (from: number, to: number, turn: JunctionMovement['turn']): JunctionMovement => ({ from, to, turn, connections: [], fromLanes: [] });

describe('定时控制的状态', () => {
  it('按相位差、绿灯、黄灯、全红依次切换', () => {
    expect(fixedTimeState(plan, 10)).toEqual({ phase: 0, stage: 'green', elapsed: 0 });
    expect(fixedTimeState(plan, 39.9).stage).toBe('green');
    expect(fixedTimeState(plan, 40)).toEqual({ phase: 0, stage: 'yellow', elapsed: 30 });
    expect(fixedTimeState(plan, 43).stage).toBe('allRed');
    expect(fixedTimeState(plan, 45)).toEqual({ phase: 1, stage: 'green', elapsed: 0 });
    expect(fixedTimeState(plan, 65).stage).toBe('yellow');
    expect(fixedTimeState(plan, 68).stage).toBe('allRed');
    expect(fixedTimeState(plan, 70)).toEqual({ phase: 0, stage: 'green', elapsed: 0 });
  });

  it('相位差之前的时刻按周期往回推', () => {
    expect(fixedTimeState(plan, 0)).toEqual(fixedTimeState(plan, 60));
    expect(fixedTimeState(plan, -50)).toEqual(fixedTimeState(plan, 10));
  });
});

describe('流向的灯色', () => {
  const movements = [mv(1, 3, 'straight'), mv(1, 4, 'left'), mv(1, 1, 'uturn'), mv(1, 2, 'right'), mv(2, 4, 'straight'), mv(2, 2, 'uturn')];
  const green0 = fixedTimeState(plan, 10);
  const yellow0 = fixedTimeState(plan, 41);

  it('相位里的流向随阶段变色，不在相位里的是红灯', () => {
    expect(movementLight(movements, plan, green0, movements[0]!)).toBe('green');
    expect(movementLight(movements, plan, yellow0, movements[0]!)).toBe('yellow');
    expect(movementLight(movements, plan, green0, movements[4]!)).toBe('red');
  });

  it('不受灯控的右转没有灯；受灯控时按相位', () => {
    expect(movementLight(movements, plan, green0, movements[3]!)).toBe('none');
    const controlled: SignalPlan = {
      ...plan,
      phases: [plan.phases[0]!, { ...plan.phases[1]!, movements: [...plan.phases[1]!.movements, { from: 1, to: 2 }] }],
      controlledRight: [1],
    };
    expect(movementLight(movements, controlled, green0, movements[3]!)).toBe('red');
    expect(movementLight(movements, controlled, fixedTimeState(plan, 45), movements[3]!)).toBe('green');
  });

  it('哪个相位里都没有的受控流向不受灯控，不会一直红灯', () => {
    const orphan = mv(3, 2, 'left');
    expect(movementLight([...movements, orphan], plan, green0, orphan)).toBe('none');
  });

  it('掉头跟随同一进口道的直行和左转，有一个放行就跟着它', () => {
    expect(movementLight(movements, plan, green0, movements[2]!)).toBe('green');
    expect(movementLight(movements, plan, green0, movements[5]!)).toBe('red');
    expect(movementLight(movements, plan, fixedTimeState(plan, 45), movements[5]!)).toBe('green');
  });
});

describe('掉头的灯色', () => {
  // 十字路口：北进口 1（直行到 3，左转到 4，右转到 2），南进口 3，东进口 2，西进口 4
  const movements = [
    mv(1, 3, 'straight'), mv(1, 4, 'left'), mv(1, 2, 'right'), mv(1, 1, 'uturn'),
    mv(3, 1, 'straight'), mv(3, 2, 'left'), mv(3, 4, 'right'), mv(3, 3, 'uturn'),
    mv(2, 4, 'straight'), mv(2, 3, 'left'), mv(2, 1, 'right'), mv(2, 2, 'uturn'),
    mv(4, 2, 'straight'), mv(4, 1, 'left'), mv(4, 3, 'right'), mv(4, 4, 'uturn'),
  ];
  const uturnN = movements[3]!;
  const at = (p: SignalPlan, phase: number, stage: SignalStage) => movementLight(movements, p, { phase, stage, elapsed: 0 }, uturnN);
  /** 每个相位的绿灯、黄灯、全红三个阶段，北进口掉头的灯色。 */
  const table = (p: SignalPlan) => p.phases.map((_, i) => [at(p, i, 'green'), at(p, i, 'yellow'), at(p, i, 'allRed')]);

  it('两相位（直行和左转同一相位放行）：南北相位里跟着走，东西相位红灯', () => {
    const twoPhase: SignalPlan = {
      phases: [
        { movements: [{ from: 1, to: 3 }, { from: 1, to: 4 }, { from: 3, to: 1 }, { from: 3, to: 2 }], green: 30 },
        { movements: [{ from: 2, to: 4 }, { from: 2, to: 3 }, { from: 4, to: 2 }, { from: 4, to: 1 }], green: 20 },
      ],
      offset: 0,
    };
    expect(table(twoPhase)).toEqual([
      ['green', 'yellow', 'red'],
      ['red', 'red', 'red'],
    ]);
  });

  it('四相位（左转单独放行）：本进口直行相位和左转相位里都能走，黄灯、全红与它们一致', () => {
    const fourPhase: SignalPlan = {
      phases: [
        { movements: [{ from: 1, to: 3 }, { from: 3, to: 1 }], green: 25 },
        { movements: [{ from: 1, to: 4 }, { from: 3, to: 2 }], green: 15 },
        { movements: [{ from: 2, to: 4 }, { from: 4, to: 2 }], green: 25 },
        { movements: [{ from: 2, to: 3 }, { from: 4, to: 1 }], green: 15 },
      ],
      offset: 0,
    };
    expect(table(fourPhase)).toEqual([
      ['green', 'yellow', 'red'],
      ['green', 'yellow', 'red'],
      ['red', 'red', 'red'],
      ['red', 'red', 'red'],
    ]);
  });

  it('只有左转放行（直行在别的相位）也能走；直行和左转都不放行时红灯', () => {
    const p: SignalPlan = {
      phases: [
        { movements: [{ from: 1, to: 4 }, { from: 3, to: 2 }], green: 15 },
        { movements: [{ from: 3, to: 1 }, { from: 2, to: 4 }], green: 25 },
        { movements: [{ from: 1, to: 3 }], green: 25 },
      ],
      offset: 0,
    };
    expect(table(p)).toEqual([
      ['green', 'yellow', 'red'],
      ['red', 'red', 'red'],
      ['green', 'yellow', 'red'],
    ]);
  });

  it('进口没有受控的直行和左转时掉头不受灯控', () => {
    const p: SignalPlan = { phases: [{ movements: [{ from: 2, to: 4 }, { from: 4, to: 2 }], green: 20 }], offset: 0 };
    const onlyRight = [mv(1, 2, 'right'), mv(1, 1, 'uturn'), mv(2, 4, 'straight'), mv(4, 2, 'straight')];
    expect(movementLight(onlyRight, p, { phase: 0, stage: 'green', elapsed: 0 }, onlyRight[1]!)).toBe('none');
  });

  it('方案里有掉头（掉头信号灯）时按它自己的相位', () => {
    const p: SignalPlan = {
      phases: [
        { movements: [{ from: 1, to: 3 }, { from: 1, to: 4 }], green: 20 },
        { movements: [{ from: 1, to: 1 }], green: 10 },
      ],
      offset: 0,
    };
    expect(table(p)).toEqual([
      ['red', 'red', 'red'],
      ['green', 'yellow', 'red'],
    ]);
  });
});
