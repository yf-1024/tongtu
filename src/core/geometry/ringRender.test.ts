import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../network/RoadNetwork';
import { buildScenario } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import type { JunctionGeometry } from './types';

// 环岛的画面（docs/modules/roundabout-render.md）：测试场景 roundabout 是 2 车道环岛，中心岛半径 20 m，4 条臂。

function setup(): { net: RoadNetwork; cache: GeometryCache; nodes: JunctionGeometry[]; center: { x: number; y: number } } {
  const net = buildScenario('roundabout');
  const cache = new GeometryCache(net);
  const ids = net.segmentIds().filter((id) => net.getSegment(id)!.ring);
  const ring = net.getSegment(ids[0]!)!.ring!;
  const nodes = net
    .nodeIds()
    .map((id) => cache.getJunction(id)!)
    .filter((j) => j.kind === 'junction' && j.arms.length === 3);
  return { net, cache, nodes, center: ring.center };
}

describe('环岛画面', () => {
  it('每条臂的人行横道离环道车行道边缘不小于 6 m（环道车行道外缘半径 = 中心岛半径 + 红线宽 − 人行道宽）', () => {
    const { nodes, center } = setup();
    expect(nodes).toHaveLength(4);
    const edgeRadius = 20 + 12 - 3.3;
    for (const j of nodes) {
      const crosswalk = j.markings.filter((m) => m.kind === 'crosswalk');
      expect(crosswalk.length).toBeGreaterThan(0);
      const nearest = Math.min(...crosswalk.flatMap((m) => m.points.map((p) => Math.hypot(p.x - center.x, p.y - center.y))));
      expect(nearest).toBeGreaterThanOrEqual(edgeRadius + 6 - 0.01);
    }
  });

  it('每条臂在横道和环道之间画分向岛导流线，环岛路口补中心岛边缘绿化带', () => {
    const { nodes } = setup();
    for (const j of nodes) {
      expect(j.markings.filter((m) => m.kind === 'gore-outline')).toHaveLength(1);
      expect(j.islandStrip!.polygon.length).toBeGreaterThan(4);
    }
  });

  it('环道路段没有导向箭头，同向车道分界不画实线（整条都是虚线）', () => {
    const { net, cache } = setup();
    for (const id of net.segmentIds().filter((s) => net.getSegment(s)!.ring)) {
      const g = cache.getSegment(id)!;
      expect(g.laneArrows).toHaveLength(0);
      const dividers = g.markings.filter((m) => m.kind === 'lane-divider');
      expect(dividers.length).toBeGreaterThan(1);
      // 虚线每段 ≤ 6 m；实线会是贯通到端口的一整条
      for (const m of dividers) {
        const len = m.points.reduce((s, p, k) => (k === 0 ? 0 : s + Math.hypot(p.x - m.points[k - 1]!.x, p.y - m.points[k - 1]!.y)), 0);
        expect(len).toBeLessThan(6.5);
      }
    }
  });
});
