import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { PIER_COLUMN_RADIUS, PIER_SIDE_CLEARANCE, columnPoint } from '../geometry/piers';
import type { Pier } from '../geometry/types';
import { bezierPoint } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { projectOnPolyline } from '../math/polyline';
import type { Vec2 } from '../math/types';
import { distance } from '../math/vec';
import { elementSpans } from '../network/crossSections';
import { planAddRoad } from '../network/operations';
import { RoadNetwork } from '../network/RoadNetwork';
import type { SegmentId } from '../network/types';
import { validateNetwork } from '../network/validate';
import { addRoad, planRoad, v } from '../testing/scenarios';
import { alongRoadPath, planAlongRoad } from './alongRoad';
import { computeSnap } from './snap';
import type { AlongPoint, SnapQuery } from './types';

// 双层道路（docs/modules/snapping.md"语义"、docs/modules/road-planning.md"双层道路"）：中心线重合按净空放行、沿已有道路正上方吸附和修路。

const LOWER = 'arterial-4board-6';
const LOWER_NAME = '6 车道 · 中央分隔 + 机非分隔';

function query(over: Partial<SnapQuery> & { cursor: Vec2 }): SnapQuery {
  return {
    elevation: 0,
    radius: 6,
    role: 'start',
    crossSectionId: LOWER,
    start: null,
    control: null,
    previousDirection: null,
    settings: { grid: true, align: true, angle: true },
    free: false,
    ...over,
  };
}

function allPiers(net: RoadNetwork, cache: GeometryCache): Pier[] {
  const out: Pier[] = [];
  for (const id of net.segmentIds()) out.push(...(cache.getSegmentPiers(id)?.piers ?? []));
  for (const id of net.nodeIds()) out.push(...(cache.getJunctionPiers(id)?.piers ?? []));
  return out;
}

/** 中央绿化带（arterial-4board-6 的第 9 个元素）相对中心线的横向范围，向右为正。 */
function medianRange(net: RoadNetwork): [number, number] {
  const sp = elementSpans(net.getCrossSection(LOWER)!)[9]!;
  return [sp.left, sp.right];
}

/** 桥墩都是单柱、立在下层道路 lower 的中央绿化带里（柱子加安全带不出绿化带）。 */
function expectPiersInMedian(net: RoadNetwork, cache: GeometryCache, lower: readonly SegmentId[]) {
  const [lo, hi] = medianRange(net);
  expect(hi - lo).toBe(4);
  const piers = allPiers(net, cache);
  expect(piers.length).toBeGreaterThan(0);
  const curves = lower.map((id) => buildSampledCurve(net.getCurve(id)!.bezier));
  for (const p of piers) {
    expect(p.gantry).toBe(false);
    expect(p.columns.length).toBe(1);
    const c = columnPoint(p, p.columns[0]!);
    const d = Math.min(...curves.map((k) => projectOnPolyline(k.points, k.stations, c).distance));
    expect(d + PIER_COLUMN_RADIUS + PIER_SIDE_CLEARANCE).toBeLessThanOrEqual(hi + 0.01);
  }
}

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

/** 弧形的下层道路：一条路段。 */
function arcNetwork(): { net: RoadNetwork; lower: SegmentId } {
  const net = new RoadNetwork();
  addRoad(net, v(-300, 0), v(300, 0), { cs: LOWER, control: v(0, 300) });
  return { net, lower: net.segmentIds()[0]! };
}

describe('规划：中心线重合按净空放行', () => {
  it('直线：沿 arterial-4board-6 正上方（中心线重合）修高架通过，不与下层相连，桥墩在中央绿化带里', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: LOWER });
    const lowerIds = net.segmentIds();
    const lowerJson = JSON.stringify(lowerIds.map((id) => net.getSegment(id)));
    const r = planRoad(net, v(-250, 0), v(250, 0), { cs: LOWER, z0: 8, z1: 8 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings).toEqual([]);
    net.applyChangeset(r.changeset, 'forward');
    // 下层路段没有被切分，节点没有多出臂
    expect(JSON.stringify(lowerIds.map((id) => net.getSegment(id)))).toBe(lowerJson);
    expect(net.segmentCount).toBe(2);
    expect(net.nodeCount).toBe(4);
    for (const nid of net.nodeIds()) expect(net.getNode(nid)!.segments.length).toBe(1);
    expectValid(net);
    expectPiersInMedian(net, new GeometryCache(net), lowerIds);
  });

  it('弧线：起终点在同一条弧线路段正上方，新曲线是它的对应一段，逐点重合（< 1 cm），桥墩在中央绿化带里', () => {
    const { net, lower } = arcNetwork();
    const from: AlongPoint = { segmentId: lower, t: 0.15 };
    const to: AlongPoint = { segmentId: lower, t: 0.85 };
    const path = alongRoadPath(net, from, to)!;
    expect(path.length).toBe(1);
    const lowerBez = net.getCurve(lower)!.bezier;
    const r = planAlongRoad(net, {
      start: { kind: 'point', position: bezierPoint(lowerBez, from.t) },
      end: { kind: 'point', position: bezierPoint(lowerBez, to.t) },
      path,
      crossSectionId: LOWER,
      startElevation: 8,
      endElevation: 8,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(r.newSegmentIds.length).toBe(1);
    const upper = net.getCurve(r.newSegmentIds[0]!)!.bezier;
    let maxErr = 0;
    for (let k = 0; k <= 200; k++) {
      const u = k / 200;
      maxErr = Math.max(maxErr, distance(bezierPoint(upper, u), bezierPoint(lowerBez, from.t + (to.t - from.t) * u)));
    }
    expect(maxErr).toBeLessThan(0.01);
    expect(net.getNode(net.getSegment(lower)!.start)!.segments).toEqual([lower]);
    expectValid(net);
    expectPiersInMedian(net, new GeometryCache(net), [lower]);
  });

  it('反向沿弧线修（终点参数小于起点）同样重合', () => {
    const { net, lower } = arcNetwork();
    const path = alongRoadPath(net, { segmentId: lower, t: 0.7 }, { segmentId: lower, t: 0.2 })!;
    const lowerBez = net.getCurve(lower)!.bezier;
    for (let k = 0; k <= 50; k++) {
      const u = k / 50;
      expect(distance(bezierPoint(path[0]!, u), bezierPoint(lowerBez, 0.7 - 0.5 * u))).toBeLessThan(1e-9);
    }
  });

  it('高差 4 m：被拒，给出净空提示（直线、弧线）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: LOWER });
    const r = planRoad(net, v(-250, 0), v(250, 0), { cs: LOWER, z0: 4, z1: 4 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(['与已有道路重叠，净空不足：路面高差 4.0 m，大货车（高 4 m）加桥面厚 1 m 至少要 5 m，还差 1.0 m：上面的路抬高或下面的路降低，合计 1.0 m']);
    const { net: arc, lower } = arcNetwork();
    const path = alongRoadPath(arc, { segmentId: lower, t: 0.15 }, { segmentId: lower, t: 0.85 })!;
    const r2 = planAlongRoad(arc, {
      start: { kind: 'point', position: path[0]!.p0 },
      end: { kind: 'point', position: path[0]!.p3 },
      path,
      crossSectionId: LOWER,
      startElevation: 4,
      endElevation: 4,
    });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.errors.join('；')).toMatch(/净空不足：路面高差 4\.0 m/);
  });

  it('坡道：重叠部分有一处高差不够就拒绝，提示最小高差', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: LOWER });
    // 从离地 3 m 升到 9 m：重叠区间起点高差只有 3 m
    const r = planRoad(net, v(-100, 0), v(100, 0), { cs: LOWER, z0: 3, z1: 9 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toEqual(['与已有道路重叠，净空不足：路面高差 3.0 m，大货车（高 4 m）加桥面厚 1 m 至少要 5 m，还差 2.0 m：上面的路抬高或下面的路降低，合计 2.0 m']);
  });

  it('同层重叠照样被拒，提示文字不变', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: LOWER });
    for (const z of [0, 0.5]) {
      const r = planRoad(net, v(-250, 0), v(250, 0), { cs: LOWER, z0: z, z1: z });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors).toEqual(['与已有道路重叠']);
    }
  });
});

describe('沿已有道路跨几条路段', () => {
  /** 下层：一条路在 (0, 0) 处折一下（延续节点），两条路段。 */
  function bentNetwork() {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(0, 0), { cs: LOWER });
    addRoad(net, v(0, 0), v(280, 60), { cs: LOWER });
    const [a, b] = net.segmentIds() as [SegmentId, SegmentId];
    return { net, a, b };
  }

  it('按各段依次接，在下层节点正上方分段；一个变更集，撤销一次撤回', () => {
    const { net, a, b } = bentNetwork();
    const before = JSON.stringify(net.contentJSON());
    const from: AlongPoint = { segmentId: a, t: 0.3 };
    const to: AlongPoint = { segmentId: b, t: 0.6 };
    const path = alongRoadPath(net, from, to)!;
    expect(path.length).toBe(2);
    expect(distance(path[0]!.p3, v(0, 0))).toBeLessThan(1e-9);
    expect(distance(path[1]!.p0, v(0, 0))).toBeLessThan(1e-9);
    const r = planAlongRoad(net, {
      start: { kind: 'point', position: path[0]!.p0 },
      end: { kind: 'point', position: path[1]!.p3 },
      path,
      crossSectionId: LOWER,
      startElevation: 8,
      endElevation: 8,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.newSegmentIds.length).toBe(2);
    net.applyChangeset(r.changeset, 'forward');
    expectValid(net);
    // 下层延续节点不多出臂
    const mid = net.nodeIds().find((id) => distance(net.getNode(id)!.position, v(0, 0)) < 1e-9 && net.getNode(id)!.elevation === 0)!;
    expect(net.getNode(mid)!.segments.length).toBe(2);
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('平曲线长度按整条判：下层弯道被切成两段，沿它修的高架不按单段报短', () => {
    const net = new RoadNetwork();
    // 一条约 100 m 的弯道被中间的路切成两段，每段约 50 m（短于 40 km/h 的极限值 70 m）
    addRoad(net, v(0, 0), v(100, 0), { cs: 'collector-4', control: v(50, 10) });
    addRoad(net, v(50, -100), v(50, 100));
    const [a, b] = net.segmentIds().filter((id) => net.getCurve(id)!.maxCurvature > 1e-9) as [SegmentId, SegmentId];
    const path = alongRoadPath(net, { segmentId: a, t: 0 }, { segmentId: b, t: 1 })!;
    expect(path.length).toBe(2);
    const r = planAlongRoad(net, { start: { kind: 'point', position: path[0]!.p0 }, end: { kind: 'point', position: path[path.length - 1]!.p3 }, path, crossSectionId: 'collector-4', startElevation: 8, endElevation: 8 });
    expect(r.ok).toBe(true);
    expect(r.warnings.filter((w) => w.startsWith('平曲线长度 ') && w.includes('低于极限值'))).toEqual([]);
  });

  it('反方向（从后一段走回前一段）也能找到路径', () => {
    const { net, a, b } = bentNetwork();
    const path = alongRoadPath(net, { segmentId: b, t: 0.5 }, { segmentId: a, t: 0.5 })!;
    expect(path.length).toBe(2);
    expect(distance(path[0]!.p3, v(0, 0))).toBeLessThan(1e-9);
    expect(distance(path[1]!.p3, v(-150, 0))).toBeLessThan(1e-6);
  });

  it('两条路段不相连：没有路径', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(-100, 0), { cs: LOWER });
    addRoad(net, v(100, 0), v(300, 0), { cs: LOWER });
    const [a, b] = net.segmentIds() as [SegmentId, SegmentId];
    expect(alongRoadPath(net, { segmentId: a, t: 0.5 }, { segmentId: b, t: 0.5 })).toBeNull();
  });
});

describe('吸附：已有道路正上方、正下方', () => {
  const net = new RoadNetwork();
  addRoad(net, v(-300, 0), v(300, 0), { cs: LOWER });
  const lower = net.segmentIds()[0]!;

  it('高差 ≥ 5 m：光标靠近中心线吸到正上方，高程取绘制高度，提示"沿 xx 正上方"', () => {
    const r = computeSnap(net, query({ cursor: v(50.3, 4), elevation: 8 }));
    expect(r.kind).toBe('along-segment');
    expect(r.target).toEqual({ kind: 'point', position: r.position });
    expect(r.position.x).toBeCloseTo(50.3, 6);
    expect(r.position.y).toBeCloseTo(0, 9);
    expect(r.elevation).toBe(8);
    expect(r.notes).toEqual([`沿「${LOWER_NAME}」正上方`]);
    expect(r.along?.segmentId).toBe(lower);
  });

  it('高差不到 5 m 不吸；同层仍吸到路段上；放控制点时、按住 Alt 时不吸', () => {
    expect(computeSnap(net, query({ cursor: v(50, 4), elevation: 4 })).kind).not.toBe('along-segment');
    expect(computeSnap(net, query({ cursor: v(50, 4), elevation: 0 })).kind).toBe('segment');
    const start = { position: v(0, 50), elevation: 8, target: { kind: 'point' as const, position: v(0, 50) } };
    expect(computeSnap(net, query({ cursor: v(50, 4), elevation: 8, role: 'control', start })).kind).not.toBe('along-segment');
    // 按住 Alt：不吸，可以偏开中心线画
    const free = computeSnap(net, query({ cursor: v(50, 0.3), elevation: 8, free: true }));
    expect(free.kind).toBe('free');
    expect(free.position).toEqual(v(50, 0.3));
  });

  it('离路段端点不到一个最短路段长时挪到端点正上方', () => {
    const r = computeSnap(net, query({ cursor: v(295, 1), elevation: 8 }));
    expect(r.kind).toBe('along-segment');
    expect(r.position).toEqual(net.getCurve(lower)!.bezier.p3);
    expect(r.along?.t).toBe(1);
  });

  it('已有高架、在地面画：吸到正下方', () => {
    const n2 = new RoadNetwork();
    addRoad(n2, v(-300, 0), v(300, 0), { cs: LOWER, z0: 8, z1: 8 });
    const r = computeSnap(n2, query({ cursor: v(10, -3), elevation: 0 }));
    expect(r.kind).toBe('along-segment');
    expect(r.elevation).toBe(0);
    expect(r.notes).toEqual([`沿「${LOWER_NAME}」正下方`]);
  });

  it('吸在正上方的端点修路：不与下层生成路口', () => {
    const a = computeSnap(net, query({ cursor: v(-200, 2), elevation: 8 }));
    const b = computeSnap(net, query({ cursor: v(200, -2), elevation: 8, role: 'end' }));
    const r = planAddRoad(net, {
      start: a.target,
      end: b.target,
      crossSectionId: LOWER,
      startElevation: a.elevation,
      endElevation: b.elevation,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.changeset.segments.removed).toEqual([]);
    expect(r.changeset.nodes.modified).toEqual([]);
  });
});
