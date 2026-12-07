import { describe, expect, it } from 'vitest';
import { Simulation } from './engine/Simulation';
import { WrongLaneProbe } from './engine/wrongLaneProbe';
import { compileScenario } from './graph/testing';
import { ACCEPT } from '../core/testing/tier';

// 三座样例立交（M5-P136，src/core/testing/interchanges.ts）车流通过：每分钟 60 次出行跑 300 s 不卡死、不丢车。每条 3～7 s，只在验收档跑。

describe.runIf(ACCEPT).each(['cloverleafCD', 'turbine', 'directionalY', 'spui', 'parcloA'] as const)('样例立交 %s 车流', (name) => {
  it('300 s 内有完成的出行，没有死锁破解和丢车', () => {
    const sim = new Simulation(compileScenario(name).g, { demandPerMinute: 60 }, 1);
    for (let k = 0; k < 3000; k++) sim.step();
    const s = sim.stats();
    expect(s.completedTrips).toBeGreaterThan(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(s.lostVehicles).toBe(0);
  });
});

// 快速路出口走错车道（M5-P180）：每分钟 200 次（单车道出口不饱和）看走错车道；300 次超过单车道出口通行能力，只看通行、死锁和丢车。
// 走错车道都用 WrongLaneProbe 分类，快速路分流点上不应有没跟踪到的。每条约 5～12 s。门槛 4、5 是提早靠边之前的实测值；
// M5-P202 主线恢复 ±3000 m 后种子 1 实测：200 次 turbine 0、directionalY 1；300 次完成 1241、1452，门槛约低 4%（单个种子有约 ±3.5% 的混沌波动）。
// directionalY 200 次门槛：M5-P227 急弯陡坡舒适车速让进口道上车流变密，种子 1 走错 1 → 8 次；M5-P249 后 14 次，都是长进口道上不提前换道的车
// 只在离分流点约 220 m 的强制窗口里找不到空档；M5-P257 提前 2 km 换道后种子 1 为 5。M5.7-R2 定期改道间隔 90 s → 180 s 后种子 1 为 7：
// 原因同上（都是出入口生成、进口道上没改过路线、强制变道按时开始但找不到空档），种子 1～6 合计 90 s 时 7 次、180 s 时 10 次，完成数相同。
const EXIT_CASES = [
  { name: 'turbine', demand: 200, maxWrong: 4, minTrips: 0 },
  { name: 'directionalY', demand: 200, maxWrong: 7, minTrips: 0 },
  { name: 'turbine', demand: 300, maxWrong: Infinity, minTrips: 1190 },
  { name: 'directionalY', demand: 300, maxWrong: Infinity, minTrips: 1390 },
] as const;

describe.runIf(ACCEPT).each(EXIT_CASES)('样例立交 $name 每分钟 $demand 次出口', ({ name, demand, maxWrong, minTrips }) => {
  it('走错车道都认得出原因，没有死锁破解和丢车', () => {
    const sim = new Simulation(compileScenario(name).g, { demandPerMinute: demand }, 1);
    const probe = new WrongLaneProbe(sim);
    for (let k = 0; k < 6000; k++) probe.step();
    const s = sim.stats();
    expect(probe.missed).toBe(0);
    expect(probe.events.filter((e) => e.reason === 'untracked')).toHaveLength(0);
    expect(s.wrongLaneReroutes).toBeLessThanOrEqual(maxWrong);
    expect(s.completedTrips).toBeGreaterThanOrEqual(minTrips);
    expect(s.deadlockBreaks).toBe(0);
    expect(s.lostVehicles).toBe(0);
  }, 60_000);
});
