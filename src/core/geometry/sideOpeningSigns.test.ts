import { describe, expect, it } from 'vitest';
import { computeJunctionLayout } from './junctionLayout';
import { RoadNetwork } from '../network/RoadNetwork';
import { combinedSectionId } from '../network/combinedSection';
import { planAddRoad } from '../network/operations';
import { planAddSideOpening, sideOpeningChoices, sideOpeningKind } from '../network/sideOpenings';
import { buildScenario } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { LEFT_MERGE_SPACING, SIDE_SIGN_GAP, type SideOpeningSign } from './sideOpeningSigns';

// 主辅路进出口标志的位置（docs/modules/junction-signs.md"主辅路进出口标志"）：玩家靠这些标志看出哪里能进出主路。

/** 标志离开口节点沿主路往上游（正数）或下游（负数）的距离；只用于直线东西向场景。 */
function xOf(net: RoadNetwork, cache: GeometryCache, s: SideOpeningSign): number {
  const seg = net.getSegment(s.segmentId)!;
  const a = net.getNode(seg.start)!.position;
  const b = net.getNode(seg.end)!.position;
  return a.x + ((b.x - a.x) * s.station) / cache.getSegment(s.segmentId)!.length;
}

describe('快速路主路（sideRoadLanes）', () => {
  const net = buildScenario('sideRoadLanes');
  const cache = new GeometryCache(net);
  const signs = cache.sideOpeningSigns();
  const xs = (kind: SideOpeningSign['kind']) => signs.filter((s) => s.kind === kind).map((s) => Math.round(xOf(net, cache, s)));

  it('带减速车道的出口：0 m 预告在渐变段起点，500 m 预告往上游 500 m，1000 m 预告在接入口附近仍立', () => {
    // 东行出口在 x = 450，减速车道从 x ≈ 327 的接缝处渐变出来
    const east = signs.filter((s) => s.kind === 'exitAdvance' && s.direction === 'forward');
    expect(east.map((s) => s.distance)).toEqual([1000, 500, 0]);
    const zero = east.find((s) => s.distance === 0)!;
    expect(net.getSegment(zero.segmentId)!.auxLanes![0]!.startTaper).toBeGreaterThan(0);
    expect(zero.station).toBe(0);
    const [x500, x0] = east.map((s) => xOf(net, cache, s));
    expect(x0! - x500!).toBeCloseTo(500, 6);
  });

  it('不带减速车道的出口：0 m 预告在开口上游端外 2 m；出口标志在开口下游端外 2 m；不立"辅路"', () => {
    const west = signs.filter((s) => s.direction === 'backward');
    const node = net.nodeIds().find((id) => net.getNode(id)!.sideOpening && Math.round(net.getNode(id)!.position.x) === -100)!;
    const layout = computeJunctionLayout(net, node)!;
    const up = layout.side!.upstream;
    const cutUp = layout.cuts[up]!.cutback;
    const cutDown = layout.cuts[1 - up]!.cutback;
    const zero = west.find((s) => s.kind === 'exitAdvance' && s.distance === 0)!;
    expect(xOf(net, cache, zero) - net.getNode(node)!.position.x).toBeCloseTo(cutUp + SIDE_SIGN_GAP, 6);
    const exit = west.find((s) => s.kind === 'exit')!;
    expect(net.getNode(node)!.position.x - xOf(net, cache, exit)).toBeCloseTo(cutDown + SIDE_SIGN_GAP, 6);
    expect(xs('sideRoad')).toEqual([]);
    expect(xs('exit')).toHaveLength(2);
  });

  it('入口：注意合流在开口上游端再往上游 100 m（主幅 ≥ 60 km/h）', () => {
    const merge = signs.filter((s) => s.kind === 'merge');
    expect(merge).toHaveLength(1);
    const node = net.nodeIds().find((id) => net.getNode(id)!.sideOpening && Math.round(net.getNode(id)!.position.x) === -450)!;
    const layout = computeJunctionLayout(net, node)!;
    const cut = layout.cuts[layout.side!.upstream]!.cutback;
    expect(-450 - xOf(net, cache, merge[0]!)).toBeCloseTo(cut + 100, 6);
  });

  it('立柱在主幅与辅幅之间的绿化分隔带里，靠辅路一侧', () => {
    // 北侧分隔带在 y > 0（向东路段的左侧，横向位置为负），辅路车道最内一条中线 |offset| = 28.75，分隔带辅路一侧边缘 27.0；
    // 辅路侧新增车道从这一侧占 3.25 m 时剩下的边缘 23.75，立柱内移 0.75；没有新增车道的开口仍立在 26.25
    for (const s of signs) expect(Math.abs(s.offset)).toBeCloseTo(s.direction === 'backward' ? 26.25 : 23, 1);
  });
});

describe('干路主路（sideRoadOpening）', () => {
  const net = buildScenario('sideRoadOpening');
  const cache = new GeometryCache(net);
  const signs = cache.sideOpeningSigns();

  it('出口立"辅路"、不立预告和出口标志；入口的注意合流在开口上游端再往上游 100 m', () => {
    expect(signs.filter((s) => s.kind === 'sideRoad')).toHaveLength(2);
    expect(signs.filter((s) => s.kind === 'exitAdvance' || s.kind === 'exit')).toEqual([]);
    const lookup = (id: string) => net.getCrossSection(id);
    const entries = net.nodeIds().filter((id) => {
      const n = net.getNode(id)!;
      if (!n.sideOpening) return false;
      const cs = net.getCrossSection(net.getSegment(n.segments[0]!)!.crossSectionId)!;
      return sideOpeningKind(lookup, cs, n.sideOpening) === 'entry';
    });
    expect(entries).toHaveLength(2);
    const merges = signs.filter((s) => s.kind === 'merge');
    expect(merges).toHaveLength(2);
    for (const m of merges) {
      const x = xOf(net, cache, m);
      const ok = entries.some((id) => {
        const n = net.getNode(id)!;
        const cut = computeJunctionLayout(net, id)!.cuts[computeJunctionLayout(net, id)!.side!.upstream]!.cutback;
        // 开口上游端再往上游 100 m
        return Math.abs(Math.abs(x - n.position.x) - (cut + 100)) < 1e-6;
      });
      expect(ok).toBe(true);
    }
  });
});

describe('辅路在行驶方向左侧', () => {
  // 北侧辅路与主路同向（向东）
  const net = new RoadNetwork();
  const ids = ['local-oneway-2', 'expressway-main-6', 'local-oneway-2'];
  const crossSectionId = combinedSectionId(
    ids.map((id) => ({ crossSectionId: id, reversed: false })),
    [8, 8],
  );
  const plan = planAddRoad(net, { start: { kind: 'point', position: { x: -900, y: 0 } }, end: { kind: 'point', position: { x: 900, y: 0 } }, crossSectionId, startElevation: 0, endElevation: 0 });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  const sid = net.segmentIds()[0]!;
  const cs = net.getCrossSection(net.getSegment(sid)!.crossSectionId)!;
  const lookup = (id: string) => net.getCrossSection(id);
  // 双向主幅的出口只能驶向右侧辅幅；左侧辅幅只有入口（从北侧辅路驶入东行主路）
  const choice = sideOpeningChoices(lookup, cs).find((c) => c.kind === 'entry' && c.opening.from === 0)!;
  const r = planAddSideOpening(net, sid, 600, choice.opening);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  const cache = new GeometryCache(net);
  const signs = cache.sideOpeningSigns();

  it('注意合流图形镜像，连续两块、间距 100 m（GB 51038-2015 第 7.16.4 条）', () => {
    expect(signs.every((s) => s.sideOnLeft && s.direction === 'forward')).toBe(true);
    const merges = signs.filter((s) => s.kind === 'merge').map((s) => xOf(net, cache, s));
    expect(merges).toHaveLength(2);
    expect(Math.abs(merges[0]! - merges[1]!)).toBeCloseTo(LEFT_MERGE_SPACING, 6);
  });
});
