import { describe, expect, it } from 'vitest';
import { isSelfIntersecting } from '../math/polygon';
import { v } from '../testing/scenarios';
import { cleanRing, ringBounds, ringInsideRing } from './ring';

describe('街坊轮廓工具', () => {
  it('cleanRing 去掉重复点和直线上的中间点（含跨越首尾的），保留拐点和回折', () => {
    const ring = [v(0, 0), v(1, 0), v(1, 0), v(2, 0), v(2, 1), v(2, 2), v(0, 2), v(0, 1), v(0, 0)];
    expect(cleanRing(ring)).toEqual([v(0, 0), v(2, 0), v(2, 2), v(0, 2)]);
    // 起点本身在直线中间：跨越首尾检查时删掉
    expect(cleanRing([v(1, 0), v(2, 0), v(2, 2), v(0, 2), v(0, 0)])).toEqual([v(2, 0), v(2, 2), v(0, 2), v(0, 0)]);
    // 回折（尖刺）的尖端不是夹在两点之间的点，尖刺保留下来，交给自相交检查发现
    const spike = [v(0, 0), v(2, 0), v(3, 0), v(2, 0), v(2, 2), v(0, 2)];
    const cleaned = cleanRing(spike);
    expect(cleaned).toContainEqual(v(3, 0));
    expect(isSelfIntersecting(cleaned)).toBe(true);
    // 弯道上的点不共线，全部保留
    const arc = Array.from({ length: 20 }, (_, i) => v(100 * Math.cos(i * 0.05), 100 * Math.sin(i * 0.05)));
    expect(cleanRing([...arc, v(0, 0)]).length).toBe(21);
  });

  it('ringInsideRing：严格在内部才算，接触或相交都不算', () => {
    const outer = [v(0, 0), v(10, 0), v(10, 10), v(0, 10)];
    const ob = ringBounds(outer);
    const check = (inner: ReturnType<typeof v>[]) => ringInsideRing(inner, ringBounds(inner), outer, ob);
    expect(check([v(2, 2), v(2, 8), v(8, 8), v(8, 2)])).toBe(true);
    expect(check([v(0, 2), v(2, 8), v(8, 8), v(8, 2)])).toBe(false);
    expect(check([v(2, 2), v(2, 12), v(8, 8), v(8, 2)])).toBe(false);
    expect(check([v(12, 2), v(12, 8), v(18, 8), v(18, 2)])).toBe(false);
  });
});
