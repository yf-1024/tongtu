import { describe, expect, it } from 'vitest';
import { LoadMeter } from './loadMeter';

describe('LoadMeter', () => {
  it('统计时间不足半秒时不报告', () => {
    const m = new LoadMeter(0);
    m.record(100, 1, 5, 1);
    expect(m.read(400)).toBeNull();
  });

  it('每步耗时和寻路耗时取窗口内总耗时 ÷ 总步数，实际倍速取模拟秒 ÷ 真实秒', () => {
    const m = new LoadMeter(0);
    for (let t = 100; t <= 1000; t += 100) m.record(t, 6, 36, 12); // 每 0.1 s 推进 6 步 = 0.6 s → 6×
    const r = m.read(1000)!;
    expect(r.stepMs).toBeCloseTo(6, 6);
    expect(r.routeMs).toBeCloseTo(2, 6);
    expect(r.actualSpeed).toBeCloseTo(6, 6);
  });

  it('窗口外的数据被丢弃；reset 后重新统计', () => {
    const m = new LoadMeter(0);
    m.record(100, 100, 1000, 0);
    m.record(1500, 10, 20, 0);
    expect(m.read(1600)!.stepMs).toBeCloseTo(2, 6);
    m.reset(1600);
    expect(m.read(1700)).toBeNull();
    expect(m.read(2200)!.stepMs).toBeNull();
  });
});
