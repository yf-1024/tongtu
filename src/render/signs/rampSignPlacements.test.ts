import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { buildScenario } from '../../core/testing/scenarios';
import { rampSignPlacement } from './rampSignPlacements';

// 出口预告、注意合流标志的立柱在行车方向右侧的路外（docs/modules/junction-signs.md"出入口标志"）。

describe('出入口标志的立柱位置', () => {
  const cache = new GeometryCache(buildScenario('rampPair'));
  const placements = cache.rampSigns().map((s) => rampSignPlacement(s, cache.getSegment(s.segmentId)));

  it('每个标志都求得到立柱位置', () => {
    expect(placements.length).toBeGreaterThanOrEqual(2);
    expect(placements.every((p) => p !== null)).toBe(true);
  });

  it('立柱在路面外：离路段中心线比横断面外缘更远，且在行驶方向右侧', () => {
    for (const p of placements) {
      const { sign, base } = p!;
      const g = cache.getSegment(sign.segmentId)!;
      // 路段中心线在标志弧长处的点和切向
      let i = 0;
      while (i < g.stations.length - 2 && g.stations[i + 1]! < sign.station) i++;
      const a = g.centerline.points[i]!;
      const b = g.centerline.points[i + 1]!;
      const tx = (b.x - a.x) * (sign.direction === 'forward' ? 1 : -1);
      const ty = (b.y - a.y) * (sign.direction === 'forward' ? 1 : -1);
      const cross = tx * (base.y - a.y) - ty * (base.x - a.x);
      expect(cross).toBeLessThan(0);
      const outer = g.surfaces[g.surfaces.length - 1]!;
      const edge = outer.right[i]!;
      expect(Math.hypot(base.x - a.x, base.y - a.y)).toBeGreaterThan(Math.hypot(edge.x - a.x, edge.y - a.y) - 1e-6);
    }
  });
});

describe('左侧出入口的标志', () => {
  const cache = new GeometryCache(buildScenario('leftRamp'));
  const signs = cache.rampSigns();

  it('出口预告和注意合流都标为左侧，立柱在行驶方向左侧', () => {
    expect(signs.some((s) => s.kind === 'exit')).toBe(true);
    expect(signs.some((s) => s.kind === 'merge')).toBe(true);
    for (const sign of signs) {
      expect(sign.left).toBe(true);
      const p = rampSignPlacement(sign, cache.getSegment(sign.segmentId))!;
      const g = cache.getSegment(sign.segmentId)!;
      let i = 0;
      while (i < g.stations.length - 2 && g.stations[i + 1]! < sign.station) i++;
      const a = g.centerline.points[i]!;
      const b = g.centerline.points[i + 1]!;
      const tx = (b.x - a.x) * (sign.direction === 'forward' ? 1 : -1);
      const ty = (b.y - a.y) * (sign.direction === 'forward' ? 1 : -1);
      expect(tx * (p.base.y - a.y) - ty * (p.base.x - a.x)).toBeGreaterThan(0);
    }
  });
});
