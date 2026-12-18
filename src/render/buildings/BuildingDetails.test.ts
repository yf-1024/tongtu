import { describe, expect, it } from 'vitest';
import type { MassRoad } from '../../core/parcels/massing';
import { entranceSide } from './BuildingDetails';

const at = (x: number, y: number) => ({ x, y });

describe('entranceSide', () => {
  it('没路时没有入口侧', () => {
    expect(entranceSide({ center: at(0, 0), angle: 0 }, [])).toBeNull();
  });

  it('取楼长边平行一侧的最近内部路', () => {
    const roads: MassRoad[] = [
      { a: at(-20, -10), b: at(20, -10), width: 5 },
      { a: at(-20, 30), b: at(20, 30), width: 5 },
    ];
    expect(entranceSide({ center: at(0, 0), angle: 0 }, roads)).toBe(1);
    expect(entranceSide({ center: at(0, 20), angle: 0 }, roads)).toBe(-1);
  });

  it('楼转动后按楼的本地方向判断', () => {
    const roads: MassRoad[] = [{ a: at(10, -20), b: at(10, 20), width: 5 }];
    // 本地长边朝北（+y），本地 +z 朝东（+x）
    expect(entranceSide({ center: at(0, 0), angle: Math.PI / 2 }, roads)).toBe(1);
    expect(entranceSide({ center: at(20, 0), angle: Math.PI / 2 }, roads)).toBe(-1);
  });

  it('楼端头的垂直路不算单元入口朝向', () => {
    const roads: MassRoad[] = [
      { a: at(8, -10), b: at(8, 10), width: 5 },
      { a: at(-20, -15), b: at(20, -15), width: 5 },
    ];
    expect(entranceSide({ center: at(0, 0), angle: 0 }, roads)).toBe(1);
  });
});
