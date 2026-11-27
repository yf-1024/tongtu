import { describe, expect, it } from 'vitest';
import { TRUCK_TYPES, VEHICLE_BUS, VEHICLE_SMALL_TRUCK, VEHICLE_TRUCK } from '../../core/vehicleTypes';
import { banSignParts } from './vehicleSignTextures';

describe('限行标志', () => {
  it('货车两种都禁不加辅助标志，只禁一种加"小型"/"大型"，大客车另立一块', () => {
    expect(banSignParts(TRUCK_TYPES)).toEqual([{ kind: 'truck', plate: null }]);
    expect(banSignParts(1 << VEHICLE_TRUCK)).toEqual([{ kind: 'truck', plate: '大型' }]);
    expect(banSignParts(1 << VEHICLE_SMALL_TRUCK)).toEqual([{ kind: 'truck', plate: '小型' }]);
    expect(banSignParts((1 << VEHICLE_TRUCK) | (1 << VEHICLE_BUS))).toEqual([
      { kind: 'truck', plate: '大型' },
      { kind: 'bus', plate: null },
    ]);
  });
});
