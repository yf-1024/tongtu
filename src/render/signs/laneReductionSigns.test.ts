import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { laneReductionSignDistance } from '../../core/geometry/transition';
import { totalWidth } from '../../core/network/crossSections';
import { planAddRoad } from '../../core/network/operations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import { laneReductionPosts } from './ApproachSigns';
import { laneReductionSignPlacements } from './laneReductionSigns';

// "注意车道数变少"标志的位置（docs/modules/junction-signs.md"注意车道数变少"）：渐变段起点再往上游 M，车辆前进方向右侧；有人行道时站在人行道上、
// 离车行道边缘 0.8 m，没有人行道时（快速路）站在路面外缘（护栏）外 0.8 m。

/** arterial-3board-6：红线半宽 20 m，最外面是 4 m 人行道，车行道边缘（人行道内缘）离中心线 16 m。 */
const ARTERIAL_CURB = 16;

function build(wideFirst: boolean, wide = 'arterial-3board-6', narrow = 'collector-4'): { net: RoadNetwork; cache: GeometryCache; wideId: number } {
  const net = new RoadNetwork();
  // 宽路在西（向东驶向变宽点），或者宽路在东（从变宽点出发）
  if (wideFirst) addRoad(net, v(-400, 0), v(0, 0), { cs: wide });
  else addRoad(net, v(0, 0), v(400, 0), { cs: wide });
  const node = net.nodeIds().find((id) => net.getNode(id)!.position.x === 0)!;
  const res = planAddRoad(net, {
    start: wideFirst ? { kind: 'node', nodeId: node } : { kind: 'point', position: v(-200, 0) },
    end: wideFirst ? { kind: 'point', position: v(200, 0) } : { kind: 'node', nodeId: node },
    crossSectionId: narrow,
    startElevation: 0,
    endElevation: 0,
  });
  if (!res.ok) throw new Error(res.errors.join('；'));
  net.applyChangeset(res.changeset, 'forward');
  const wideId = net.segmentIds().find((id) => net.getSegment(id)!.crossSectionId === wide)!;
  return { net, cache: new GeometryCache(net), wideId };
}

describe('注意车道数变少标志', () => {
  it('宽路驶向变宽点：forward 车道收掉，标志立在渐变段起点前 M、行车方向右侧（南）的路外', () => {
    const { net, cache, wideId } = build(true);
    const g = cache.getSegment(wideId)!;
    const t = g.tapers[0]!;
    const posts = laneReductionSignPlacements(g);
    expect(posts.length).toBe(1);
    const p = posts[0]!;
    // 宽路从 x = −400 到 0：弧长 s 对应 x = s − 400
    expect(p.base.x).toBeCloseTo(t.signStation! - 400, 3);
    expect(p.base.x).toBeCloseTo(-(t.length + laneReductionSignDistance(50)), 3);
    // 站在南侧人行道上，离车行道边缘 0.8 m，在红线以内
    const half = totalWidth(net.getCrossSection('arterial-3board-6')!) / 2;
    expect(half - ARTERIAL_CURB).toBe(4);
    expect(p.base.y).toBeCloseTo(-(ARTERIAL_CURB + 0.8), 9);
    expect(p.base.y).toBeGreaterThan(-half);
    // 立柱底部在人行道面上
    expect(p.base.z).toBeGreaterThan(0);
    // 收掉的是最外侧（右侧）车道，向左并入
    expect(p.side).toBe('right');
    expect(laneReductionPosts(g)[0]!.faces).toEqual(['reduceRight']);
  });

  it('宽路从变宽点出发：backward 车道收掉，标志立在路段左侧（北）', () => {
    const { net, cache, wideId } = build(false);
    const g = cache.getSegment(wideId)!;
    const t = g.tapers[0]!;
    expect(t.dropDirections).toEqual(['backward']);
    const [p] = laneReductionSignPlacements(g);
    expect(p!.base.x).toBeCloseTo(t.signStation!, 3);
    expect(p!.base.y).toBeCloseTo(ARTERIAL_CURB + 0.8, 9);
    expect(p!.base.y).toBeLessThan(totalWidth(net.getCrossSection('arterial-3board-6')!) / 2);
  });

  it('没有车道收掉的渐变段不立标志', () => {
    // 单向路从窄到宽：全程加宽，没有收掉的车道
    const { cache, wideId } = build(false, 'expressway-1way-3', 'expressway-1way-2-12m');
    const g = cache.getSegment(wideId)!;
    expect(g.tapers.length).toBe(1);
    expect(g.tapers[0]!.signStation).toBeNull();
    expect(laneReductionSignPlacements(g)).toEqual([]);
  });

  it('快速路用绿底版本，立在护栏外', () => {
    const { net, cache, wideId } = build(true, 'expressway-1way-3', 'expressway-1way-2-12m');
    const g = cache.getSegment(wideId)!;
    const posts = laneReductionPosts(g);
    expect(posts.length).toBe(1);
    expect(posts[0]!.faces[0]).toMatch(/Expressway$/);
    const cs = net.getCrossSection('expressway-1way-3')!;
    expect(cs.elements[cs.elements.length - 1]).toMatchObject({ kind: 'median', style: 'barrier' });
    expect(posts[0]!.base.y).toBeCloseTo(-(totalWidth(cs) / 2 + 0.8), 9);
  });

  it('标志超出较宽路段时立在上游路段的人行道上', () => {
    const net = new RoadNetwork();
    // 主干路分两次画，接缝离变宽点 150 m：渐变段 + 100 m 超出了接缝
    addRoad(net, v(-500, 0), v(-150, 0), { cs: 'arterial-3board-6', mergeSeams: false });
    addRoad(net, v(-150, 0), v(0, 0), { cs: 'arterial-3board-6', mergeSeams: false });
    const node = net.nodeIds().find((id) => net.getNode(id)!.position.x === 0)!;
    const res = planAddRoad(net, {
      start: { kind: 'node', nodeId: node },
      end: { kind: 'point', position: v(200, 0) },
      crossSectionId: 'collector-4',
      startElevation: 0,
      endElevation: 0,
    });
    if (!res.ok) throw new Error(res.errors.join('；'));
    net.applyChangeset(res.changeset, 'forward');
    const cache = new GeometryCache(net);
    const ids = net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'arterial-3board-6');
    const wide = ids.find((id) => net.getNode(net.getSegment(id)!.end)!.position.x === 0)!;
    const upstream = ids.find((id) => id !== wide)!;
    const t = cache.getSegment(wide)!.tapers[0]!;
    expect(laneReductionSignPlacements(cache.getSegment(wide)!)).toEqual([]);
    const posts = laneReductionPosts(cache.getSegment(upstream)!);
    expect(posts.length).toBe(1);
    expect(posts[0]!.faces).toEqual(['reduceRight']);
    expect(posts[0]!.base.x).toBeCloseTo(-(t.length + laneReductionSignDistance(50)), 6);
    expect(posts[0]!.base.y).toBeCloseTo(-(ARTERIAL_CURB + 0.8), 9);
  });
});
