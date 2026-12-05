import { describe, expect, it } from 'vitest';
import { HIP_HEIGHT, PERSON_HEIGHT, SHOULDER_HEIGHT, TORSO_HALF, createLegacyPersonGeometry, createPersonGeometry } from './personModel';

describe('行人模型', () => {
  it('两条腿的顶点都标了 legSide（+1、−1），脚底在 y = 0、裤腰在髋部，两腿分在两侧', () => {
    const g = createPersonGeometry();
    const pos = g.getAttribute('position');
    const sides = g.getAttribute('legSide');
    expect(sides.count).toBe(pos.count);
    let positive = 0;
    let negative = 0;
    let body = 0;
    let minLegY = Infinity;
    let maxLegY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const side = sides.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (side === 0) {
        body++;
        continue;
      }
      expect(Math.abs(side)).toBe(1);
      if (side > 0) {
        positive++;
        expect(z).toBeGreaterThan(0);
      } else {
        negative++;
        expect(z).toBeLessThan(0);
      }
      minLegY = Math.min(minLegY, y);
      maxLegY = Math.max(maxLegY, y);
    }
    expect(body).toBeGreaterThan(0);
    expect(positive).toBe(negative);
    expect(positive).toBeGreaterThan(0);
    expect(minLegY).toBe(0);
    expect(maxLegY).toBeCloseTo(HIP_HEIGHT, 5);
  });

  it('整高是身高；?look=off 的旧模型没有 legSide、armSide，腿还是一整块', () => {
    const g = createPersonGeometry();
    const pos = g.getAttribute('position');
    let top = -Infinity;
    for (let i = 0; i < pos.count; i++) top = Math.max(top, pos.getY(i));
    expect(top).toBeCloseTo(PERSON_HEIGHT, 5);
    const legacy = createLegacyPersonGeometry();
    expect(legacy.getAttribute('legSide')).toBeUndefined();
    expect(legacy.getAttribute('armSide')).toBeUndefined();
    const lp = legacy.getAttribute('position');
    let low = Infinity;
    for (let i = 0; i < lp.count; i++) low = Math.min(low, lp.getY(i));
    expect(low).toBe(0);
    // 上衣、头、整块腿：3 块 × 5 个面 × 4 个顶点
    expect(lp.count).toBe(60);
    expect(legacy.getIndex()!.count).toBe(90);
    // 上衣、头、两条腿、两条手臂（袖子加手）：8 块 × 5 个面 × 4 个顶点
    expect(pos.count).toBe(160);
    expect(g.getIndex()!.count).toBe(240);
  });

  it('手臂在身体两侧、从肩垂到髋部以下：顶点标 armSide（+1、−1），腿的顶点不标', () => {
    const g = createPersonGeometry();
    const pos = g.getAttribute('position');
    const arms = g.getAttribute('armSide');
    const legs = g.getAttribute('legSide');
    expect(arms.count).toBe(pos.count);
    let positive = 0;
    let negative = 0;
    let top = -Infinity;
    let bottom = Infinity;
    let inner = Infinity;
    let outer = 0;
    for (let i = 0; i < pos.count; i++) {
      const side = arms.getX(i);
      if (side === 0) continue;
      expect(Math.abs(side)).toBe(1);
      expect(legs.getX(i)).toBe(0);
      const y = pos.getY(i);
      const z = Math.abs(pos.getZ(i));
      if (side > 0) {
        positive++;
        expect(pos.getZ(i)).toBeGreaterThan(0);
      } else {
        negative++;
        expect(pos.getZ(i)).toBeLessThan(0);
      }
      top = Math.max(top, y);
      bottom = Math.min(bottom, y);
      inner = Math.min(inner, z);
      outer = Math.max(outer, z);
    }
    // 内沿压进上衣（重叠防缝），外沿伸到上衣侧面之外
    expect(inner).toBeLessThan(TORSO_HALF);
    expect(outer).toBeGreaterThan(TORSO_HALF);
    expect(positive).toBe(negative);
    expect(positive).toBeGreaterThan(0);
    // 顶到肩、手垂到髋部以下（大腿上部）
    expect(top).toBeGreaterThan(SHOULDER_HEIGHT);
    expect(top).toBeLessThanOrEqual(SHOULDER_HEIGHT + 0.05);
    expect(bottom).toBeLessThan(HIP_HEIGHT - 0.05);
    expect(bottom).toBeGreaterThan(0);
  });
});
