import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { FLAT_GROUND } from '../../core/ground';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, buildScenario, v } from '../../core/testing/scenarios';
import { JUNCTION_CLEAR, STREET_TREE_SPACING, streetTreesFor } from './streetTreePlan';

describe('streetTreesFor', () => {
  const net = new RoadNetwork();
  addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-4board-6' });
  addRoad(net, v(0, -200), v(0, 200), { cs: 'local-2' });
  const cache = new GeometryCache(net);
  const arterial = [...net.segmentIds()].filter((id) => net.getSegment(id)!.crossSectionId === 'arterial-4board-6');

  it('中央绿化带和宽人行道里有树，间距不小于规定值，路口端 20 m 内没有', () => {
    for (const id of arterial) {
      const g = cache.getSegment(id)!;
      const trees = streetTreesFor(g, FLAT_GROUND);
      expect(trees.length).toBeGreaterThan(10);
      // 中线上（y = 0）的绿化带树：到节点（原点）的距离
      const median = trees.filter((t) => Math.abs(t.y) < 0.1);
      expect(median.length).toBeGreaterThan(5);
      for (const t of median) expect(Math.abs(t.x)).toBeGreaterThanOrEqual(JUNCTION_CLEAR);
      const xs = median.map((t) => t.x).sort((a, b) => a - b);
      for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(STREET_TREE_SPACING - 1e-6);
    }
  });

  it('没有绿化带和人行道不够宽的路没有树', () => {
    const n = new RoadNetwork();
    addRoad(n, v(-200, 0), v(200, 0), { cs: 'local-2' });
    const c = new GeometryCache(n);
    for (const id of n.segmentIds()) {
      const g = c.getSegment(id)!;
      const wide = g.surfaces.some((s) => s.element.kind === 'sidewalk' && s.element.width >= 3);
      const trees = streetTreesFor(g, FLAT_GROUND);
      expect(wide ? trees.length > 0 : trees.length === 0).toBe(true);
    }
  });

  it('高架桥面上的路段没有树', () => {
    const n = buildScenario('doubleDeck');
    const c = new GeometryCache(n);
    let checked = 0;
    for (const id of n.segmentIds()) {
      const g = c.getSegment(id)!;
      if (!g.surfaces.every((s) => s.left.every((p) => p.z > 3))) continue;
      expect(streetTreesFor(g, FLAT_GROUND)).toEqual([]);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });
});
