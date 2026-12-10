import { describe, expect, it } from 'vitest';
import { VEHICLE_SPECS } from '../../core/vehicleTypes';
import { SHADOW_OPACITY, createShadowGeometry } from './shadowModel';

const CAR = VEHICLE_SPECS[0]!;
const maxX = (length: number, width: number): number => {
  const g = createShadowGeometry(length, width);
  g.computeBoundingBox();
  return g.boundingBox!.max.x;
};

describe('车辆贴地阴影', () => {
  it('阴影随车型尺寸放大', () => {
    const big = VEHICLE_SPECS[2]!;
    expect(maxX(big.length, big.width)).toBeGreaterThan(maxX(CAR.length, CAR.width));
  });

  it('贴在车底平面上，以车底中心为原点', () => {
    const g = createShadowGeometry(CAR.length, CAR.width);
    g.computeBoundingBox();
    const b = g.boundingBox!;
    expect(b.min.y).toBe(0);
    expect(b.max.y).toBe(0);
    expect(b.min.x + b.max.x).toBeCloseTo(0, 5);
    expect(b.min.z + b.max.z).toBeCloseTo(0, 5);
  });

  it('中间半透明、往外变淡、外沿透明度为 0，三角形都朝上', () => {
    const g = createShadowGeometry(CAR.length, CAR.width);
    const pos = g.getAttribute('position');
    const col = g.getAttribute('color');
    expect(col.itemSize).toBe(4);
    g.computeBoundingBox();
    const half = { length: g.boundingBox!.max.x, width: g.boundingBox!.max.z };
    let outer = 0;
    for (let i = 0; i < pos.count; i++) {
      const a = col.getW(i);
      const onEdge =
        Math.abs(Math.abs(pos.getX(i)) - half.length) < 1e-5 || Math.abs(Math.abs(pos.getZ(i)) - half.width) < 1e-5;
      if (onEdge) {
        expect(a).toBe(0);
        outer++;
      }
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(SHADOW_OPACITY + 1e-6);
    }
    expect(outer).toBeGreaterThan(0);
    // 第 0 个顶点是中心
    expect(col.getW(0)).toBeCloseTo(SHADOW_OPACITY, 6);
    const idx = g.getIndex()!;
    for (let t = 0; t < idx.count; t += 3) {
      const [a, b, c] = [idx.getX(t), idx.getX(t + 1), idx.getX(t + 2)];
      const ux = pos.getX(b) - pos.getX(a);
      const uz = pos.getZ(b) - pos.getZ(a);
      const vx = pos.getX(c) - pos.getX(a);
      const vz = pos.getZ(c) - pos.getZ(a);
      // 法线的 y 分量 = u.z·v.x − u.x·v.z
      expect(uz * vx - ux * vz).toBeGreaterThan(0);
    }
  });
});
