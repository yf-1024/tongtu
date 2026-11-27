import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { planSetPedestrianLevel } from '../network/controlOperations';
import { planRemoveSegment } from '../network/operations';
import { addRoad, v } from '../testing/scenarios';
import { RoadNetwork } from '../network/RoadNetwork';
import { validateNetwork } from '../network/validate';
import { armAt, junctionFrom, junctionOf, onlyJunction } from '../testing/junctions';
import { crosswalksAt } from './crosswalkFlow';
import { GeometryCache } from './GeometryCache';
import type { JunctionGeometry } from './types';

/** 横穿 deg 方向那条臂的横道。 */
function crosswalkAt(net: RoadNetwork, j: JunctionGeometry, deg: number) {
  const seg = armAt(j, deg);
  return crosswalksAt(net, j.nodeId).find((c) => c.segmentId === seg)!;
}

describe('横道过街流量', () => {
  it('十字路口次干路 × 次干路：每条横道两侧都是次干路，200 + 200 人/h；长度是车行道宽 19 m', () => {
    const { net, j } = junctionOf('cross');
    const all = crosswalksAt(net, j.nodeId);
    expect(all).toHaveLength(4);
    expect(new GeometryCache(net).getCrosswalks(j.nodeId)).toEqual(all);
    for (const c of all) {
      expect(c.flow).toBe(400);
      expect(c.length).toBeCloseTo(19, 6);
      expect(c.width).toBeGreaterThan(0);
    }
  });

  it('主干路 × 支路：横穿支路的横道两侧是主干路（600），横穿主干路的两侧是支路（200）', () => {
    const { net, j } = junctionOf('mixedClass');
    expect(crosswalkAt(net, j, 90).flow).toBe(600);
    expect(crosswalkAt(net, j, 0).flow).toBe(200);
  });

  it('丁字路口：横穿支路的两侧是主干路，横穿主干路的一侧是主干路、一侧是支路', () => {
    const { net, j } = junctionOf('tee');
    expect(crosswalkAt(net, j, 90).flow).toBe(600);
    expect(crosswalkAt(net, j, 0).flow).toBe(400);
    expect(crosswalkAt(net, j, 180).flow).toBe(400);
  });

  it('匝道臂没有人行道、贡献 0：次干路接匝道时横穿匝道的横道 400，横穿次干路的横道 200', () => {
    const { net, j } = junctionFrom([
      [-100, 0, 100, 0, 'collector-4'],
      [0, 0, 0, 100, 'ramp-1'],
    ]);
    expect(crosswalkAt(net, j, 90).flow).toBe(400);
    expect(crosswalkAt(net, j, 0).flow).toBe(200);
    expect(crosswalkAt(net, j, 180).flow).toBe(200);
  });

  it('档位：低 × 0.5、高 × 2，中不存；撤销恢复', () => {
    const { net, j } = junctionOf('cross');
    const stack = new UndoStack(net);
    const before = JSON.stringify(net.contentJSON());
    const set = (level: 'low' | 'medium' | 'high') => {
      const r = planSetPedestrianLevel(net, j.nodeId, level);
      if (!r.ok) throw new Error(r.errors.join('；'));
      stack.execute('档位', r.changeset);
      return crosswalksAt(net, j.nodeId).map((c) => c.flow);
    };
    expect(set('high')).toEqual([800, 800, 800, 800]);
    expect(net.getNode(j.nodeId)!.pedestrianLevel).toBe('high');
    expect(set('low')).toEqual([200, 200, 200, 200]);
    expect(set('medium')).toEqual([400, 400, 400, 400]);
    expect(net.getNode(j.nodeId)!.pedestrianLevel).toBeUndefined();
    expect(JSON.stringify(net.contentJSON())).toBe(before);
    stack.undo();
    expect(net.getNode(j.nodeId)!.pedestrianLevel).toBe('low');
    expect(validateNetwork(net)).toEqual([]);
  });

  it('没有横道的节点不能设档位', () => {
    const { net } = junctionOf('cross');
    const end = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 1)!;
    expect(planSetPedestrianLevel(net, end, 'high').ok).toBe(false);
  });

  it('存档往返；没有字段的旧存档按中；非法值读档报错', () => {
    const { net, j } = junctionOf('cross');
    const r = planSetPedestrianLevel(net, j.nodeId, 'high');
    if (!r.ok) throw new Error();
    new UndoStack(net).execute('档位', r.changeset);
    const json = net.toJSON();
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(json)));
    expect(JSON.stringify(back.toJSON())).toBe(JSON.stringify(json));
    expect(crosswalksAt(back, onlyJunction(back).nodeId).every((c) => c.flow === 800)).toBe(true);
    const raw = JSON.parse(JSON.stringify(json)) as { nodes: Record<string, unknown>[] };
    const node = raw.nodes.find((n) => n['id'] === j.nodeId)!;
    delete node['pedestrianLevel'];
    const old = RoadNetwork.fromJSON(raw);
    expect(crosswalksAt(old, onlyJunction(old).nodeId).every((c) => c.flow === 400)).toBe(true);
    node['pedestrianLevel'] = 'medium';
    expect(() => RoadNetwork.fromJSON(raw)).toThrow(/pedestrianLevel/);
  });

  it('删掉一条臂档位保留，只剩 2 条臂时清掉', () => {
    const { net, j } = junctionOf('cross');
    const stack = new UndoStack(net);
    const r = planSetPedestrianLevel(net, j.nodeId, 'low');
    if (!r.ok) throw new Error();
    stack.execute('档位', r.changeset);
    const remove = (seg: number) => {
      const p = planRemoveSegment(net, seg, { mergeSeams: false });
      if (!p.ok) throw new Error(p.errors.join('；'));
      stack.execute('删路', p.changeset);
    };
    remove(armAt(j, 90));
    expect(net.getNode(j.nodeId)!.pedestrianLevel).toBe('low');
    // 接上一条路（carryJunctionSettings）也保留
    addRoad(net, v(0, 0), v(0, 100));
    expect(net.getNode(j.nodeId)!.segments).toHaveLength(4);
    expect(net.getNode(j.nodeId)!.pedestrianLevel).toBe('low');
    remove(armAt(onlyJunction(net), 90));
    remove(armAt(j, 270));
    expect(net.getNode(j.nodeId)?.pedestrianLevel).toBeUndefined();
  });
});
