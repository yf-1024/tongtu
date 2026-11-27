import { describe, expect, it } from 'vitest';
import { type CubicBezier, straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { type ParallelRoadSpec, planParallelRoads } from './parallelRoad';
import { buildNet } from './rampTesting';

const v = (x: number, y: number): Vec2 => ({ x, y });

// 两条同向的单车道匝道：左边一条（偏移 -4）贴着主线右侧，右边一条（偏移 +14）离主线远，照常按普通单向路修
const roads: ParallelRoadSpec[] = [
  { crossSectionId: 'ramp-1-8m', offset: -4, reversed: false },
  { crossSectionId: 'ramp-1-8m', offset: 14, reversed: false },
];

function eastMain() {
  return buildNet({ 1: v(0, 0), 2: v(1200, 0) }, [{ id: 1, from: 1, to: 2 }]);
}

function plan(net: ReturnType<typeof eastMain>, pieces: CubicBezier[]) {
  return planParallelRoads(net, { pieces, roads, startElevation: 0, endElevation: 0, junctionLanes: 'single' });
}

describe('平行匝道：端点落在主线右侧触发分合流', () => {
  it('起点落在主线右侧：那条修成出口，另一条照常', () => {
    const net = eastMain();
    const r = plan(net, [straightBezier(v(400, -12), v(700, -150))]);
    expect(r.ok, r.ok ? '' : r.errors.join('；')).toBe(true);
    if (!r.ok) return;
    expect(r.roads.map((x) => x.ramp)).toEqual([true, false]);
    net.applyChangeset(r.changeset, 'forward');
    // 主线带上了减速车道；匝道远端在偏移线终点
    expect(net.segmentIds().some((id) => (net.getSegment(id)!.auxLanes?.length ?? 0) > 0)).toBe(true);
    const far = net.getNode(r.roads[0]!.endNodeId)!.position;
    expect(far.x).toBeCloseTo(700 + 4 * (138 / Math.hypot(300, 138)), 0);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('终点落在主线右侧：那条修成入口', () => {
    const net = eastMain();
    const r = plan(net, [straightBezier(v(100, -150), v(400, -12))]);
    expect(r.ok, r.ok ? '' : r.errors.join('；')).toBe(true);
    if (!r.ok) return;
    expect(r.roads.map((x) => x.ramp)).toEqual([true, false]);
    net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentIds().some((id) => (net.getSegment(id)!.auxLanes?.length ?? 0) > 0)).toBe(true);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('两端都落在主线右侧：修成连接匝道', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(1200, -500), 4: v(0, -500) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4 },
    ]);
    const pen: CubicBezier = { p0: v(300, -12), p1: v(620, -12), p2: v(620, -488), p3: v(300, -488) };
    const r = planParallelRoads(net, { pieces: [pen], roads: [roads[0]!, { ...roads[1]!, offset: 40 }], startElevation: 0, endElevation: 0, junctionLanes: 'single' });
    expect(r.ok, r.ok ? '' : r.errors.join('；')).toBe(true);
    if (!r.ok) return;
    expect(r.roads.map((x) => x.ramp)).toEqual([true, false]);
    net.applyChangeset(r.changeset, 'forward');
    // 两条主线都带上了变速车道
    const withAux = net.segmentIds().filter((id) => (net.getSegment(id)!.auxLanes?.length ?? 0) > 0);
    const ys = new Set(withAux.map((id) => Math.round(net.getNode(net.getSegment(id)!.start)!.position.y)));
    expect(ys).toEqual(new Set([0, -500]));
  });

  it('默认反向的那条起点贴着主线右侧：改为与笔同向修成出口', () => {
    const net = eastMain();
    const r = planParallelRoads(net, {
      pieces: [straightBezier(v(400, -12), v(700, -150))],
      roads: [
        { crossSectionId: 'ramp-1-8m', offset: -4, reversed: true },
        { crossSectionId: 'ramp-1-8m', offset: 14, reversed: false },
      ],
      startElevation: 0,
      endElevation: 0,
    });
    expect(r.ok, r.ok ? '' : r.errors.join('；')).toBe(true);
    if (!r.ok) return;
    expect(r.roads.map((x) => [x.ramp, x.reversed])).toEqual([
      [true, false],
      [false, false],
    ]);
  });

  it('一条路两端都落在主线右侧、要求的方向相反：拒绝并说明', () => {
    // 笔从主线右侧向东南出发，绕回来向西北落到主线右侧
    const pen: CubicBezier = { p0: v(400, -11), p1: v(600, -150), p2: v(900, -150), p3: v(800, -11) };
    const r = planParallelRoads(eastMain(), {
      pieces: [pen],
      roads: [
        { crossSectionId: 'ramp-1-8m', offset: 0, reversed: false },
        { crossSectionId: 'ramp-1-8m', offset: 20, reversed: false },
      ],
      startElevation: 0,
      endElevation: 0,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toContain('要求的行车方向相反');
  });

  it('两端落在同一条主线同一侧、集散车道横断面：修成集散车道', () => {
    const net = eastMain();
    const r = planParallelRoads(net, {
      pieces: [straightBezier(v(200, -11), v(800, -11))],
      roads: [
        { crossSectionId: 'cd-1', offset: 0, reversed: false },
        { crossSectionId: 'ramp-1-8m', offset: 30, reversed: false },
      ],
      startElevation: 0,
      endElevation: 0,
    });
    expect(r.ok, r.ok ? '' : r.errors.join('；')).toBe(true);
    if (!r.ok) return;
    expect(r.roads.map((x) => x.ramp)).toEqual([true, false]);
    net.applyChangeset(r.changeset, 'forward');
    // 中段在主线红线外 2 m 分隔带之外：中心线 y = −(8 + 2 + 4)
    const middle = net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'cd-1');
    expect(middle.some((id) => Math.abs(net.getCurve(id)!.bezier.p0.y + 14) < 0.01)).toBe(true);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('两端在同一主线链的两条路段上（中间是延续节点）、集散车道横断面：同样修成集散车道', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(500, 0), 3: v(1200, 0) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3 },
    ]);
    const r = planParallelRoads(net, {
      pieces: [straightBezier(v(200, -11), v(800, -11))],
      roads: [
        { crossSectionId: 'cd-1', offset: 0, reversed: false },
        { crossSectionId: 'ramp-1-8m', offset: 30, reversed: false },
      ],
      startElevation: 0,
      endElevation: 0,
    });
    expect(r.ok, r.ok ? '' : r.errors.join('；')).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    const middle = net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'cd-1');
    expect(middle.some((id) => Math.abs(net.getCurve(id)!.bezier.p0.y + 14) < 0.01)).toBe(true);
  });

  it('两端落在同一条主线同一侧、普通匝道横断面：拒绝，提示选集散车道横断面', () => {
    const r = planParallelRoads(eastMain(), {
      pieces: [straightBezier(v(400, -11), v(800, -11))],
      roads: [
        { crossSectionId: 'ramp-1-8m', offset: 0, reversed: false },
        { crossSectionId: 'ramp-1-8m', offset: 20, reversed: false },
      ],
      startElevation: 0,
      endElevation: 0,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toContain('集散车道横断面');
  });

  it('从一组路端续画、终点落在主线右侧：入口的远端就是已有路端节点，两段相连', () => {
    const net = eastMain();
    const first = plan(net, [straightBezier(v(100, -150), v(250, -81))]);
    expect(first.ok, first.ok ? '' : first.errors.join('；')).toBe(true);
    if (!first.ok) return;
    net.applyChangeset(first.changeset, 'forward');
    const ends = first.roads.map((x) => x.endNodeId);
    const r = planParallelRoads(net, {
      pieces: [straightBezier(v(250, -81), v(400, -12))],
      roads: roads.map((x, i) => ({ ...x, startNode: ends[i]! })),
      startElevation: 0,
      endElevation: 0,
      junctionLanes: 'single',
    });
    expect(r.ok, r.ok ? '' : r.errors.join('；')).toBe(true);
    if (!r.ok) return;
    expect(r.roads[0]!.ramp).toBe(true);
    expect(r.roads[0]!.startNodeId).toBe(ends[0]);
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getNode(ends[0]!)!.segments.length).toBe(2);
  });
});
