import { describe, expect, it } from 'vitest';
import type { MidCrossingControl } from '../network/types';
import { planAddMidCrossing } from '../network/midCrossings';
import { RoadNetwork } from '../network/RoadNetwork';
import { addRoad, v } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { computeJunctionLayout } from './junctionLayout';
import { CROSSWALK_OFFSET, crosswalkWidthFor } from './constants';

function build(control: MidCrossingControl = 'zebra', cs = 'arterial-3board-6') {
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(200, 0), { cs });
  const r = planAddMidCrossing(net, net.segmentIds()[0]!, 200, control);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  const node = net.nodeIds().find((id) => net.getNode(id)!.midCrossing)!;
  return { net, node };
}

const kindsOf = (ms: readonly { kind: string }[]) => ms.filter((m) => m.kind === 'crosswalk-warning').length;

describe('路段人行横道：几何', () => {
  it('两条臂退让到横道带居中，只有一条横道带和一条横道', () => {
    const { net, node } = build();
    const layout = computeJunctionLayout(net, node)!;
    expect(layout.kind).toBe('junction');
    expect(layout.crossing).not.toBeNull();
    const w = crosswalkWidthFor('arterial');
    for (const c of layout.cuts) expect(c.cutback).toBeCloseTo(CROSSWALK_OFFSET + w / 2, 6);
    const cache = new GeometryCache(net);
    const bands = cache.getCrossingBands(node);
    expect(bands).toHaveLength(1);
    expect(bands[0]!.far - bands[0]!.near).toBeCloseTo(w, 6);
    expect(cache.getCrosswalks(node)).toHaveLength(1);
    const j = cache.getJunction(node)!;
    expect(j.markings.some((m) => m.kind === 'crosswalk')).toBe(true);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('每条连接都穿过这条横道', () => {
    const { net, node } = build();
    const cache = new GeometryCache(net);
    const crossings = cache.getConnectionCrossings(node);
    const j = cache.getJunction(node)!;
    expect(crossings).toHaveLength(j.connections.length);
    for (const c of crossings) expect(c.map((x) => x.crosswalk)).toEqual([0]);
  });

  it('两个方向的进口都有停止线；斑马线画预告标识线，按钮信号不画', () => {
    for (const [control, warned] of [['zebra', true], ['button', false]] as const) {
      const { net } = build(control);
      const cache = new GeometryCache(net);
      for (const id of net.segmentIds()) {
        const ms = cache.getSegment(id)!.markings;
        expect(ms.some((m) => m.kind === 'stop-line')).toBe(true);
        expect(kindsOf(ms) > 0).toBe(warned);
      }
    }
  });
});

describe('路段人行横道：标线断开', () => {
  it('纵向分界线不进横道带，车行道边缘线照画', () => {
    const { net, node } = build();
    const j = new GeometryCache(net).getJunction(node)!;
    const half = crosswalkWidthFor('arterial') / 2;
    const longitudinal = j.markings.filter((m) => !['crosswalk', 'stop-line', 'crosswalk-warning', 'edge-line'].includes(m.kind));
    expect(longitudinal.length).toBeGreaterThan(0);
    for (const m of longitudinal) for (const p of m.points) expect(Math.abs(p.x - net.getNode(node)!.position.x)).toBeGreaterThanOrEqual(half - 0.01);
    const edge = j.markings.filter((m) => m.kind === 'edge-line');
    const x0 = net.getNode(node)!.position.x;
    expect(edge.some((m) => Math.min(...m.points.map((p) => p.x)) < x0 - half && Math.max(...m.points.map((p) => p.x)) > x0 + half)).toBe(true);
  });
});

describe('路段人行横道：分隔带断开', () => {
  it('机非分隔带（绿化带）和中央分隔带在横道节点范围内换成路面，两端有端面；横道节点外的路段照旧', () => {
    for (const cs of ['arterial-3board-6', 'arterial-4board-6']) {
      const { net, node } = build('zebra', cs);
      const cache = new GeometryCache(net);
      const bend = cache.getJunction(node)!.bend!;
      const raised = (e: { kind: string; style?: string }) => e.kind === 'median' && e.style !== 'paint';
      expect(bend.surfaces.some((st) => raised(st.element))).toBe(false);
      const opened = bend.openedMedians ?? [];
      expect(opened.length).toBeGreaterThan(0);
      for (const m of opened) expect(raised(m.element)).toBe(true);
      // 路段横断面里的实体分隔带（含机非分隔带）一条不剩地断开
      const seg = net.getSegment(net.segmentIds()[0]!)!;
      const roadElements = net.getCrossSection(seg.crossSectionId)!.elements;
      const raisedCount = roadElements.filter((e) => raised(e)).length;
      expect(opened.length).toBe(raisedCount);
      // 路段本身的横断面不变：分隔带还在
      expect(roadElements.some((e) => raised(e))).toBe(true);
    }
  });
});
