import { describe, expect, it } from 'vitest';
import { buildScenario } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { RAMP_ARROW_SPACING } from './rampArrows';
import type { LaneArrow, Polyline3, SegmentGeometry } from './types';

// 出入口变速车道里的导向箭头（docs/modules/ramp-geometry.md"出入口导向箭头"）。场景 rampPair：单幅快速路向东，先出口后入口。

const net = buildScenario('rampPair');
const cache = new GeometryCache(net);
const segments = net.segmentIds().map((id) => cache.getSegment(id)!);
const withAux = (role: 'decel' | 'accel') => segments.find((g) => g.aux.some((a) => a.role === role))!;

/** 点到折线（取各顶点）最近距离。 */
function distanceToPath(path: Polyline3, p: { x: number; y: number }): number {
  let best = Infinity;
  for (let i = 0; i + 1 < path.points.length; i++) {
    const a = path.points[i]!;
    const b = path.points[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const u = len2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u));
  }
  return best;
}

function arrowsOf(g: SegmentGeometry, shape: string): LaneArrow[] {
  return g.laneArrows.filter((a) => a.shape === shape);
}

describe('出入口变速车道的导向箭头', () => {
  it('减速车道：右转箭头都在变道窗口内、顺序排开，不出车道', () => {
    const g = withAux('decel');
    const aux = g.aux.find((a) => a.role === 'decel')!;
    const arrows = arrowsOf(g, 'right').filter((a) => a.laneIndex === aux.laneIndex);
    expect(arrows.length).toBeGreaterThanOrEqual(2);
    const lane = g.lanes[aux.laneIndex]!;
    arrows.forEach((a, i) => {
      expect(a.tailStation).toBeGreaterThanOrEqual(aux.changeFrom - 1e-9);
      expect(a.tipStation).toBeLessThanOrEqual(aux.changeTo + 1e-9);
      if (i > 0) expect(a.tailStation - arrows[i - 1]!.tailStation).toBeLessThanOrEqual(RAMP_ARROW_SPACING + 1e-9);
      for (const p of a.points) expect(distanceToPath(lane.path, p)).toBeLessThan(lane.width / 2);
    });
  });

  it('加速车道：向左合流箭头在变道窗口内，最多 3 个，间隔 50 m', () => {
    const g = withAux('accel');
    const aux = g.aux.find((a) => a.role === 'accel')!;
    const arrows = arrowsOf(g, 'left');
    expect(arrows.length).toBeGreaterThanOrEqual(2);
    expect(arrows.length).toBeLessThanOrEqual(3);
    arrows.forEach((a, i) => {
      expect(a.laneIndex).toBe(aux.laneIndex);
      expect(a.tipStation).toBeLessThanOrEqual(aux.changeTo + 1e-9);
      if (i > 0) expect(a.tailStation - arrows[i - 1]!.tailStation).toBeCloseTo(RAMP_ARROW_SPACING, 6);
    });
  });

  it('出口主线：减速车道渐变段起点画直行加右转箭头，在最右侧基本车道里', () => {
    const g = withAux('decel');
    const arrows = arrowsOf(g, 'straight-right');
    expect(arrows.length).toBeGreaterThanOrEqual(1);
    const firstAux = g.aux[0]!.laneIndex;
    const rightmost = g.lanes.slice(0, firstAux).reduce((a, b) => (b.offset > a.offset ? b : a));
    for (const a of arrows) {
      expect(a.laneIndex).toBe(rightmost.laneIndex);
      for (const p of a.points) expect(distanceToPath(rightmost.path, p)).toBeLessThan(rightmost.width / 2);
    }
  });

  it('没有附加车道的路段没有箭头（本场景里没有普通路口）', () => {
    for (const g of segments) if (g.aux.length === 0) expect(g.laneArrows).toEqual([]);
  });
});
