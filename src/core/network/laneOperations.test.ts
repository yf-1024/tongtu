import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { uturnSetting } from '../geometry/constants';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { buildJunctionGeometry } from '../geometry/junction';
import type { LaneConnection } from '../geometry/types';
import { junctionFrom } from '../testing/junctions';
import { addRoad, buildScenario, v } from '../testing/scenarios';
import { isMotorUse, laneInfos } from './crossSections';
import { armMotorLanes } from './laneLinks';
import { type LaneEditResult, planResetLaneLinks, planSetLaneLinks, planSetSegmentTraffic, planSetTurnBan } from './laneOperations';
import { planRemoveSegment } from './operations';
import { RoadNetwork } from './RoadNetwork';
import type { LaneLink, NodeId } from './types';
import { validateNetwork } from './validate';

/** 关联路段最多的节点（场景里唯一的路口）。 */
function centerNode(net: RoadNetwork): NodeId {
  return net.nodeIds().reduce((a, b) => (net.getNode(b)!.segments.length > net.getNode(a)!.segments.length ? b : a));
}

function motorConnections(net: RoadNetwork, nid: NodeId): LaneConnection[] {
  return buildJunctionGeometry(net, nid)!.connections.filter((c) => {
    const cs = net.getCrossSection(net.getSegment(c.from.segment)!.crossSectionId)!;
    return isMotorUse(laneInfos(cs)[c.from.laneIndex]!.use);
  });
}

const links = (cs: readonly LaneConnection[]): LaneLink[] => cs.map((c) => ({ from: c.from, to: c.to }));

/** 去掉从某条车道出发的全部连接。 */
function withoutLane(ls: readonly LaneLink[], lane: LaneLink['from']): LaneLink[] {
  return ls.filter((l) => l.from.segment !== lane.segment || l.from.laneIndex !== lane.laneIndex);
}

function ok(r: LaneEditResult): Extract<LaneEditResult, { ok: true }> {
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r;
}

function errorsOf(r: LaneEditResult): string {
  expect(r.ok).toBe(false);
  return r.ok ? '' : r.errors.join('；');
}

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

/** 执行、撤销、重做：撤销后与执行前逐字相同，重做后与执行后逐字相同。 */
function checkUndoRedo(net: RoadNetwork, r: LaneEditResult) {
  const stack = new UndoStack(net);
  const before = JSON.stringify(net.contentJSON());
  stack.execute('编辑', ok(r).changeset);
  const after = JSON.stringify(net.contentJSON());
  expect(after).not.toBe(before);
  stack.undo();
  expect(JSON.stringify(net.contentJSON())).toBe(before);
  stack.redo();
  expect(JSON.stringify(net.contentJSON())).toBe(after);
}

describe('planSetLaneLinks / planResetLaneLinks', () => {
  it('删掉一条左转连接：只生成剩下的连接，路网和几何合法，可以撤销重做', () => {
    const net = buildScenario('cross');
    const nid = centerNode(net);
    const conns = motorConnections(net, nid);
    const left = conns.find((c) => c.turn === 'left')!;
    const want = links(conns.filter((c) => c !== left));
    const r = planSetLaneLinks(net, nid, want);
    checkUndoRedo(net, r);
    expect(net.getNode(nid)!.laneLinks).toHaveLength(want.length);
    const now = motorConnections(net, nid);
    expect(now).toHaveLength(want.length);
    expect(now.some((c) => c.from.segment === left.from.segment && c.to.segment === left.to.segment && c.from.laneIndex === left.from.laneIndex)).toBe(false);
    expectValid(net);
  });

  it('与默认连接相同时不存覆盖值（空变更集）；恢复默认清掉覆盖值', () => {
    const net = buildScenario('cross');
    const nid = centerNode(net);
    const conns = motorConnections(net, nid);
    const same = ok(planSetLaneLinks(net, nid, [...links(conns)].reverse()));
    expect(same.changeset.nodes.modified).toHaveLength(0);
    net.applyChangeset(ok(planSetLaneLinks(net, nid, links(conns.slice(1)))).changeset, 'forward');
    expect(net.getNode(nid)!.laneLinks).toBeDefined();
    const reset = planResetLaneLinks(net, nid);
    expect(ok(reset).laneLinksReset).toEqual([nid]);
    checkUndoRedo(net, reset);
    expect(net.getNode(nid)!.laneLinks).toBeUndefined();
    expect(ok(planResetLaneLinks(net, nid)).changeset.nodes.modified).toHaveLength(0);
  });

  it('引用不存在的车道、方向反了、重复、驶入车道没有连接、不是路口：拒绝', () => {
    const net = buildScenario('cross');
    const nid = centerNode(net);
    const base = links(motorConnections(net, nid));
    const arm = armMotorLanes(net, nid)[0]!;
    expect(errorsOf(planSetLaneLinks(net, nid, [...base, { from: { segment: 999, laneIndex: 0 }, to: base[0]!.to }]))).toMatch(/不是驶入/);
    expect(
      errorsOf(planSetLaneLinks(net, nid, [...base, { from: { segment: arm.segmentId, laneIndex: arm.outbound[0]! }, to: base[0]!.to }])),
    ).toMatch(/不是驶入/);
    expect(errorsOf(planSetLaneLinks(net, nid, [...base, { from: base[0]!.from, to: base[0]!.from }]))).toMatch(/不是驶离/);
    expect(errorsOf(planSetLaneLinks(net, nid, [...base, base[0]!]))).toMatch(/重复/);
    expect(errorsOf(planSetLaneLinks(net, nid, withoutLane(base, base[0]!.from)))).toMatch(/没有任何连接/);
    const deadEnd = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 1)!;
    expect(errorsOf(planSetLaneLinks(net, deadEnd, []))).toMatch(/不是路口/);
  });

  it('同一条车道连到同一出口的几条车道：都是完整的连接，不标额外落点；这个左转不再是唯一一条，规则不加额外落点', () => {
    const { net, j } = junctionFrom([
      [-150, 0, 150, 0, 'arterial-4board-8'],
      [0, -150, 0, 150, 'arterial-4board-8'],
    ]);
    const alt = j.connections.find((c) => c.alternate)!;
    const same = (c: LaneLink) => c.from.segment === alt.from.segment && c.from.laneIndex === alt.from.laneIndex && c.to.segment === alt.to.segment && c.to.laneIndex === alt.to.laneIndex;
    // 玩家把额外落点的那条出口车道也连上（P112 之前的存档里手动连的多落点也是这样）
    const r = ok(planSetLaneLinks(net, j.nodeId, [...links(motorConnections(net, j.nodeId).filter((c) => !c.alternate)), { from: alt.from, to: alt.to }]));
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getNode(j.nodeId)!.laneLinks!.some(same)).toBe(true);
    const g = buildJunctionGeometry(net, j.nodeId)!;
    expect(g.connections.filter(same)).toHaveLength(1);
    expect(g.connections.find(same)!.alternate).toBeUndefined();
    const toExit = g.connections.filter((c) => c.from.segment === alt.from.segment && c.from.laneIndex === alt.from.laneIndex && c.to.segment === alt.to.segment);
    expect(toExit).toHaveLength(2);
    expect(toExit.some((c) => c.alternate)).toBe(false);
  });

  it('validateNetwork 检查存档里的覆盖值', () => {
    const net = buildScenario('cross');
    const nid = centerNode(net);
    const base = links(motorConnections(net, nid));
    const json = net.toJSON();
    const bad = {
      ...json,
      nodes: json.nodes.map((n) => (n.id === nid ? { ...n, laneLinks: [...withoutLane(base, base[0]!.from), base[1]!] } : n)),
    };
    const errors = validateNetwork(RoadNetwork.fromJSON(bad)).join('；');
    expect(errors).toMatch(/重复/);
    expect(errors).toMatch(/没有任何连接/);
  });
});

describe('planSetTurnBan', () => {
  it('禁止左转：这个进口道没有左转连接，出现禁止左转标记；恢复后回到默认', () => {
    const net = buildScenario('cross');
    const nid = centerNode(net);
    const approach = armMotorLanes(net, nid)[0]!.segmentId;
    const r = planSetTurnBan(net, nid, approach, 'left', true);
    checkUndoRedo(net, r);
    expect(motorConnections(net, nid).some((c) => c.from.segment === approach && c.turn === 'left')).toBe(false);
    const ban = buildJunctionGeometry(net, nid)!.approachBans.find((b) => b.segmentId === approach)!;
    expect(ban).toEqual({ segmentId: approach, noLeft: true, noUturn: false });
    expect(buildJunctionGeometry(net, nid)!.approachBans.filter((b) => b.noLeft)).toHaveLength(1);
    expectValid(net);
    // 已经禁止时再禁止：没有变化
    expect(ok(planSetTurnBan(net, nid, approach, 'left', true)).changeset.nodes.modified).toHaveLength(0);
    const back = planSetTurnBan(net, nid, approach, 'left', false);
    checkUndoRedo(net, back);
    expect(net.getNode(nid)!.laneLinks).toBeUndefined();
  });

  it('禁止后某条车道没有去向：接到直行出口里离它最近的车道', () => {
    // 三车道进口：最左侧只负责左转。默认掉头也从最左侧车道出发，关掉它，这条车道禁止左转后才没有去向
    const saved = uturnSetting.defaultEnabled;
    uturnSetting.defaultEnabled = false;
    onTestFinished(() => {
      uturnSetting.defaultEnabled = saved;
    });
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, -150), v(0, 150), { cs: 'arterial-3board-6' });
    const nid = centerNode(net);
    const approach = armMotorLanes(net, nid)[0]!.segmentId;
    const before = motorConnections(net, nid).filter((c) => c.from.segment === approach);
    const leftOnly = before.find((c) => c.turn === 'left')!.from.laneIndex;
    expect(before.filter((c) => c.from.laneIndex === leftOnly).every((c) => c.turn === 'left')).toBe(true);
    net.applyChangeset(ok(planSetTurnBan(net, nid, approach, 'left', true)).changeset, 'forward');
    const after = motorConnections(net, nid).filter((c) => c.from.segment === approach && c.from.laneIndex === leftOnly);
    expect(after).toHaveLength(1);
    expect(after[0]!.turn).toBe('straight');
    // 接到的是对面路段驶离路口的机动车道里离停止线最近的那条
    const target = after[0]!.to;
    expect(target.segment).toBe(before.find((c) => c.turn === 'straight')!.to.segment);
    const start = after[0]!.path.points[0]!;
    const lanes = new GeometryCache(net)
      .getSegment(target.segment)!
      .lanes.filter((l) => isMotorUse(l.use) && Math.hypot(l.path.points[0]!.x, l.path.points[0]!.y) < 50);
    const dist = (l: (typeof lanes)[number]) => Math.hypot(l.path.points[0]!.x - start.x, l.path.points[0]!.y - start.y);
    const nearest = lanes.reduce((a, b) => (dist(b) < dist(a) ? b : a));
    expect(target.laneIndex).toBe(nearest.laneIndex);
    expectValid(net);
  });

  it('禁止后某条车道没有直行也没有右转出口：拒绝并说明原因', () => {
    // 西进口的出口只有北边（左转）：东边是驶向路口的单行道
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(0, 0));
    addRoad(net, v(150, 0), v(0, 0), { cs: 'local-oneway-2' });
    addRoad(net, v(0, 0), v(0, 150));
    const nid = centerNode(net);
    const west = net.getNode(nid)!.segments.find((sid) => net.getCurve(sid)!.bounds.minX < -100)!;
    expect(errorsOf(planSetTurnBan(net, nid, west, 'left', true))).toMatch(/没有去向/);
  });

  it('不是路口、进口道不存在：拒绝', () => {
    const net = buildScenario('cross');
    const nid = centerNode(net);
    expect(errorsOf(planSetTurnBan(net, nid, 999, 'left', true))).toMatch(/没有驶入/);
    const deadEnd = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 1)!;
    expect(errorsOf(planSetTurnBan(net, deadEnd, net.getNode(deadEnd)!.segments[0]!, 'left', true))).toMatch(/不是路口/);
  });

  describe('打开默认掉头', () => {
    let saved = true;
    beforeEach(() => {
      saved = uturnSetting.defaultEnabled;
      uturnSetting.defaultEnabled = true;
    });
    afterEach(() => {
      uturnSetting.defaultEnabled = saved;
    });

    it('禁止掉头：没有掉头连接、出现禁止掉头标记；恢复后回到默认', () => {
      const net = buildScenario('cross');
      const nid = centerNode(net);
      const approach = armMotorLanes(net, nid)[1]!.segmentId;
      expect(motorConnections(net, nid).filter((c) => c.from.segment === approach && c.turn === 'uturn')).toHaveLength(1);
      const r = planSetTurnBan(net, nid, approach, 'uturn', true);
      checkUndoRedo(net, r);
      expect(motorConnections(net, nid).some((c) => c.from.segment === approach && c.turn === 'uturn')).toBe(false);
      expect(buildJunctionGeometry(net, nid)!.approachBans.find((b) => b.segmentId === approach)).toEqual({
        segmentId: approach,
        noLeft: false,
        noUturn: true,
      });
      expectValid(net);
      net.applyChangeset(ok(planSetTurnBan(net, nid, approach, 'uturn', false)).changeset, 'forward');
      expect(net.getNode(nid)!.laneLinks).toBeUndefined();
    });

    it('玩家可以加掉头连接；快速路上不能掉头', () => {
      const net = new RoadNetwork();
      addRoad(net, v(-200, 0), v(200, 0), { cs: 'expressway-6' });
      addRoad(net, v(0, 0), v(0, 150));
      const nid = centerNode(net);
      const base = links(motorConnections(net, nid));
      const fast = armMotorLanes(net, nid).find((a) => net.getCrossSection(net.getSegment(a.segmentId)!.crossSectionId)!.roadClass === 'expressway')!;
      const u = { from: { segment: fast.segmentId, laneIndex: fast.inbound[0]! }, to: { segment: fast.segmentId, laneIndex: fast.outbound[0]! } };
      expect(errorsOf(planSetLaneLinks(net, nid, [...base, u]))).toMatch(/快速路/);
    });
  });
});

describe('planSetSegmentTraffic', () => {
  it('设定、清除三项属性；范围外拒绝；没有变化时为空变更集', () => {
    const net = buildScenario('cross');
    const sid = net.segmentIds()[0]!;
    const set = planSetSegmentTraffic(net, sid, { speedLimitKmh: 30, approachSolidLength: 80, noLaneChange: true });
    checkUndoRedo(net, set);
    expect(net.getSegment(sid)).toMatchObject({ speedLimitKmh: 30, approachSolidLength: 80, noLaneChange: true });
    expectValid(net);
    expect(ok(planSetSegmentTraffic(net, sid, { speedLimitKmh: 30 })).changeset.segments.modified).toHaveLength(0);
    const clear = planSetSegmentTraffic(net, sid, { speedLimitKmh: null, noLaneChange: false });
    checkUndoRedo(net, clear);
    const seg = net.getSegment(sid)!;
    expect('speedLimitKmh' in seg).toBe(false);
    expect('noLaneChange' in seg).toBe(false);
    expect(seg.approachSolidLength).toBe(80);
    expect(errorsOf(planSetSegmentTraffic(net, sid, { speedLimitKmh: 5 }))).toMatch(/限速/);
    expect(errorsOf(planSetSegmentTraffic(net, sid, { speedLimitKmh: 130 }))).toMatch(/限速/);
    expect(errorsOf(planSetSegmentTraffic(net, sid, { approachSolidLength: -1 }))).toMatch(/实线/);
    expect(errorsOf(planSetSegmentTraffic(net, sid, { approachSolidLength: 101 }))).toMatch(/实线/);
    expect(errorsOf(planSetSegmentTraffic(net, 999, {}))).toMatch(/不存在/);
  });

  it('下穿处展宽的侧向净宽随限速变大、压不下中分带时拒绝改限速（#290）', () => {
    const net = buildScenario('mainSideUnderpass');
    const sid = net.segmentIds().find((id) => {
      const s = net.getSegment(id)!;
      return s.startApproach?.newLaneWidth !== undefined || s.endApproach?.newLaneWidth !== undefined;
    })!;
    expect(errorsOf(planSetSegmentTraffic(net, sid, { speedLimitKmh: 80 }))).toMatch(/进口道展宽放不下/);
  });
});

describe('修路、删路时车道连接的联动', () => {
  function editedCross(): { net: RoadNetwork; nid: NodeId; stored: readonly LaneLink[] } {
    const net = buildScenario('cross');
    const nid = centerNode(net);
    const conns = motorConnections(net, nid);
    net.applyChangeset(ok(planSetLaneLinks(net, nid, links(conns.filter((c) => c.turn !== 'left')))).changeset, 'forward');
    return { net, nid, stored: net.getNode(nid)!.laneLinks! };
  }

  it('在路口接一条新路：原有臂的连接保留，新路用默认连接', () => {
    const { net, nid, stored } = editedCross();
    const r = addRoad(net, v(0, 0), v(80, 80));
    expect(r.laneLinksReset).toEqual([]);
    const now = net.getNode(nid)!.laneLinks!;
    const newArm = net.getNode(nid)!.segments.find((s) => !net.getNode(nid)!.segments.includes(s) || !stored.some((l) => l.from.segment === s || l.to.segment === s))!;
    for (const l of stored) expect(now).toContainEqual(l);
    expect(now.some((l) => l.from.segment === newArm)).toBe(true);
    expect(now.some((l) => l.to.segment === newArm)).toBe(true);
    expectValid(net);
  });

  it('删掉路口的一条臂：去掉连到它的连接，其余保留', () => {
    const { net, nid, stored } = editedCross();
    const gone = net.getNode(nid)!.segments[0]!;
    const r = planRemoveSegment(net, gone);
    expect(r.ok && r.laneLinksReset).toEqual([]);
    expect(r.ok && r.warnings).toContain('路口的车道连接已去掉连向被拆路段的部分');
    if (r.ok) net.applyChangeset(r.changeset, 'forward');
    const now = net.getNode(nid)!.laneLinks!;
    for (const l of stored.filter((x) => x.from.segment !== gone && x.to.segment !== gone)) expect(now).toContainEqual(l);
    expect(now.some((l) => l.from.segment === gone || l.to.segment === gone)).toBe(false);
    expectValid(net);
  });

  it('切分路口的一条臂：连接改指靠近路口的那一段，车道号和连接不变', () => {
    const { net, nid, stored } = editedCross();
    // 东臂 (0,0)-(100,0) 在 x = 60 处被一条南北向的路切开
    const east = net.getNode(nid)!.segments.find((sid) => net.getCurve(sid)!.bounds.maxX > 90)!;
    const r = addRoad(net, v(60, -80), v(60, 80));
    expect(r.laneLinksReset).toEqual([]);
    expect(net.getSegment(east)).toBeUndefined();
    const piece = net.getNode(nid)!.segments.find((sid) => net.getCurve(sid)!.bounds.maxX > 50)!;
    const rename = (l: LaneLink): LaneLink => ({
      from: { ...l.from, segment: l.from.segment === east ? piece : l.from.segment },
      to: { ...l.to, segment: l.to.segment === east ? piece : l.to.segment },
    });
    expect(net.getNode(nid)!.laneLinks).toEqual(stored.map(rename));
    expectValid(net);
  });

  it('切分路段时交通属性沿用到每一段', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0));
    const sid = net.segmentIds()[0]!;
    net.applyChangeset(ok(planSetSegmentTraffic(net, sid, { speedLimitKmh: 30, noLaneChange: true })).changeset, 'forward');
    addRoad(net, v(0, -100), v(0, 100));
    const pieces = net.segmentIds().filter((id) => net.getCurve(id)!.bounds.minY > -1 && net.getCurve(id)!.bounds.maxY < 1);
    expect(pieces).toHaveLength(2);
    for (const id of pieces) expect(net.getSegment(id)).toMatchObject({ speedLimitKmh: 30, noLaneChange: true });
  });
});

describe('存档', () => {
  it('带新字段的路网存取前后相同；不带新字段的旧存档照常读取', () => {
    const net = buildScenario('cross');
    const nid = centerNode(net);
    const conns = motorConnections(net, nid);
    net.applyChangeset(ok(planSetLaneLinks(net, nid, links(conns.slice(1)))).changeset, 'forward');
    const sid = net.segmentIds()[0]!;
    net.applyChangeset(
      ok(planSetSegmentTraffic(net, sid, { speedLimitKmh: 60, approachSolidLength: 0, noLaneChange: true })).changeset,
      'forward',
    );
    const json = JSON.stringify(net.toJSON());
    const back = RoadNetwork.fromJSON(JSON.parse(json));
    expect(JSON.stringify(back.toJSON())).toBe(json);
    expect(back.getNode(nid)!.laneLinks).toEqual(net.getNode(nid)!.laneLinks);
    expect(back.getSegment(sid)).toMatchObject({ speedLimitKmh: 60, approachSolidLength: 0, noLaneChange: true });

    const old = buildScenario('cross').toJSON();
    const oldText = JSON.stringify(old);
    expect(oldText).not.toMatch(/laneLinks|speedLimitKmh|approachSolidLength|noLaneChange/);
    const loaded = RoadNetwork.fromJSON(JSON.parse(oldText));
    expect(JSON.stringify(loaded.toJSON())).toBe(oldText);
    expect(validateNetwork(loaded)).toEqual([]);
  });

  it('新字段类型不对时报中文错误', () => {
    const json = buildScenario('cross').toJSON();
    const bad = { ...json, segments: json.segments.map((s, i) => (i === 0 ? { ...s, noLaneChange: 'yes' } : s)) };
    expect(() => RoadNetwork.fromJSON(bad)).toThrow(/noLaneChange/);
    const bad2 = { ...json, nodes: json.nodes.map((n, i) => (i === 0 ? { ...n, laneLinks: [{ from: 1 }] } : n)) };
    expect(() => RoadNetwork.fromJSON(bad2)).toThrow(/车道引用/);
  });
});
