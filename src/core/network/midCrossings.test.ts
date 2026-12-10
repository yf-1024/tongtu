import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { addRoad, v } from '../testing/scenarios';
import { type LaneEditResult, planSetSegmentTraffic } from './laneOperations';
import { planAddMidCrossing, planRemoveMidCrossing, planSetMidCrossingControl } from './midCrossings';
import { RoadNetwork } from './RoadNetwork';
import { planSectionBatch } from './sectionBatch';
import { isSeam } from './seamMerge';
import { validateNetwork } from './validate';

function ok(r: LaneEditResult): Extract<LaneEditResult, { ok: true }> {
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r;
}

function withCrossing(cs = 'arterial-3board-6'): { net: RoadNetwork; node: number } {
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(200, 0), { cs });
  net.applyChangeset(ok(planAddMidCrossing(net, net.segmentIds()[0]!, 200, 'zebra')).changeset, 'forward');
  return { net, node: net.nodeIds().find((id) => net.getNode(id)!.midCrossing)! };
}

describe('路段人行横道：放置', () => {
  it('切成两段，新节点带横道，交通属性沿用，不是接缝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
    const seg = net.segmentIds()[0]!;
    net.applyChangeset(ok(planSetSegmentTraffic(net, seg, { speedLimitKmh: 40 })).changeset, 'forward');
    net.applyChangeset(ok(planAddMidCrossing(net, seg, 200, 'button')).changeset, 'forward');
    expect(net.segmentIds()).toHaveLength(2);
    for (const id of net.segmentIds()) expect(net.getSegment(id)!.speedLimitKmh).toBe(40);
    const node = net.nodeIds().find((id) => net.getNode(id)!.midCrossing)!;
    expect(net.getNode(node)!.midCrossing).toEqual({ control: 'button' });
    expect(isSeam(net, node)).toBe(false);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('快速路、单向路、离端点太近、桥上被拒绝', () => {
    const fails = (cs: string, s: number, z = 0) => {
      const net = new RoadNetwork();
      addRoad(net, v(-200, 0), v(200, 0), { cs, z0: z, z1: z });
      const r = planAddMidCrossing(net, net.segmentIds()[0]!, s, 'zebra');
      expect(r.ok).toBe(false);
      return r.ok ? '' : r.errors.join('；');
    };
    expect(fails('expressway-6', 200)).toContain('快速路');
    expect(fails('local-oneway-2', 200)).toContain('单向路');
    expect(fails('arterial-3board-6', 10)).toContain('不能设路段人行横道');
    expect(fails('arterial-3board-6', 200, 8)).toContain('桥上');
  });
});

describe('路段人行横道：修改、删除、撤销、存档', () => {
  it('改控制方式', () => {
    const { net, node } = withCrossing();
    net.applyChangeset(ok(planSetMidCrossingControl(net, node, 'button')).changeset, 'forward');
    expect(net.getNode(node)!.midCrossing!.control).toBe('button');
  });

  it('删除后两段合回一段', () => {
    const { net, node } = withCrossing();
    net.applyChangeset(ok(planRemoveMidCrossing(net, node)).changeset, 'forward');
    expect(net.segmentIds()).toHaveLength(1);
    expect(net.nodeIds()).toHaveLength(2);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('撤销重做往返', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
    const start = net.contentJSON();
    const undo = new UndoStack(net);
    undo.execute('放横道', ok(planAddMidCrossing(net, net.segmentIds()[0]!, 200, 'zebra')).changeset);
    const placed = net.contentJSON();
    undo.undo();
    expect(net.contentJSON()).toEqual(start);
    undo.redo();
    expect(net.contentJSON()).toEqual(placed);
  });

  it('存档往返；control 不合法的存档被拒绝', () => {
    const { net } = withCrossing();
    const json = JSON.parse(JSON.stringify(net.toJSON()));
    expect(RoadNetwork.fromJSON(json).contentJSON()).toEqual(net.contentJSON());
    const bad = JSON.parse(JSON.stringify(json));
    bad.nodes.find((n: { midCrossing?: unknown }) => n.midCrossing).midCrossing = { control: 'x' };
    expect(() => RoadNetwork.fromJSON(bad)).toThrow();
  });
});

describe('路段人行横道：联动', () => {
  it('接上新路成为路口后横道清掉', () => {
    const { net, node } = withCrossing();
    addRoad(net, v(0, 0), v(0, -150), { cs: 'collector-4' });
    expect(net.getNode(node)!.segments).toHaveLength(3);
    expect(net.getNode(node)!.midCrossing).toBeUndefined();
    expect(validateNetwork(net)).toEqual([]);
  });

  it('一侧路段改成单向横断面后横道清掉', () => {
    const { net, node } = withCrossing();
    const side = net.getNode(node)!.segments[0]!;
    const r = planSectionBatch(net, [side], { kind: 'section', crossSectionId: 'local-oneway-2' }).result!;
    expect(r.ok).toBe(true);
    if (r.ok) net.applyChangeset(r.changeset, 'forward');
    expect(net.getNode(node)?.midCrossing).toBeUndefined();
  });

  it('离路口太近放不下时拒绝', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, -100), v(0, 100), { cs: 'collector-4' });
    const seg = net.segmentIds().find((id) => net.getCurve(id)!.length > 150)!;
    const len = net.getCurve(seg)!.length;
    const r = planAddMidCrossing(net, seg, len - 35, 'zebra');
    expect(r.ok).toBe(false);
  });
});
