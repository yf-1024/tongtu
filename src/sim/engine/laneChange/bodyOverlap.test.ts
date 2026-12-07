import { describe, expect, it } from 'vitest';
import { ACCEPT } from '../../../core/testing/tier';
import { compileScenario } from '../../graph/testing';
import type { ScenarioName } from '../../../core/testing/scenarios';
import type { SimConfig } from '../config';
import { Simulation } from '../Simulation';
import { LateralJumps, bodyOverlaps } from '../testing';

// 变道画面不穿模（docs/modules/lane-change.md"横向偏移与朝向"）：按快照里的位置和朝向画出车身矩形，车道上的车两两不相交。
// 变道后的横向偏移按距离和时间中先到的一个衰减，旧车道上有车赶上来时再加快（laneChanger.ts 的 ghostRate）。

/** 跑 10 分钟，每 2 步查一次，返回车身相交的车辆对·步和完成出行数。 */
function run(name: ScenarioName, config: Partial<SimConfig>, seed: number) {
  const sim = new Simulation(compileScenario(name).g, config, seed);
  let overlaps = 0;
  for (let k = 0; k < 6000; k++) {
    sim.step();
    if (k % 2 === 0) overlaps += bodyOverlaps(sim).length;
  }
  return { overlaps, s: sim.stats() };
}

describe('变道画面不穿模', () => {
  // 改动前（只按行驶距离衰减）：相交 517 车辆对·步
  it('三块板十字路口每分钟 150 次（信号灯）：车身不相交', () => {
    const r = run('threeBoard', { demandPerMinute: 150 }, 1);
    console.log(`三块板十字路口每分钟 150 次：变道 ${r.s.laneChanges} 次，车身相交 ${r.overlaps} 车辆对·步`);
    // 种子 1～5 变道 423～503 次（转弯车让行人，关闭行人时 608～691 次）
    expect(r.s.laneChanges).toBeGreaterThan(350);
    expect(r.overlaps).toBe(0);
  });

  // 改动前：三块板无信号每分钟 90 次 427、corridor 每分钟 150 次 5770 车辆对·步。
  // 示例城市每分钟 300 次（改动前 1896）在 sim/demoCityLoad.test.ts，与别的示例城市检查共用模拟
  it.runIf(ACCEPT)('验收档：三块板无信号、绿波走廊', () => {
    for (const [name, config, seed] of [
      ['threeBoard', { demandPerMinute: 90, autoSignals: false }, 7],
      ['corridor', { demandPerMinute: 150 }, 1],
    ] as const) {
      const r = run(name, config, seed);
      console.log(`${name}：变道 ${r.s.laneChanges} 次，车身相交 ${r.overlaps} 车辆对·步`);
      expect(r.overlaps).toBe(0);
    }
  }, 300_000);
});

// 刚从一条车道换出的车，画面上还压在那条车道时，另一侧的车不换进来、出入口不在那里放车（laneChanger.ts 的 ghostIn）。
// 否则 ghostRate 一步把它的显示位置移开，画面上一帧横移一个车道（M5-P171）。换进来的车按跟驰来不及时也不换入，
// 变道那一步的横向偏移按画面上的实际横向距离取，一步横移超过 0.5 m（横着快滑）也很少（M5-P174）
describe.runIf(ACCEPT)('变道画面不一帧横移', () => {
  // M5-P171 前：一步横移超过 1 m 的 276 车辆·步，之后 0。M5-P174 前：超过 0.5 m 的 21 车辆·步，之后 3
  it('苜蓿叶集散车道每分钟 300 次跑 300 s', () => {
    const sim = new Simulation(compileScenario('cloverleafCD').g, { demandPerMinute: 300 }, 1);
    const jumps = new LateralJumps();
    for (let k = 0; k < 3000; k++) {
      sim.step();
      jumps.update(sim);
    }
    console.log(`苜蓿叶每分钟 300 次：一步横移超过 1 m ${jumps.count}、超过 0.5 m ${jumps.fast} 车辆·步`);
    expect(jumps.count).toBeLessThan(10);
    expect(jumps.fast).toBeLessThan(8);
  });
});
