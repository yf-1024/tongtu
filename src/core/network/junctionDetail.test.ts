import { describe, expect, it } from 'vitest';
import type { Changeset } from '../commands/Changeset';
import { UTURN_ZONE_LENGTH, UTURN_ZONE_LENGTH_MAX, uturnZoneFar } from '../geometry/constants';
import { crosswalksAt } from '../geometry/crosswalkFlow';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { buildJunctionGeometry } from '../geometry/junction';
import { endCapFor } from '../geometry/junctionEndCap';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { armAt, junctionOf } from '../testing/junctions';
import { planRoad, v } from '../testing/scenarios';
import { type ControlEditResult } from './controlOperations';
import { planSetCrosswalk, planSetUturn } from './junctionDetail';
import { planSetTurnBan } from './laneOperations';
import { planRemoveSegment } from './operations';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

function apply(net: RoadNetwork, r: ControlEditResult | { ok: true; changeset: Changeset } | { ok: false; errors: string[] }): void {
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
}

function expectValid(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

const uturns = (net: RoadNetwork, id: number) => buildJunctionGeometry(net, id)!.connections.filter((c) => c.turn === 'uturn');

describe('掉头方式', () => {
  it('默认是路段上的掉头段', () => {
    const { net, j } = junctionOf('cross');
    expect(net.getNode(j.nodeId)!.uturnMode).toBeUndefined();
    expect(uturns(net, j.nodeId).length).toBeGreaterThan(0);
    expect(uturns(net, j.nodeId).every((c) => c.uturnZone)).toBe(true);
  });

  it('路口内掉头：掉头路径在路口里，不再有掉头段；改回后与原来一致', () => {
    const { net, j } = junctionOf('cross');
    const before = JSON.stringify(net.contentJSON());
    apply(net, planSetUturn(net, j.nodeId, 'inside'));
    expect(net.getNode(j.nodeId)!.uturnMode).toBe('inside');
    const us = uturns(net, j.nodeId);
    expect(us.length).toBeGreaterThan(0);
    expect(us.some((c) => c.uturnZone)).toBe(false);
    expect(buildJunctionGeometry(net, j.nodeId)!.arms.some((a) => a.uturnZone)).toBe(false);
    expectValid(net);
    apply(net, planSetUturn(net, j.nodeId, 'zone'));
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('禁止掉头：没有掉头连接；车道连接里已有的掉头仍存着，改回默认后恢复', () => {
    const { net, j } = junctionOf('cross');
    // 先把一个进口道的左转禁掉，让节点有 laneLinks 覆盖值
    apply(net, planSetTurnBan(net, j.nodeId, armAt(j, 0), 'left', true));
    expect(net.getNode(j.nodeId)!.laneLinks).toBeDefined();
    apply(net, planSetUturn(net, j.nodeId, 'none'));
    expect(uturns(net, j.nodeId)).toEqual([]);
    expect(net.getNode(j.nodeId)!.laneLinks!.some((l) => l.from.segment === l.to.segment)).toBe(true);
    expectValid(net);
    apply(net, planSetUturn(net, j.nodeId, 'zone'));
    expect(uturns(net, j.nodeId).length).toBeGreaterThan(0);
  });

  it('掉头段长度：改后几何跟着变，默认值不存', () => {
    const { net, j } = junctionOf('cross');
    apply(net, planSetUturn(net, j.nodeId, 'zone', 30));
    expect(net.getNode(j.nodeId)!.uturnZoneLength).toBe(30);
    const layout = computeJunctionLayout(net, j.nodeId)!;
    expect(layout.zones.filter(Boolean).length).toBeGreaterThan(0);
    for (const z of layout.zones) if (z) expect(z.length).toBe(30);
    const arm = buildJunctionGeometry(net, j.nodeId)!;
    expect(arm.arms.some((a) => a.uturnZone)).toBe(true);
    expectValid(net);
    apply(net, planSetUturn(net, j.nodeId, 'zone', UTURN_ZONE_LENGTH));
    expect(net.getNode(j.nodeId)!.uturnZoneLength).toBeUndefined();
  });

  it('掉头段上游端离端口 = 停止线上游边 + 长度', () => {
    const { net, j } = junctionOf('cross');
    apply(net, planSetUturn(net, j.nodeId, 'zone', 25));
    const layout = computeJunctionLayout(net, j.nodeId)!;
    const i = layout.zones.findIndex(Boolean);
    const cap = endCapFor(layout, layout.arms[i]!.segmentId, layout.arms[i]!.end);
    expect(cap.uturnZone).toBe(true);
    expect(cap.uturnZoneLength).toBe(25);
    // 平坡段盖住掉头段：离端口至少 停止线上游边 + 长度
    expect(cap.flat!.length).toBeCloseTo(layout.cuts[i]!.cutback + uturnZoneFar(25));
  });

  it('长度超出范围、不是整数、不是路口时拒绝', () => {
    const { net, j } = junctionOf('cross');
    expect(planSetUturn(net, j.nodeId, 'zone', 5).ok).toBe(false);
    expect(planSetUturn(net, j.nodeId, 'zone', UTURN_ZONE_LENGTH_MAX + 1).ok).toBe(false);
    expect(planSetUturn(net, j.nodeId, 'zone', 20.5).ok).toBe(false);
    const dead = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 1)!;
    expect(planSetUturn(net, dead, 'inside').ok).toBe(false);
  });

  it('接上新路后掉头方式和长度保留', () => {
    const { net, j } = junctionOf('cross');
    apply(net, planSetUturn(net, j.nodeId, 'inside', 30));
    const r = planRoad(net, v(0, 0), v(80, -80));
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getNode(j.nodeId)!.uturnMode).toBe('inside');
    expect(net.getNode(j.nodeId)!.uturnZoneLength).toBe(30);
  });
});

describe('路口人行横道：删除和挪动', () => {
  it('删掉一条臂的横道：少一条横道；恢复后回到原样', () => {
    const { net, j } = junctionOf('cross');
    const before = JSON.stringify(net.contentJSON());
    const count = crosswalksAt(net, j.nodeId).length;
    const e = armAt(j, 0);
    apply(net, planSetCrosswalk(net, j.nodeId, e, { removed: true }));
    expect(net.getNode(j.nodeId)!.crosswalkEdits).toEqual([{ segment: e, removed: true }]);
    expect(crosswalksAt(net, j.nodeId)).toHaveLength(count - 1);
    expectValid(net);
    apply(net, planSetCrosswalk(net, j.nodeId, e, null));
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('挪动：横道近边离端口更远，条数不变', () => {
    const { net, j } = junctionOf('cross');
    const e = armAt(j, 0);
    const count = crosswalksAt(net, j.nodeId).length;
    const band = (n: RoadNetwork) => new GeometryCache(n).getCrossingBands(j.nodeId).find((b) => b.segmentId === e)!;
    const before = band(net);
    apply(net, planSetCrosswalk(net, j.nodeId, e, { shift: 2 }));
    const after = band(net);
    expect(crosswalksAt(net, j.nodeId)).toHaveLength(count);
    expect(after.near).toBeCloseTo(before.near + 2);
    expect(after.far).toBeCloseTo(before.far + 2);
    expectValid(net);
  });

  it('挪动 0 等于恢复默认；挪太远或不是这个路口的臂时拒绝', () => {
    const { net, j } = junctionOf('cross');
    const e = armAt(j, 0);
    apply(net, planSetCrosswalk(net, j.nodeId, e, { shift: 2 }));
    apply(net, planSetCrosswalk(net, j.nodeId, e, { shift: 0 }));
    expect(net.getNode(j.nodeId)!.crosswalkEdits).toBeUndefined();
    expect(planSetCrosswalk(net, j.nodeId, e, { shift: 100 }).ok).toBe(false);
    expect(planSetCrosswalk(net, j.nodeId, 9999, { removed: true }).ok).toBe(false);
  });

  it('接上新路：已有的设定保留；拆掉这条臂：这条臂的设定去掉', () => {
    const { net, j } = junctionOf('cross');
    const e = armAt(j, 0);
    const w = armAt(j, 180);
    apply(net, planSetCrosswalk(net, j.nodeId, e, { removed: true }));
    apply(net, planSetCrosswalk(net, j.nodeId, w, { shift: 2 }));
    const r = planRoad(net, v(0, 0), v(80, -80));
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getNode(j.nodeId)!.crosswalkEdits).toEqual([{ segment: e, removed: true }, { segment: w, shift: 2 }].sort((a, b) => a.segment - b.segment));
    const gone = planRemoveSegment(net, w);
    if (!gone.ok) throw new Error(gone.errors.join('；'));
    net.applyChangeset(gone.changeset, 'forward');
    expect(net.getNode(j.nodeId)!.crosswalkEdits).toEqual([{ segment: e, removed: true }]);
    expectValid(net);
  });
});

describe('存档', () => {
  it('新字段存取一致', () => {
    const { net, j } = junctionOf('cross');
    apply(net, planSetUturn(net, j.nodeId, 'inside', 30));
    apply(net, planSetCrosswalk(net, j.nodeId, armAt(j, 0), { shift: 2 }));
    apply(net, planSetCrosswalk(net, j.nodeId, armAt(j, 90), { removed: true }));
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(back.toJSON()).toEqual(net.toJSON());
    expect(validateNetwork(back)).toEqual([]);
  });

  it('不合法的值：读档报错或校验报错', () => {
    const { net, j } = junctionOf('cross');
    const json = JSON.parse(JSON.stringify(net.toJSON()));
    const node = json.nodes.find((n: { id: number }) => n.id === j.nodeId);
    node.uturnMode = 'zone';
    expect(() => RoadNetwork.fromJSON(json)).toThrow();
    node.uturnMode = 'none';
    node.uturnZoneLength = 3;
    expect(validateNetwork(RoadNetwork.fromJSON(json)).join('；')).toContain('掉头段长度');
    delete node.uturnZoneLength;
    node.crosswalkEdits = [{ segment: 9999, removed: true }];
    expect(validateNetwork(RoadNetwork.fromJSON(json)).join('；')).toContain('不是它的臂');
    node.crosswalkEdits = [{ segment: armAt(j, 0), removed: true, shift: 2 }];
    expect(validateNetwork(RoadNetwork.fromJSON(json)).join('；')).toContain('不能再挪');
  });
});
