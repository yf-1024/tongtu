import { describe, expect, it } from 'vitest';
import { bezierPoint } from '../math/bezier';
import { buildPathLine, locateOnLine } from '../snapping/offsetLine';
import { addRoad } from '../testing/scenarios';
import { planCollectorLane } from './collectorLane';
import { planRamp } from './rampPlan';
import { longNet, v } from './rampPlanTesting';
import { findRampSite } from './rampSite';
import { RoadNetwork } from './RoadNetwork';
import type { SegmentId } from './types';
import { validateNetwork } from './validate';
import { GeometryCache } from '../geometry/GeometryCache';
import { shoulderProblems } from '../testing/shoulders';
import { buildNet } from './rampTesting';

// 集散车道（JTG/T D21 第 10.7 节）：主线半宽 8 m + 分隔带 2 m + 集散车道半宽 4 m，中心线离主线中心线 14 m。

/** 主线右侧（行车方向右边）x 处的点：主线向东时是南侧。 */
function site(net: RoadNetwork, p: { x: number; y: number }) {
  return findRampSite(net, p, 15)!;
}

function build(net: RoadNetwork, a: { x: number; y: number }, b: { x: number; y: number }, cs = 'cd-1') {
  const r = planCollectorLane(net, { exit: site(net, a), entry: site(net, b), crossSectionId: cs });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return r;
}

/** 集散车道各路段上采样点到中心线 center 的距离（只取整段都在中段、离两端分合流点超过 margin 的路段）。 */
function middleDistances(net: RoadNetwork, cs: string, dist: (p: { x: number; y: number }) => number): number[] {
  const out: number[] = [];
  for (const id of net.segmentIds()) {
    const seg = net.getSegment(id)!;
    if (seg.crossSectionId !== cs || seg.startShift !== undefined || seg.endShift !== undefined) continue;
    const bz = net.getCurve(id)!.bezier;
    for (let i = 0; i <= 8; i++) out.push(dist(bezierPoint(bz, i / 8)));
  }
  return out;
}

describe('planCollectorLane：直主线', () => {
  for (const cs of ['cd-1', 'cd-2']) {
    it(`${cs}：与主线红线隔 2 m 平行，两端是出口、入口，路网合法`, () => {
      const net = longNet(2000);
      const r = build(net, v(200, -10), v(900, -10), cs);
      expect(validateNetwork(net).join('\n')).toBe('');
      // 两端过渡段的半径不低于规范一般值
      expect(r.ok && [...r.first.shape.radiusSpans, ...r.second.shape.radiusSpans]).toEqual([]);
      const half = cs === 'cd-1' ? 4 : 6;
      const ys = middleDistances(net, cs, (p) => -p.y);
      expect(ys.length).toBeGreaterThan(0);
      for (const y of ys) expect(y).toBeCloseTo(8 + 2 + half, 1);
      // 出口一段从分流节点出发、入口一段到合流节点：各带一端偏移（2 车道时两端是单车道的匝道段：双车道匝道出入口默认按单车道接主线）
      expect(r.first.rampSegmentIds.length + r.second.rampSegmentIds.length).toBeGreaterThanOrEqual(2);
      const shifted = net.segmentIds().filter((id) => {
        const s = net.getSegment(id)!;
        return s.startShift !== undefined || s.endShift !== undefined;
      });
      expect(shifted).toHaveLength(2);
      // 主线上有减速车道和加速车道
      const aux = net.segmentIds().filter((id) => (net.getSegment(id)!.auxLanes?.length ?? 0) > 0);
      expect(aux.length).toBeGreaterThanOrEqual(2);
    });
  }

  it('之后能从集散车道分出一条匝道、汇入一条匝道', () => {
    const net = longNet(2000);
    build(net, v(100, -10), v(1100, -10));
    const cdSite = (x: number) => {
      const s = findRampSite(net, v(x, -20), 6)!;
      expect(net.getSegment(s.segmentId)!.crossSectionId).toBe('cd-1');
      return s;
    };
    const ex = cdSite(400);
    const r1 = planRamp(net, { kind: 'exit', segmentId: ex.segmentId, s: ex.s, far: { kind: 'point', position: v(620, -160) }, farElevation: 0, crossSectionId: 'ramp-1-8m' });
    if (!r1.ok) throw new Error(r1.errors.join('；'));
    net.applyChangeset(r1.changeset, 'forward');
    const en = cdSite(850);
    const r2 = planRamp(net, { kind: 'entry', segmentId: en.segmentId, s: en.s, far: { kind: 'point', position: v(650, -200) }, farElevation: 0, crossSectionId: 'ramp-1-8m' });
    if (!r2.ok) throw new Error(r2.errors.join('；'));
    net.applyChangeset(r2.changeset, 'forward');
    expect(validateNetwork(net).join('\n')).toBe('');
  });

  it('集散车道上相邻两个分流点太近：按 JTG/T D21 表 10.5.1 警告', () => {
    const net = longNet(2000);
    build(net, v(100, -10), v(1100, -10));
    const exitAt = (x: number, far: { x: number; y: number }) => {
      const s = findRampSite(net, v(x, -20), 6)!;
      return planRamp(net, { kind: 'exit', segmentId: s.segmentId, s: s.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1-8m' });
    };
    const r1 = exitAt(350, v(560, -150));
    if (!r1.ok) throw new Error(r1.errors.join('；'));
    net.applyChangeset(r1.changeset, 'forward');
    const r2 = exitAt(500, v(760, -260));
    if (!r2.ok) throw new Error(r2.errors.join('；'));
    expect(r2.warnings.join('；')).toContain('JTG/T D21 表 10.5.1');
  });

  it('2 车道集散车道（两端是单车道段）上相邻两个分流点太近：同样按表 10.5.1 警告', () => {
    const net = longNet(2000);
    build(net, v(100, -10), v(1100, -10), 'cd-2');
    const exitAt = (x: number, far: { x: number; y: number }) => {
      const s = findRampSite(net, v(x, -24), 6)!;
      expect(net.getSegment(s.segmentId)!.crossSectionId).toBe('cd-2');
      return planRamp(net, { kind: 'exit', segmentId: s.segmentId, s: s.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1-8m' });
    };
    const r1 = exitAt(350, v(560, -150));
    if (!r1.ok) throw new Error(r1.errors.join('；'));
    net.applyChangeset(r1.changeset, 'forward');
    const r2 = exitAt(500, v(760, -260));
    if (!r2.ok) throw new Error(r2.errors.join('；'));
    expect(r2.warnings.join('；')).toContain('JTG/T D21 表 10.5.1');
  });

  it('终点在起点上游、左侧、太近、不在同一条主线上：报错', () => {
    const net = longNet(2000);
    const plan = (a: { x: number; y: number }, b: { x: number; y: number }) => planCollectorLane(net, { exit: site(net, a), entry: site(net, b), crossSectionId: 'cd-1' });
    const err = (r: ReturnType<typeof plan>) => (r.ok ? '' : r.errors.join('；'));
    expect(err(plan(v(900, -10), v(200, -10)))).toContain('下游');
    expect(err(plan(v(200, 10), v(900, 10)))).toContain('右侧');
    expect(err(plan(v(400, -10), v(440, -10)))).toContain('太近');
    addRoad(net, v(0, -400), v(1200, -400), { cs: 'expressway-1way-3' });
    expect(err(plan(v(200, -10), v(900, -410)))).toContain('同一条主线');
  });
});

describe('planCollectorLane：高速公路主线', () => {
  it('鼻端更远时加长两端过渡段，鼻端之后的路肩过渡不陡于 JTG/T D21 表 10.9.1-2', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(2000, 0) }, [{ id: 1, from: 1, to: 2, cs: 'highway-1way-3' }]);
    build(net, v(200, -10), v(1100, -10));
    expect(validateNetwork(net).join('\n')).toBe('');
    expect(shoulderProblems(net, new GeometryCache(net))).toEqual([]);
  });
});

describe('planCollectorLane：弯主线', () => {
  it('沿弯道外侧平行，中段离主线中心线 14 m', () => {
    const net = new RoadNetwork();
    const sid: SegmentId = addRoad(net, v(0, 0), v(1200, 0), { control: v(600, 300), cs: 'expressway-1way-3' }).newSegmentIds[0]!;
    const center = buildPathLine([net.getCurve(sid)!.bezier]);
    const at = (x: number) => {
      const p = locateOnLine(center, v(x, 2 * x * (1 - x / 1200) * 0.5 - 12));
      return v(p.point.x - p.tangent.y * 10, p.point.y + p.tangent.x * -10);
    };
    // 右侧（南、外侧）两点
    build(net, at(250), at(950));
    expect(validateNetwork(net).join('\n')).toBe('');
    const ds = middleDistances(net, 'cd-1', (p) => locateOnLine(center, p).distance);
    expect(ds.length).toBeGreaterThan(0);
    for (const d of ds) expect(d).toBeCloseTo(14, 0);
    expect(Math.max(...ds) - Math.min(...ds)).toBeLessThan(0.3);
  });
});
