import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../core/math/types';
import { GUIDE_FADE_FRACTION, GUIDE_HALF_PX, guideWindow } from './guideLine';

/** 正射投影：每米 k 像素。 */
const ortho =
  (k: number) =>
  (q: Vec2): { x: number; y: number } => ({ x: q.x * k, y: q.y * k });

describe('引导线只画吸附点附近一段', () => {
  it('每米 2 像素：前后各 75 m，两端渐隐，说明在画出的一段上', () => {
    const w = guideWindow({ from: { x: -1000, y: 10 }, to: { x: 1000, y: 10 } }, false, { x: 40, y: 10 }, ortho(2))!;
    expect(w.from.x).toBeCloseTo(40 - GUIDE_HALF_PX / 2, 6);
    expect(w.to.x).toBeCloseTo(40 + GUIDE_HALF_PX / 2, 6);
    expect(w.from.y).toBeCloseTo(10, 9);
    expect(w.fadeStart).toBeCloseTo((GUIDE_HALF_PX / 2) * GUIDE_FADE_FRACTION, 6);
    expect(w.fadeEnd).toBeCloseTo((GUIDE_HALF_PX / 2) * GUIDE_FADE_FRACTION, 6);
    expect(w.metersPerPixel).toBeCloseTo(0.5, 6);
    expect(w.labelAt.x).toBeGreaterThan(w.from.x);
    expect(w.labelAt.x).toBeLessThan(w.to.x);
    expect(w.labelAt.x).not.toBeCloseTo(40, 3);
  });

  it('虚线相位跟着整条线走：基准点不同、同一条直线上的同一段相位相同', () => {
    const p = { x: 40, y: 10 };
    const a = guideWindow({ from: { x: -1000, y: 10 }, to: { x: 1000, y: 10 } }, false, p, ortho(2))!;
    const b = guideWindow({ from: { x: -300, y: 10 }, to: { x: 900, y: 10 } }, false, p, ortho(2))!;
    expect(a.phase).toBeCloseTo(b.phase, 6);
  });

  it('射线在基准点截住，基准点那头不渐隐', () => {
    const w = guideWindow({ from: { x: 0, y: 0 }, to: { x: 500, y: 0 } }, true, { x: 20, y: 0 }, ortho(1))!;
    expect(w.from.x).toBeCloseTo(0, 9);
    expect(w.to.x).toBeCloseTo(20 + GUIDE_HALF_PX, 6);
    expect(w.fadeStart).toBe(0);
    // 说明放在可见部分较长的前方
    expect(w.labelAt.x).toBeGreaterThan(20);
  });

  it('透视下远侧每像素的米数更多：两侧在屏幕上仍各约 150 像素', () => {
    // 简单的透视：y 越大越远，屏幕坐标按 1/(1 + y/200) 缩小
    const persp = (q: Vec2) => {
      const s = 4 / (1 + q.y / 200);
      return { x: q.x * s, y: q.y * s };
    };
    const p = { x: 0, y: 100 };
    const w = guideWindow({ from: { x: 0, y: -1000 }, to: { x: 0, y: 1000 } }, false, p, persp)!;
    const c = persp(p);
    for (const end of [w.from, w.to]) {
      const e = persp(end);
      expect(Math.abs(Math.hypot(e.x - c.x, e.y - c.y) - GUIDE_HALF_PX)).toBeLessThan(3);
    }
    expect(w.to.y - p.y).toBeGreaterThan(p.y - w.from.y);
  });

  it('吸附点投影不到屏幕上、线退化时不画', () => {
    expect(guideWindow({ from: { x: 0, y: 0 }, to: { x: 10, y: 0 } }, false, { x: 5, y: 0 }, () => null)).toBeNull();
    expect(guideWindow({ from: { x: 0, y: 0 }, to: { x: 0, y: 0 } }, false, { x: 0, y: 0 }, ortho(1))).toBeNull();
  });
});
