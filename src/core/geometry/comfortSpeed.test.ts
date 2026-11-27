import { describe, expect, it } from 'vitest';
import { COMFORT_MIN_SPEED, combinedSpeeds, comfortSamples, curveComfortSpeed, gradeComfortSpeed, minComfortSpeeds, summarizeComfort } from './comfortSpeed';
import type { Polyline3 } from './types';

/** 以 step 米为间距采样的折线。 */
function polyline(length: number, at: (s: number) => { x: number; y: number; z: number }): Polyline3 {
  const points = [];
  const lengths = [];
  for (let s = 0; s <= length + 1e-9; s += 1) {
    points.push(at(s));
    lengths.push(s);
  }
  return { points, lengths };
}

const both = { forward: true, backward: true };

describe('舒适车速', () => {
  it('弯道：sqrt(2.5 × 半径)，有下限', () => {
    expect(curveComfortSpeed(100)).toBeCloseTo(Math.sqrt(250), 9);
    expect(curveComfortSpeed(0.5)).toBe(COMFORT_MIN_SPEED);
  });

  it('上坡：超过最大纵坡才降，按 限速 × 最大纵坡 ÷ 坡度；下坡、平路不降', () => {
    expect(gradeComfortSpeed(15, 6, 6)).toBe(Infinity);
    expect(gradeComfortSpeed(15, 12, 6)).toBeCloseTo(7.5, 9);
    expect(gradeComfortSpeed(15, -20, 6)).toBe(Infinity);
    expect(gradeComfortSpeed(15, 90, 6)).toBe(COMFORT_MIN_SPEED);
  });

  it('直路、平路：没有限制', () => {
    const s = comfortSamples(polyline(100, (t) => ({ x: t, y: 0, z: 0 })), 16, 6);
    expect(minComfortSpeeds(s)).toEqual({ curve: Infinity, grade: Infinity });
  });

  it('半径 40 m 的圆弧：每个采样点都是 sqrt(2.5 × 40) = 10 m/s', () => {
    const r = 40;
    const s = comfortSamples(polyline(100, (t) => ({ x: r * Math.sin(t / r), y: r * (1 - Math.cos(t / r)), z: 0 })), 16, 6);
    expect(s.count).toBe(11);
    for (let k = 0; k < s.count; k++) expect(s.curve[k]!).toBeCloseTo(10, 1);
  });

  it('只有一段是急弯：只有这一段的采样点低，其余是 Infinity', () => {
    // 前 100 m 直线，之后半径 30 m 的圆弧，再接直线
    const r = 30;
    const arc = (t: number) => ({ x: 100 + r * Math.sin(t / r), y: r * (1 - Math.cos(t / r)), z: 0 });
    const path = polyline(200, (t) => {
      if (t <= 100) return { x: t, y: 0, z: 0 };
      if (t <= 140) return arc(t - 100);
      const a = arc(40);
      const dir = { x: Math.cos(40 / r), y: Math.sin(40 / r) };
      return { x: a.x + dir.x * (t - 140), y: a.y + dir.y * (t - 140), z: 0 };
    });
    const s = comfortSamples(path, 16, 6);
    const speeds = combinedSpeeds(s);
    expect(speeds[0]).toBe(Infinity);
    expect(speeds[s.count - 1]).toBe(Infinity);
    expect(minComfortSpeeds(s).curve).toBeCloseTo(Math.sqrt(2.5 * 30), 0);
  });

  it('陡上坡降速，同样的坡反向走（下坡）不降', () => {
    const up = comfortSamples(polyline(100, (t) => ({ x: t, y: 0, z: 0.12 * t })), 16, 6);
    expect(minComfortSpeeds(up).grade).toBeCloseTo(8, 6);
    const down = comfortSamples(polyline(100, (t) => ({ x: t, y: 0, z: -0.12 * t })), 16, 6);
    expect(minComfortSpeeds(down).grade).toBe(Infinity);
  });

  it('太短（采样点不足 3 个）没有限制', () => {
    const s = comfortSamples(polyline(5, (t) => ({ x: t, y: 0, z: t })), 16, 6);
    expect(s.count).toBe(2);
    expect(minComfortSpeeds(s)).toEqual({ curve: Infinity, grade: Infinity });
  });

  it('路段摘要：双向路段取两个方向中陡坡限速较低的；不低于限速为 null', () => {
    const flat = summarizeComfort(polyline(100, (t) => ({ x: t, y: 0, z: 0 })), 16, 6, both);
    expect(flat).toEqual({ curveKmh: null, gradeKmh: null });
    // 12% 的坡：任一方向走都有一个方向是上坡，16 × 6 ÷ 12 = 8 m/s ≈ 29 km/h
    const slope = summarizeComfort(polyline(100, (t) => ({ x: t, y: 0, z: -0.12 * t })), 16, 6, both);
    expect(slope.gradeKmh).toBe(29);
    // 单向路段：只有下坡的方向，不降速
    const down = summarizeComfort(polyline(100, (t) => ({ x: t, y: 0, z: -0.12 * t })), 16, 6, { forward: true, backward: false });
    expect(down.gradeKmh).toBeNull();
    expect(slope.curveKmh).toBeNull();
  });
});
