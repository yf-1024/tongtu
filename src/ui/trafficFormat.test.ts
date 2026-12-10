import { describe, expect, it } from 'vitest';
import { commuteParts, commuteText, demandText, distanceText, hourMinSecText, minSecText, nearestStep, trendOf } from './trafficFormat';

describe('交通面板的数字格式', () => {
  it('出行率', () => {
    expect(demandText(60)).toBe('每分钟 60 次');
    expect(demandText(3000)).toBe('每分钟 3,000 次');
    expect(demandText(0)).toBe('不生成新车');
  });

  it('时间', () => {
    expect(minSecText(187.6)).toBe('3:07');
    expect(hourMinSecText(3727)).toBe('1:02:07');
    expect(hourMinSecText(0)).toBe('0:00:00');
  });

  it('剩余路程', () => {
    expect(distanceText(356.4)).toBe('356 m');
    expect(distanceText(999.7)).toBe('1.0 km');
    expect(distanceText(2345)).toBe('2.3 km');
  });

  it('最近的档位', () => {
    expect(nearestStep([0, 15, 30, 60], 60)).toBe(3);
    expect(nearestStep([0, 15, 30, 60], 40)).toBe(2);
  });
});

describe('概览页的数字格式', () => {
  it('通勤时间', () => {
    expect(commuteText(45)).toBe('45 秒');
    expect(commuteText(130)).toBe('2 分 10 秒');
    expect(commuteText(120)).toBe('2 分钟');
    expect(commuteText(850)).toBe('14 分钟');
    // 概览页结论块把数字和单位分开渲染，拼起来要和 commuteText 一致
    const partsText = (seconds: number) => commuteParts(seconds).map((p) => `${p.value} ${p.unit}`).join(' ');
    expect([45, 130, 120, 850].map(partsText)).toEqual(['45 秒', '2 分 10 秒', '2 分钟', '14 分钟']);
  });

  it('和 5 分钟前相比：变化在阈值内算差不多；通勤时间变大是变差，车速变大是好转', () => {
    expect(trendOf(0.5, 1, true)).toEqual({ tone: 'flat', arrow: '—' });
    expect(trendOf(5, 1, true)).toEqual({ tone: 'good', arrow: '▲' });
    expect(trendOf(5, 1, false)).toEqual({ tone: 'bad', arrow: '▲' });
    expect(trendOf(-5, 1, false)).toEqual({ tone: 'good', arrow: '▼' });
  });
});

describe('出行方式占比', () => {
  it('合计恰好 100', async () => {
    const { percentShares } = await import('./OverviewPage');
    expect(percentShares([148, 861, 6])).toEqual([14, 85, 1]);
    expect(percentShares([1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100);
  });
});
