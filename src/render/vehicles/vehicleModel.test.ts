import { describe, expect, it } from 'vitest';
import { VEHICLE_SPECS, VEHICLE_TYPE_COUNT } from '../../core/vehicleTypes';
import { createPersonGeometry } from '../pedestrians/personModel';
import { PAINT_WEIGHTS, createVehicleGeometry, paintHistogram } from './vehicleModel';

describe('车辆模型', () => {
  it('每种车型的颜色比例接近设定的权重', () => {
    const n = 100000;
    for (let t = 0; t < VEHICLE_TYPE_COUNT; t++) {
      const counts = paintHistogram(n, t);
      const total = PAINT_WEIGHTS[t]!.reduce((a, b) => a + b, 0);
      PAINT_WEIGHTS[t]!.forEach((w, i) => expect(Math.abs(counts[i]! / n - w / total)).toBeLessThan(0.01));
    }
  });

  it('模型原点在车底中心，长和宽等于车型表，高度不超过车型表', () => {
    for (let t = 0; t < VEHICLE_TYPE_COUNT; t++) {
      const spec = VEHICLE_SPECS[t]!;
      const g = createVehicleGeometry(t);
      g.computeBoundingBox();
      const b = g.boundingBox!;
      expect(b.max.x - b.min.x).toBeCloseTo(spec.length, 6);
      expect(b.max.z - b.min.z).toBeCloseTo(spec.width, 6);
      expect(b.min.y).toBeCloseTo(0, 6);
      expect(b.max.y).toBeLessThanOrEqual(spec.height + 1e-6);
      expect(b.max.y).toBeGreaterThan(spec.height * 0.7);
      expect(b.min.x + b.max.x).toBeCloseTo(0, 6);
    }
  });

  it('顶点数在上限内：同屏上万辆车、数万行人，每个模型多一块都按实例数成倍增加', () => {
    // 小客车、小货车、大货车、大客车、自行车
    const limits = [140, 190, 210, 210, 220];
    for (let t = 0; t < VEHICLE_TYPE_COUNT; t++) expect(createVehicleGeometry(t).getAttribute('position').count).toBeLessThanOrEqual(limits[t]!);
    // 行人：上衣、头、两条腿、两条手臂（袖子加手），8 块各 20 个顶点
    expect(createPersonGeometry().getAttribute('position').count).toBeLessThanOrEqual(160);
  });
});
