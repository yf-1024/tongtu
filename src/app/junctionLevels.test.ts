import { describe, expect, it } from 'vitest';
import { isBusyLevel, levelOfDelay, levelStyle } from './junctionLevels';
import { CONGESTION_BANDS } from './trafficLayer';

describe('路口按延误分档', () => {
  it('按 HCM 的 10/20/35/55 秒分五档，分界值归较轻的一档', () => {
    expect([null, 10, 10.1, 20, 20.1, 35, 35.1, 55, 55.1].map(levelOfDelay)).toEqual([
      'unknown',
      'free',
      'smooth',
      'smooth',
      'light',
      'light',
      'medium',
      'medium',
      'heavy',
    ]);
  });

  it('五档的名称和颜色与路段路况档同一套；轻度拥堵及以上才进最堵路口列表', () => {
    const levels = ['free', 'smooth', 'light', 'medium', 'heavy'] as const;
    expect(levels.map((level) => levelStyle(level))).toEqual(CONGESTION_BANDS.map((band) => ({ label: band.label, color: band.color })));
    expect(levels.map(isBusyLevel)).toEqual([false, false, true, true, true]);
    expect(isBusyLevel(levelOfDelay(20))).toBe(false);
    expect(isBusyLevel(levelOfDelay(20.1))).toBe(true);
    expect(levelStyle('unknown')).toBeNull();
  });
});
