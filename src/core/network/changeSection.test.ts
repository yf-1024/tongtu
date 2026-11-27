import { describe, expect, it } from 'vitest';
import type { Changeset } from '../commands/Changeset';
import { addRoad, buildScenario, v } from '../testing/scenarios';
import { planChangeCrossSection, planReverseRoad } from './changeSection';
import { buildJunctionGeometry } from '../geometry/junction';
import { signalTemplate } from '../geometry/junctionControl';
import { signalPlanProblems } from '../geometry/signalPlanCheck';
import { armAt, junctionOf } from '../testing/junctions';
import { planSetJunctionControl } from './controlOperations';
import { planSetTurnBan } from './laneOperations';
import { divergeNet } from './rampTesting';
import { RoadNetwork } from './RoadNetwork';
import type { NodeId, SegmentId } from './types';
import { validateNetwork } from './validate';

function apply(net: RoadNetwork, r: { ok: boolean; changeset?: Changeset; errors?: string[] }): void {
  if (!r.ok) throw new Error(r.errors!.join('；'));
  net.applyChangeset(r.changeset!, 'forward');
}

/** 节点 nid 上远端在 (x, y) 方向的那条臂。 */
function armToward(net: RoadNetwork, nid: NodeId, x: number, y: number): SegmentId {
  return net.getNode(nid)!.segments.find((sid) => {
    const s = net.getSegment(sid)!;
    const far = net.getNode(s.start === nid ? s.end : s.start)!.position;
    return Math.sign(Math.round(far.x)) === x && Math.sign(Math.round(far.y)) === y;
  })!;
}

function center(net: RoadNetwork): NodeId {
  return net.nodeIds().find((id) => net.getNode(id)!.segments.length >= 3)!;
}

/** 应用、检查不变量、撤销后与原来逐位相同。 */
function applyAndUndo(net: RoadNetwork, cs: Changeset): void {
  const before = JSON.stringify(net.contentJSON());
  net.applyChangeset(cs, 'forward');
  expect(validateNetwork(net)).toEqual([]);
  net.applyChangeset(cs, 'backward');
  expect(JSON.stringify(net.contentJSON())).toBe(before);
  net.applyChangeset(cs, 'forward');
}

describe('改横断面', () => {
  it('次干路升主干路：id 不变，车道变了的路口车道连接恢复默认、信号保留', () => {
    const net = buildScenario('cross');
    const c = center(net);
    const west = armToward(net, c, -1, 0);
    const north = armToward(net, c, 0, 1);
    apply(net, planSetTurnBan(net, c, north, 'left', true));
    apply(net, planSetJunctionControl(net, c, { kind: 'signal' }));
    const segs = net.segmentIds();
    const nodes = net.nodeIds();
    const r = planChangeCrossSection(net, { segmentId: west, crossSectionId: 'arterial-4board-6' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.segmentIds).toEqual([west]);
    expect(r.laneLinksReset).toEqual([c]);
    expect(r.changeset.segments.added).toEqual([]);
    expect(r.changeset.segments.removed).toEqual([]);
    applyAndUndo(net, r.changeset);
    expect(net.segmentIds()).toEqual(segs);
    expect(net.nodeIds()).toEqual(nodes);
    expect(net.getSegment(west)!.crossSectionId).toBe('arterial-4board-6');
    expect(net.getNode(c)!.laneLinks).toBeUndefined();
    expect(net.getNode(c)!.control?.kind).toBe('signal');
  });

  it('臂不变时配时方案保留，按新车道整理后仍合法', () => {
    const { net, j } = junctionOf('cross');
    const plan = { ...signalTemplate('fourPhase', j)!, offset: 7 };
    apply(net, planSetJunctionControl(net, j.nodeId, { kind: 'signal', plan }));
    const r = planChangeCrossSection(net, { segmentId: armAt(j, 0), crossSectionId: 'arterial-4board-6' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    applyAndUndo(net, r.changeset);
    const c = net.getNode(j.nodeId)!.control;
    expect(c?.kind === 'signal' && c.plan?.offset).toBe(7);
    if (c?.kind === 'signal' && c.plan) expect(signalPlanProblems(buildJunctionGeometry(net, j.nodeId)!, c.plan)).toEqual([]);
  });

  it('车道列表不变的换法（4 车道换机非分隔 4 车道）保留车道连接', () => {
    const net = buildScenario('cross');
    const c = center(net);
    const north = armToward(net, c, 0, 1);
    apply(net, planSetTurnBan(net, c, north, 'left', true));
    const links = net.getNode(c)!.laneLinks;
    expect(links).toBeDefined();
    const r = planChangeCrossSection(net, { segmentId: armToward(net, c, -1, 0), crossSectionId: 'collector-3board-4' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.laneLinksReset).toEqual([]);
    applyAndUndo(net, r.changeset);
    expect(net.getNode(c)!.laneLinks).toEqual(links);
  });

  it('改单行：路链里方向相反的路段一起反过来，方向取选中路段', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(200, 0), v(100, 0), { mergeSeams: false });
    const [a, b] = net.segmentIds() as [SegmentId, SegmentId];
    const r = planChangeCrossSection(net, { segmentId: a, crossSectionId: 'local-oneway-2' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.segmentIds).toEqual([a, b]);
    applyAndUndo(net, r.changeset);
    for (const sid of [a, b]) {
      const s = net.getSegment(sid)!;
      expect(net.getNode(s.end)!.position.x).toBeGreaterThan(net.getNode(s.start)!.position.x);
      expect(s.crossSectionId).toBe('local-oneway-2');
    }
  });

  it('加宽后与旁边的路重叠：拒绝并说明原因', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0));
    addRoad(net, v(0, 30), v(200, 30));
    const r = planChangeCrossSection(net, { segmentId: net.segmentIds()[0]!, crossSectionId: 'arterial-4board-8' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('')).toMatch(/重叠/);
  });

  it('车道变了的一端进口道展宽取消并提示', () => {
    const net = buildScenario('approachWidening');
    const c = center(net);
    const north = armToward(net, c, 0, 1);
    const end = net.getSegment(north)!.end === c ? 'endApproach' : 'startApproach';
    expect(net.getSegment(north)![end]).toBeDefined();
    const r = planChangeCrossSection(net, { segmentId: north, crossSectionId: 'local-2' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.warnings.join('')).toContain('进口道展宽已取消');
    applyAndUndo(net, r.changeset);
    expect(net.getSegment(north)![end]).toBeUndefined();
  });

  it('不同分组之间不能换', () => {
    const net = buildScenario('cross');
    const r = planChangeCrossSection(net, { segmentId: net.segmentIds()[0]!, crossSectionId: 'expressway-1way-3' });
    expect(r.ok).toBe(false);
  });
});

describe('反转方向', () => {
  it('整条单行路反转，两端车道连接恢复默认', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(100, 0));
    addRoad(net, v(0, 0), v(0, 60), { cs: 'local-oneway-2' });
    addRoad(net, v(0, 60), v(0, 120), { cs: 'local-oneway-2', mergeSeams: false });
    const c = center(net);
    const north = armToward(net, c, 0, 1);
    apply(net, planSetTurnBan(net, c, armToward(net, c, -1, 0), 'left', true));
    const r = planReverseRoad(net, { segmentId: north });
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.segmentIds.length).toBe(2);
    expect(r.laneLinksReset).toEqual([c]);
    applyAndUndo(net, r.changeset);
    for (const sid of r.segmentIds) {
      const s = net.getSegment(sid)!;
      expect(net.getNode(s.end)!.position.y).toBeLessThan(net.getNode(s.start)!.position.y);
    }
  });

  it('双向路不能反转', () => {
    const net = buildScenario('cross');
    expect(planReverseRoad(net, { segmentId: net.segmentIds()[0]! }).ok).toBe(false);
  });

  it('接在分合流点上的匝道不能反转', () => {
    const net = divergeNet();
    const r = planReverseRoad(net, { segmentId: 4 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toContain('分合流点');
  });
});
