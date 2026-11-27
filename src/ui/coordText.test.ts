import { describe, expect, it } from 'vitest';
import { coordText } from './coordText';

describe('状态栏坐标', () => {
  it('米数向下取整，与格坐标一致', () => {
    expect(coordText({ x: 5.7, y: -120.3 })).toBe('x 5 m · y −121 m（0, −16 格）');
    expect(coordText({ x: 7.9, y: 8 })).toBe('x 7 m · y 8 m（0, 1 格）');
    expect(coordText({ x: -0.2, y: -8.5 })).toBe('x −1 m · y −9 m（−1, −2 格）');
  });

  it('光标不在画布上', () => {
    expect(coordText(null)).toBe('x — · y —');
  });
});
