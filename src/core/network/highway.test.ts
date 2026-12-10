import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { nodeType } from '../geometry/nodeType';
import { planRoad, v } from '../testing/scenarios';
import { planSectionBatch } from './sectionBatch';
import { planDualCarriageway } from './parallelRoad';
import { findRampSite } from './rampSite';
import { planRamp } from './rampPlan';
import { RoadNetwork } from './RoadNetwork';
import { EXPRESSWAY_AT_GRADE_MESSAGE } from './rules';
import { validateNetwork } from './validate';

// 高速公路单向幅（M5-P161）：修法、匝道与单幅快速路相同；平交比快速路严（拒绝）；修路时写进"除小客车外"100 km/h。

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net).join('\n')).toBe('');
  expect(checkGeometryInvariants(net, new GeometryCache(net)).join('\n')).toBe('');
}

function dualHighway(): RoadNetwork {
  const net = new RoadNetwork();
  const r = planDualCarriageway(net, { start: v(0, 0), end: v(1200, 0), crossSectionId: 'highway-1way-3', startElevation: 0, endElevation: 0, control: null });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

describe('高速公路', () => {
  it('双幅贴合（每幅 16 m，中心线在 ±8 m），合法；新路段"除小客车外"限速 100', () => {
    const net = dualHighway();
    expectValid(net);
    const ys = net.segmentIds().map((id) => net.getNode(net.getSegment(id)!.start)!.position.y).sort((a, b) => a - b);
    expect(ys).toEqual([-8, 8]);
    for (const id of net.segmentIds()) {
      const seg = net.getSegment(id)!;
      expect(seg.speedLimitKmh).toBeUndefined();
      expect(seg.otherSpeedLimitKmh).toBe(100);
    }
  });

  it('从右幅修出口匝道：分流节点合法，切出来的主线段保留"除小客车外"100', () => {
    const net = dualHighway();
    const site = findRampSite(net, v(500, -8), 3)!;
    const r = planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: v(800, -160) }, farElevation: 0, crossSectionId: 'ramp-1-8m' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(nodeType(net, r.nodeId)?.kind).toBe('diverge');
    expectValid(net);
    for (const id of net.segmentIds()) {
      const seg = net.getSegment(id)!;
      if (seg.crossSectionId === 'highway-1way-3') expect(seg.otherSpeedLimitKmh).toBe(100);
    }
  });

  it('普通道路与高速公路平面相交被拒绝', () => {
    const net = dualHighway();
    const r = planRoad(net, v(600, -100), v(600, 100));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContain(EXPRESSWAY_AT_GRADE_MESSAGE);
  });

  it('改横断面：高速公路与单幅快速路互换时限速回到新预设的默认值', () => {
    const net = dualHighway();
    const sid = net.segmentIds()[0]!;
    const r = planSectionBatch(net, [sid], { kind: 'section', crossSectionId: 'expressway-1way-3' }).result!;
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getSegment(sid)!.otherSpeedLimitKmh).toBeUndefined();
    const back = planSectionBatch(net, [sid], { kind: 'section', crossSectionId: 'highway-1way-3' }).result!;
    if (!back.ok) throw new Error(back.errors.join('；'));
    net.applyChangeset(back.changeset, 'forward');
    expect(net.getSegment(sid)!.otherSpeedLimitKmh).toBe(100);
  });

  it('存档往返：highway 类别的自定义横断面能读回', () => {
    const net = dualHighway();
    const preset = net.getCrossSection('highway-1way-3')!;
    net.registerCrossSection({ ...preset, id: 'my-highway', name: '自定义高速' });
    const json = net.toJSON();
    expect(JSON.stringify(json)).toContain('"roadClass":"highway"');
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(json)));
    expect(back.getCrossSection('my-highway')!.roadClass).toBe('highway');
    expect(back.toJSON()).toEqual(json);
  });
});
