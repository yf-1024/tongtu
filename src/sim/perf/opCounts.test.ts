import { describe, expect, it } from 'vitest';
import { Simulation } from '../engine/Simulation';
import { gridWithGateways } from '../engine/testing';

// 操作次数回归（M5-P55）：计时测试（perf.test.ts）受机器速度和负载影响，抓不住 P35 那种几个百分点的回归；
// 热点的操作次数与机器无关，固定场景和种子下每次相同，所以放进日常测试。
// 场景：12 × 12 网格（街区 100 m，几乎都是短进口道）、每分钟 1500 次出行、种子 5、推进 1200 步，约 1.7 s。
//
// 上限 = 2026-11-17（M5-P123 之后）实测值 × 约 1.1，向上取整到整齐的数。超出时：
// 1. 先查回归：次数变多说明算法做了更多工作（寻路范围变大、短进口道缓存失效、路口判定变频繁），用 `npx vitest run src/sim/perf/opCounts.test.ts`
//    看各项的实际值，对照 git log 里最近动过 astar.ts / goalBounds.ts / laneFit.ts / junction/ 的提交；
// 2. 确认是有意的行为变化（例如改变了出行或寻路规则，模拟基线本来就变了）后，重测并抬上限，在提交说明里写原因；
// 3. 次数变少（优化）不会失败，上限不用跟着降；累计降了一成以上时顺手降，保持回归保护有效。
//
// 依据：
// - searches：寻路次数，由出行数和重新寻路的触发频率决定；实测 4399。
// - expanded / pushed：A* 弹出的顶点数和入堆次数，是 findPath 自耗时的直接成因；实测 321546 / 589061（M5-P249 机动车加速度标定后；此前 290751 / 553494）
//   （启发值改用按终点的下界表之前 995747 / 1346553）。pushed 的上限只留约 5% 余量，抓得住去掉"键比已知终点键大的顶点不入堆"剪枝这类回归。
// - shortfallCalls：短进口道惩罚（M5-P8）的 shortfall 缓存未命中后的计算次数；实测 7383。
// - chainCalls：两段短进口道相连时的短进口道惩罚（M5-P89，laneFit.ts 的 chainShortfall）缓存未命中后的计算次数；实测 17384。
//   网格里几乎每对相邻路段都是短进口道，组合数多，但每个组合每次模拟只算一次。
// - conflictChecks：路口冲突判定 conflictsClear 的调用次数；实测 184812。
// - boundBuilds：按终点的下界表（M5-P123，goalBounds.ts）的计算次数，由出入口数和表的沿用时间决定；实测 533。
const LIMITS = {
  searches: 4900,
  expanded: 355000,
  pushed: 620000,
  shortfallCalls: 8200,
  chainCalls: 19200,
  conflictChecks: 205000,
  boundBuilds: 590,
};

describe('操作次数回归（12 × 12 网格，固定种子）', () => {
  it('寻路、短进口道判断、路口冲突判定的次数不超过上限', () => {
    const { g } = gridWithGateways(12, 100, 100);
    const sim = new Simulation(g, { demandPerMinute: 1500 }, 5);
    for (let k = 0; k < 1200; k++) sim.step();
    const counts = sim.opCounts();
    // 场景要跑出足够的车和寻路，否则次数小是因为没测到东西
    expect(sim.stats().vehicles).toBeGreaterThan(1000);
    for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
      expect(counts[key], `${key} 超过上限：先查回归，再抬上限（见本文件开头的说明）；实际 ${JSON.stringify(counts)}`).toBeLessThanOrEqual(LIMITS[key]);
      expect(counts[key], `${key} 为 0：场景没测到它`).toBeGreaterThan(0);
    }
  });
});
