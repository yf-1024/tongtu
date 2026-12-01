import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { distance, scale } from '../math/vec';
import { reverseBezier } from '../math/bezier';
import { solvePath } from './redrawChain';
import { splitMiddle } from './rampPath';
import { type PlanBase, extendBase, toPlanBase } from './planBase';
import { findRampSite, rampDrawStart } from './rampSite';
import { planRamp } from './rampPlan';
import { buildNet } from './rampTesting';
import { rampChainOf, planRedrawAny } from './rampRedraw';
import { rampJunction } from './rampRules';
import { planEditRampLane, rampLaneOf } from './rampLane';
import type { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

const v = (x: number, y: number): Vec2 => ({ x, y });

function planRampOk(net: RoadNetwork | PlanBase, req: Parameters<typeof planRamp>[1]) {
  const r = planRamp(net, req);
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r;
}

function mainNet(): RoadNetwork {
  return buildNet({ 1: v(0, 0), 2: v(1600, 0) }, [{ id: 1, from: 1, to: 2 }]);
}

describe('匝道重画保留变速车道设定', () => {
  it('改过长度和形式的出口，滑动分流点后保留；没改过的项重新取值', () => {
    const net = mainNet();
    const plan = planRampOk(net, { kind: 'exit', segmentId: 1, s: 500, far: { kind: 'point', position: v(760, -90) }, farElevation: 0, crossSectionId: 'ramp-1' });
    net.applyChangeset(plan.changeset, 'forward');
    const e = planEditRampLane(net, plan.nodeId, { form: 'parallel', length: 150 });
    if (!e.ok) throw new Error(e.errors.join('；'));
    net.applyChangeset(e.changeset, 'forward');
    const info = rampChainOf(net, plan.rampSegmentIds[0]!)!;
    if ('error' in info) throw new Error(info.error);
    const gore = info.ends[0] ?? info.ends[1]!;
    const r = planRedrawAny(net, { segmentId: plan.rampSegmentIds[0]!, vias: [], sites: { [gore.node]: v(560, 0) } });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const node = net.nodeIds().find((id) => rampJunction(net, id))!;
    expect(rampLaneOf(net, node)).toMatchObject({ form: 'parallel', length: 150 });
    expect(validateNetwork(net)).toEqual([]);
  });
});

describe('匝道重画', () => {
  it('出口：分合流点沿主线滑动，远端不动，结果合法，撤销回到原样', () => {
    const net = mainNet();
    const plan = planRampOk(net, { kind: 'exit', segmentId: 1, s: 500, far: { kind: 'point', position: v(760, -90) }, farElevation: 0, crossSectionId: 'ramp-1' });
    net.applyChangeset(plan.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const json = JSON.stringify(net.contentJSON());
    const info = rampChainOf(net, plan.rampSegmentIds[0]!)!;
    expect('error' in info).toBe(false);
    if ('error' in info) return;
    const gore = info.ends[0] ?? info.ends[1]!;
    const r = planRedrawAny(net, { segmentId: plan.rampSegmentIds[0]!, vias: [], sites: { [gore.node]: v(560, 0) } });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    // 新的分流点在 560 附近
    const junctions = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => rampJunction(net, n.id));
    expect(junctions.length).toBe(1);
    expect(Math.abs(junctions[0]!.position.x - 560)).toBeLessThan(2);
    // 远端位置保持
    const far = net.nodeIds().map((id) => net.getNode(id)!).find((n) => distance(n.position, v(760, -90)) < 1e-6);
    expect(far).toBeTruthy();
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(json);
  });

  it('入口：重画后仍是一个合流点', () => {
    const net = mainNet();
    const plan = planRampOk(net, { kind: 'entry', segmentId: 1, s: 800, far: { kind: 'point', position: v(560, -90) }, farElevation: 0, crossSectionId: 'ramp-1' });
    net.applyChangeset(plan.changeset, 'forward');
    const r = planRedrawAny(net, { segmentId: plan.rampSegmentIds[0]!, vias: [] });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    expect(net.nodeIds().map((id) => net.getNode(id)!).filter((n) => rampJunction(net, n.id)).length).toBe(1);
  });

  it('弯点：出口改成经过弯点，远端不动', () => {
    const net = mainNet();
    const plan = planRampOk(net, { kind: 'exit', segmentId: 1, s: 500, far: { kind: 'point', position: v(760, -90) }, farElevation: 0, crossSectionId: 'ramp-1' });
    net.applyChangeset(plan.changeset, 'forward');
    const r = planRedrawAny(net, { segmentId: plan.rampSegmentIds[0]!, vias: [v(650, -20)] });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const far = net.nodeIds().map((id) => net.getNode(id)!).find((n) => distance(n.position, v(760, -90)) < 1e-6);
    expect(far).toBeTruthy();
  });

  it('连接匝道：重画后仍是一出口一入口，撤销回到原样', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1600, 0), 3: v(1000, -100), 4: v(1000, -1900) }, [{ id: 1, from: 1, to: 2 }, { id: 2, from: 3, to: 4 }]);
    // 先修出连接匝道：出口在 A 线 x=400，入口在南行的 B 线上
    const exitSite = findRampSite(net, v(400, -1), 2)!;
    const entrySite = findRampSite(net, v(999, -600), 2)!;
    const from = rampDrawStart(net, exitSite, 'exit', 'ramp-1')!;
    const to = rampDrawStart(net, entrySite, 'entry', 'ramp-1')!;
    const solved = solvePath({ start: from.position, startDirection: from.direction, vias: [], end: to.position, endDirection: scale(to.direction, -1), minRadius: 60, floorRadius: 6 });
    if (!solved.ok) throw new Error(solved.error);
    const { first, second, ratio } = splitMiddle(solved.pieces);
    const r1 = planRampOk(net, { kind: 'exit', segmentId: exitSite.segmentId, s: exitSite.s, far: { kind: 'point', position: first[first.length - 1]!.p3 }, farElevation: 0, strokes: [{ type: 'path', beziers: first }], crossSectionId: 'ramp-1' });
    const base2 = extendBase(toPlanBase(net), r1.changeset);
    const again = findRampSite(base2, entrySite.position, 0.5)!;
    const r2 = planRampOk(base2, { kind: 'entry', segmentId: again.segmentId, s: again.s, far: { kind: 'node', nodeId: r1.farNodeId }, farElevation: ratio * 0, strokes: [{ type: 'path', beziers: second.map(reverseBezier).reverse() }], crossSectionId: 'ramp-1' });
    net.applyChangeset(r1.changeset, 'forward');
    net.applyChangeset(r2.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const json = JSON.stringify(net.contentJSON());
    const info = rampChainOf(net, r1.rampSegmentIds[0]!)!;
    if ('error' in info) throw new Error(info.error);
    expect(info.ends[0] && info.ends[1]).toBeTruthy();
    const r = planRedrawAny(net, { segmentId: r1.rampSegmentIds[0]!, vias: [] });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    expect(net.nodeIds().map((id) => net.getNode(id)!).filter((n) => rampJunction(net, n.id)).length).toBe(2);
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(json);
  });
});
