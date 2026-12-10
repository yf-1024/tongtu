import { describe, expect, it } from 'vitest';
import { invertChangeset } from '../commands/Changeset';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { nodeType } from '../geometry/nodeType';
import { straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { planMainSideRoad } from '../testing/combined';
import { isCombinedSectionId, parseCombinedSectionId } from './combinedSection';
import { planSetSegmentTraffic } from './laneOperations';
import { planAddRoad, planRemoveSegment } from './operations';
import { layoutParallel, planParallelRoads } from './parallelRoad';
import { partRange } from './mainSideRange';
import { planChangePartSection, planSetPartTraffic } from './partEdit';
import { RoadNetwork } from './RoadNetwork';
import { partSpeedsOf, speedOf } from './segmentSpeed';
import { validateNetwork } from './validate';

// 组合路段分幅编辑：分幅限速、分幅换横断面。

const v = (x: number, y: number): Vec2 => ({ x, y });
// 西到东：单向辅路、主路（双向 4 车道）、单向辅路
const GROUP = ['local-oneway-2', 'collector-4-32m', 'local-oneway-2'];

function setup(): RoadNetwork {
  const net = new RoadNetwork();
  const roads = layoutParallel(GROUP.map((id) => net.getCrossSection(id)!), 3).map((l, i) => ({ crossSectionId: GROUP[i]!, ...l }));
  const plan = planParallelRoads(net, { pieces: [straightBezier(v(0, 300), v(600, 300))], roads, startElevation: 0, endElevation: 0 });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  const r = planAddRoad(net, { start: { kind: 'point', position: v(300, 0) }, end: { kind: 'point', position: v(300, 600) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

const trunks = (net: RoadNetwork) => net.segmentIds().map((id) => net.getSegment(id)!).filter((s) => isCombinedSectionId(s.crossSectionId));

function expectClean(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

describe('分幅限速', () => {
  it('没改过时各幅取各自横断面的预设限速', () => {
    const net = setup();
    const t = trunks(net)[0]!;
    const parsed = parseCombinedSectionId(t.crossSectionId)!;
    expect(partSpeedsOf(net, t)).toEqual(parsed.parts.map((p) => net.getCrossSection(p.crossSectionId)!.speedLimitKmh));
  });

  it('改一幅的限速：只这一幅变，别的幅不变；改回预设后不再存；撤销往返', () => {
    const net = setup();
    const t = trunks(net)[0]!;
    const before = partSpeedsOf(net, t)!;
    const r = planSetPartTraffic(net, partRange(net, t.id, 1), { speedLimitKmh: 30 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const speeds = partSpeedsOf(net, net.getSegment(t.id)!)!;
    expect(speeds[1]).toBe(30);
    expect(speeds[0]).toBe(before[0]);
    expect(speeds[2]).toBe(before[2]);
    expect(speedOf(net, net.getSegment(t.id)!)).toBe(Math.min(...speeds));
    const back = planSetPartTraffic(net, partRange(net, t.id, 1), { speedLimitKmh: before[1]! });
    if (!back.ok) throw new Error(back.errors.join('；'));
    net.applyChangeset(back.changeset, 'forward');
    expect(net.getSegment(t.id)!.partSpeedsKmh).toBeUndefined();
    net.applyChangeset(invertChangeset(back.changeset), 'forward');
    expect(net.getSegment(t.id)!.partSpeedsKmh).toEqual(speeds);
  });

  it('存档往返保留分幅限速', () => {
    const net = setup();
    const t = trunks(net)[0]!;
    const r = planSetPartTraffic(net, partRange(net, t.id, 0), { speedLimitKmh: 20 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const loaded = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(loaded.getSegment(t.id)!.partSpeedsKmh).toEqual(net.getSegment(t.id)!.partSpeedsKmh);
  });

  it('存档里的分幅限速：超范围、长度与幅数不符、非组合路段都拒绝', () => {
    const net = setup();
    const t = trunks(net)[0]!;
    const load = (id: number, v: unknown) => {
      const json = JSON.parse(JSON.stringify(net.toJSON()));
      json.segments.find((x: { id: number }) => x.id === id).partSpeedsKmh = v;
      return () => RoadNetwork.fromJSON(json);
    };
    expect(load(t.id, [0, 30, 30])).toThrow();
    expect(load(t.id, [30, 30])).toThrow();
    const plain = net.segmentIds().find((id) => !isCombinedSectionId(net.getSegment(id)!.crossSectionId))!;
    expect(load(plain, [30])).toThrow();
    expect(load(t.id, [30, 30, 30])).not.toThrow();
  });

  it('改整段限速清掉分幅限速', () => {
    const net = setup();
    const t = trunks(net)[0]!;
    const r = planSetPartTraffic(net, partRange(net, t.id, 1), { speedLimitKmh: 30 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const w = planSetSegmentTraffic(net, t.id, { speedLimitKmh: 25 });
    if (!w.ok) throw new Error(w.errors.join('；'));
    net.applyChangeset(w.changeset, 'forward');
    expect(net.getSegment(t.id)!.partSpeedsKmh).toBeUndefined();
    expect(partSpeedsOf(net, net.getSegment(t.id)!)).toEqual([25, 25, 25]);
  });

  it('换一幅的横断面：这一幅回到新断面的预设限速，别的幅保留', () => {
    const net = setup();
    const t = trunks(net)[0]!;
    const idx = parseCombinedSectionId(t.crossSectionId)!.parts.findIndex((p) => p.crossSectionId === 'collector-4-32m');
    const other = idx === 0 ? 1 : 0;
    for (const part of [idx, other]) {
      const r = planSetPartTraffic(net, partRange(net, t.id, part), { speedLimitKmh: 25 });
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    const c = planChangePartSection(net, { segmentId: t.id, part: idx, crossSectionId: 'local-2' });
    if (!c.ok) throw new Error(c.errors.join('；'));
    net.applyChangeset(c.changeset, 'forward');
    const speeds = partSpeedsOf(net, net.getSegment(t.id)!)!;
    expect(speeds[idx]).toBe(net.getCrossSection('local-2')!.speedLimitKmh);
    expect(speeds[other]).toBe(25);
  });

  it('拆掉横穿的路拆回各条平行路：每一幅沿用组合路段上设的限速', () => {
    const net = setup();
    // 路口两侧各一段组合路段，都设上，拆掉横穿的路后才能合成一段
    for (const trunk of trunks(net)) {
      const r = planSetPartTraffic(net, partRange(net, trunk.id, 1), { speedLimitKmh: 30 });
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    for (const s of net.segmentIds().map((id) => net.getSegment(id)!)) {
      if (s.crossSectionId === 'collector-4' && Math.abs(net.getNode(s.start)!.position.x - net.getNode(s.end)!.position.x) < 1) {
        const rm = planRemoveSegment(net, s.id);
        if (!rm.ok) throw new Error(rm.errors.join('；'));
        net.applyChangeset(rm.changeset, 'forward');
      }
    }
    expectClean(net);
    expect(trunks(net)).toHaveLength(0);
    const mains = net.segmentIds().map((id) => net.getSegment(id)!).filter((s) => s.crossSectionId === 'collector-4-32m' && Math.abs(net.getNode(s.start)!.position.y - net.getNode(s.end)!.position.y) < 1);
    expect(mains.length).toBeGreaterThan(0);
    expect(mains.some((s) => s.speedLimitKmh === 30)).toBe(true);
  });
});

describe('分幅换横断面', () => {
  it('主路 4 车道换成 2 车道：组合横断面、合幅点上各幅的偏移和外侧路段同步，网络合法；撤销往返', () => {
    const net = setup();
    const t = trunks(net)[0]!;
    const parsed = parseCombinedSectionId(t.crossSectionId)!;
    const mainIdx = parsed.parts.findIndex((p) => p.crossSectionId === 'collector-4-32m');
    const before = JSON.stringify(net.contentJSON());
    const r = planChangePartSection(net, { segmentId: t.id, part: mainIdx, crossSectionId: 'local-2' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expectClean(net);
    // 改的是路口一侧的组合路段，另一侧不动
    expect(parseCombinedSectionId(net.getSegment(t.id)!.crossSectionId)!.parts[mainIdx]!.crossSectionId).toBe('local-2');
    expect(trunks(net).filter((s) => parseCombinedSectionId(s.crossSectionId)!.parts[mainIdx]!.crossSectionId === 'collector-4-32m')).toHaveLength(1);
    // 合幅点上还是 dual-split，外侧路段换了横断面
    expect(net.nodeIds().filter((id) => nodeType(net, id)!.kind === 'dual-split')).toHaveLength(2);
    expect(net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'local-2').length).toBeGreaterThan(0);
    net.applyChangeset(invertChangeset(r.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('变宽会压到相邻的平行路：拒绝', () => {
    const net = setup();
    const t = trunks(net)[0]!;
    const mainIdx = parseCombinedSectionId(t.crossSectionId)!.parts.findIndex((p) => p.crossSectionId === 'collector-4-32m');
    const r = planChangePartSection(net, { segmentId: t.id, part: mainIdx, crossSectionId: 'collector-4-32m' });
    expect(r.ok).toBe(false);
  });

  it('单向辅路不能换成双向路', () => {
    const net = setup();
    const t = trunks(net)[0]!;
    const parsed = parseCombinedSectionId(t.crossSectionId)!;
    const sideIdx = parsed.parts.findIndex((p) => p.crossSectionId === 'local-oneway-2');
    const r = planChangePartSection(net, { segmentId: t.id, part: sideIdx, crossSectionId: 'collector-4' });
    expect(r.ok).toBe(false);
  });

  it('主路不能换成快速路横断面（只有城市道路的幅能换）', () => {
    const net = setup();
    const t = trunks(net)[0]!;
    const mainIdx = parseCombinedSectionId(t.crossSectionId)!.parts.findIndex((p) => p.crossSectionId === 'collector-4-32m');
    expect(planChangePartSection(net, { segmentId: t.id, part: mainIdx, crossSectionId: 'expressway-main-6' }).ok).toBe(false);
  });
});

describe('分段换幅', () => {
  it('分段点一侧换一幅的横断面：只改这一侧，另一侧不动，节点仍是这一幅的变宽点', () => {
    const net = new RoadNetwork();
    for (const [a, b, ids] of [
      [v(0, 0), v(400, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2']],
      [v(400, 0), v(800, 0), ['local-oneway-2', 'arterial-4board-6', 'local-oneway-2']],
    ] as const) {
      const r = planMainSideRoad(net, a, b, ids, 0);
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    const east = net.getNode(node)!.segments.find((s) => net.getSegment(s)!.start === node)!;
    const west = net.getNode(node)!.segments.find((s) => s !== east)!;
    const westCs = net.getSegment(west)!.crossSectionId;
    const before = JSON.stringify(net.contentJSON());
    // 东段主路从 6 车道换成 8 车道：分段点两侧只有这一幅不同，变宽点在东段
    const r = planChangePartSection(net, { segmentId: east, part: 1, crossSectionId: 'arterial-4board-8' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expectClean(net);
    expect(net.getSegment(west)!.crossSectionId).toBe(westCs);
    expect(parseCombinedSectionId(net.getSegment(east)!.crossSectionId)!.parts[1]!.crossSectionId).toBe('arterial-4board-8');
    expect(nodeType(net, node)!.kind).toBe('transition');
    net.applyChangeset(invertChangeset(r.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });
});
