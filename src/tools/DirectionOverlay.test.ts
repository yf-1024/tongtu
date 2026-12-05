import { type BufferGeometry, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { Vec2, Vec3 } from '../core/math/types';
import { fromThree, fromThreeXY } from '../render/coords';
import { directionGeometry } from './DirectionOverlay';

// 编辑模式的方向指示（issue #247）：箭头沿路段的 start → end 指（东西向、南北向、反向的路段都要对），
// 几何贴着路面、不越出一个箭头宽，没有选中时不画。

const v = (x: number, y: number, z = 0): Vec3 => ({ x, y, z });
const edge = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

/** 直路中心线：从 from 到 to 等分采样。 */
function straight(from: Vec3, to: Vec3, steps = 12): { points: Vec3[] } {
  const points: Vec3[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    points.push(v(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, from.z + (to.z - from.z) * t));
  }
  return { points };
}

function pointsOf(geometry: BufferGeometry): Vec3[] {
  const position = geometry.getAttribute('position');
  const v3 = new Vector3();
  const out: Vec3[] = [];
  for (let i = 0; i < position.count; i++) out.push(fromThree(v3.fromBufferAttribute(position, i)));
  return out;
}

/** 箭头三角形：最短一条边是底边（6.4 m），色带三角形的最短边只有 1.6 m。返回尖端和底边中点。 */
function arrowsOf(geometry: BufferGeometry): { tip: Vec2; base: Vec2 }[] {
  const position = geometry.getAttribute('position');
  const v3 = new Vector3();
  const point = (i: number): Vec2 => fromThreeXY(v3.fromBufferAttribute(position, i));
  const out: { tip: Vec2; base: Vec2 }[] = [];
  for (let i = 0; i + 2 < position.count; i += 3) {
    const pairs: [Vec2, Vec2, Vec2][] = [
      [point(i), point(i + 1), point(i + 2)],
      [point(i + 1), point(i + 2), point(i)],
      [point(i + 2), point(i), point(i + 1)],
    ];
    pairs.sort((a, b) => edge(a[0], a[1]) - edge(b[0], b[1]));
    const [p, q, r] = pairs[0]!;
    if (edge(p, q) < 3) continue;
    out.push({ tip: r, base: { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } });
  }
  return out;
}

/** 每个箭头都指 from → to 的方向：尖端在底边中点前方一个箭头长。 */
function expectArrowsPoint(geometry: BufferGeometry, from: Vec2, to: Vec2): void {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const arrows = arrowsOf(geometry);
  expect(arrows.length).toBeGreaterThanOrEqual(4);
  for (const { tip, base } of arrows) expect(((tip.x - base.x) * dx + (tip.y - base.y) * dy) / length).toBeGreaterThan(5);
}

describe('选中路段的方向指示', () => {
  it('箭头指 start → end：东西向向东、南北向向北，反向的路段跟着反向', () => {
    const cases: [string, Vec3, Vec3][] = [
      ['东西向', v(0, 0), v(120, 0)],
      ['南北向', v(0, 0), v(0, 120)],
      ['反向的南北向', v(0, 120), v(0, 0)],
    ];
    for (const [name, from, to] of cases) {
      const geometry = directionGeometry([straight(from, to)]);
      expect(geometry, name).not.toBeNull();
      expectArrowsPoint(geometry!, from, to);
    }
  });

  it('几何贴在路面上：落在中心线两侧一个箭头宽以内，高出路面一点，不越出路段两端', () => {
    const geometry = directionGeometry([straight(v(0, 0, 2), v(120, 0, 2))])!;
    const points = pointsOf(geometry);
    expect(points.length).toBeGreaterThan(0);
    // 顶点是 float32，比较留 1e-4 的余量
    for (const p of points) {
      expect(Math.abs(p.y)).toBeLessThanOrEqual(3.2 + 1e-4);
      expect(p.x).toBeGreaterThanOrEqual(-1e-4);
      expect(p.x).toBeLessThanOrEqual(120 + 1e-4);
      expect(p.z).toBeCloseTo(2.18, 5);
    }
  });

  it('没有选中路段时不画', () => {
    expect(directionGeometry([])).toBeNull();
    expect(directionGeometry([{ points: [v(0, 0)] }])).toBeNull();
  });
});
