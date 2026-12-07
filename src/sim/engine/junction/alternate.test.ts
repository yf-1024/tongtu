import { describe, expect, it } from 'vitest';
import type { ScenarioName } from '../../../core/testing/scenarios';
import { ACCEPT } from '../../../core/testing/tier';
import { compileScenario, compileScenarioWithoutSigns } from '../../graph/testing';
import { ROAD_CLASS_RANK } from '../../graph/types';
import { DEFAULT_CONFIG, type SimConfig } from '../config';
import { Simulation } from '../Simulation';
import { timeMargin } from './rules';
import { StopLineWait } from './testing';

// 合流的依次交替通行、等得越久接受的间隙越小（docs/modules/junction-yield.md"依次交替通行"）。交叉冲突主干路优先、不交替。
// 主干路 × 支路的几个用例去掉默认让行标志、按主干路优先（junctionRule: 'priority'）运行；默认的先到先走见 firstCome.test.ts。

describe('放行条件里的时间余量随等待时间减小', () => {
  it('等待 10 s 内是 2 s，之后线性减小，40 s 时减到 1 s，之后不变', () => {
    const sim = new Simulation(compileScenario('cross').g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 1);
    const m = (w: number) => timeMargin(sim.engine, w);
    expect(m(0)).toBe(DEFAULT_CONFIG.junctionTimeMargin);
    expect(m(10)).toBe(2);
    expect(m(25)).toBeCloseTo(1.5, 10);
    expect(m(40)).toBeCloseTo(1, 10);
    expect(m(100)).toBeCloseTo(1, 10);
  });
});

/** 大流量运行 minutes 分钟（种子 7），返回统计和进口车道最前面的车在停止线前连续静止的最长时间。 */
function run(name: ScenarioName, rate: number, minutes: number, config: Partial<SimConfig> = {}) {
  const sim = new Simulation(compileScenarioWithoutSigns(name).g, { autoSignals: false, pedestrians: false, demandPerMinute: rate, debugInvariants: true, ...config }, 7);
  const wait = new StopLineWait();
  for (let k = 0; k < minutes * 600; k++) {
    sim.step();
    wait.update(sim.engine);
  }
  const s = sim.stats();
  expect(s.antiOverlap).toBe(0);
  expect(s.deadlockBreaks).toBe(0);
  expect(sim.invariants.conflictOccupied).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  return { s, wait };
}

describe('大流量下没有进口长期等不到放行', () => {
  it('车道减少处（transition）每分钟 90 次出行 10 分钟：没有车在停止线前静止超过 60 s', () => {
    const { s, wait } = run('transition', 90, 10);
    console.log(`transition 每分钟 90 次：停止线前最长静止 ${wait.max.toFixed(1)} s，完成出行 ${s.completedTrips}`);
    expect(wait.max).toBeLessThan(60);
  }, 120000);

  // 主干路延误的上限：改动前（交叉冲突和合流都只按优先权、余量固定 2 s）同一种子的实测值 + 15 s
  // mixedClass 每分钟 60 次的上限改为 33 s（M5-P256）：M5-P224 让没有让行标志的路口里按转向分主次的合流严格交替后，这个用例主干路延误
  // 12.7 → 32.2 s（P224 之前 c711014d 通过、之后 32.15 s）；M5-P249 加速度标定后 30.3 s。严格交替是项目负责人 2026-11-19 按交规定的规则，上限按现规则的实测值放宽。
  // 日常档只跑 mixedClass 每分钟 90 次，其余场景、流量在验收档（src/core/testing/tier.ts）
  const cases: [ScenarioName, number, number][] = [
    ['mixedClass', 60, 33],
    ['mixedClass', 90, 35.4 + 15],
    ['tee', 90, 36.2 + 15],
  ];
  for (const [name, rate, mainLimit] of cases) {
    it.runIf(ACCEPT || (name === 'mixedClass' && rate === 90))(`主干路优先：主干路 × 支路（${name}）每分钟 ${rate} 次出行 10 分钟：主干路延误增加不超过 15 s，支路没有车在停止线前静止超过 450 s`, () => {
      const { s, wait } = run(name, rate, 10, { junctionRule: 'priority' });
      const R = ROAD_CLASS_RANK;
      console.log(
        `${name} 每分钟 ${rate} 次：主干路延误 ${s.junctionDelay[R.arterial]!.toFixed(1)} s；` +
          `支路延误 ${s.junctionDelay[R.local]!.toFixed(1)} s、通过 ${s.junctionPasses[R.local]}、停止线前最长静止 ${wait.maxByRank[R.local]!.toFixed(1)} s`,
      );
      expect(s.junctionDelay[R.arterial]).toBeLessThan(mainLimit);
      // 小客车车长 6 m（M5-P23）后 tee 每分钟 90 次是最长静止 406 s、通过 15 辆；主干路优先不是默认规则，门槛按新车长放宽
      expect(wait.maxByRank[R.local]).toBeLessThan(450);
      expect(s.junctionPasses[R.local]).toBeGreaterThan(10);
      expect(s.junctionDelay[R.arterial]).toBeLessThan(s.junctionDelay[R.local]!);
    }, 120000);
  }
});
