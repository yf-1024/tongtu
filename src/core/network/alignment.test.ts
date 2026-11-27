import { describe, expect, it } from 'vitest';
import {
  RADIUS_TOLERANCE,
  limitLevel,
  lowLimitText,
  rampCurveRadius,
  rampLineWarnings,
  rampMaxGrade,
  urbanCurveLength,
  urbanCurveRadius,
  urbanLineWarnings,
} from './alignment';

// 数值出处：CJJ 37-2012（2016 年版）表 6.2.2、6.2.3，JTG/T D21-2014 表 8.2.1、8.3.1，CJJ 152-2010 表 5.3.2-1、5.3.3-1；
// 摘录见 docs/standards/摘要/立交与匝道.md 第 4.3、4.4 节。

describe('线形规范查表', () => {
  it('城市道路圆曲线最小半径：CJJ 37 表 6.2.2 的设超高值（一般值 / 极限值）', () => {
    expect(urbanCurveRadius(20)).toEqual({ general: 40, limit: 20, speedKmh: 20 });
    expect(urbanCurveRadius(40)).toEqual({ general: 150, limit: 70, speedKmh: 40 });
    expect(urbanCurveRadius(80)).toEqual({ general: 400, limit: 250, speedKmh: 80 });
    expect(urbanCurveRadius(100)).toEqual({ general: 650, limit: 400, speedKmh: 100 });
  });

  it('城市道路平曲线最小长度：CJJ 37 表 6.2.3', () => {
    expect(urbanCurveLength(20)).toEqual({ general: 60, limit: 40, speedKmh: 20 });
    expect(urbanCurveLength(40)).toEqual({ general: 110, limit: 70, speedKmh: 40 });
    expect(urbanCurveLength(100)).toEqual({ general: 260, limit: 170, speedKmh: 100 });
  });

  it('不是表头速度时取不低于设计速度的一档；高于表头取最高档，低于表头取最低档', () => {
    expect(urbanCurveRadius(45).speedKmh).toBe(50);
    expect(urbanCurveLength(45)).toEqual({ general: 130, limit: 85, speedKmh: 50 });
    expect(urbanCurveRadius(120).speedKmh).toBe(100);
    expect(urbanCurveRadius(120).general).toBe(650);
    expect(urbanCurveLength(10).speedKmh).toBe(20);
  });

  it('匝道圆曲线最小半径：JTG/T D21 表 8.2.1，30～80 km/h 七档', () => {
    expect(rampCurveRadius(30, 'highway')).toEqual({ general: 30, limit: 25, speedKmh: 30 });
    expect(rampCurveRadius(40, 'highway')).toEqual({ general: 60, limit: 50, speedKmh: 40 });
    expect(rampCurveRadius(50, 'highway')).toEqual({ general: 100, limit: 80, speedKmh: 50 });
    expect(rampCurveRadius(80, 'highway')).toEqual({ general: 280, limit: 230, speedKmh: 80 });
    // 32 km/h 取 35 那一档（就高不就低、偏严）
    expect(rampCurveRadius(32, 'highway')).toEqual({ general: 40, limit: 35, speedKmh: 35 });
  });

  it('城市匝道圆曲线最小半径：CJJ 152 表 5.3.2-1，一般值取最大超高 4% 一行、极限值取 6% 一行', () => {
    expect(rampCurveRadius(20, 'city')).toEqual({ general: 15, limit: 15, speedKmh: 20 });
    expect(rampCurveRadius(30, 'city')).toEqual({ general: 35, limit: 30, speedKmh: 30 });
    expect(rampCurveRadius(40, 'city')).toEqual({ general: 60, limit: 55, speedKmh: 40 });
    expect(rampCurveRadius(60, 'city')).toEqual({ general: 145, limit: 130, speedKmh: 60 });
    expect(rampCurveRadius(80, 'city')).toEqual({ general: 280, limit: 255, speedKmh: 80 });
  });

  it('城市匝道最大纵坡：CJJ 152 表 5.3.3-1 一般地区，不分出入口和上下坡', () => {
    expect(rampMaxGrade(40, 'exit', 'city')).toEqual({ up: 8, down: 8, speedKmh: 40, code: 'city' });
    expect(rampMaxGrade(30, 'entry', 'city')).toEqual({ up: 8, down: 8, speedKmh: 30, code: 'city' });
    expect(rampMaxGrade(50, 'entry', 'city')).toEqual({ up: 7, down: 7, speedKmh: 50, code: 'city' });
    expect(rampMaxGrade(60, 'exit', 'city')).toEqual({ up: 6, down: 6, speedKmh: 60, code: 'city' });
    expect(rampMaxGrade(70, 'exit', 'city')).toEqual({ up: 5.5, down: 5.5, speedKmh: 70, code: 'city' });
    expect(rampMaxGrade(80, 'entry', 'city')).toEqual({ up: 5, down: 5, speedKmh: 80, code: 'city' });
  });

  it('匝道最大纵坡：JTG/T D21 表 8.3.1 的三档速度、出口入口、上坡下坡', () => {
    expect(rampMaxGrade(30, 'exit', 'highway')).toEqual({ up: 5, down: 4, speedKmh: 30, code: 'highway' });
    expect(rampMaxGrade(40, 'exit', 'highway')).toEqual({ up: 5, down: 4, speedKmh: 40, code: 'highway' });
    expect(rampMaxGrade(40, 'entry', 'highway')).toEqual({ up: 4, down: 5, speedKmh: 40, code: 'highway' });
    expect(rampMaxGrade(50, 'exit', 'highway')).toEqual({ up: 4, down: 3, speedKmh: 50, code: 'highway' });
    expect(rampMaxGrade(60, 'entry', 'highway')).toEqual({ up: 3, down: 4, speedKmh: 60, code: 'highway' });
    expect(rampMaxGrade(70, 'exit', 'highway')).toEqual({ up: 3, down: 3, speedKmh: 70, code: 'highway' });
    expect(rampMaxGrade(80, 'entry', 'highway')).toEqual({ up: 3, down: 3, speedKmh: 80, code: 'highway' });
  });
});

describe('规范对照的档位和提示句子', () => {
  const radius = { general: 150, limit: 70, speedKmh: 40 };

  it('等于一般值算通过；等于极限值算"低于一般值"；小于极限值才是"低于极限值"', () => {
    expect(limitLevel(150, radius)).toBe('ok');
    expect(limitLevel(149.9, radius)).toBe('general');
    expect(limitLevel(70, radius)).toBe('general');
    expect(limitLevel(69.9, radius)).toBe('limit');
  });

  it('低于一般值、低于极限值的措辞；不低于一般值不给句子', () => {
    expect(lowLimitText('最小半径', 120, 'm', radius)).toBe('最小半径 120.0 m，低于一般值 150 m（限速 40 km/h）');
    expect(lowLimitText('最小半径', 60, 'm', radius)).toBe('最小半径 60.0 m，低于极限值 70 m（限速 40 km/h）');
    expect(lowLimitText('最小半径', 200, 'm', radius)).toBeNull();
  });

  it('普通路：直线不查半径；半径、平曲线长度低于一般值各一句', () => {
    expect(urbanLineWarnings({ radius: null, length: 50, speedKmh: 40 })).toEqual([]);
    expect(urbanLineWarnings({ radius: 300, length: 300, speedKmh: 40 })).toEqual([]);
    expect(urbanLineWarnings({ radius: 100, length: 60, speedKmh: 40 })).toEqual([
      '最小半径 100.0 m，低于一般值 150 m（限速 40 km/h）',
      '平曲线长度 60.0 m，低于极限值 70 m（限速 40 km/h）',
    ]);
  });

  it('匝道：半径按匝道表；纵坡按行车方向的上坡、下坡分别对照', () => {
    expect(rampLineWarnings({ radius: 45, grade: 3, speedKmh: 40, kind: 'exit', code: 'highway' })[0]).toBe(
      '最小半径 45.0 m，低于极限值 50 m（限速 40 km/h），车速将降到约 38 km/h',
    );
    // 出口 3% 上坡没有超 5%；−5% 下坡超过 4%
    expect(rampLineWarnings({ radius: 100, grade: -5, speedKmh: 40, kind: 'exit', code: 'highway' })).toEqual([
      '纵坡 5.0%，超过出口下坡的 4%（限速 40 km/h）',
    ]);
    expect(rampLineWarnings({ radius: 100, grade: 4.5, speedKmh: 40, kind: 'entry', code: 'highway' })).toEqual([
      '纵坡 4.5%，超过入口上坡的 4%（限速 40 km/h），上坡车速将降到约 36 km/h',
    ]);
    expect(rampLineWarnings({ radius: 100, grade: 3, speedKmh: 40, kind: 'entry', code: 'highway' })).toEqual([]);
  });

  it('城市匝道：半径按 CJJ 152；纵坡只有一个最大值，同样的 5% 不报，超过 8% 才报', () => {
    expect(rampLineWarnings({ radius: 52, grade: 0, speedKmh: 40, kind: 'exit', code: 'city' })).toEqual(['最小半径 52.0 m，低于极限值 55 m（限速 40 km/h）']);
    expect(rampLineWarnings({ radius: 100, grade: -5, speedKmh: 40, kind: 'exit', code: 'city' })).toEqual([]);
    expect(rampLineWarnings({ radius: 100, grade: 8.5, speedKmh: 40, kind: 'entry', code: 'city' })).toEqual([
      '纵坡 8.5%，超过匝道最大纵坡的 8%（限速 40 km/h），上坡车速将降到约 38 km/h',
    ]);
  });
});

describe('半径对照的相对容差', () => {
  it('正好等于一般值的圆弧，采样最小半径略小一点（59.96 m）不报低于一般值；明显偏小仍报', () => {
    const l = urbanCurveRadius(40);
    expect(lowLimitText('最小半径', l.general - 0.04, 'm', l)).not.toBeNull();
    expect(lowLimitText('最小半径', l.general - 0.04, 'm', l, RADIUS_TOLERANCE)).toBeNull();
    expect(lowLimitText('最小半径', l.general * 0.95, 'm', l, RADIUS_TOLERANCE)).not.toBeNull();
  });
});
