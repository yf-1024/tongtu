import { describe, expect, it } from 'vitest';
import type { MassRoad } from '../../core/parcels/massing';
import { entranceSide } from './BuildingDetails';

const at = (x: number, y: number) => ({ x, y });
const block = (x: number, y: number, angle = 0) => ({ center: at(x, y), angle, width: 40, depth: 12 });

describe('entranceSide', () => {
  it('没路时没有入口侧', () => {
    expect(entranceSide(block(0, 0), [])).toBeNull();
  });

  it('取楼长边平行一侧的最近内部路', () => {
    const roads: MassRoad[] = [
      { a: at(-20, -10), b: at(20, -10), width: 5 },
      { a: at(-20, 30), b: at(20, 30), width: 5 },
    ];
    expect(entranceSide(block(0, 0), roads)).toBe(0);
    expect(entranceSide(block(0, 20), roads)).toBe(1);
  });

  it('楼转动后按楼的本地方向判断', () => {
    const roads: MassRoad[] = [{ a: at(10, -20), b: at(10, 20), width: 5 }];
    // 本地长边朝北（+y），本地 +z 朝东（+x）
    expect(entranceSide(block(0, 0, Math.PI / 2), roads)).toBe(0);
    expect(entranceSide(block(20, 0, Math.PI / 2), roads)).toBe(1);
  });

  it('楼端头的垂直路不算单元入口朝向', () => {
    const roads: MassRoad[] = [
      { a: at(8, -10), b: at(8, 10), width: 5 },
      { a: at(-20, -15), b: at(20, -15), width: 5 },
    ];
    expect(entranceSide(block(0, 0), roads)).toBe(0);
  });

  it('围合式侧楼的长边在 ±x 面', () => {
    const side = (x: number, y: number) => ({ center: at(x, y), angle: 0, width: 13, depth: 50 });
    const roads: MassRoad[] = [
      { a: at(-12, -25), b: at(-12, 25), width: 5 },
      { a: at(10, -25), b: at(10, 25), width: 5 },
      { a: at(-20, 0), b: at(20, 0), width: 5 },
    ];
    expect(entranceSide(side(0, 0), roads)).toBe(2);
    expect(entranceSide(side(-5, 0), roads)).toBe(3);
  });
});
