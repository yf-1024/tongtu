import { describe, expect, it } from 'vitest';
import type { Changeset } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { addRoad, planRoad, v } from '../testing/scenarios';
import { type NetworkChangeEvent, RoadNetwork } from './RoadNetwork';

// 变更集里的切分记录（docs/modules/road-planning.md"切分和合并的记录"）。

function record(net: RoadNetwork): NetworkChangeEvent[] {
  const events: NetworkChangeEvent[] = [];
  net.events.on('change', (e) => events.push(e));
  return events;
}

describe('切分记录', () => {
  it('丁字路接在路段中点：记下原路段、按原方向排列的两段和切分位置', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(500, 0));
    const x = net.segmentIds()[0]!;
    const seg = net.getSegment(x)!;
    const r = addRoad(net, v(250, 0), v(250, 150));
    expect(r.changeset.splits).toHaveLength(1);
    const split = r.changeset.splits![0]!;
    expect(split.whole).toBe(x);
    expect(split.at).toHaveLength(1);
    expect(split.at[0]).toBeCloseTo(0.5, 9);
    const [a, b] = split.pieces.map((id) => net.getSegment(id)!);
    expect(a!.start).toBe(seg.start);
    expect(a!.end).toBe(b!.start);
    expect(b!.end).toBe(seg.end);
    expect(r.changeset.merges).toBeUndefined();
  });

  it('切分位置按弧长：反向修的路、离起点 100 m 处接路', () => {
    const net = new RoadNetwork();
    addRoad(net, v(500, 0), v(0, 0));
    const r = addRoad(net, v(400, 0), v(400, 100));
    expect(r.changeset.splits![0]!.at[0]).toBeCloseTo(0.2, 6);
  });

  it('一条新路穿过两条路：每条被切分的路一条记录；接在节点上、不切分时没有记录', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0));
    addRoad(net, v(0, 100), v(300, 100));
    const r = addRoad(net, v(150, -50), v(150, 150));
    expect(r.changeset.splits!.map((s) => s.whole)).toEqual([1, 2]);
    expect(r.changeset.splits!.every((s) => s.pieces.length === 2)).toBe(true);
    const ext = addRoad(net, v(300, 0), v(400, 0));
    expect(ext.changeset.splits).toEqual([]);
  });

  it('同一条路被切成三段', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0));
    // 二次曲线两次穿过同一条路
    const r = addRoad(net, v(50, -50), v(250, -50), { control: v(150, 150) });
    expect(r.changeset.splits).toHaveLength(1);
    const split = r.changeset.splits![0]!;
    expect(split.pieces).toHaveLength(3);
    expect(split.at).toHaveLength(2);
    expect(split.at[0]!).toBeLessThan(split.at[1]!);
    const segs = split.pieces.map((id) => net.getSegment(id)!);
    expect(segs[0]!.end).toBe(segs[1]!.start);
    expect(segs[1]!.end).toBe(segs[2]!.start);
  });

  it('事件带上切分记录；撤销时同一条记录作为合并，重做时又是切分', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0));
    const undo = new UndoStack(net);
    const plan = planRoad(net, v(0, -200), v(0, 200));
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    const events = record(net);
    undo.execute('修路', plan.changeset);
    undo.undo();
    undo.redo();
    const split = plan.changeset.splits![0]!;
    expect(events.map((e) => [e.splits, e.merges])).toEqual([
      [[split], []],
      [[], [split]],
      [[split], []],
    ]);
  });

  it('切分记录与删除、新增的路段对不上时拒绝应用', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(500, 0));
    const plan = planRoad(net, v(250, 0), v(250, 150));
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    const split = plan.changeset.splits![0]!;
    const bad: Changeset = { ...plan.changeset, splits: [{ ...split, pieces: [split.pieces[0]!, 999] }] };
    expect(() => net.applyChangeset(bad, 'forward')).toThrow(/切分记录/);
    const noAt: Changeset = { ...plan.changeset, splits: [{ ...split, at: [] }] };
    expect(() => net.applyChangeset(noAt, 'forward')).toThrow(/切分记录/);
    net.applyChangeset(plan.changeset, 'forward');
    expect(net.segmentCount).toBe(3);
  });
});
