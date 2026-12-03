import { describe, expect, it } from 'vitest';
import { invertChangeset } from '../commands/Changeset';
import { straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { RoadNetwork } from './RoadNetwork';
import { planAddRoad } from './operations';
import { layoutParallel, type ParallelRoadSpec, planParallelRoads } from './parallelRoad';
import { validateNetwork } from './validate';

const v = (x: number, y: number): Vec2 => ({ x, y });
const GROUP = ['local-oneway-2', 'collector-4', 'local-oneway-2'];

function specs(net: RoadNetwork, ids: readonly string[], gap: number): ParallelRoadSpec[] {
  return layoutParallel(ids.map((id) => net.getCrossSection(id)!), gap).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));
}

function build(net: RoadNetwork, from: Vec2, to: Vec2, ids: readonly string[], gap: number) {
  const plan = planParallelRoads(net, { pieces: [straightBezier(from, to)], roads: ids.length > 1 ? specs(net, ids, gap) : [], startElevation: 0, endElevation: 0, separate: true });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  return plan;
}

describe('两组平行路相交', () => {
  for (const gap of [40, 60, 80]) {
    it(`三条一组正交横穿另一组（红线间距 ${gap} m）：修得出，撤销一次撤回整组，存档往返一致`, () => {
      const net = new RoadNetwork();
      build(net, v(0, 300), v(600, 300), GROUP, gap);
      const before = JSON.stringify(net.contentJSON());
      const plan = build(net, v(300, 0), v(300, 600), GROUP, gap);
      expect(validateNetwork(net)).toEqual([]);
      // 每条东西路被切成 4 段，每条南北路 4 段
      expect(net.segmentCount).toBe(24);
      expect(RoadNetwork.fromJSON(net.toJSON()).contentJSON()).toEqual(net.contentJSON());
      net.applyChangeset(invertChangeset(plan.changeset), 'forward');
      expect(JSON.stringify(net.contentJSON())).toBe(before);
      net.applyChangeset(plan.changeset, 'forward');
      expect(net.segmentCount).toBe(24);
    });
  }

  it('一组三条平行路横穿一条已有路：切分记录合成一条，撤销恢复原路段', () => {
    const net = new RoadNetwork();
    const one = planAddRoad(net, { start: { kind: 'point', position: v(0, 300) }, end: { kind: 'point', position: v(600, 300) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
    if (!one.ok) throw new Error(one.errors.join('；'));
    net.applyChangeset(one.changeset, 'forward');
    const before = JSON.stringify(net.contentJSON());
    const plan = build(net, v(300, 0), v(300, 600), GROUP, 40);
    expect(validateNetwork(net)).toEqual([]);
    expect(net.segmentCount).toBe(4 + 6);
    // 原路段 1 一次切成 4 段，切分点升序
    expect(plan.changeset.splits).toHaveLength(1);
    const split = plan.changeset.splits![0]!;
    expect(split.pieces).toHaveLength(4);
    expect([...split.at].sort((a, b) => a - b)).toEqual(split.at);
    net.applyChangeset(invertChangeset(plan.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('一条路横穿一组已有平行路：修得出', () => {
    const net = new RoadNetwork();
    build(net, v(0, 300), v(600, 300), GROUP, 40);
    const one = planAddRoad(net, { start: { kind: 'point', position: v(300, 0) }, end: { kind: 'point', position: v(300, 600) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
    if (!one.ok) throw new Error(one.errors.join('；'));
    net.applyChangeset(one.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    expect(net.segmentCount).toBe(6 + 4);
  });

  it('一组平行路横穿一条带接缝的已有路，第 1 条离接缝几米（切分时与接缝合并）：修得出，撤销恢复', () => {
    for (const d of [-6, -4, 4, 6]) {
      const net = new RoadNetwork();
      const roads = specs(net, GROUP, 40);
      const west = 300 + roads[0]!.offset;
      const a = planAddRoad(net, { start: { kind: 'point', position: v(0, 300) }, end: { kind: 'point', position: v(west + d, 300) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
      if (!a.ok) throw new Error(a.errors.join('；'));
      net.applyChangeset(a.changeset, 'forward');
      const b = planAddRoad(net, { start: { kind: 'node', nodeId: a.endNodeId }, end: { kind: 'point', position: v(600, 300) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0, mergeSeams: false });
      if (!b.ok) throw new Error(b.errors.join('；'));
      net.applyChangeset(b.changeset, 'forward');
      expect(net.segmentCount).toBe(2);
      const before = JSON.stringify(net.contentJSON());
      const plan = build(net, v(300, 0), v(300, 600), GROUP, 40);
      expect(validateNetwork(net)).toEqual([]);
      net.applyChangeset(invertChangeset(plan.changeset), 'forward');
      expect(JSON.stringify(net.contentJSON())).toBe(before);
    }
  });
});
