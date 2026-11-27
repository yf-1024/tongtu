import { describe, expect, it } from 'vitest';
import { VEHICLE_BUS, VEHICLE_SMALL_TRUCK, VEHICLE_TRUCK } from '../core/vehicleTypes';
import { BANNABLE_TYPES, otherSpeedOptions, setBan } from './vehicleRuleOptions';

describe('按车型的面板选项', () => {
  it('"除小客车外"只列低于路段限速的档位', () => {
    expect(otherSpeedOptions(60)).toEqual([null, 20, 30, 40, 50]);
    expect(otherSpeedOptions(20)).toEqual([null]);
  });

  it('限行列出小货车、大货车、大客车、自行车，开关只改对应的位', () => {
    expect(BANNABLE_TYPES.map((t) => t.name)).toEqual(['小货车', '大货车', '大客车', '自行车']);
    let m = setBan(0, VEHICLE_TRUCK, true);
    m = setBan(m, VEHICLE_BUS, true);
    expect(m).toBe((1 << VEHICLE_TRUCK) | (1 << VEHICLE_BUS));
    expect(setBan(m, VEHICLE_TRUCK, false)).toBe(1 << VEHICLE_BUS);
    expect(setBan(m, VEHICLE_SMALL_TRUCK, false)).toBe(m);
  });
});
