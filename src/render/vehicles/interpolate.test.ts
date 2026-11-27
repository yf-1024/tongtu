import { describe, expect, it } from 'vitest';
import type { VehicleSnapshot } from './VehicleSnapshot';
import { POSE_FLOATS, VehicleInterpolator, interpolationAlpha, lerpAngle, nextDisplayTime } from './interpolate';

interface Car {
  id: number;
  x: number;
  y: number;
  z?: number;
  h?: number;
  type?: number;
}

function snap(time: number, cars: Car[]): VehicleSnapshot {
  return {
    time,
    count: cars.length,
    id: (k) => cars[k]!.id,
    x: (k) => cars[k]!.x,
    y: (k) => cars[k]!.y,
    z: (k) => cars[k]!.z ?? 0,
    heading: (k) => cars[k]!.h ?? 0,
    type: (k) => cars[k]!.type ?? 0,
  };
}

function pose(it: VehicleInterpolator, id: number): number[] | null {
  for (let k = 0; k < it.count; k++) {
    if (it.ids[k] === id) return Array.from(it.poses.subarray(k * POSE_FLOATS, (k + 1) * POSE_FLOATS));
  }
  return null;
}

const DEG = Math.PI / 180;

describe('插值', () => {
  it('两份快照里车辆顺序不同时按编号对应', () => {
    const prev = snap(1, [
      { id: 7, x: 0, y: 0 },
      { id: 3, x: 100, y: 10, z: 2 },
    ]);
    const latest = snap(1.1, [
      { id: 3, x: 110, y: 20, z: 4 },
      { id: 7, x: 10, y: 0 },
    ]);
    const it = new VehicleInterpolator();
    it.update(prev, latest, 0.5);
    expect(it.count).toBe(2);
    expect(pose(it, 7)).toEqual([5, 0, 0, 0]);
    expect(pose(it, 3)).toEqual([105, 15, 3, 0]);
  });

  it('朝向跨过 ±180° 时走较小的夹角', () => {
    expect(lerpAngle(179 * DEG, -179 * DEG, 0.5)).toBeCloseTo(180 * DEG, 9);
    expect(lerpAngle(-179 * DEG, 179 * DEG, 0.25)).toBeCloseTo(-179.5 * DEG, 9);
    expect(lerpAngle(10 * DEG, 30 * DEG, 0.5)).toBeCloseTo(20 * DEG, 9);
    const it = new VehicleInterpolator();
    it.update(snap(0, [{ id: 1, x: 0, y: 0, h: 179 * DEG }]), snap(0.1, [{ id: 1, x: 0, y: 0, h: -179 * DEG }]), 0.5);
    expect(Math.abs(Math.cos(pose(it, 1)![3]!) + 1)).toBeLessThan(1e-6);
  });

  it('只在 latest 里的车 α < 1 时不画，α = 1 时画在 latest 的位置；只在 previous 里的车不画', () => {
    const prev = snap(0, [
      { id: 1, x: 0, y: 0 },
      { id: 2, x: 50, y: 50 },
    ]);
    const latest = snap(0.1, [
      { id: 9, x: 30, y: 40, z: 5, h: 1 },
      { id: 1, x: 1, y: 0 },
    ]);
    const it = new VehicleInterpolator();
    it.update(prev, latest, 0.3);
    expect(it.count).toBe(1);
    expect(pose(it, 2)).toBeNull();
    expect(pose(it, 9)).toBeNull();
    expect(pose(it, 1)![0]).toBeCloseTo(0.3, 6);
    it.update(prev, latest, 1);
    expect(it.count).toBe(2);
    expect(pose(it, 2)).toBeNull();
    expect(pose(it, 9)).toEqual([30, 40, 5, 1]);
    expect(pose(it, 1)).toEqual([1, 0, 0, 0]);
    // 只有一份快照时全部画出
    it.update(null, latest, 1);
    expect(it.count).toBe(2);
  });

  it('previous 不变时复用散列表，换了时重新对应；车辆变多时扩容', () => {
    const it = new VehicleInterpolator();
    const many = (t: number, dx: number, n: number, offset = 0) =>
      snap(t, Array.from({ length: n }, (_, i) => ({ id: n - 1 - i + offset, x: i + dx, y: 0 })));
    const a = many(0, 0, 10);
    const b = many(0.1, 1, 10);
    it.update(a, b, 0.5);
    expect(pose(it, 9)).toEqual([0.5, 0, 0, 0]);
    // 新的 previous 里编号相同、位置不同
    const c = many(0.2, 3, 500);
    it.update(b, c, 0.5);
    // b 里只有 10 辆，其余 490 辆刚驶入，α < 1 时不画
    expect(it.count).toBe(10);
    it.update(b, c, 1);
    expect(it.count).toBe(500);
    const big = many(0.3, 4, 500);
    it.update(c, big, 0.5);
    for (let id = 0; id < 500; id++) {
      const k = 499 - id;
      expect(pose(it, id)).toEqual([k + 3.5, 0, 0, 0]);
    }
  });

  it('显示时间：比 latest 晚，追上时停在 latest，落后时跳到 previous', () => {
    // 只有一份快照：取 latest 的时间
    expect(nextDisplayTime(0, 0.016, 1, null, 3)).toBe(3);
    // 在两份之间按真实时间 × 档位推进
    expect(nextDisplayTime(1.0, 0.02, 1, 1.0, 1.1)).toBeCloseTo(1.02, 12);
    expect(nextDisplayTime(1.0, 0.02, 4, 1.0, 1.1)).toBeCloseTo(1.08, 12);
    // 追上 latest 时停住，不超过
    expect(nextDisplayTime(1.09, 0.05, 1, 1.0, 1.1)).toBe(1.1);
    // 落后于 previous（刚开始，或一次推进了好几步）时跳到 previous
    expect(nextDisplayTime(0.2, 0.016, 1, 2.0, 2.1)).toBe(2.0);
    // 暂停：不动
    expect(nextDisplayTime(1.05, 0.016, 0, 1.0, 1.1)).toBe(1.05);
  });

  it('α：两份时间相同或只有一份时为 1', () => {
    expect(interpolationAlpha(1.05, 1.0, 1.1)).toBeCloseTo(0.5, 12);
    expect(interpolationAlpha(2, 2, 2)).toBe(1);
    expect(interpolationAlpha(2, null, 2)).toBe(1);
    const it = new VehicleInterpolator();
    it.update(snap(1, [{ id: 1, x: 0, y: 0 }]), snap(1, [{ id: 1, x: 8, y: 0 }]), interpolationAlpha(1, 1, 1));
    expect(pose(it, 1)).toEqual([8, 0, 0, 0]);
  });

  it('输出每辆车的车型，按编号对应时取 latest 里的', () => {
    const prev = snap(1, [
      { id: 1, x: 0, y: 0, type: 0 },
      { id: 2, x: 10, y: 0, type: 2 },
    ]);
    const latest = snap(1.1, [
      { id: 2, x: 11, y: 0, type: 2 },
      { id: 1, x: 1, y: 0, type: 0 },
      { id: 3, x: 5, y: 0, type: 3 },
    ]);
    const it = new VehicleInterpolator();
    it.update(prev, latest, 1);
    const types = new Map<number, number>();
    for (let k = 0; k < it.count; k++) types.set(it.ids[k]!, it.types[k]!);
    expect(types.get(1)).toBe(0);
    expect(types.get(2)).toBe(2);
    expect(types.get(3)).toBe(3);
  });
});
