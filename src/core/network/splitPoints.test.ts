import { describe, expect, it } from 'vitest';
import type { Changeset } from '../commands/Changeset';
import { nodeType } from '../geometry/nodeType';
import { addRoad, v } from '../testing/scenarios';
import { planChangeCrossSection } from './changeSection';
import { planSetSegmentTraffic } from './laneOperations';
import { planMoveNode } from './moveNode';
import { findRoadChain } from './roadChain';
import { RoadNetwork } from './RoadNetwork';
import { planAddSplitPoint, planRemoveSplitPoint } from './splitPoints';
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
    apply(net, planChangeCrossSection(net, { segmentId: west, crossSectionId: 'arterial-4board-6' }));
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
    apply(net, planChangeCrossSection(net, { segmentId: west, crossSectionId: 'arterial-4board-6' }));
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
