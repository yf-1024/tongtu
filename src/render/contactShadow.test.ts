import { describe, expect, it } from 'vitest';
import { CONTACT_SHADOW_DIR, CONTACT_SHADOW_OPACITY, SMALL_OBJECT_SHADOW_LEAN, createContactShadowGeometry } from './contactShadow';
import { SUN_DIRECTION } from './sunShadow';

/** 顶点沿阴影方向、横向的分量。 */
function split(x: number, z: number): { along: number; across: number } {
  return {
    along: x * CONTACT_SHADOW_DIR.x + z * CONTACT_SHADOW_DIR.z,
    across: -x * CONTACT_SHADOW_DIR.z + z * CONTACT_SHADOW_DIR.x,
  };
}

describe('接触阴影', () => {
  it('朝太阳水平方向的相反数', () => {
    expect(CONTACT_SHADOW_DIR.y).toBe(0);
    expect(CONTACT_SHADOW_DIR.length()).toBeCloseTo(1, 9);
    const horizontal = Math.hypot(SUN_DIRECTION.x, SUN_DIRECTION.z);
    expect(CONTACT_SHADOW_DIR.x).toBeCloseTo(-SUN_DIRECTION.x / horizontal, 9);
    expect(CONTACT_SHADOW_DIR.z).toBeCloseTo(-SUN_DIRECTION.z / horizontal, 9);
  });

  it('贴在地面上，长轴朝太阳反方向偏出、拉长', () => {
    const length = 1.2;
    const width = 0.8;
    const g = createContactShadowGeometry(length, width);
    const pos = g.getAttribute('position');
    let maxAlong = -Infinity;
    let minAlong = Infinity;
    let maxAcross = 0;
    for (let i = 0; i < pos.count; i++) {
      expect(pos.getY(i)).toBe(0);
      const { along, across } = split(pos.getX(i), pos.getZ(i));
      maxAlong = Math.max(maxAlong, along);
      minAlong = Math.min(minAlong, along);
      maxAcross = Math.max(maxAcross, Math.abs(across));
    }
    // 外沿半长 length，中心朝反方向偏出 0.28 × length：前伸 1.28、后伸 0.72
    expect(maxAlong).toBeCloseTo(1.28 * length, 6);
    expect(minAlong).toBeCloseTo(-0.72 * length, 6);
    expect(maxAcross).toBeCloseTo(width, 6);
  });

  it('外沿尺寸随长宽放大', () => {
    const big = createContactShadowGeometry(2, 1.5);
    const small = createContactShadowGeometry(1, 0.75);
    for (const [g, k] of [
      [big, 2],
      [small, 1],
    ] as const) {
      const pos = g.getAttribute('position');
      let maxAcross = 0;
      for (let i = 0; i < pos.count; i++) maxAcross = Math.max(maxAcross, Math.abs(split(pos.getX(i), pos.getZ(i)).across));
      expect(maxAcross).toBeCloseTo(0.75 * k, 6);
    }
  });

  it('偏出倍数只改中心偏出，不改外沿尺寸', () => {
    const length = 0.6;
    const width = 0.4;
    const lean = SMALL_OBJECT_SHADOW_LEAN;
    expect(lean).toBeGreaterThan(1);
    const g = createContactShadowGeometry(length, width, lean);
    const pos = g.getAttribute('position');
    let maxAlong = -Infinity;
    let minAlong = Infinity;
    let maxAcross = 0;
    for (let i = 0; i < pos.count; i++) {
      const { along, across } = split(pos.getX(i), pos.getZ(i));
      maxAlong = Math.max(maxAlong, along);
      minAlong = Math.min(minAlong, along);
      maxAcross = Math.max(maxAcross, Math.abs(across));
    }
    // 外沿前伸 1 + 0.28 × lean、后伸 0.28 × lean − 1 倍半长；半宽不变
    expect(maxAlong).toBeCloseTo((1 + 0.28 * lean) * length, 6);
    expect(minAlong).toBeCloseTo((0.28 * lean - 1) * length, 6);
    expect(maxAcross).toBeCloseTo(width, 6);
    // 中心顶点也按倍数偏出：不偏出时是一块正下方的圆斑
    expect(split(pos.getX(0), pos.getZ(0)).along).toBeCloseTo(0.12 * lean * length, 6);
  });

  it('中心最暗、外沿透明、三角形朝上', () => {
    const length = 1.2;
    const width = 0.8;
    const g = createContactShadowGeometry(length, width);
    const pos = g.getAttribute('position');
    const col = g.getAttribute('color');
    expect(col.itemSize).toBe(4);
    expect(col.getW(0)).toBeCloseTo(CONTACT_SHADOW_OPACITY, 6);
    // 外沿一圈的透明度为 0，且落在偏出中心后的椭圆上
    let outer = 0;
    for (let i = 1; i < pos.count; i++) {
      const a = col.getW(i);
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(CONTACT_SHADOW_OPACITY + 1e-6);
      if (a !== 0) continue;
      outer++;
      const { along, across } = split(pos.getX(i), pos.getZ(i));
      expect(((along - 0.28 * length) / length) ** 2 + (across / width) ** 2).toBeCloseTo(1, 6);
    }
    expect(outer).toBeGreaterThan(0);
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
