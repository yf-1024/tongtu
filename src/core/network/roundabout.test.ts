import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { addRoad, v } from '../testing/scenarios';
import { RoadNetwork } from './RoadNetwork';
import { findRoundabout, planAddRoundabout, planChangeRoundabout, planRemoveRoundabout, ringSpeedKmh } from './roundabout';
import { validateNetwork } from './validate';

function cross(): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(200, 0), { cs: 'local-2' });
  addRoad(net, v(0, -200), v(0, 200), { cs: 'local-2' });
  return net;
}

function build(net: RoadNetwork, radius = 20, lanes: 1 | 2 = 1) {
  const r = planAddRoundabout(net, { center: v(0, 0), islandRadius: radius, lanes });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return r;
}

describe('planAddRoundabout', () => {
  it('十字路口建成 4 条臂、4 段环道，路网合法', () => {
    const net = cross();
    const r = build(net);
    expect(r.armSegmentIds).toHaveLength(4);
    expect(r.ringSegmentIds).toHaveLength(4);
    expect(validateNetwork(net)).toEqual([]);
    const info = findRoundabout(net, r.roundaboutId, net.segmentIds())!;
    expect(info.segments).toHaveLength(4);
    expect(info.junctions).toHaveLength(4);
    expect(info.lanes).toBe(1);
    new GeometryCache(net).getSegment(r.ringSegmentIds[0]!);
  });

  it('接环处是 T 形路口：进口设让行，禁止掉头', () => {
    const net = cross();
    const r = build(net);
    for (let i = 0; i < 4; i++) {
      const n = net.getNode(r.ringNodeIds[i]!)!;
      expect(n.segments).toHaveLength(3);
      expect(n.uturnMode).toBe('none');
      expect(n.control).toEqual({ kind: 'unsignalized', signs: [{ approach: r.armSegmentIds[i], sign: 'yield' }] });
    }
  });

  it('环道单向、逆时针（圆心在左手边）', () => {
    const net = cross();
    const r = build(net);
    for (const id of r.ringSegmentIds) {
      const s = net.getSegment(id)!;
      const a = net.getNode(s.start)!.position;
      const b = net.getNode(s.end)!.position;
      expect(a.x * b.y - a.y * b.x).toBeGreaterThan(0);
      expect(s.ring?.id).toBe(r.roundaboutId);
    }
  });

  it('只有一条直路穿过时也能建（2 条臂）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'local-2' });
    const r = planAddRoundabout(net, { center: v(0, 0), islandRadius: 20, lanes: 1 });
    expect(r.ok).toBe(true);
  });

  it('断头指向圆心时延伸接到环上', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(-45, 0), { cs: 'local-2' });
    addRoad(net, v(45, 0), v(200, 0), { cs: 'local-2' });
    const r = planAddRoundabout(net, { center: v(0, 0), islandRadius: 20, lanes: 1 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      net.applyChangeset(r.changeset, 'forward');
      expect(validateNetwork(net)).toEqual([]);
    }
  });

  it('圆周附近没有道路时拒绝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 100), v(200, 100), { cs: 'local-2' });
    const r = planAddRoundabout(net, { center: v(0, 0), islandRadius: 20, lanes: 1 });
    expect(r.ok).toBe(false);
  });

  it('中心岛太小拒绝，不到 15 m 警告', () => {
    const net = cross();
    expect(planAddRoundabout(net, { center: v(0, 0), islandRadius: 5, lanes: 1 }).ok).toBe(false);
    const r = planAddRoundabout(net, { center: v(0, 0), islandRadius: 12, lanes: 1 });
    expect(r.ok && r.warnings.length > 0).toBe(true);
  });

  it('接主干路给警告', () => {
    const a = new RoadNetwork();
    addRoad(a, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
    const ra = planAddRoundabout(a, { center: v(0, 0), islandRadius: 20, lanes: 2 });
    expect(ra.ok && ra.warnings.some((w) => w.includes('主干路'))).toBe(true);
  });

  it('撤销后路网回到原样', () => {
    const net = cross();
    const content = () => JSON.stringify({ n: net.nodeIds().map((i) => net.getNode(i)), s: net.segmentIds().map((i) => net.getSegment(i)) });
    const before = content();
    const r = planAddRoundabout(net, { center: v(0, 0), islandRadius: 20, lanes: 2 });
    if (!r.ok) throw new Error(r.errors.join());
    net.applyChangeset(r.changeset, 'forward');
    net.applyChangeset(r.changeset, 'backward');
    expect(content()).toBe(before);
  });

  it('存档往返后环岛记录不丢', () => {
    const net = cross();
    const r = build(net, 20, 2);
    const copy = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(findRoundabout(copy, r.roundaboutId, copy.segmentIds())?.lanes).toBe(2);
    expect(validateNetwork(copy)).toEqual([]);
  });
});

describe('拆除和修改', () => {
  it('拆除后环道消失、路网合法', () => {
    const net = cross();
    const r = build(net);
    const rm = planRemoveRoundabout(net, r.roundaboutId);
    expect(rm.ok).toBe(true);
    if (!rm.ok) return;
    net.applyChangeset(rm.changeset, 'forward');
    expect(findRoundabout(net, r.roundaboutId, net.segmentIds())).toBeNull();
    expect(validateNetwork(net)).toEqual([]);
  });

  it('改半径和车道数后仍是 4 条臂', () => {
    const net = cross();
    const r = build(net);
    const ch = planChangeRoundabout(net, r.roundaboutId, { islandRadius: 25, lanes: 2 });
    expect(ch.ok).toBe(true);
    if (!ch.ok) return;
    net.applyChangeset(ch.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const info = findRoundabout(net, ch.roundaboutId, net.segmentIds())!;
    expect(info.islandRadius).toBe(25);
    expect(info.lanes).toBe(2);
    expect(info.junctions).toHaveLength(4);
  });
});

describe('ringSpeedKmh', () => {
  it('按 CJJ 152 表 4.6.2-1 取速度', () => {
    expect(ringSpeedKmh(15)).toBe(20);
    expect(ringSpeedKmh(25)).toBe(25);
    expect(ringSpeedKmh(50)).toBe(35);
  });
});
