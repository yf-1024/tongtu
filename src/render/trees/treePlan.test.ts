import { describe, expect, it } from 'vitest';
import { FLAT_GROUND } from '../../core/ground';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import type { Vec3 } from '../../core/math/types';
import { buildScenario } from '../../core/testing/scenarios';
import { RoadClearance, addSegmentFootprint, treesIn } from './treePlan';

function inside(poly: readonly Vec3[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

describe('treesIn', () => {
  it('同样的范围每次得到同样的树，且分块拼起来等于整块', () => {
    const clearance = new RoadClearance();
    const whole = treesIn(0, 0, 1024, 512, FLAT_GROUND, clearance);
    expect(whole.length).toBeGreaterThan(100);
    expect(treesIn(0, 0, 1024, 512, FLAT_GROUND, clearance)).toEqual(whole);
    const parts = [...treesIn(0, 0, 512, 512, FLAT_GROUND, clearance), ...treesIn(512, 0, 1024, 512, FLAT_GROUND, clearance)];
    expect(parts.length).toBe(whole.length);
  });

  it('占地圆内没有树，撤掉占地后原位置又有树', () => {
    const clearance = new RoadClearance();
    const before = treesIn(0, 0, 512, 512, FLAT_GROUND, clearance);
    const target = before[0]!;
    clearance.add(1, target.x, target.y, 5);
    const during = treesIn(0, 0, 512, 512, FLAT_GROUND, clearance);
    expect(during.every((t) => Math.hypot(t.x - target.x, t.y - target.y) > 5)).toBe(true);
    expect(during.length).toBeLessThan(before.length);
    clearance.remove(1);
    expect(treesIn(0, 0, 512, 512, FLAT_GROUND, clearance)).toEqual(before);
  });

  it('保留到远处的树排在前面', () => {
    const trees = treesIn(0, 0, 512, 512, FLAT_GROUND, new RoadClearance());
    const firstDropped = trees.findIndex((t) => !t.keepFar);
    expect(trees.slice(firstDropped).some((t) => t.keepFar)).toBe(false);
  });

  it('很宽的路段（主辅路组合路段约 70 m）外侧的车道和人行道上也没有树', () => {
    const net = buildScenario('mainSideRoad');
    const cache = new GeometryCache(net);
    const clearance = new RoadClearance();
    const strips: Vec3[][] = [];
    net.segmentIds().forEach((id, k) => {
      const g = cache.getSegment(id)!;
      addSegmentFootprint(g, FLAT_GROUND, (x, y, r) => clearance.add(k, x, y, r));
      for (const s of g.surfaces) strips.push([...s.left, ...[...s.right].reverse()]);
    });
    const trees = treesIn(-500, -300, 600, 300, FLAT_GROUND, clearance);
    expect(trees.filter((t) => strips.some((p) => inside(p, t.x, t.y)))).toEqual([]);
  });
});
