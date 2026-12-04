import { describe, expect, it } from 'vitest';
import { invertChangeset } from '../commands/Changeset';
import { quadraticToCubic, straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { RoadNetwork } from './RoadNetwork';
import { isCombinedSectionId, parseCombinedSectionId } from './combinedSection';
import { planAddRoad, planRemoveSegment } from './operations';
import { findParallelGroup, groupRoads, layoutParallel, type ParallelRoadSpec, planParallelRoads } from './parallelRoad';
import { validateNetwork } from './validate';

const v = (x: number, y: number): Vec2 => ({ x, y });
const GROUP = ['local-oneway-2', 'collector-4-32m', 'local-oneway-2'];

function specs(net: RoadNetwork, ids: readonly string[], gap: number): ParallelRoadSpec[] {
  return layoutParallel(ids.map((id) => net.getCrossSection(id)!), gap).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));
}

function parallel(net: RoadNetwork, from: Vec2, to: Vec2, ids: readonly string[] = GROUP, gap = 3, separate = false) {
  const plan = planParallelRoads(net, { pieces: [straightBezier(from, to)], roads: specs(net, ids, gap), startElevation: 0, endElevation: 0, ...(separate ? { separate } : {}) });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  return plan;
}

function road(net: RoadNetwork, a: Vec2, b: Vec2, cs = 'collector-4') {
  const plan = planAddRoad(net, { start: { kind: 'point', position: a }, end: { kind: 'point', position: b }, crossSectionId: cs, startElevation: 0, endElevation: 0 });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  return plan;
}

const combinedSegments = (net: RoadNetwork) => net.segmentIds().filter((id) => isCombinedSectionId(net.getSegment(id)!.crossSectionId));

describe('平行开关：整组修成一条组合路段', () => {
  it('三条能合的路：一条路段，横断面是组合横断面，各条共用它；撤销一次撤回', () => {
    const net = new RoadNetwork();
    const before = JSON.stringify(net.contentJSON());
    const plan = parallel(net, v(0, 0), v(600, 0));
    expect(net.segmentCount).toBe(1);
    expect(net.nodeIds()).toHaveLength(2);
    const seg = net.getSegment(net.segmentIds()[0]!)!;
    const parsed = parseCombinedSectionId(seg.crossSectionId)!;
    expect(parsed.parts.map((p) => p.crossSectionId)).toEqual(GROUP);
    expect(parsed.gaps).toEqual([3, 3]);
    expect(plan.roads).toHaveLength(3);
    for (const r of plan.roads) expect(r.segmentIds).toEqual([seg.id]);
    expect(validateNetwork(net)).toEqual([]);
    net.applyChangeset(invertChangeset(plan.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('separate: true 仍是三条独立的路', () => {
    const net = new RoadNetwork();
    parallel(net, v(0, 0), v(600, 0), GROUP, 3, true);
    expect(net.segmentCount).toBe(3);
    expect(combinedSegments(net)).toHaveLength(0);
  });

  it('间距超过上限、或有一条不能合（快速路）：仍修成几条独立的路', () => {
    const wide = new RoadNetwork();
    parallel(wide, v(0, 0), v(600, 0), GROUP, 40);
    expect(wide.segmentCount).toBe(3);
    const fast = new RoadNetwork();
    parallel(fast, v(0, 0), v(600, 0), ['expressway-1way-3', 'expressway-1way-3'], 0);
    expect(fast.segmentCount).toBe(2);
  });

  it('横穿一条已有路：交点是一个普通路口，没有合幅点', () => {
    const net = new RoadNetwork();
    road(net, v(300, -200), v(300, 200));
    parallel(net, v(0, 0), v(600, 0));
    expect(validateNetwork(net)).toEqual([]);
    expect(net.segmentCount).toBe(4);
    expect(combinedSegments(net)).toHaveLength(2);
    const junctions = net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 4);
    expect(junctions).toHaveLength(1);
    // 其余节点都是断头：没有合幅点（接 1 条组合路段和多条路的节点）
    expect(net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1)).toHaveLength(4);
  });

  it('宽的整组遇到小半径弯道：拒绝（半径要不小于整组半宽）', () => {
    const net = new RoadNetwork();
    const plan = planParallelRoads(net, { pieces: [quadraticToCubic(v(0, 0), v(100, 0), v(100, 30))], roads: specs(net, ['collector-4', 'collector-4', 'collector-4', 'collector-4'], 8), startElevation: 0, endElevation: 0 });
    expect(plan.ok).toBe(false);
  });

  it('拆掉横路：仍是一条组合路段，不拆回各条路', () => {
    const net = new RoadNetwork();
    road(net, v(300, -200), v(300, 200));
    parallel(net, v(0, 0), v(600, 0));
    for (const id of net.segmentIds().filter((s) => !isCombinedSectionId(net.getSegment(s)!.crossSectionId))) {
      if (!net.getSegment(id)) continue;
      const rm = planRemoveSegment(net, id);
      if (!rm.ok) throw new Error(rm.errors.join('；'));
      net.applyChangeset(rm.changeset, 'forward');
    }
    expect(net.segmentCount).toBe(1);
    expect(combinedSegments(net)).toHaveLength(1);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('两个路口之间的组合路段很长：拆掉其中一条横路，另一个路口两侧仍是组合路段', () => {
    const net = new RoadNetwork();
    road(net, v(200, -200), v(200, 200));
    road(net, v(500, -200), v(500, 200));
    parallel(net, v(0, 0), v(700, 0));
    expect(combinedSegments(net)).toHaveLength(3);
    const crossing = net.segmentIds().filter((s) => !isCombinedSectionId(net.getSegment(s)!.crossSectionId) && net.getNode(net.getSegment(s)!.start)!.position.x > 400);
    for (const id of crossing) {
      const rm = planRemoveSegment(net, id);
      if (!rm.ok) throw new Error(rm.errors.join('；'));
      net.applyChangeset(rm.changeset, 'forward');
    }
    expect(combinedSegments(net).length).toBeGreaterThanOrEqual(2);
    expect(net.segmentIds().every((s) => isCombinedSectionId(net.getSegment(s)!.crossSectionId) || net.getNode(net.getSegment(s)!.start)!.position.x < 300)).toBe(true);
    expect(validateNetwork(net)).toEqual([]);
  });

  for (const dir of ['从终点续画', '从起点续画'] as const) {
    it(`${dir}：续上整组，与原路段合成一条`, () => {
      const net = new RoadNetwork();
      const first = parallel(net, v(0, 0), v(300, 0));
      const end = dir === '从终点续画' ? first.roads[0]!.endNodeId : first.roads[0]!.startNodeId;
      const group = findParallelGroup(net, end)!;
      expect(group).not.toBeNull();
      expect(group.ends).toHaveLength(3);
      const sign = dir === '从终点续画' ? 1 : -1;
      const second = planParallelRoads(net, {
        pieces: [straightBezier(group.position, v(group.position.x + sign * 300, 0))],
        roads: groupRoads(group),
        startElevation: 0,
        endElevation: 0,
      });
      if (!second.ok) throw new Error(second.errors.join('；'));
      net.applyChangeset(second.changeset, 'forward');
      expect(net.segmentCount).toBe(1);
      expect(combinedSegments(net)).toHaveLength(1);
      expect(validateNetwork(net)).toEqual([]);
      const seg = net.getSegment(net.segmentIds()[0]!)!;
      expect(net.getCurve(seg.id)!.length).toBeCloseTo(600, 0);
    });
  }

  it('从旧的各自独立的路端续画：仍修成几条独立的路', () => {
    const net = new RoadNetwork();
    const first = parallel(net, v(0, 0), v(300, 0), GROUP, 3, true);
    const group = findParallelGroup(net, first.roads[0]!.endNodeId)!;
    const second = planParallelRoads(net, { pieces: [straightBezier(group.position, v(600, 0))], roads: groupRoads(group), startElevation: 0, endElevation: 0 });
    if (!second.ok) throw new Error(second.errors.join('；'));
    net.applyChangeset(second.changeset, 'forward');
    // 各条路各接一段，不合成
    expect(net.segmentCount).toBe(6);
    expect(combinedSegments(net)).toHaveLength(0);
  });
});
