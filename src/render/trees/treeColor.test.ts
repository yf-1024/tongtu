import { describe, expect, it } from 'vitest';
import { instanceColorOf } from './treeColor';

describe('instanceColorOf', () => {
  it('色相为 0 时三个通道相同，只是明度', () => {
    expect(instanceColorOf(0.9, 0)).toEqual([0.9, 0.9, 0.9]);
    expect(instanceColorOf(1.1, 0)).toEqual([1.1, 1.1, 1.1]);
  });

  it('偏黄绿（负）红多蓝少，偏蓝绿（正）蓝多红少，绿色通道跟着明度', () => {
    const warm = instanceColorOf(1, -1);
    const cool = instanceColorOf(1, 1);
    expect(warm[0]).toBeGreaterThan(1);
    expect(warm[2]).toBeLessThan(1);
    expect(cool[0]).toBeLessThan(1);
    expect(cool[2]).toBeGreaterThan(1);
    expect(warm[1]).toBe(1);
    expect(cool[1]).toBe(1);
    // 两头的红、蓝偏移对称，整体亮度大致不变
    expect(warm[0] - 1).toBeCloseTo(1 - cool[0]);
    expect(1 - warm[2]).toBeCloseTo(cool[2] - 1);
  });

  it('明度乘在三个通道上', () => {
    const [r, g, b] = instanceColorOf(0.5, 0.4);
    expect(g).toBe(0.5);
    expect(r).toBeCloseTo(0.5 * (1 - 0.15 * 0.4));
    expect(b).toBeCloseTo(0.5 * (1 + 0.18 * 0.4));
  });
});
