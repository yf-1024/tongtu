import { describe, expect, it } from 'vitest';
import { TrendHistory } from './trendHistory';

const values = (speedKmh: number) => ({ speedRatio: 0.5, speedKmh, tripTime: null });

describe('TrendHistory', () => {
  it('运行不满 5 分钟没有对比；满了取不晚于 5 分钟前的最近一份', () => {
    const h = new TrendHistory();
    for (let t = 0; t <= 290; t += 10) h.record(t, values(t));
    expect(h.before(290)).toBeNull();
    for (let t = 300; t <= 400; t += 10) h.record(t, values(t));
    expect(h.before(400)!.speedKmh).toBe(100);
  });

  it('间隔不到 10 秒的数据不单独记；模拟时间倒退时重新开始', () => {
    const h = new TrendHistory();
    h.record(0, values(1));
    h.record(5, values(2));
    h.record(310, values(3));
    expect(h.before(310)!.speedKmh).toBe(1);
    h.record(20, values(4));
    expect(h.before(300)).toBeNull();
  });
});
