import { describe, expect, it } from 'vitest';
import { departCurve, estimateTimes, freightCurve, gravityDecay, homeCurve, hourlyTrips, modeProbabilities, parkingTime, straightRoadTimes, throughCurve } from './tripModel';

describe('出行模型', () => {
  it('每小时出行量随建筑面积线性增加', () => {
    expect(hourlyTrips('office', 2000)).toBeCloseTo(2 * hourlyTrips('office', 1000));
    expect(hourlyTrips('residential', 0)).toBe(0);
  });

  it('时段曲线：通勤早高峰大于深夜，回家晚高峰大于早上，曲线在节点之间连续', () => {
    expect(departCurve('commute', 7.5)).toBeGreaterThan(departCurve('commute', 3));
    expect(homeCurve('office', 17.5)).toBeGreaterThan(homeCurve('office', 8));
    expect(freightCurve(10)).toBeGreaterThan(freightCurve(2));
    expect(throughCurve(8)).toBeGreaterThan(throughCurve(2));
    const a = departCurve('commute', 7.5);
    const b = departCurve('commute', 7.501);
    expect(Math.abs(a - b)).toBeLessThan(0.01);
  });

  it('方式概率：和为 1，不能用的方式为 0，用时越短概率越大', () => {
    const p = modeProbabilities({ walk: null, bike: 600, car: 300 });
    expect(p.walk).toBe(0);
    expect(p.bike + p.car).toBeCloseTo(1);
    expect(p.car).toBeGreaterThan(p.bike);
    expect(modeProbabilities({ walk: null, bike: null, car: null })).toEqual({ walk: 0, bike: 0, car: 0 });
  });

  it('距离近时步行比例高，距离远时开车优先', () => {
    const base = { walkInside: [20, 20] as const, parkingAtDestination: 60 };
    const near = modeProbabilities(estimateTimes({ ...base, road: straightRoadTimes(150) }));
    const far = modeProbabilities(estimateTimes({ ...base, road: straightRoadTimes(5000) }));
    expect(near.walk).toBeGreaterThan(far.walk);
    expect(near.walk).toBeGreaterThan(near.bike);
    expect(far.car).toBeGreaterThan(far.walk);
  });

  it('路上用时是 Infinity 的方式不能用', () => {
    const times = estimateTimes({ walkInside: [0, 0], parkingAtDestination: 60, road: { walk: 300, bike: Infinity, car: 100 } });
    expect(times.bike).toBeNull();
    expect(times.walk).not.toBeNull();
    expect(times.car).not.toBeNull();
  });

  it('重力衰减：用时越长越小，太近时不再升高，到不了为 0', () => {
    expect(gravityDecay('commute', 600)).toBeLessThan(gravityDecay('commute', 300));
    expect(gravityDecay('commute', 1)).toBe(gravityDecay('commute', 5));
    expect(gravityDecay('commute', Infinity)).toBe(0);
  });

  it('停车位少、出行多时停车时间更长，有上限', () => {
    expect(parkingTime(10, 100)).toBeGreaterThan(parkingTime(1000, 100));
    expect(parkingTime(0, 100)).toBeLessThan(1000);
  });
});
