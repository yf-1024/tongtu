import { describe, expect, it } from 'vitest';
import { buildNet } from './rampTesting';
import { rampSpacingWarnings } from './rampChecks';
import { planRamp } from './rampPlan';
import type { RoadNetwork } from './RoadNetwork';
import { v, mainNet, exitReq, entryReq, type Ok, apply } from './rampPlanTesting';

// 出入口间距警告（docs/modules/ramp-data.md"匝道操作"）。

describe('间距警告', () => {
  const warningsOf = (build: (n: RoadNetwork) => Ok) => {
    const net = mainNet();
    return build(net).warnings;
  };
  it('相邻出口：< 260 m 最小值，< 310 m 一般值', () => {
    expect(warningsOf((n) => (apply(n, planRamp(n, exitReq(n, 300))), apply(n, planRamp(n, exitReq(n, 540)))))).toContain('与相邻出口间距 240 m，小于最小值 260 m（主线 80 km/h）');
    expect(warningsOf((n) => (apply(n, planRamp(n, exitReq(n, 300))), apply(n, planRamp(n, exitReq(n, 580)))))).toContain('与相邻出口间距 280 m，小于一般值 310 m（主线 80 km/h）');
    expect(warningsOf((n) => (apply(n, planRamp(n, exitReq(n, 300))), apply(n, planRamp(n, exitReq(n, 620)))))).toEqual([]);
  });
  it('相邻入口：同一组阈值', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1600, 0) }, [{ id: 1, from: 1, to: 2 }]);
    // 单车道加速车道全长 250 m，加下游入口的三角区约 44 m 和 8 m 余量：相邻入口近于约 302 m 修不出来，最小值 260 m 的警告用不上
    apply(net, planRamp(net, entryReq(net, 1000)));
    const tight = planRamp(net, entryReq(net, 700));
    expect(tight.ok && tight.warnings.some((w) => /^加速车道只有 \d+ m，短于规范的 250 m/.test(w))).toBe(true);
    const r = planRamp(net, entryReq(net, 695));
    expect(r.ok && r.warnings).toContain('与相邻入口间距 305 m，小于一般值 310 m（主线 80 km/h）');
  });
  it('出口到下游入口：< 120 m 最小值，< 150 m 一般值', () => {
    // 出口匝道急转离开，入口匝道从更远处绕进来，两条匝道不交叉
    const pair = (m: number) =>
      warningsOf((n) => {
        apply(n, planRamp(n, exitReq(n, 300, v(360, -200))));
        return apply(n, planRamp(n, entryReq(n, m, v(m - 10, -300), { control: v(m - 40, -6.5) })));
      });
    expect(pair(410)).toContain('出口到下游入口间距 110 m，小于最小值 120 m（主线 80 km/h）');
    expect(pair(440)).toContain('出口到下游入口间距 140 m，小于一般值 150 m（主线 80 km/h）');
  });
  it('入口到下游出口：< 600 m 交织段过短；不足 1000 m 时已经自动贯通，不再提示"应贯通辅助车道"', () => {
    const w1 = warningsOf((n) => (apply(n, planRamp(n, entryReq(n, 200))), apply(n, planRamp(n, exitReq(n, 750)))));
    expect(w1).toEqual(['交织段过短（入口到下游出口 550 m，建议不小于 600 m）']);
    const w2 = warningsOf((n) => (apply(n, planRamp(n, entryReq(n, 200))), apply(n, planRamp(n, exitReq(n, 900)))));
    expect(w2).toEqual([]);
  });
  it('rampSpacingWarnings 可以对已有节点单独调用', () => {
    const net = mainNet();
    const a = apply(net, planRamp(net, exitReq(net, 300)));
    apply(net, planRamp(net, exitReq(net, 540)));
    expect(rampSpacingWarnings(net, a.nodeId)).toEqual(['与相邻出口间距 240 m，小于最小值 260 m（主线 80 km/h）']);
  });
});
