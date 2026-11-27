import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../core/math/types';
import { buildRoutePath, trimRoutePath } from './routePath';

// 选中车辆的路线折线（docs/modules/vehicle-render.md"选中车辆的路线"）。

const p = (x: number, y: number, z = 0): Vec3 => ({ x, y, z });

/** 各点到直线 y = 0（x 轴，面向 +x）的有向距离，右侧为正。 */
const rightOfXAxis = (q: Vec3) => -q.y;

describe('buildRoutePath', () => {
  it('方向为 0 的路段折线在中心线右侧，方向为 1 的在左侧（面向 start → end）', () => {
    const center = [p(0, 0), p(50, 0), p(100, 0)];
    const fwd = buildRoutePath([{ centerline: center, direction: 0, offset: 1.75 }]);
    expect(fwd.points.map((q) => q.x)).toEqual([0, 50, 100]);
    for (const q of fwd.points) expect(rightOfXAxis(q)).toBeCloseTo(1.75);
    const back = buildRoutePath([{ centerline: center, direction: 1, offset: -1.75 }]);
    expect(back.points.map((q) => q.x)).toEqual([100, 50, 0]);
    for (const q of back.points) expect(rightOfXAxis(q)).toBeCloseTo(-1.75);
  });

  it('两段之间的连接曲线两端与路段的切线方向一致；转弯时不经过路口节点', () => {
    // 西进口向东驶向路口 (0,0)，右转向南。南出口中心线按 start → end 由北向南排列。
    const legs = [
      { centerline: [p(-100, 0), p(-10, 0)], direction: 0, offset: 1.75 },
      { centerline: [p(0, -10), p(0, -100)], direction: 0, offset: 1.75 },
    ];
    const pts = buildRoutePath(legs).points;
    const a = pts.findIndex((q) => Math.abs(q.x + 10) < 1e-9 && Math.abs(q.y + 1.75) < 1e-9);
    const b = pts.findIndex((q) => Math.abs(q.x + 1.75) < 1e-9 && Math.abs(q.y + 10) < 1e-9);
    expect(a).toBe(1);
    expect(b).toBeGreaterThan(a + 2);
    const dir = (u: Vec3, w: Vec3) => {
      const l = Math.hypot(w.x - u.x, w.y - u.y);
      return { x: (w.x - u.x) / l, y: (w.y - u.y) / l };
    };
    // 曲线第一小段沿第一段的切向（+x），最后一小段沿第二段的切向（−y）
    const first = dir(pts[a]!, pts[a + 1]!);
    expect(first.x).toBeGreaterThan(0.99);
    const last = dir(pts[b - 1]!, pts[b]!);
    expect(last.y).toBeLessThan(-0.99);
    for (const q of pts) expect(Math.hypot(q.x, q.y)).toBeGreaterThan(5);

    // 左转：西进口向东，转向北。北出口中心线按 start → end 由南向北排列
    const left = buildRoutePath([
      { centerline: [p(-100, 0), p(-10, 0)], direction: 0, offset: 1.75 },
      { centerline: [p(0, 10), p(0, 100)], direction: 0, offset: 1.75 },
    ]).points;
    for (const q of left) expect(Math.hypot(q.x, q.y)).toBeGreaterThan(1);
  });

  it('延续节点处两段首尾重合：直接相接，重合的点只保留一个；方向为 1 的段平移后反向取点', () => {
    const path = buildRoutePath([
      { centerline: [p(0, 0), p(50, 0)], direction: 0, offset: 2 },
      { centerline: [p(50, 0), p(100, 0, 2)], direction: 0, offset: 2 },
      { centerline: [p(200, 0, 2), p(100, 0, 2)], direction: 1, offset: -2 },
    ]);
    expect(path.points).toEqual([p(0, -2), p(50, -2), p(100, -2, 2), p(200, -2, 2)]);
    expect(path.secondLegEnd).toBe(3);
  });
});

describe('trimRoutePath', () => {
  const path = buildRoutePath([
    { centerline: [p(0, 0), p(100, 0)], direction: 0, offset: 0 },
    { centerline: [p(120, 0), p(220, 0)], direction: 0, offset: 0 },
  ]);
  const tail = path.points.slice(path.points.findIndex((q) => q.x === 100));

  it('从车辆位置在折线上的投影开始', () => {
    expect(trimRoutePath(path, 30, -3.5)).toEqual([p(30, 0), ...tail]);
  });

  it('车还在路口里（第一段起点后方）时先接上车辆位置', () => {
    expect(trimRoutePath(path, -8, -2)).toEqual([p(-8, -2), p(0, 0), ...tail]);
  });

  it('投影正好落在折线的点上时不重复', () => {
    expect(trimRoutePath(path, 100, 2)).toEqual(tail);
  });
});
