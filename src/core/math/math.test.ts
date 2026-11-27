import { describe, expect, it } from 'vitest';
import {
  bezierPoint,
  bezierTangent,
  buildArcLengthTable,
  lengthAtT,
  quadraticToCubic,
  splitBezier,
  splitBezierMulti,
  straightBezier,
  tAtLength,
} from './bezier';
import { MAX_SAMPLE_SPACING, buildSampledCurve, frameAt, stationsIn } from './curve';
import { clipConvex, isSelfIntersecting, pointInPolygon, polygonsOverlap, signedArea } from './polygon';
import {
  cumulativeLengths,
  offsetPolyline,
  pointAtLength,
  polylineIntersections,
  polylineBlocks,
  polylineLength,
  projectOnBlocks,
  projectOnPolyline,
} from './polyline';
import { cross, dot, leftNormal, normalize, rightNormal, rotate, signedAngle } from './vec';

const v = (x: number, y: number) => ({ x, y });

describe('Vec2', () => {
  it('右侧法向 = (d.y, -d.x)，左侧法向相反', () => {
    expect(rightNormal(v(1, 0))).toEqual({ x: 0, y: -1 });
    expect(leftNormal(v(1, 0))).toEqual({ x: -0, y: 1 });
  });
  it('旋转、叉积、有符号夹角：逆时针为正', () => {
    const r = rotate(v(1, 0), Math.PI / 2);
    expect(r.x).toBeCloseTo(0);
    expect(r.y).toBeCloseTo(1);
    expect(cross(v(1, 0), v(0, 1))).toBe(1);
    expect(signedAngle(v(1, 0), v(0, 1))).toBeCloseTo(Math.PI / 2);
    expect(signedAngle(v(1, 0), v(0, -1))).toBeCloseTo(-Math.PI / 2);
    expect(dot(normalize(v(3, 4)), v(3, 4))).toBeCloseTo(5);
  });
});

describe('贝塞尔', () => {
  const c = quadraticToCubic(v(0, 0), v(50, 50), v(100, 0));

  it('二次升阶为三次后形状不变', () => {
    for (const t of [0, 0.25, 0.5, 0.8, 1]) {
      const q = { x: 2 * (1 - t) * t * 50 + t * t * 100, y: 2 * (1 - t) * t * 50 };
      const p = bezierPoint(c, t);
      expect(p.x).toBeCloseTo(q.x, 9);
      expect(p.y).toBeCloseTo(q.y, 9);
    }
  });

  it('分割后两段与原曲线重合', () => {
    const [a, b] = splitBezier(c, 0.3);
    for (const u of [0, 0.5, 1]) {
      const pa = bezierPoint(a, u);
      const qa = bezierPoint(c, 0.3 * u);
      expect(pa.x).toBeCloseTo(qa.x, 9);
      expect(pa.y).toBeCloseTo(qa.y, 9);
      const pb = bezierPoint(b, u);
      const qb = bezierPoint(c, 0.3 + 0.7 * u);
      expect(pb.x).toBeCloseTo(qb.x, 9);
      expect(pb.y).toBeCloseTo(qb.y, 9);
    }
    const parts = splitBezierMulti(c, [0.2, 0.5, 0.9]);
    expect(parts.length).toBe(4);
    const p = bezierPoint(parts[2]!, 0.5);
    const q = bezierPoint(c, 0.7);
    expect(p.x).toBeCloseTo(q.x, 9);
  });

  it('弧长：直线精确，tAtLength 与 lengthAtT 互逆', () => {
    const line = buildArcLengthTable(straightBezier(v(0, 0), v(30, 40)));
    expect(line.totalLength).toBeCloseTo(50, 9);
    const t = buildArcLengthTable(c);
    for (const s of [0, 3.3, 40, 100, t.totalLength]) {
      expect(lengthAtT(t, tAtLength(t, s))).toBeCloseTo(s, 6);
    }
    // 与细密折线长度比较
    let poly = 0;
    let prev = bezierPoint(c, 0);
    for (let i = 1; i <= 20000; i++) {
      const p = bezierPoint(c, i / 20000);
      poly += Math.hypot(p.x - prev.x, p.y - prev.y);
      prev = p;
    }
    expect(t.totalLength).toBeCloseTo(poly, 4);
  });

  it('控制点与端点重合时切向仍然确定', () => {
    const d = bezierTangent({ p0: v(0, 0), p1: v(0, 0), p2: v(10, 0), p3: v(20, 0) }, 0);
    expect(d.x).toBeCloseTo(1);
  });
});

describe('采样曲线', () => {
  it('采样间距 ≤ 2 m，弯道处加密，端点精确', () => {
    const sc = buildSampledCurve(quadraticToCubic(v(0, 0), v(0, 60), v(60, 60)));
    const st = sc.stations;
    expect(st[0]).toBe(0);
    expect(st[st.length - 1]).toBe(sc.length);
    for (let i = 1; i < st.length; i++) expect(st[i]! - st[i - 1]!).toBeLessThanOrEqual(MAX_SAMPLE_SPACING + 1e-9);
    const straight = buildSampledCurve(straightBezier(v(0, 0), v(85, 0)));
    // 直线 85 m 正好 43 段
    expect(straight.stations.length).toBe(44);
    const sub = stationsIn(sc, 10, 20);
    expect(sub[0]).toBe(10);
    expect(sub[sub.length - 1]).toBe(20);
    const f = frameAt(sc, 0);
    expect(f.tangent.y).toBeCloseTo(1);
  });
});

describe('折线', () => {
  const line = [v(0, 0), v(10, 0), v(10, 10)];
  it('长度、按弧长取点、投影', () => {
    expect(polylineLength(line)).toBe(20);
    const cum = cumulativeLengths(line);
    const p = pointAtLength(line, cum, 15);
    expect(p.point).toEqual({ x: 10, y: 5 });
    expect(p.tangent).toEqual({ x: 0, y: 1 });
    const pr = projectOnPolyline(line, cum, v(12, 4));
    expect(pr.s).toBeCloseTo(14);
    expect(pr.distance).toBeCloseTo(2);
  });
  it('分组剪枝的投影与逐段投影结果相同，包括等距时取弧长较小者', () => {
    // 来回折返的长折线：同一点到多段等距
    const zig = Array.from({ length: 300 }, (_, i) => v((i % 2) * 40, Math.floor(i / 2) * 3));
    const cum = cumulativeLengths(zig);
    const blocks = polylineBlocks(zig);
    for (let k = 0; k < 200; k++) {
      const p = v(((k * 37) % 120) - 40, ((k * 53) % 500) - 20);
      expect(projectOnBlocks(zig, cum, blocks, p)).toEqual(projectOnPolyline(zig, cum, p));
    }
    const tie = v(20, 1.5);
    expect(projectOnBlocks(zig, cum, blocks, tie)).toEqual(projectOnPolyline(zig, cum, tie));
  });
  it('偏移：直角处斜接，尖角处限制斜接长度', () => {
    const off = offsetPolyline(line, 1);
    // 向右偏 1：第一段在 y=-1，拐角在 (11,-1)
    expect(off[0]).toEqual({ x: 0, y: -1 });
    expect(off[1]!.x).toBeCloseTo(11);
    expect(off[1]!.y).toBeCloseTo(-1);
    const sharp = offsetPolyline([v(0, 0), v(10, 0), v(0, 0.1)], 1, 4);
    expect(Math.hypot(sharp[1]!.x - 10, sharp[1]!.y)).toBeLessThanOrEqual(4 + 1e-9);
  });
  it('两条折线的全部交点', () => {
    const a = [v(0, 0), v(10, 10), v(20, 0)];
    const b = [v(0, 5), v(20, 5)];
    const r = polylineIntersections(a, cumulativeLengths(a), b, cumulativeLengths(b));
    expect(r.crossings.length).toBe(2);
    expect(r.crossings[0]!.point.x).toBeCloseTo(5);
    expect(r.crossings[1]!.point.x).toBeCloseTo(15);
    expect(r.overlap).toBe(false);
    const c = [v(5, 0), v(30, 0)];
    const d = [v(0, 0), v(10, 0)];
    expect(polylineIntersections(c, cumulativeLengths(c), d, cumulativeLengths(d)).overlap).toBe(true);
  });
  it('共线重叠的弧长区间：跨多个顶点的合成一段，反向时 b 上的弧长递减', () => {
    const a = [v(0, 0), v(10, 0), v(20, 0), v(40, 0)];
    const b = [v(35, 0), v(25, 0), v(5, 0)];
    const r = polylineIntersections(a, cumulativeLengths(a), b, cumulativeLengths(b));
    expect(r.overlap).toBe(true);
    expect(r.overlaps.length).toBe(1);
    const o = r.overlaps[0]!;
    expect(o.sa0).toBeCloseTo(5, 9);
    expect(o.sa1).toBeCloseTo(35, 9);
    expect(o.sb0).toBeCloseTo(30, 9);
    expect(o.sb1).toBeCloseTo(0, 9);
    // 两段分开的重叠
    const c = [v(0, 0), v(10, 0), v(10, 10), v(30, 10)];
    const d = [v(-5, 0), v(5, 0), v(5, 10), v(20, 10)];
    const r2 = polylineIntersections(c, cumulativeLengths(c), d, cumulativeLengths(d));
    expect(r2.overlaps.map((x) => [x.sa0, x.sa1, x.sb0, x.sb1])).toEqual([
      [0, 5, 5, 10],
      [20, 30, 25, 35],
    ]);
    expect(polylineIntersections(b, cumulativeLengths(b), [v(0, 1), v(9, 1)], cumulativeLengths([v(0, 1), v(9, 1)])).overlaps).toEqual([]);
  });
});

describe('多边形', () => {
  const sq = [v(0, 0), v(10, 0), v(10, 10), v(0, 10)];
  it('有向面积：逆时针为正', () => {
    expect(signedArea(sq)).toBe(100);
    expect(signedArea([...sq].reverse())).toBe(-100);
  });
  it('自相交检测', () => {
    expect(isSelfIntersecting(sq)).toBe(false);
    expect(isSelfIntersecting([v(0, 0), v(10, 10), v(10, 0), v(0, 10)])).toBe(true);
    // 三点共线不算自相交
    expect(isSelfIntersecting([v(0, 0), v(5, 0), v(10, 0), v(10, 10)])).toBe(false);
    // 回折算自相交
    expect(isSelfIntersecting([v(0, 0), v(10, 0), v(5, 0), v(5, 5)])).toBe(true);
  });
  it('重叠检测：只接触不算重叠', () => {
    expect(pointInPolygon(v(5, 5), sq)).toBe(true);
    expect(polygonsOverlap(sq, [v(10, 0), v(20, 0), v(20, 10), v(10, 10)])).toBe(false);
    expect(polygonsOverlap(sq, [v(9, 0), v(20, 0), v(20, 10), v(9, 10)])).toBe(true);
    expect(polygonsOverlap(sq, [v(2, 2), v(3, 2), v(3, 3)])).toBe(true);
  });
  it('凸多边形求交', () => {
    const r = clipConvex(sq, [v(5, 5), v(15, 5), v(15, 15), v(5, 15)]);
    expect(Math.abs(signedArea(r))).toBeCloseTo(25);
    expect(clipConvex(sq, [v(20, 20), v(30, 20), v(30, 30)])).toEqual([]);
  });
});
