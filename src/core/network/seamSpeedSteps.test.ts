import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { checkGeometryInvariants } from '../geometry/invariants';
import { straightBezier } from '../math/bezier';
import { addDualRoad, addRoad, planRoad, v } from '../testing/scenarios';
import { planParallelRoads } from './parallelRoad';
import { SEAM_STEP_LENGTH, seamSpeedSteps } from './rampConstants';
import { RoadNetwork } from './RoadNetwork';
import type { NodeId } from './types';
import { validateNetwork } from './validate';

// 高速公路与快速路直接相接（M5-P163）：衔接点上游的逐级限速过渡段。

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net).join('\n')).toBe('');
  expect(checkGeometryInvariants(net, new GeometryCache(net)).join('\n')).toBe('');
}

/** 从 nid 往上游沿高速公路各段的 [长度, 限速]，离衔接点近的在前。 */
function upstream(net: RoadNetwork, nid: NodeId): [number, number | undefined][] {
  const out: [number, number | undefined][] = [];
  for (let n = net.getNode(nid); n; ) {
    const sid = n.segments.find((s) => net.getSegment(s)!.end === n!.id);
    if (sid === undefined) break;
    const seg = net.getSegment(sid)!;
    out.push([Math.round(net.getCurve(sid)!.length), seg.speedLimitKmh]);
    n = net.getNode(seg.start);
  }
  return out;
}

describe('档位', () => {
  it('差超过 30 km/h 时按 20 km/h 一档', () => {
    expect(seamSpeedSteps(120, 80)).toEqual([100]);
    expect(seamSpeedSteps(120, 60)).toEqual([100, 80]);
    expect(seamSpeedSteps(100, 60)).toEqual([80]);
    expect(seamSpeedSteps(120, 90)).toEqual([]);
  });
});

describe('高速公路续画快速路', () => {
  it('3 车道接 3 车道：上游 1000 m 限速 100，"除小客车外"去掉，再往上游仍是 120', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(2500, 0), { cs: 'highway-1way-3' });
    const r = addRoad(net, v(2500, 0), v(3500, 0), { cs: 'expressway-1way-3' });
    expectValid(net);
    expect(upstream(net, r.startNodeId)).toEqual([
      [SEAM_STEP_LENGTH, 100],
      [1500, undefined],
    ]);
    const near = net.getSegment(net.getNode(r.startNodeId)!.segments.find((s) => net.getSegment(s)!.end === r.startNodeId)!)!;
    expect(near.otherSpeedLimitKmh).toBeUndefined();
  });

  it('3 车道接 2 车道：收车道的渐变段在 100 km/h 段内放得下', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(2500, 0), { cs: 'highway-1way-3' });
    const r = addRoad(net, v(2500, 0), v(3500, 0), { cs: 'expressway-1way-2' });
    expectValid(net);
    expect(upstream(net, r.startNodeId)[0]).toEqual([SEAM_STEP_LENGTH, 100]);
    const layout = computeJunctionLayout(net, r.startNodeId)!;
    expect(layout.transition!.speedKmh).toBe(100);
    expect(layout.problem ?? null).toBeNull();
  });

  it('先修快速路，再修高速公路接到它的起点：切新修的高速公路；撤销一次全部撤回', () => {
    const net = new RoadNetwork();
    const ex = addRoad(net, v(2500, 0), v(3500, 0), { cs: 'expressway-1way-3' });
    const before = net.segmentIds().length;
    const r = planRoad(net, v(0, 0), v(2500, 0), { cs: 'highway-1way-3' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.newSegmentIds).toHaveLength(2);
    net.applyChangeset(r.changeset, 'forward');
    expectValid(net);
    expect(upstream(net, ex.startNodeId)).toEqual([
      [SEAM_STEP_LENGTH, 100],
      [1500, undefined],
    ]);
    net.applyChangeset(r.changeset, 'backward');
    expect(net.segmentIds()).toHaveLength(before);
  });

  it('快速路接高速公路（驶入方向）不设', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(1000, 0), { cs: 'expressway-1way-3' });
    addRoad(net, v(1000, 0), v(3000, 0), { cs: 'highway-1way-3' });
    expectValid(net);
    for (const id of net.segmentIds()) expect(net.getSegment(id)!.speedLimitKmh).toBeUndefined();
  });

  it('上游不到 1000 m 时缩短，留 30 m 按 120 行驶；短到放不下一档时不切并警告', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0), { cs: 'highway-1way-3' });
    const r = addRoad(net, v(400, 0), v(1400, 0), { cs: 'expressway-1way-3' });
    expectValid(net);
    expect(upstream(net, r.startNodeId)).toEqual([
      [370, 100],
      [30, undefined],
    ]);

    const short = new RoadNetwork();
    addRoad(short, v(0, 0), v(100, 0), { cs: 'highway-1way-3' });
    const s = addRoad(short, v(100, 0), v(1100, 0), { cs: 'expressway-1way-3' });
    expect(s.warnings.some((w) => w.includes('放不下逐级限速过渡段'))).toBe(true);
    for (const id of short.segmentIds()) expect(short.getSegment(id)!.speedLimitKmh).toBeUndefined();
  });

  it('高速公路之间续画（限速相同）不设', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(1500, 0), { cs: 'highway-1way-3' });
    addRoad(net, v(1500, 0), v(3000, 0), { cs: 'highway-1way-3' });
    expect(net.segmentIds()).toHaveLength(1);
    expect(net.getSegment(net.segmentIds()[0]!)!.speedLimitKmh).toBeUndefined();
  });

  it('切点正好落在已有接缝上：不切，整段设 100', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(1500, 0), { cs: 'highway-1way-3' });
    addRoad(net, v(1500, 0), v(2500, 0), { cs: 'highway-1way-3', mergeSeams: false });
    const r = addRoad(net, v(2500, 0), v(3500, 0), { cs: 'expressway-1way-3' });
    expectValid(net);
    expect(upstream(net, r.startNodeId)).toEqual([
      [SEAM_STEP_LENGTH, 100],
      [1500, undefined],
    ]);
  });

  it('平行修路两笔接到双幅快速路：只有驶出高速的一幅设，切开前一笔的路段仍记在这条路的路段里', () => {
    const net = new RoadNetwork();
    const ex = addDualRoad(net, v(0, 0), v(1200, 0), { cs: 'expressway-1way-3' });
    const r = planParallelRoads(net, {
      pieces: [straightBezier(v(1200, 0), v(1700, 0)), straightBezier(v(1700, 0), v(2600, 0))],
      roads: [
        { crossSectionId: 'highway-1way-3', offset: -8, reversed: true, startNode: ex.endPair[1] },
        { crossSectionId: 'highway-1way-3', offset: 8, reversed: false, startNode: ex.endPair[0] },
      ],
      startElevation: 0,
      endElevation: 0,
    });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expectValid(net);
    // 西行一幅（高速驶入快速路）：衔接点上游 1000 m 限速 100，由第二笔 500 m 和第一笔切出的 500 m 组成
    expect(upstream(net, ex.endPair[1]).map(([len, kmh]) => [len, kmh])).toEqual([
      [500, 100],
      [500, 100],
      [400, undefined],
    ]);
    const [west, east] = r.roads;
    expect(west!.segmentIds.map((id) => Math.round(net.getCurve(id)!.length)).sort()).toEqual([400, 500, 500]);
    // 东行一幅（快速路驶入高速）不设
    for (const id of east!.segmentIds) expect(net.getSegment(id)!.speedLimitKmh).toBeUndefined();
  });
});
