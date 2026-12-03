import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { nodeHeightAboveGround } from '../ground';
import { type CubicBezier, straightBezier } from '../math/bezier';
import { groundFromTerrain } from '../terrain/terrain';
import { planRoad, v } from '../testing/scenarios';
import { layoutParallel, planParallelRoads } from './parallelRoad';
import { planRamp } from './rampPlan';
import { findRampSite } from './rampSite';
import { isCombinedSectionId } from './combinedSection';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

// 起伏地形上平行修路、匝道也贴地（#93）。地形用 #88 的生成地形。

function hillsNet(): RoadNetwork {
  const terrain = { source: 'generated', preset: 'hills', seed: 1, generator: 1 } as const;
  return new RoadNetwork(groundFromTerrain(terrain), terrain);
}

function parallelOn(net: RoadNetwork, pieces: readonly CubicBezier[], ids: readonly string[], profile?: 'terrain', separate = true) {
  const list = ids.map((id) => net.getCrossSection(id)!);
  const roads = layoutParallel(list, 4).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));
  const g = net.ground;
  return planParallelRoads(net, {
    pieces,
    roads,
    startElevation: g.heightAt(pieces[0]!.p0.x, pieces[0]!.p0.y),
    endElevation: g.heightAt(pieces[pieces.length - 1]!.p3.x, pieces[pieces.length - 1]!.p3.y),
    ...(profile ? { profile } : {}),
    separate,
  });
}

describe('平行修路贴地', () => {
  it('丘陵上两段笔线：各路段是贴地、中间节点在地面上，几何没有隧道和桥墩', () => {
    const net = hillsNet();
    const pieces = [straightBezier(v(-300, 0), v(0, 0)), straightBezier(v(0, 0), v(300, 0))];
    const r = parallelOn(net, pieces, ['collector-4', 'collector-4'], 'terrain');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    const segs = net.segmentIds().map((id) => net.getSegment(id)!);
    expect(segs).toHaveLength(4);
    expect(segs.every((s) => s.profile === 'terrain')).toBe(true);
    for (const id of net.nodeIds()) expect(Math.abs(nodeHeightAboveGround(net, net.getNode(id)!))).toBeLessThan(0.5);
    const geo = new GeometryCache(net);
    for (const id of net.segmentIds()) {
      expect(geo.getSegment(id)!.tunnel).toBeUndefined();
      expect(geo.getSegment(id)!.piers).toEqual([]);
    }
    expect(validateNetwork(net)).toEqual([]);
  });

  it('整组修成一条组合路段：每段贴地，中间节点在地面上', () => {
    const net = hillsNet();
    const pieces = [straightBezier(v(-300, 0), v(0, 0)), straightBezier(v(0, 0), v(300, 0))];
    const r = parallelOn(net, pieces, ['collector-4', 'collector-4'], 'terrain', false);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    const segs = net.segmentIds().map((id) => net.getSegment(id)!);
    expect(segs).toHaveLength(2);
    expect(segs.every((s) => s.profile === 'terrain' && isCombinedSectionId(s.crossSectionId))).toBe(true);
    for (const id of net.nodeIds()) expect(Math.abs(nodeHeightAboveGround(net, net.getNode(id)!))).toBeLessThan(0.5);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('不给 profile 还是直线：不写字段', () => {
    const net = hillsNet();
    const pieces = [straightBezier(v(-300, 0), v(300, 0))];
    const r = parallelOn(net, pieces, ['collector-4', 'collector-4']);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentIds().every((id) => net.getSegment(id)!.profile === undefined)).toBe(true);
  });

  it('与已有贴地路平交、合幅分段：各段都是贴地，路网合法', () => {
    const net = hillsNet();
    const g = net.ground;
    const cross = planRoad(net, v(0, -250), v(0, 250), { z0: g.heightAt(0, -250), z1: g.heightAt(0, 250), profile: 'terrain' });
    expect(cross.ok).toBe(true);
    if (!cross.ok) return;
    net.applyChangeset(cross.changeset, 'forward');
    const r = parallelOn(net, [straightBezier(v(-300, 0), v(300, 0))], ['collector-4', 'collector-4'], 'terrain');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentIds().every((id) => net.getSegment(id)!.profile === 'terrain')).toBe(true);
    expect(validateNetwork(net)).toEqual([]);
  });
});

describe('匝道贴地', () => {
  function mainOnHills(): RoadNetwork {
    const net = hillsNet();
    const g = net.ground;
    const r = planRoad(net, v(-400, 0), v(400, 0), { z0: g.heightAt(-400, 0), z1: g.heightAt(400, 0), profile: 'terrain', cs: 'expressway-1way-3' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    return net;
  }

  it('贴地主线上的出口：匝道各段是贴地，中间节点在地面上', () => {
    const net = mainOnHills();
    const g = net.ground;
    const site = findRampSite(net, v(-100, -1), 2)!;
    const far = v(100, -120);
    const r = planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: g.heightAt(far.x, far.y), crossSectionId: 'ramp-1' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    for (const id of r.rampSegmentIds) expect(net.getSegment(id)!.profile).toBe('terrain');
    expect(validateNetwork(net)).toEqual([]);
    const geo = new GeometryCache(net);
    for (const id of r.rampSegmentIds) expect(geo.getSegment(id)!.tunnel).toBeUndefined();
  });

  it('远端离地面抬高 8 m（跨线桥一类）：匝道按直线走，不写 profile', () => {
    const net = mainOnHills();
    const g = net.ground;
    const site = findRampSite(net, v(-100, -1), 2)!;
    const far = v(100, -120);
    const r = planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: g.heightAt(far.x, far.y) + 8, crossSectionId: 'ramp-1' });
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    for (const id of r.rampSegmentIds) expect(net.getSegment(id)!.profile).toBeUndefined();
  });
});
