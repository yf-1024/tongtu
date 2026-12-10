import { describe, expect, it } from 'vitest';
import type { Changeset } from '../commands/Changeset';
import { nodeType } from '../geometry/nodeType';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { distance } from '../math/vec';
import { buildScenario } from '../testing/scenarios';
import { planMainSideRoad } from '../testing/combined';
import { isCombinedSectionId } from './combinedSection';
import { wholeRoad } from './mainSideRange';
import { addRoad, v } from '../testing/scenarios';
import { planSectionBatch } from './sectionBatch';
import { planSetSegmentTraffic } from './laneOperations';
import { planMoveNode } from './moveNode';
import { findRoadChain } from './roadChain';
import { RoadNetwork } from './RoadNetwork';
import { planAddSplitPoint, planRemoveSplitPoint, splitPointRefusal } from './splitPoints';
import { speedOf } from './segmentSpeed';
import { validateNetwork } from './validate';

function apply(net: RoadNetwork, r: { ok: boolean; changeset?: Changeset; errors?: string[] }): Changeset {
  if (!r.ok) throw new Error(r.errors!.join('；'));
  net.applyChangeset(r.changeset!, 'forward');
  return r.changeset!;
}

/** 一条 600 m 的直路，中间 s = 300 处放分段点；返回路网、分段点节点和两侧路段。 */
function splitRoad(cs = 'collector-4') {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(600, 0), { cs });
  apply(net, planAddSplitPoint(net, net.segmentIds()[0]!, 300));
  const node = net.nodeIds().find((id) => net.getNode(id)!.splitPoint)!;
  const [a, b] = net.getNode(node)!.segments.map((sid) => net.getSegment(sid)!);
  const west = net.getNode(a!.start === node ? a!.end : a!.start)!.position.x < 300 ? a! : b!;
  const east = west === a ? b! : a!;
  return { net, node, west: west.id, east: east.id };
}

describe('分段点', () => {
  it('放下后这条路变成两条：点一侧只选中这一侧', () => {
    const { net, west, east } = splitRoad();
    expect(validateNetwork(net)).toEqual([]);
    expect(findRoadChain(net, west)!.segments).toEqual([west]);
    expect(findRoadChain(net, east)!.segments).toEqual([east]);
  });

  it('改一侧的横断面和限速，另一侧不变；横断面不同时分段点处是过渡段', () => {
    const { net, node, west, east } = splitRoad();
    const eastBefore = net.getSegment(east)!.crossSectionId;
    apply(net, planSectionBatch(net, [west], { kind: 'section', crossSectionId: 'arterial-4board-6' }).result!);
    expect(net.getSegment(west)!.crossSectionId).toBe('arterial-4board-6');
    expect(net.getSegment(east)!.crossSectionId).toBe(eastBefore);
    expect(net.getNode(node)!.splitPoint).toBe(true);
    expect(nodeType(net, node)!.kind).toBe('transition');
    expect(validateNetwork(net)).toEqual([]);
    apply(net, planSetSegmentTraffic(net, east, { speedLimitKmh: 30 }));
    expect(speedOf(net, net.getSegment(east)!)).toBe(30);
    expect(speedOf(net, net.getSegment(west)!)).not.toBe(30);
  });

  it('删掉分段点：两侧相同合回一条路，一次放置、一次删除各是一条撤销记录', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(600, 0));
    const before = JSON.stringify(net.contentJSON());
    const add = apply(net, planAddSplitPoint(net, net.segmentIds()[0]!, 300));
    const node = net.nodeIds().find((id) => net.getNode(id)!.splitPoint)!;
    const afterAdd = JSON.stringify(net.contentJSON());
    const remove = apply(net, planRemoveSplitPoint(net, node));
    expect(net.segmentIds()).toHaveLength(1);
    expect(net.nodeIds()).toHaveLength(2);
    expect(validateNetwork(net)).toEqual([]);
    net.applyChangeset(remove, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(afterAdd);
    net.applyChangeset(add, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('删掉分段点：两侧横断面不同时留下普通接缝', () => {
    const { net, node, west } = splitRoad();
    apply(net, planSectionBatch(net, [west], { kind: 'section', crossSectionId: 'arterial-4board-6' }).result!);
    apply(net, planRemoveSplitPoint(net, node));
    expect(net.segmentIds()).toHaveLength(2);
    expect(net.getNode(node)!.splitPoint).toBeUndefined();
  });

  it('离路口或另一个分段点太近放不下，写离什么、差多少米', () => {
    const { net, node, east } = splitRoad();
    const nearEnd = planAddSplitPoint(net, east, 10);
    expect(nearEnd.ok).toBe(false);
    expect(!nearEnd.ok && nearEnd.errors[0]).toContain('离另一个分段点只有 10 m，至少要 30 m，再远 20 m');
    const eastSeg = net.getSegment(east)!;
    const farEnd = net.getCurve(east)!.length - 5;
    const nearJunction = planAddSplitPoint(net, east, eastSeg.start === node ? farEnd : 5);
    expect(!nearJunction.ok && nearJunction.errors[0]).toContain('离路口或路的尽头只有 5 m');
  });

  it('沿路拖动，拖到离端点太近被拒', () => {
    const { net, node } = splitRoad();
    const ok = planMoveNode(net, { nodeId: node, position: v(350, 0) });
    expect(ok.ok).toBe(true);
    const bad = planMoveNode(net, { nodeId: node, position: v(580, 0) });
    expect(bad.ok).toBe(false);
  });

  it('存档读回仍是分段点', () => {
    const { net, node } = splitRoad();
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(back.getNode(node)!.splitPoint).toBe(true);
  });
});

function expectClean(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

/** 在路段 id 弧长一半处放分段点，返回分段点节点和两侧路段（按沿原路段方向的先后）。 */
function splitMiddle(net: RoadNetwork, id: number): { node: number; first: number; second: number } {
  apply(net, planAddSplitPoint(net, id, net.getCurve(id)!.length / 2));
  const node = net.nodeIds().find((n) => net.getNode(n)!.splitPoint)!;
  const [a, b] = net.getNode(node)!.segments;
  const firstIsA = net.getSegment(a!)!.end === node;
  return { node, first: firstIsA ? a! : b!, second: firstIsA ? b! : a! };
}

describe('分段点：能放的路段类型', () => {
  it('桥上和隧道里能放，节点高程在路面上；放下后两侧分别改限速', () => {
    for (const z of [10, -10]) {
      const net = new RoadNetwork();
      addRoad(net, v(0, 0), v(600, 0), { z0: z, z1: z });
      const { node, first, second } = splitMiddle(net, net.segmentIds()[0]!);
      expect(net.getNode(node)!.elevation).toBeCloseTo(z, 6);
      expectClean(net);
      apply(net, planSetSegmentTraffic(net, first, { speedLimitKmh: 30 }));
      expect(speedOf(net, net.getSegment(first)!)).toBe(30);
      expect(speedOf(net, net.getSegment(second)!)).not.toBe(30);
    }
  });

  it('变速车道的渐变段比切出来的一段长时放不下，写明原因', () => {
    const net = buildScenario('rampPair');
    const id = net.segmentIds().find((x) => net.getSegment(x)!.auxLanes?.length)!;
    const r = planAddSplitPoint(net, id, net.getCurve(id)!.length / 2);
    expect(!r.ok && r.errors[0]).toContain('变速车道不合规');
  });

  it('只有首尾相接的环形路段不能放，splitPointRefusal 写明原因', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(600, 0));
    expect(splitPointRefusal(net, net.segmentIds()[0]!)).toBeNull();
    const loop = { ...net.getSegment(net.segmentIds()[0]!)!, start: 0, end: 0 };
    expect(splitPointRefusal({ getSegment: () => loop } as unknown as RoadNetwork, loop.id)).toContain('环形');
  });

  it('主辅路的组合路段能放：放下后点一侧只选这一侧，整条范围不跨过分段点', () => {
    const net = new RoadNetwork();
    apply(net, planMainSideRoad(net, v(0, 0), v(600, 0), ['local-oneway-2', 'collector-4-32m', 'local-oneway-2'], 3));
    const trunk = net.segmentIds().find((id) => isCombinedSectionId(net.getSegment(id)!.crossSectionId))!;
    const { first, second } = splitMiddle(net, trunk);
    expectClean(net);
    expect(wholeRoad(net, first)).toEqual([first]);
    expect(wholeRoad(net, second)).toEqual([second]);
    apply(net, planSetSegmentTraffic(net, second, { speedLimitKmh: 30 }));
    expect(speedOf(net, net.getSegment(first)!)).not.toBe(30);
  });

  it('端点偏移只留在原路段的两端：分段点处没有偏移，原来的端点位置和曲线不变', () => {
    const net = buildScenario('rampPair');
    const id = net.segmentIds().find((x) => net.getSegment(x)!.startShift !== undefined || net.getSegment(x)!.endShift !== undefined)!;
    const seg = net.getSegment(id)!;
    const before = net.getCurve(id)!;
    const { first, second, node } = splitMiddle(net, id);
    expectClean(net);
    const a = net.getSegment(first)!;
    const b = net.getSegment(second)!;
    expect(a.endShift).toBeUndefined();
    expect(b.startShift).toBeUndefined();
    expect(a.startShift).toBe(seg.startShift);
    expect(b.endShift).toBe(seg.endShift);
    expect(distance(net.getCurve(first)!.bezier.p0, before.bezier.p0)).toBeLessThan(1e-6);
    expect(distance(net.getCurve(second)!.bezier.p3, before.bezier.p3)).toBeLessThan(1e-6);
    expect(distance(net.getCurve(first)!.bezier.p3, net.getNode(node)!.position)).toBeLessThan(1e-6);
  });

  it('变速车道留在原路段的两端：分段点处两侧都是满宽，去掉分段点合回原样', () => {
    const net = buildScenario('rampPair');
    const id = net.segmentIds().filter((x) => net.getSegment(x)!.auxLanes?.length).sort((x, y) => net.getCurve(y)!.length - net.getCurve(x)!.length)[0]!;
    const lane = net.getSegment(id)!.auxLanes![0]!;
    const count = net.segmentIds().length;
    const length = net.getCurve(id)!.length;
    const { first, second, node } = splitMiddle(net, id);
    expectClean(net);
    const a = net.getSegment(first)!.auxLanes![0]!;
    const b = net.getSegment(second)!.auxLanes![0]!;
    expect(a.endTaper).toBeUndefined();
    expect(b.startTaper).toBeUndefined();
    expect(a.startTaper).toBe(lane.startTaper);
    expect(b.endTaper).toBe(lane.endTaper);
    apply(net, planRemoveSplitPoint(net, node));
    expect(net.segmentIds()).toHaveLength(count);
    const merged = net.segmentIds().find((x) => net.getSegment(x)!.auxLanes?.length && net.getCurve(x)!.length > length - 1)!;
    expect(net.getSegment(merged)!.auxLanes).toEqual([lane]);
    expect(net.getCurve(merged)!.length).toBeCloseTo(length, 3);
  });
});
