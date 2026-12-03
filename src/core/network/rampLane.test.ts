import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { roadRequest, v } from '../testing/scenarios';
import { planAddRoad } from './operations';
import { planRamp } from './rampPlan';
import { type RampLanePatch, planDragRampLane, planEditRampLane, rampLaneEnd, rampLaneOf } from './rampLane';
import { findRampSite } from './rampSite';
import type { RampRequest } from './rampTypes';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';
import type { NodeId } from './types';
import { apply, entryReq, exitReq, longNet, mainNet, segAt } from './rampPlanTesting';

// 变速车道的玩家设定（#153）：形式、长度、贯通、主线车道数增减都能改；放不下拒绝，短于规范长度给建议，不自动缩短。

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

function edit(net: RoadNetwork, node: NodeId, patch: RampLanePatch) {
  const r = planEditRampLane(net, node, patch);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return r;
}

describe('修路时带设定', () => {
  it('出口指定长度：按指定长度放，短于规范给建议', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500, undefined, { lane: { length: 50 } })));
    expect(r.length).toBe(50);
    expect(r.warnings.some((w) => w.includes('短于规范'))).toBe(true);
    expectValid(net);
  });

  it('出口放不下指定长度：拒绝，不缩短', () => {
    const net = mainNet();
    const r = planRamp(net, exitReq(net, 300, undefined, { lane: { length: 400 } }));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.join('')).toContain('还差');
  });

  it('长度短于最小值：拒绝', () => {
    const net = mainNet();
    expect(planRamp(net, exitReq(net, 500, undefined, { lane: { length: 20 } })).ok).toBe(false);
  });

  it('出口平行式：满宽段加渐变段，长度按平行式查表', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500, undefined, { lane: { form: 'parallel' } })));
    expect(r.length).toBeGreaterThan(80);
    const aux = net.getSegment(r.auxSegmentIds[0]!)!.auxLanes![0]!;
    expect(aux.startTaper).toBe(80);
    expectValid(net);
  });

  it('入口直接式：整条是渐变段', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, entryReq(net, 400, undefined, { lane: { form: 'direct' } })));
    const aux = net.getSegment(r.auxSegmentIds[0]!)!.auxLanes![0]!;
    expect(aux.endTaper).toBeCloseTo(r.length, 6);
    expectValid(net);
  });
});

describe('改已有的变速车道', () => {
  it('读出现状：出口直接式、80 m', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    expect(rampLaneOf(net, r.nodeId)).toEqual({ kind: 'exit', form: 'direct', length: 80, through: false, laneChange: false });
  });

  it('改长度再改形式，再恢复自动', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    edit(net, r.nodeId, { length: 120 });
    expect(rampLaneOf(net, r.nodeId)).toMatchObject({ form: 'direct', length: 120 });
    expectValid(net);
    edit(net, r.nodeId, { form: 'parallel' });
    const s = rampLaneOf(net, r.nodeId)!;
    expect(s.form).toBe('parallel');
    expect(s.length).toBeGreaterThan(80);
    expectValid(net);
    edit(net, r.nodeId, { form: null, length: null });
    expect(rampLaneOf(net, r.nodeId)).toMatchObject({ form: 'direct', length: 80 });
    expectValid(net);
  });

  it('改长后放不下：拒绝，路网不变', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 200)));
    const before = JSON.stringify(net.contentJSON());
    const e = planEditRampLane(net, r.nodeId, { length: 400 });
    expect(e.ok).toBe(false);
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('改短到规范以下：照改，给建议', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    const e = edit(net, r.nodeId, { length: 40 });
    expect(e.warnings.some((w) => w.includes('短于规范'))).toBe(true);
  });

  it('入口改长度', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, entryReq(net, 400)));
    edit(net, r.nodeId, { length: 400 });
    expect(rampLaneOf(net, r.nodeId)).toMatchObject({ kind: 'entry', length: 400 });
    expectValid(net);
  });
});

describe('贯通', () => {
  it('断开后各自是变速车道，再贯通回去', () => {
    const net = mainNet();
    const entry = apply(net, planRamp(net, entryReq(net, 300)));
    const exit = apply(net, planRamp(net, exitReq(net, 600)));
    expect(exit.through).toBe(true);
    expect(rampLaneOf(net, exit.nodeId)!.through).toBe(true);
    // 断开：出口按规范长度放，上游入口的加速车道恢复时只放得下 250 m 里剩下的部分（拆除恢复的规则，缩短到放下）
    const r = edit(net, exit.nodeId, { through: false });
    expect(r.warnings.some((w) => w.includes('短于规范'))).toBe(true);
    expect(rampLaneOf(net, exit.nodeId)).toMatchObject({ through: false, length: 80 });
    const enter = rampLaneOf(net, entry.nodeId)!;
    expect(enter.through).toBe(false);
    expect(enter.length!).toBeLessThan(250);
    expectValid(net);
    // 重新贯通
    edit(net, exit.nodeId, { through: true });
    expect(rampLaneOf(net, exit.nodeId)!.through).toBe(true);
    expect(net.getSegment(segAt(net, 300, 600)!)!.auxLanes).toEqual([{ width: 4 }]);
    expectValid(net);
  });

  it('距离超过自动贯通距离也能手动贯通', () => {
    const net = longNet(2000);
    apply(net, planRamp(net, entryReq(net, 100)));
    const exit = apply(net, planRamp(net, exitReq(net, 1250)));
    expect(exit.through).toBe(false);
    // 1150 m 超过 1000 m（80 km/h 的自动贯通距离）
    const r = edit(net, exit.nodeId, { through: true });
    expect(r.ok).toBe(true);
    expect(rampLaneOf(net, exit.nodeId)!.through).toBe(true);
    expectValid(net);
  });

  it('附近没有可贯通的变速车道：拒绝', () => {
    const net = mainNet();
    const exit = apply(net, planRamp(net, exitReq(net, 600)));
    const e = planEditRampLane(net, exit.nodeId, { through: true });
    expect(e.ok).toBe(false);
  });
});

describe('拖自由端（#165）', () => {
  it('出口自由端沿主线拖：长度跟着变，自由端在上游', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    const end = rampLaneEnd(net, r.nodeId)!;
    expect(end.through).toBe(false);
    const gore = net.getNode(r.nodeId)!.position;
    expect(end.position.x).toBeLessThan(gore.x);
    const d = planDragRampLane(net, r.nodeId, { x: end.position.x - 40, y: end.position.y });
    expect(d.ok).toBe(true);
    if (d.ok) {
      expect(d.patch).toEqual({ length: 120 });
      net.applyChangeset(d.changeset, 'forward');
    }
    expect(rampLaneOf(net, r.nodeId)).toMatchObject({ length: 120, through: false });
    expectValid(net);
  });

  it('拖得太短：不通过', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    const gore = net.getNode(r.nodeId)!.position;
    expect(planDragRampLane(net, r.nodeId, { x: gore.x - 3, y: gore.y }).ok).toBe(false);
  });

  it('拖到上游入口的分合流点上贯通；贯通后从另一端往回拖断开', () => {
    const net = longNet(2000);
    const entry = apply(net, planRamp(net, entryReq(net, 100)));
    const exit = apply(net, planRamp(net, exitReq(net, 1250)));
    expect(rampLaneOf(net, exit.nodeId)!.through).toBe(false);
    const entryGore = net.getNode(entry.nodeId)!.position;
    const t = planDragRampLane(net, exit.nodeId, entryGore);
    expect(t.ok && t.patch).toEqual({ through: true });
    if (t.ok) net.applyChangeset(t.changeset, 'forward');
    expect(rampLaneOf(net, exit.nodeId)!.through).toBe(true);
    // 贯通的出口把手在入口的分合流点上，往回拖：断开，长度取到出口的距离
    const back = rampLaneEnd(net, exit.nodeId)!;
    expect(back.through).toBe(true);
    expect(back.position.x).toBeCloseTo(entryGore.x + 14, 3);
    const exitGore = net.getNode(exit.nodeId)!.position;
    const b = planDragRampLane(net, exit.nodeId, { x: exitGore.x - 150, y: exitGore.y });
    expect(b.ok && b.patch).toEqual({ through: false, length: 150 });
    if (b.ok) net.applyChangeset(b.changeset, 'forward');
    expect(rampLaneOf(net, exit.nodeId)).toMatchObject({ through: false, length: 150 });
    expectValid(net);
  });
});

const ONE_WAY_3 = 'expressway-1way-3';
const ONE_WAY_4 = 'expressway-1way-4-20m';

function road(net: RoadNetwork, a: Vec2, b: Vec2, cs: string, align?: 'left'): void {
  const req = { ...roadRequest(net, a, b, { cs }), ...(align ? { startAlign: align } : {}) };
  const r = planAddRoad(net, req);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
}

/** 向东的单幅快速路，x = 0 处由 3 车道变 4 车道（左红线对齐）。 */
function lanesChange(): RoadNetwork {
  const net = new RoadNetwork();
  road(net, v(-1000, 0), v(0, 0), ONE_WAY_3);
  road(net, v(0, 0), v(1000, 0), ONE_WAY_4, 'left');
  const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
  const seg = net.getSegment(net.getNode(node)!.segments.find((s) => net.getSegment(s)!.start === node)!)!;
  const y = net.getNode(node)!.position.y;
  const endNode = net.getNode(seg.end)!;
  (endNode as { position: Vec2 }).position = { x: endNode.position.x, y };
  (seg as { c1: Vec2 }).c1 = { x: 1000 / 3, y };
  (seg as { c2: Vec2 }).c2 = { x: 2000 / 3, y };
  return RoadNetwork.fromJSON(net.toJSON());
}

function rampReq(net: RoadNetwork, x: number): RampRequest {
  const site = findRampSite(net, v(x, 0), 4)!;
  return { kind: 'entry', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: v(x - 250, -150) }, farElevation: 0, crossSectionId: 'ramp-1' };
}

describe('主线车道数增减', () => {
  it('取消后变回普通变速车道，再打开变回来', () => {
    const net = lanesChange();
    const p = planRamp(net, rampReq(net, -380));
    if (!p.ok) throw new Error(p.errors.join('；'));
    net.applyChangeset(p.changeset, 'forward');
    expect(rampLaneOf(net, p.nodeId)).toMatchObject({ laneChange: true, form: null });
    edit(net, p.nodeId, { laneChange: false });
    expect(rampLaneOf(net, p.nodeId)).toMatchObject({ laneChange: false, form: 'parallel' });
    expectValid(net);
    edit(net, p.nodeId, { laneChange: true });
    expect(rampLaneOf(net, p.nodeId)!.laneChange).toBe(true);
    expectValid(net);
  });

  it('修的时候就不要车道数增减', () => {
    const net = lanesChange();
    const p = planRamp(net, { ...rampReq(net, -380), lane: { laneChange: false } });
    expect(p.ok && p.laneChange).toBe(null);
  });
});
