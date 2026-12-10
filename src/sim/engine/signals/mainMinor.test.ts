import { describe, expect, it } from 'vitest';
import { cycleLength } from '../../../core/network/signals';
import type { ScenarioName } from '../../../core/testing/scenarios';
import { ACCEPT } from '../../../core/testing/tier';
import { armSegment, compileScenario, compileScenarioWithoutSigns, junctionNode } from '../../graph/testing';
import { type LaneGraph, ROAD_CLASS_RANK, SIGN_STOP } from '../../graph/types';
import type { SimConfig } from '../config';
import { StopLineWait } from '../junction/testing';
import { Simulation } from '../Simulation';
import { EntryLog, withControl, withSign } from './testing';

// 主干路 × 支路（docs/modules/junction-signals.md"信号路口的放行规则"、docs/modules/junction-yield.md"让行标志"）：信号灯与无信号先到先走对比；支路设减速让行、停车让行。
// 两个场景的主干路都是一条路穿过（相对的臂），按道路等级不自动装灯，信号灯是玩家设的（方案自动配时）；
// 自动方式下支路默认停车让行，先到先走的对照去掉了默认标志。

const R = ROAD_CLASS_RANK;

function run(g: LaneGraph, rate: number, seed: number, config: Partial<SimConfig> = {}) {
  const sim = new Simulation(g, { demandPerMinute: rate, debugInvariants: true, ...config }, seed);
  const wait = new StopLineWait();
  const log = new EntryLog();
  for (let k = 0; k < 6000; k++) {
    sim.step();
    wait.update(sim.engine);
    log.update(sim.engine);
  }
  const s = sim.stats();
  expect(s.redLightEntries).toBe(0);
  expect(s.stopSignSkips).toBe(0);
  expect(s.antiOverlap).toBe(0);
  expect(s.deadlockBreaks).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  return { sim, s, wait, log };
}

type Result = ReturnType<typeof run>;

function summary(r: Result): string {
  const d = r.s.junctionDelay;
  const n = r.s.junctionPasses;
  return (
    `完成 ${r.s.completedTrips}；主干路延误 ${d[R.arterial]!.toFixed(1)} s / 通过 ${n[R.arterial]}、最长静止 ${r.wait.maxByRank[R.arterial]!.toFixed(0)} s；` +
    `支路 ${d[R.local]!.toFixed(1)} s / ${n[R.local]}、${r.wait.maxByRank[R.local]!.toFixed(0)} s`
  );
}

describe('主干路 × 支路每分钟 90 次出行 10 分钟：信号灯（自动配时）与无信号先到先走', () => {
  const cases: [ScenarioName, number][] = [
    ['mixedClass', 7],
    ['tee', 7],
    ['mixedClass', 1],
    ['tee', 1],
  ];
  for (const [name, seed] of cases) {
    it.runIf(ACCEPT || (seed === 7 && name === 'tee'))(`${name} 种子 ${seed}：支路停止线前最长静止不超过一个周期加 30 s`, () => {
      const c = compileScenarioWithoutSigns(name);
      const node = junctionNode(c);
      // 先到先走只作对照打印，只在验收档跑
      const first = ACCEPT ? run(c.g, 90, seed) : null;
      const g = withControl(c, node, { kind: 'signal' });
      const j = c.cache.getJunction(node)!;
      if (j.control?.kind !== 'signal') throw new Error('应当是信号路口');
      const cycle = cycleLength(j.control.plan);
      const signal = run(g, 90, seed);
      console.log(`${name} 种子 ${seed}（周期 ${cycle} s）\n${first ? `先到先走：${summary(first)}\n` : ''}信号灯：${summary(signal)}`);
      expect(signal.wait.maxByRank[R.local]).toBeLessThan(cycle + 30);
      expect(signal.s.junctionPasses[R.local]).toBeGreaterThan(20);
    }, 60000);
  }
});

describe('让行标志（tee，每分钟 90 次出行 10 分钟）', () => {
  it('支路减速让行：主干路延误接近主干路优先（?junction=priority）的数字', () => {
    const prio = run(compileScenarioWithoutSigns('tee').g, 90, 7, { junctionRule: 'priority' });
    const c = compileScenario('tee');
    const node = junctionNode(c);
    const yieldSign = run(withSign(c, node, armSegment(c.net, node, 0, 1), 'yield'), 90, 7);
    // 先到先走只作对照打印，只在验收档跑
    const first = ACCEPT ? run(compileScenarioWithoutSigns('tee').g, 90, 7) : null;
    console.log(`tee\n主干路优先：${summary(prio)}\n支路减速让行：${summary(yieldSign)}${first ? `\n先到先走：${summary(first)}` : ''}`);
    const p = prio.s.junctionDelay[R.arterial]!;
    const y = yieldSign.s.junctionDelay[R.arterial]!;
    expect(Math.abs(y - p)).toBeLessThan(Math.max(8, 0.3 * p));
    expect(yieldSign.s.junctionPasses[R.local]).toBeGreaterThan(10);
  }, 60000);

  it('支路停车让行（自动方式的默认）：每辆车驶入前都在停止线前停住过（车速 < 0.5 m/s）', () => {
    const r = run(compileScenario('tee').g, 90, 7);
    const minor = r.log.entries.filter((e) => r.sim.engine.g.edgeSign[e.edge] === SIGN_STOP);
    console.log(`支路停车让行：${summary(r)}；支路驶入 ${minor.length}，驶入前最低车速的最大值 ${Math.max(...minor.map((e) => e.minSpeed)).toFixed(2)} m/s`);
    expect(minor.length).toBeGreaterThan(5);
    for (const e of minor) expect(e.minSpeed).toBeLessThan(0.5);
  }, 60000);
});
