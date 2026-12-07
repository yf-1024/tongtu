import { describe, expect, it } from 'vitest';
import { ACCEPT } from '../core/testing/tier';
import { Simulation } from './engine/Simulation';
import { compileScenario } from './graph/testing';

// 示例城市打开行人和自行车后，信号路口不兜底（M5-P244）。种子 2 在 427 s：左转车在路口里等对向车流的空档静止超过 deadlockWait，
// 挡住它的车本步刚驶入路口、车速 14 m/s，被当成互相等待而移走。验收档：每分钟 300 次出行、步行倍数 2、自行车倍数 0.5，模拟 450 s。

describe.runIf(ACCEPT)('示例城市行人和自行车全开时信号路口不兜底', () => {
  it('种子 2 模拟 450 s 没有兜底', () => {
    const { g } = compileScenario('demo');
    const sim = new Simulation(g, { demandPerMinute: 300, autoSignals: true, walkMultiplier: 2, bikeMultiplier: 0.5 }, 2);
    for (let k = 0; k < 4500; k++) sim.step();
    expect(sim.stats().deadlockBreaks).toBe(0);
  });
});
