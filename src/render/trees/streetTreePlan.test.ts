import { describe, expect, it } from 'vitest';
import { uturnSetting } from '../../core/geometry/constants';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { FLAT_GROUND } from '../../core/ground';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, buildScenario, v } from '../../core/testing/scenarios';
import { JUNCTION_CLEAR, SHRUB_SPACING, STREET_TREE_SPACING, streetPlantingFor } from './streetTreePlan';

describe('streetPlantingFor', () => {
  const net = new RoadNetwork();
  addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-4board-6' });
  addRoad(net, v(0, -200), v(0, 200), { cs: 'local-2' });
  const cache = new GeometryCache(net);
  const arterial = [...net.segmentIds()].filter((id) => net.getSegment(id)!.crossSectionId === 'arterial-4board-6');

  it('中央绿化带和宽人行道里有树，间距不小于规定值，路口端 20 m 内没有', () => {
    for (const id of arterial) {
      const g = cache.getSegment(id)!;
      const trees = streetPlantingFor(g, FLAT_GROUND).trees;
      expect(trees.length).toBeGreaterThan(10);
      // 中线上（y = 0）的绿化带树：到节点（原点）的距离
      const median = trees.filter((t) => Math.abs(t.y) < 0.1);
      expect(median.length).toBeGreaterThan(5);
      for (const t of median) expect(Math.abs(t.x)).toBeGreaterThanOrEqual(JUNCTION_CLEAR);
      const xs = median.map((t) => t.x).sort((a, b) => a - b);
      for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(STREET_TREE_SPACING - 1e-6);
    }
  });

  it('弯道两侧人行道的树数量相同、位置沿中心线对齐', () => {
    const n = new RoadNetwork();
    addRoad(n, v(-150, 0), v(150, 0), { cs: 'arterial-4board-6', control: v(0, 120) });
    const g = new GeometryCache(n).getSegment([...n.segmentIds()][0]!)!;
    const c = g.centerline.points;
    // 树到中心线的最近采样点序号，代表沿路位置
    const alongOf = (x: number, y: number): number => {
      let best = 0;
      let bd = Infinity;
      c.forEach((p, i) => {
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < bd) { bd = d; best = i; }
      });
      return g.stations[best]!;
    };
    const trees = streetPlantingFor(g, FLAT_GROUND).trees;
    const left = trees.filter((t) => sideOf(t) > 3).map((t) => alongOf(t.x, t.y));
    const right = trees.filter((t) => sideOf(t) < -3).map((t) => alongOf(t.x, t.y));
    function sideOf(t: { x: number; y: number }): number {
      let best = 0;
      let bd = Infinity;
      c.forEach((p, i) => {
        const d = Math.hypot(p.x - t.x, p.y - t.y);
        if (d < bd) { bd = d; best = i; }
      });
      const a = c[Math.max(0, best - 1)]!;
      const b = c[Math.min(c.length - 1, best + 1)]!;
      // 叉乘符号：正为路的左侧
      return ((b.x - a.x) * (t.y - c[best]!.y) - (b.y - a.y) * (t.x - c[best]!.x)) / Math.hypot(b.x - a.x, b.y - a.y);
    }
    expect(left.length).toBeGreaterThan(5);
    expect(right.length).toBe(left.length);
    left.sort((a, b) => a - b);
    right.sort((a, b) => a - b);
    left.forEach((s, i) => expect(Math.abs(s - right[i]!)).toBeLessThan(1.5));
  });

  it('没有绿化带和人行道不够宽的路没有树', () => {
    const n = new RoadNetwork();
    addRoad(n, v(-200, 0), v(200, 0), { cs: 'local-2' });
    const c = new GeometryCache(n);
    for (const id of n.segmentIds()) {
      const g = c.getSegment(id)!;
      const wide = g.surfaces.some((s) => s.element.kind === 'sidewalk' && s.element.width >= 3);
      const trees = streetPlantingFor(g, FLAT_GROUND).trees;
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
      expect(streetPlantingFor(g, FLAT_GROUND)).toEqual({ trees: [], shrubs: [] });
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('掉头开口前后 6 m 内的绿化带没有树，路段两个方向都一样', () => {
    const saved = uturnSetting.defaultEnabled;
    uturnSetting.defaultEnabled = true;
    try {
      const n = new RoadNetwork();
      addRoad(n, v(-300, 0), v(300, 0), { cs: 'arterial-4board-6' });
      addRoad(n, v(0, -200), v(0, 200), { cs: 'local-2' });
      const c = new GeometryCache(n);
      let checked = 0;
      for (const id of n.segmentIds()) {
        const g = c.getSegment(id)!;
        if (g.uturnZones.length === 0) continue;
        const trees = streetPlantingFor(g, FLAT_GROUND).trees.filter((t) => Math.abs(t.y) < 0.1);
        for (const z of g.uturnZones) {
          const xs = [z.far, z.near].map((i) => g.centerline.points[i]!.x);
          const lo = Math.min(...xs) - 6;
          const hi = Math.max(...xs) + 6;
          expect(trees.some((t) => t.x >= lo && t.x <= hi)).toBe(false);
          checked++;
        }
      }
      expect(checked).toBeGreaterThanOrEqual(2);
    } finally {
      uturnSetting.defaultEnabled = saved;
    }
  });

  it('中央绿化带的灌木连续种，路口端 20 m 内乔木留空的地方也有灌木', () => {
    for (const id of arterial) {
      const g = cache.getSegment(id)!;
      const { trees, shrubs } = streetPlantingFor(g, FLAT_GROUND);
      const median = shrubs.filter((t) => Math.abs(t.y) < 0.1);
      const xs = median.map((t) => Math.abs(t.x));
      expect(median.length).toBeGreaterThan(20);
      const treeXs = trees.filter((t) => Math.abs(t.y) < 0.1).map((t) => Math.abs(t.x));
      // 路口端：灌木比乔木多往路口靠近一段（乔木留空 JUNCTION_CLEAR，灌木只让出分隔带端头）
      expect(Math.min(...treeXs) - Math.min(...xs)).toBeGreaterThan(5);
      // 灌木比乔木密，同一排间距就是灌木间距（横道处断开除外）
      const sorted = median.map((t) => t.x).sort((a, b) => a - b);
      expect(Math.min(...sorted.slice(1).map((x, i) => x - sorted[i]!))).toBeGreaterThanOrEqual(SHRUB_SPACING - 1e-6);
    }
  });

  it('灌木不进掉头开口', () => {
    const saved = uturnSetting.defaultEnabled;
    uturnSetting.defaultEnabled = true;
    try {
      const n = new RoadNetwork();
      addRoad(n, v(-300, 0), v(300, 0), { cs: 'arterial-4board-6' });
      addRoad(n, v(0, -200), v(0, 200), { cs: 'local-2' });
      const c = new GeometryCache(n);
      let checked = 0;
      for (const id of n.segmentIds()) {
        const g = c.getSegment(id)!;
        for (const z of g.uturnZones) {
          const xs = [z.far, z.near].map((i) => g.centerline.points[i]!.x);
          const { shrubs } = streetPlantingFor(g, FLAT_GROUND);
          const inside = shrubs.filter((t) => Math.abs(t.y) < 0.1 && t.x >= Math.min(...xs) && t.x <= Math.max(...xs));
          expect(inside).toEqual([]);
          checked++;
        }
      }
      expect(checked).toBeGreaterThanOrEqual(2);
    } finally {
      uturnSetting.defaultEnabled = saved;
    }
  });
});
