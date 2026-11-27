import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VEHICLE_MIX,
  VEHICLE_SPECS,
  VEHICLE_TYPE_COUNT,
  mixThresholds,
  pickVehicleType,
  setMixShare,
  uturnTypeMask,
  vehicleTypeName,
} from './vehicleTypes';

describe('掉头按车型（M5-P61）', () => {
  it('最小掉头半径：小客车 3、小货车 7、大型车 12、自行车 1；掩码只含半径够的车型', () => {
    expect(VEHICLE_SPECS.map((s) => s.minUturnRadius)).toEqual([3, 7, 12, 12, 1]);
    expect(uturnTypeMask(3)).toBe(0b10001);
    expect(uturnTypeMask(6)).toBe(0b10001);
    expect(uturnTypeMask(7)).toBe(0b10011);
    expect(uturnTypeMask(12 - 0.005)).toBe(0b11111);
    expect(uturnTypeMask(2)).toBe(0b10000);
    expect(uturnTypeMask(0.5)).toBe(0);
  });
});

describe('车型表', () => {
  it('大型车按 CJJ 37-2012 表 3.3.1（12 × 2.5 × 4.0 以内），小客车取常见量级 4.8 × 1.8 × 2.0', () => {
    expect(VEHICLE_SPECS).toHaveLength(VEHICLE_TYPE_COUNT);
    const [car, small, truck, bus] = VEHICLE_SPECS;
    expect([car!.length, car!.width, car!.height]).toEqual([4.8, 1.8, 2.0]);
    expect([truck!.length, truck!.width, truck!.height]).toEqual([12, 2.5, 4.0]);
    expect([bus!.length, bus!.width]).toEqual([12, 2.5]);
    expect(bus!.height).toBeLessThanOrEqual(4.0);
    expect(small!.length).toBe(6);
    expect(vehicleTypeName(2)).toBe('大货车');
    expect(vehicleTypeName(9)).toBe('未知');
  });

  it('默认组成和为 1，小客车最多', () => {
    expect(DEFAULT_VEHICLE_MIX.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(Math.max(...DEFAULT_VEHICLE_MIX)).toBe(DEFAULT_VEHICLE_MIX[0]);
  });
});

describe('按比例抽车型', () => {
  it('阈值按总和归一化；随机数落在对应区间；全 0 时都是小客车', () => {
    const t = mixThresholds([2, 1, 1, 0]);
    expect(Array.from(t)).toEqual([0.5, 0.75, 1, 1]);
    expect(pickVehicleType(t, 0)).toBe(0);
    expect(pickVehicleType(t, 0.49)).toBe(0);
    expect(pickVehicleType(t, 0.5)).toBe(1);
    expect(pickVehicleType(t, 0.9)).toBe(2);
    expect(pickVehicleType(t, 0.9999)).toBe(2);
    const zero = mixThresholds([0, 0, 0, 0]);
    expect(pickVehicleType(zero, 0.99)).toBe(0);
  });
});

describe('setMixShare', () => {
  it('其余车型按原比例分摊剩下的份额，总和保持 100', () => {
    const out = setMixShare([85, 7, 5, 3], 0, 40);
    expect(out[0]).toBe(40);
    expect(out.reduce((a, b) => a + b, 0)).toBe(100);
    // 7 : 5 : 3 → 28 : 20 : 12
    expect(out.slice(1)).toEqual([28, 20, 12]);
  });

  it('拖到 100 其余为 0；其余全为 0 时剩下的份额给小客车（拖的是小客车时给小货车）', () => {
    expect(setMixShare([85, 7, 5, 3], 2, 100)).toEqual([0, 0, 100, 0]);
    expect(setMixShare([100, 0, 0, 0], 2, 30)).toEqual([70, 0, 30, 0]);
    expect(setMixShare([100, 0, 0, 0], 0, 30)).toEqual([30, 70, 0, 0]);
    // 其余车型里有份额时仍按原比例分摊
    expect(setMixShare([0, 0, 100, 0], 0, 30)).toEqual([30, 0, 70, 0]);
  });

  it('取整的误差按最大余数法分配，任何拖动结果总和都是 100', () => {
    for (let i = 0; i < VEHICLE_TYPE_COUNT; i++) {
      for (let p = 0; p <= 100; p += 7) {
        const out = setMixShare([85, 7, 5, 3], i, p);
        expect(out.reduce((a, b) => a + b, 0)).toBe(100);
        expect(out.every((x) => Number.isInteger(x) && x >= 0)).toBe(true);
        expect(out[i]).toBe(p);
      }
    }
  });
});
