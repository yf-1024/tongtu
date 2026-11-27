import { describe, expect, it } from 'vitest';
import { demandText, distanceText, hourMinSecText, minSecText, nearestStep } from './trafficFormat';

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
