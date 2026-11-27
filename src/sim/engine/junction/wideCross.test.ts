import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { Simulation } from '../Simulation';
import { BodyOverlapCounter } from './testing';

// 宽路口（两条三块板 6 车道主干路，路口里左转路径 46 m、直行 55 m）无信号灯时的合流让行：
// 路口里已承诺的车按到合流点的最早时间定先后（junction/guard.ts），与放行判定一致。
// 位置先后与时间先后相反时（刚起步的右转车离合流点近、直行车快速驶来），直行车原先被当成后车在路口中间急停，
// 压在相向两辆左转车的路径上，四辆车互相避让停在路口里，靠防死锁兜底放行后车身相交。

describe('三块板十字无信号灯，每分钟 60 次出行 10 分钟', () => {
  it('种子 1：没有防死锁放行、路口里没有车身相交、没有防重叠', () => {
    const { g } = compileScenario('threeBoard');
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 60, debugInvariants: true }, 1);
    const body = new BodyOverlapCounter();
    for (let k = 0; k < 6000; k++) {
      sim.step();
      body.update(sim.engine);
    }
    const s = sim.stats();
    expect(s.deadlockBreaks).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(body.events).toEqual([]);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });
});
