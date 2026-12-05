import { describe, expect, it } from 'vitest';
import { HIP_HEIGHT, PERSON_HEIGHT, createLegacyPersonGeometry, createPersonGeometry } from './personModel';

describe('行人模型', () => {
  it('两条腿的顶点都标了 legSide（+1、−1），脚底在 y = 0、裤腰在髋部，两腿分在两侧', () => {
    const g = createPersonGeometry();
    const pos = g.getAttribute('position');
    const sides = g.getAttribute('legSide');
    expect(sides.count).toBe(pos.count);
    let left = 0;
    let right = 0;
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
        left++;
        expect(z).toBeGreaterThan(0);
      } else {
        right++;
        expect(z).toBeLessThan(0);
      }
      minLegY = Math.min(minLegY, y);
      maxLegY = Math.max(maxLegY, y);
    }
    expect(body).toBeGreaterThan(0);
    expect(left).toBe(right);
    expect(left).toBeGreaterThan(0);
    expect(minLegY).toBe(0);
    expect(maxLegY).toBeCloseTo(HIP_HEIGHT, 5);
  });

  it('整高是身高；?look=off 的旧模型没有 legSide，腿还是一整块（顶点比现在少两条腿）', () => {
    const g = createPersonGeometry();
    const pos = g.getAttribute('position');
    let top = -Infinity;
    for (let i = 0; i < pos.count; i++) top = Math.max(top, pos.getY(i));
    expect(top).toBeCloseTo(PERSON_HEIGHT, 5);
    const legacy = createLegacyPersonGeometry();
    expect(legacy.getAttribute('legSide')).toBeUndefined();
    const lp = legacy.getAttribute('position');
    let low = Infinity;
    for (let i = 0; i < lp.count; i++) low = Math.min(low, lp.getY(i));
    expect(low).toBe(0);
    // 上衣、头、整块腿：3 块 × 5 个面 × 4 个顶点
    expect(lp.count).toBe(60);
    expect(pos.count).toBe(80);
  });
});
