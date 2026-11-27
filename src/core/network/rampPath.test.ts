import { describe, expect, it } from 'vitest';
import { bezierTangent } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import type { Vec2 } from '../math/types';
import { addScaled, distance, rightNormal, signedAngle } from '../math/vec';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { buildNet } from './rampTesting';
import { type RampRequest } from './rampTypes';
import { findRampSite, rampDrawStart } from './rampSite';
import { planRamp } from './rampPlan';
import { type RampStroke, arcEnd, arcThrough, rampPath, rampPathEnd, rampRadiusSpans } from './rampPath';
import type { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

// 匝道的笔（M5-P66）：曲线笔、圆弧笔、多笔匝道、远端接匝道端头时切向对齐。

const v = (x: number, y: number): Vec2 => ({ x, y });
const deg = (d: number) => (d * Math.PI) / 180;

/** 向东的单幅 3 车道快速路，长 1600 m（路段 1，节点 1→2）。 */
function mainNet(): RoadNetwork {
  return buildNet({ 1: v(0, 0), 2: v(1600, 0) }, [{ id: 1, from: 1, to: 2 }]);
}

type Ok = Extract<ReturnType<typeof planRamp>, { ok: true }>;

function apply(net: RoadNetwork, r: ReturnType<typeof planRamp>): Ok {
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return r;
}

function siteReq(net: RoadNetwork, kind: 'exit' | 'entry', x: number, cs = 'ramp-1') {
  const site = findRampSite(net, v(x, -1), 2)!;
  const start = rampDrawStart(net, site, kind, cs)!;
  return { site, start };
}

/** 匝道路段首尾的切向连续：前一段终点切向与后一段起点切向的夹角（度）。 */
function joints(net: RoadNetwork, ids: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < ids.length; i++) {
    const a = net.getCurve(ids[i - 1]!)!.bezier;
    const b = net.getCurve(ids[i]!)!.bezier;
    expect(distance(a.p3, b.p0)).toBeLessThan(1e-6);
    out.push(Math.abs((signedAngle(bezierTangent(a, 1), bezierTangent(b, 0)) * 180) / Math.PI));
  }
  return out;
}

function expectHealthy(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net)).join('\n')).toBe('');
}

describe('圆弧', () => {
  it('过终点的圆弧：半径、圆心角、转向', () => {
    const a = arcThrough(v(0, 0), v(1, 0), v(50, -50))!;
    expect(a.radius).toBeCloseTo(50, 9);
    expect(a.angle).toBeCloseTo(Math.PI / 2, 9);
    expect(a.turn).toBe(-1);
    expect(arcThrough(v(0, 0), v(1, 0), v(-10, 0))).toBeNull();
    expect(arcThrough(v(0, 0), v(1, 0), v(10, 0))!.angle).toBe(0);
    const e = arcEnd(v(0, 0), v(1, 0), 60, deg(270), -1);
    expect(e.x).toBeCloseTo(-60, 9);
    expect(e.y).toBeCloseTo(-60, 9);
  });

  it('270° 圆弧拆成 6 段，曲率半径偏差不超过千分之一', () => {
    const r = rampPath({ start: v(0, 0), direction: v(1, 0), elevation: 0, strokes: [{ type: 'arc' }], far: { position: arcEnd(v(0, 0), v(1, 0), 60, deg(270), -1), elevation: 6 }, farDirection: null, exit: true });
    if (!r.ok) throw new Error(r.error);
    expect(r.pieces.length).toBe(6);
    expect(r.pieces.map((p) => p.z1)).toEqual([1, 2, 3, 4, 5, 6]);
    for (const p of r.pieces) {
      const c = buildSampledCurve(p.bezier);
      expect(Math.abs(1 / c.maxCurvature - 60) / 60).toBeLessThan(1e-3);
    }
  });

  it('多笔：每一笔接在上一笔末端，方向连续', () => {
    const strokes: RampStroke[] = [{ type: 'curve', end: { position: v(100, -20), elevation: 0 } }, { type: 'arc', end: { position: v(150, -100), elevation: 0 } }];
    const e = rampPathEnd(v(0, 0), v(1, 0), 0, strokes)!;
    expect(distance(e.position, v(150, -100))).toBeLessThan(1e-9);
    const r = rampPath({ start: v(0, 0), direction: v(1, 0), elevation: 0, strokes: [...strokes, { type: 'curve' }], far: { position: v(100, -250), elevation: 0 }, farDirection: null, exit: true });
    expect(r.ok).toBe(true);
    const bad = rampPath({ start: v(0, 0), direction: v(1, 0), elevation: 0, strokes: [strokes[0]!, { type: 'curve' }], far: { position: v(50, -20), elevation: 0 }, farDirection: null, exit: true });
    expect(bad).toEqual({ ok: false, error: '第 2 笔的终点必须在上一笔末端的前方' });
  });
});

describe('多笔匝道的规划', () => {
  /** 出口：第一笔曲线离开主线，第二笔向右 270° 圆弧（半径 60 m）。 */
  function loopExit(net: RoadNetwork, x: number, extra: Partial<RampRequest> = {}, ahead = 160): RampRequest {
    const { site, start } = siteReq(net, 'exit', x, extra.crossSectionId ?? 'ramp-1');
    const via = addScaled(addScaled(start.position, start.direction, ahead), rightNormal(start.direction), 40);
    const first: RampStroke = { type: 'curve', end: { position: via, elevation: 0 } };
    const e = rampPathEnd(start.position, start.direction, 0, [first])!;
    const far = arcEnd(e.position, e.direction, 60, deg(270), -1);
    return { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1', strokes: [first, { type: 'arc' }], ...extra };
  }

  it('环形出口：一段曲线 + 六段圆弧，路段间切向连续，转角约 270° 多', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, loopExit(net, 400)));
    // 七笔各一段，再加分流点一侧切出的 50 km/h 逐级限速段（主线 80、匝道 40，M5-P160）
    expect(r.rampSegmentIds.length).toBe(8);
    for (const a of joints(net, r.rampSegmentIds)) expect(a).toBeLessThan(0.01);
    expect(r.shape.turnDeg).toBeGreaterThan(270);
    expect(r.shape.minRadius!).toBeGreaterThan(59.9);
    expect(r.shape.minRadius!).toBeLessThan(60.1);
    expectHealthy(net);
  });

  it('没有 strokes 时与一笔曲线、控制点取 control 的结果相同', () => {
    const net = mainNet();
    const site = findRampSite(net, v(400, -1), 2)!;
    const base: RampRequest = { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: v(640, -150) }, farElevation: 0, control: v(500, 0), crossSectionId: 'ramp-1' };
    const a = planRamp(net, base);
    const b = planRamp(net, { ...base, control: null, strokes: [{ type: 'curve', control: v(500, 0) }] });
    expect(b).toEqual(a);
  });

  it('双车道匝道、单车道出入口：过渡节点落在多笔匝道的某一段上，近主线一侧单车道', () => {
    const net = mainNet();
    const short = planRamp(net, loopExit(net, 400, { crossSectionId: 'ramp-2-12m', junctionLanes: 'single' }));
    expect(short.ok ? '' : short.errors[0]).toMatch(/不分段的匝道放车道数过渡/);
    const r = apply(net, planRamp(net, loopExit(net, 400, { crossSectionId: 'ramp-2-12m', junctionLanes: 'single' }, 260)));
    const cs = r.rampSegmentIds.map((id) => net.getSegment(id)!.crossSectionId);
    expect(cs[0]).toBe('ramp-1-8m');
    expect(cs[cs.length - 1]).toBe('ramp-2-12m');
    expect(cs.lastIndexOf('ramp-1-8m') + 1).toBe(cs.indexOf('ramp-2-12m'));
    expectHealthy(net);
  });

  it('入口：多笔按绘制顺序（从合流点往远端）给，路段按行车顺序排', () => {
    const net = mainNet();
    const { site, start } = siteReq(net, 'entry', 1200);
    const via = addScaled(addScaled(start.position, start.direction, 160), rightNormal(start.direction), -40);
    const req: RampRequest = {
      kind: 'entry',
      segmentId: site.segmentId,
      s: site.s,
      far: { kind: 'point', position: v(900, -250) },
      farElevation: 0,
      crossSectionId: 'ramp-1',
      strokes: [{ type: 'curve', end: { position: via, elevation: 0 } }, { type: 'curve' }],
    };
    const r = apply(net, planRamp(net, req));
    expect(r.rampSegmentIds.length).toBe(2);
    const last = net.getSegment(r.rampSegmentIds[1]!)!;
    expect(last.endShift).toBeDefined();
    expect(net.getSegment(r.rampSegmentIds[0]!)!.start).toBe(r.farNodeId);
    for (const a of joints(net, r.rampSegmentIds)) expect(a).toBeLessThan(0.01);
    expectHealthy(net);
  });

  it('出口终点接到入口起点：入口最后一笔曲线在端头处与出口相切；接普通路的端头不对齐', () => {
    const net = mainNet();
    const exit = apply(net, planRamp(net, { ...loopExit(net, 300), strokes: undefined, far: { kind: 'point', position: v(560, -160) } }));
    const far = exit.farNodeId;
    const { site } = siteReq(net, 'entry', 1300);
    const entry = apply(net, planRamp(net, { kind: 'entry', segmentId: site.segmentId, s: site.s, far: { kind: 'node', nodeId: far }, farElevation: 0, crossSectionId: 'ramp-1' }));
    const a = net.getCurve(exit.rampSegmentIds[exit.rampSegmentIds.length - 1]!)!.bezier;
    const b = net.getCurve(entry.rampSegmentIds[0]!)!.bezier;
    expect(Math.abs(signedAngle(bezierTangent(a, 1), bezierTangent(b, 0)))).toBeLessThan(1e-6);
    expectHealthy(net);
  });
});

describe('path 笔：直接给贝塞尔分段（M5-P151）', () => {
  it('分段原样成为匝道路段，规划成功且路段间切向连续', () => {
    const net = mainNet();
    const { site, start } = siteReq(net, 'exit', 400);
    const mid = addScaled(addScaled(start.position, start.direction, 100), rightNormal(start.direction), 20);
    const far = addScaled(addScaled(start.position, start.direction, 200), rightNormal(start.direction), 120);
    const dir2 = start.direction;
    const a = { p0: start.position, p1: addScaled(start.position, start.direction, 40), p2: addScaled(mid, dir2, -30), p3: mid };
    const b = { p0: mid, p1: addScaled(mid, dir2, 30), p2: addScaled(far, rightNormal(dir2), -40), p3: far };
    const r = apply(net, planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1', strokes: [{ type: 'path', beziers: [a, b] }] }));
    // 两段之外，第一段在分流点一侧切出 50 km/h 的逐级限速段（主线 80、匝道 40，M5-P160）
    expect(r.rampSegmentIds.length).toBe(3);
    for (const j of joints(net, r.rampSegmentIds)) expect(j).toBeLessThan(0.01);
    expectHealthy(net);
  });

  it('没有分段时报错', () => {
    const net = mainNet();
    const { site, start } = siteReq(net, 'exit', 400);
    const far = addScaled(start.position, start.direction, 200);
    const r = planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1', strokes: [{ type: 'path', beziers: [] }] });
    expect(r.ok).toBe(false);
  });
});

describe('半径超限的区段（M5-P67）', () => {
  /** 从原点向东、左转的圆弧笔，前面接一段 60 m 直线。 */
  function arcPieces(radius: number, angleDeg: number) {
    const start = v(60, 0);
    const end = arcEnd(start, v(1, 0), radius, deg(angleDeg), 1);
    const path = rampPath({
      start: v(0, 0),
      direction: v(1, 0),
      elevation: 0,
      strokes: [
        { type: 'curve', control: v(30, 0), end: { position: start, elevation: 0 } },
        { type: 'arc' },
      ],
      far: { position: end, elevation: 6 },
      farDirection: null,
      exit: true,
    });
    if (!path.ok) throw new Error(path.error);
    return path.pieces;
  }
  const limits = { general: 60, limit: 50 };

  it('270° 的圆弧拆成 6 段：半径 40 m 时整段圆弧是一个红色区段，直线不算；高程沿弧线上升', () => {
    const pieces = arcPieces(40, 270);
    expect(pieces.length).toBe(7);
    const spans = rampRadiusSpans(pieces, limits);
    expect(spans.map((x) => x.level)).toEqual(['limit']);
    const pts = spans[0]!.points;
    expect(distance(pts[0]!, v(60, 0))).toBeLessThan(3);
    expect(distance(pts[pts.length - 1]!, arcEnd(v(60, 0), v(1, 0), 40, deg(270), 1))).toBeLessThan(1e-6);
    expect(pts[0]!.z).toBeLessThan(0.5);
    expect(pts[pts.length - 1]!.z).toBeCloseTo(6, 6);
  });

  it('半径在极限值和一般值之间是琥珀色，不低于一般值没有区段', () => {
    expect(rampRadiusSpans(arcPieces(55, 90), limits).map((x) => x.level)).toEqual(['general']);
    expect(rampRadiusSpans(arcPieces(80, 90), limits)).toEqual([]);
  });

  it('半径正好等于限值：贝塞尔近似的曲率误差在容差内，极限值算琥珀色、一般值没有区段（M5-P191）', () => {
    expect(rampRadiusSpans(arcPieces(50, 90), limits).map((x) => x.level)).toEqual(['general']);
    expect(rampRadiusSpans(arcPieces(60, 90), limits)).toEqual([]);
  });
});
