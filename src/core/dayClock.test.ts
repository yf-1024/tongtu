import { describe, expect, it } from 'vitest';
import { DAY_SECONDS, DAY_SIM_SECONDS, advanceClock, clockText, parseClockText, periodAt, DAY_PERIODS } from './dayClock';

// 时钟走速（docs/design/sim-time.md"时钟走速"）：玩家看到的高峰长度和一天长度都由它定。

/** 按模拟步长 0.1 s 走 seconds 秒。 */
function walk(time: number, seconds: number): number {
  let t = time;
  for (let k = 0; k < Math.round(seconds / 0.1); k++) t = advanceClock(t, 0.1);
  return t;
}

describe('一天的时钟', () => {
  it('1 倍速一天 36 分钟，按 0.1 s 步长走完一天回到原时刻；两个高峰各 10 分钟', () => {
    expect(DAY_SIM_SECONDS).toBeCloseTo(36 * 60, 9);
    expect(walk(DAY_PERIODS[0]!.start * 3600, DAY_SIM_SECONDS)).toBeCloseTo(6 * 3600, 3);
    expect(walk(7 * 3600, 600)).toBeCloseTo(9 * 3600, 3);
    expect(walk(17 * 3600, 600)).toBeCloseTo(19 * 3600, 3);
  });

  it('跨过 24 点回到 0 点，0 点到 6 点按夜间走速', () => {
    // 夜间每游戏小时 0.5 分钟：23:00 走 60 s 到 1:00
    expect(advanceClock(23 * 3600, 60)).toBeCloseTo(3600, 6);
    expect(DAY_PERIODS[periodAt(3 * 3600)]!.name).toBe('夜间');
    expect(advanceClock(DAY_SECONDS - 1, 1)).toBeLessThan(DAY_SECONDS);
  });

  it('时刻写成两位钟点，整点累加误差不显示成前一分钟；URL 参数读"7:30"写法', () => {
    expect(clockText(7 * 3600 - 1e-7)).toBe('07:00');
    expect(clockText(17 * 3600 + 32 * 60 + 59)).toBe('17:32');
    expect(parseClockText('7:30')).toBe(7 * 3600 + 30 * 60);
    expect(parseClockText('07:05')).toBe(7 * 3600 + 5 * 60);
    expect(parseClockText('24:00')).toBeNull();
    expect(parseClockText('7')).toBeNull();
  });
});
