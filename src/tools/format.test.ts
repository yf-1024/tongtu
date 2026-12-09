import { describe, expect, it } from 'vitest';
import { bearingText, clearanceText, interchangeReading, lengthText, turnText } from './format';

describe('浮动标签数值写法', () => {
  it('长度同时写米和格', () => {
    expect(lengthText(200)).toBe('200 m（25 格）');
    expect(lengthText(12)).toBe('12 m（1.5 格）');
  });

  it('四个正方向直接写，其余写成偏角，角度不超过 90°', () => {
    expect(bearingText(0)).toBe('正北');
    expect(bearingText(359.7)).toBe('正北');
    expect(bearingText(90)).toBe('正东');
    expect(bearingText(180)).toBe('正南');
    expect(bearingText(270)).toBe('正西');
    expect(bearingText(30)).toBe('北偏东 30°');
    expect(bearingText(120)).toBe('南偏东 60°');
    expect(bearingText(200)).toBe('南偏西 20°');
    expect(bearingText(345)).toBe('北偏西 15°');
  });

  it('转角左转为正', () => {
    expect(turnText(30)).toBe('左转 30°');
    expect(turnText(-15)).toBe('右转 15°');
    expect(turnText(0.2)).toBe('直行');
  });
});

describe('interchangeReading', () => {
  const ic = (area: number, kind: 'hub' | 'general') => ({ segments: [], pieces: [], outline: [], area, kind });
  it('按类型对照 GB/T 51328 第 12.4.8 条，只显示数字，超过上限也不提示', () => {
    expect(interchangeReading(ic(96_000, 'hub'))).toMatchObject({ text: '立交占地 9.6 hm²（枢纽立交宜 8～12 hm²）', tone: 'info' });
    expect(interchangeReading(ic(130_000, 'hub')).tone).toBe('info');
    expect(interchangeReading(ic(70_000, 'general'))).toMatchObject({ text: '立交占地 7.0 hm²（一般立交宜 6～8 hm²）', tone: 'info' });
    expect(interchangeReading(ic(90_000, 'general')).tone).toBe('info');
    expect(interchangeReading(ic(80_400, 'general'))).toMatchObject({ text: '立交占地 8.0 hm²（一般立交宜 6～8 hm²）', tone: 'info' });
  });
});

describe('clearanceText', () => {
  it('四舍五入后不小于界限的不足值多写一位，看得出比界限小', () => {
    expect(clearanceText(4.96, 5)).toBe('4.96 m');
    expect(clearanceText(4.9, 5)).toBe('4.9 m');
    expect(clearanceText(5, 5)).toBe('5 m');
    expect(clearanceText(5.2, 5, 5.5)).toBe('5.2 m');
    expect(clearanceText(5.46, 5, 5.5)).toBe('5.46 m');
  });
});
