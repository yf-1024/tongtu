import { describe, expect, it } from 'vitest';
import { type CubicBezier, bezierPoint, quadraticToCubic, straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { distance } from '../math/vec';
import { RoadNetwork } from '../network/RoadNetwork';
import { addRoad, v } from '../testing/scenarios';
import { alongRoadPath, planAlongRoad } from './alongRoad';
import { buildPathLine, locateOnLine, mergeShortPieces, offsetPathLine, pointAtLength, roadChainPieces, sliceLine } from './offsetLine';

// 平行偏移求解（docs/modules/snapping.md"平行偏移求解"）。

/** 以 (0, 0) 为圆心、半径 r、逆时针的四分之一圆弧（起点在正东），三次贝塞尔近似。 */
function quarterArc(r: number): CubicBezier {
  const k = 0.5522847498 * r;
  return { p0: v(r, 0), p1: v(r, k), p2: v(k, r), p3: v(0, r) };
}

function circleError(line: ReturnType<typeof buildPathLine>, center: Vec2, radius: number): number {
  let worst = 0;
  for (const bz of line.pieces) {
    for (let i = 0; i <= 20; i++) worst = Math.max(worst, Math.abs(distance(bezierPoint(bz, i / 20), center) - radius));
  }
  return worst;
}

describe('offsetPathLine', () => {
  it('直线按右侧为正精确偏移', () => {
    const line = buildPathLine([straightBezier(v(0, 0), v(100, 0))]);
    const right = offsetPathLine(line, 8)!;
    expect(right.pieces[0]!.p0).toEqual(v(0, -8));
    expect(right.pieces[0]!.p3).toEqual(v(100, -8));
    expect(offsetPathLine(line, -8)!.pieces[0]!.p0).toEqual(v(0, 8));
    expect(right.length).toBeCloseTo(100, 6);
  });

  it('圆弧偏移后到圆心的距离与半径之差不超过 0.05 m，内外两侧都成立', () => {
    const line = buildPathLine([quarterArc(100)]);
    // 逆时针：右侧在外，半径变大
    const outer = offsetPathLine(line, 30)!;
    const inner = offsetPathLine(line, -30)!;
    expect(circleError(outer, v(0, 0), 130)).toBeLessThan(0.05);
    expect(circleError(inner, v(0, 0), 70)).toBeLessThan(0.05);
    // 最小半径按近似后的贝塞尔取样，端点处曲率比圆弧略大
    expect(inner.minRadius).toBeGreaterThan(50);
    expect(inner.minRadius).toBeLessThan(70.5);
  });

  it('内侧偏移达到或超过曲率半径时返回 null', () => {
    const line = buildPathLine([quarterArc(100)]);
    expect(offsetPathLine(line, -100)).toBeNull();
    expect(offsetPathLine(line, -120)).toBeNull();
  });

  it('接缝折角小时斜接相连，折角超过 45° 返回 null', () => {
    const small = buildPathLine([straightBezier(v(0, 0), v(100, 0)), straightBezier(v(100, 0), v(200, 20))]);
    for (const d of [10, -10]) {
      const o = offsetPathLine(small, d)!;
      expect(distance(o.pieces[0]!.p3, o.pieces[1]!.p0)).toBeLessThan(1e-9);
    }
    const sharp = buildPathLine([straightBezier(v(0, 0), v(100, 0)), straightBezier(v(100, 0), v(150, 100))]);
    expect(offsetPathLine(sharp, 5)).toBeNull();
  });
});

describe('locateOnLine / sliceLine', () => {
  const line = buildPathLine([straightBezier(v(0, 0), v(100, 0)), quadraticToCubic(v(100, 0), v(150, 0), v(150, 50))]);

  it('定位给出弧长、切向和左右侧（点在线右侧为正）', () => {
    const a = locateOnLine(line, v(40, 7));
    expect(a.s).toBeCloseTo(40, 4);
    expect(a.tangent.x).toBeCloseTo(1, 6);
    expect(a.distance).toBeCloseTo(7, 6);
    expect(a.lateral).toBeCloseTo(-7, 6);
    expect(locateOnLine(line, v(40, -7)).lateral).toBeCloseTo(7, 6);
  });

  it('截取的起终点和切向与定位一致，跨两段时拆成两段', () => {
    const s = sliceLine(line, 30, 130)!;
    expect(s.pieces).toHaveLength(2);
    expect(s.length).toBeCloseTo(100, 6);
    expect(s.start.point.x).toBeCloseTo(30, 6);
    expect(s.start.tangent).toEqual({ x: 1, y: 0 });
    const end = pointAtLength(line, 130);
    expect(distance(s.end.point, end.point)).toBeLessThan(1e-6);
    expect(distance(s.end.tangent, end.tangent)).toBeLessThan(1e-6);
    expect(distance(s.pieces[0]!.p3, s.pieces[1]!.p0)).toBeLessThan(1e-9);
  });

  it('反向截取方向相反，起终点对调、切向取反', () => {
    const f = sliceLine(line, 30, 130)!;
    const r = sliceLine(line, 130, 30)!;
    expect(distance(r.start.point, f.end.point)).toBeLessThan(1e-9);
    expect(distance(r.end.point, f.start.point)).toBeLessThan(1e-9);
    expect(r.start.tangent.x).toBeCloseTo(-f.end.tangent.x, 9);
    expect(r.start.tangent.y).toBeCloseTo(-f.end.tangent.y, 9);
  });

  it('段首尾附近的点也定位到真正的最近点；线外的点横向分量不含纵向距离', () => {
    const l = buildPathLine([straightBezier(v(0, 0), v(100, 0))]);
    expect(locateOnLine(l, v(1, 7)).s).toBeCloseTo(1, 6);
    expect(locateOnLine(l, v(99, 7)).s).toBeCloseTo(99, 6);
    expect(locateOnLine(l, v(110, -0.5)).lateral).toBeCloseTo(0.5, 6);
  });

  it('内侧斜接超过末段控制柄时不返回 null', () => {
    const k = (30 * Math.PI) / 180;
    const l = buildPathLine([straightBezier(v(0, 0), v(20, 0)), straightBezier(v(20, 0), v(20 + 20 * Math.cos(k), 20 * Math.sin(k)))]);
    const o = offsetPathLine(l, -30);
    expect(o).not.toBeNull();
  });

  it('长度为 0 返回 null；按点定位后截取', () => {
    expect(sliceLine(line, 50, 50)).toBeNull();
    const s = sliceLine(line, locateOnLine(line, v(20, 5)).s, locateOnLine(line, v(60, -5)).s)!;
    expect(s.length).toBeCloseTo(40, 4);
  });
});

describe('roadChainPieces 与偏移', () => {
  /** 三段首尾相连的路：直路、缓弯、直路。 */
  function threeSegments() {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(100, 0), v(200, 20), { control: v(150, 0) });
    addRoad(net, v(200, 20), v(300, 20));
    return net;
  }

  it('从中间一段串出整条路，沿画线方向', () => {
    const net = threeSegments();
    const ids = net.segmentIds();
    const pieces = roadChainPieces(net, ids[1]!);
    expect(pieces).toHaveLength(3);
    expect(pieces[0]!.p0).toEqual(v(0, 0));
    expect(pieces[2]!.p3).toEqual(v(300, 20));
    const fromEnd = roadChainPieces(net, ids[2]!);
    expect(fromEnd[0]!.p0).toEqual(v(0, 0));
  });

  it('偏移线各点到原路的距离等于间距，侧向符号与间距符号一致', () => {
    const net = threeSegments();
    const base = buildPathLine(roadChainPieces(net, net.segmentIds()[1]!));
    for (const d of [12, -12]) {
      const o = offsetPathLine(base, d)!;
      expect(o).not.toBeNull();
      let worst = 0;
      for (let s = 0; s <= o.length; s += 3) {
        worst = Math.max(worst, Math.abs(locateOnLine(base, pointAtLength(o, s).point).distance - 12));
      }
      // 路段接缝折角约 22°，斜接处偏移距离多出 d·(1/cos(折角/2) − 1) ≈ 0.23 m
      expect(worst).toBeLessThan(0.3);
      expect(Math.sign(locateOnLine(base, pointAtLength(o, 150).point).lateral)).toBe(Math.sign(d));
    }
  });

  it('截取的偏移段能交给 planAlongRoad 修成路段；alongRoadPath 的结果也能求偏移', () => {
    const net = threeSegments();
    const ids = net.segmentIds();
    const base = buildPathLine(roadChainPieces(net, ids[1]!));
    const o = offsetPathLine(base, 30)!;
    const slice = sliceLine(o, locateOnLine(o, v(40, -30)).s, locateOnLine(o, v(260, -10)).s)!;
    const r = planAlongRoad(net, {
      start: { kind: 'point', position: slice.start.point },
      end: { kind: 'point', position: slice.end.point },
      path: slice.pieces,
      crossSectionId: 'collector-4',
      startElevation: 0,
      endElevation: 0,
    });
    expect(r.ok, r.ok ? '' : r.errors.join('；')).toBe(true);
    const along = alongRoadPath(net, { segmentId: ids[0]!, t: 0.5 }, { segmentId: ids[2]!, t: 0.5 })!;
    expect(offsetPathLine(buildPathLine(along), 10)).not.toBeNull();
  });
});

describe('mergeShortPieces', () => {
  it('截取后首尾的短段并进相邻一段：没有短于 8 m 的段，端点、端点切向不变，形状仍贴着圆', () => {
    const line = offsetPathLine(buildPathLine([quarterArc(100)]), -20)!;
    // 从离起点 3 m 截到离终点 2 m：两端各留一小截
    const s0 = line.starts[1]! - 3;
    const slice = sliceLine(line, s0, line.length - 2)!;
    expect(slice.pieces.some((bz) => buildPathLine([bz]).length < 8)).toBe(true);
    const merged = mergeShortPieces(slice.pieces, 8);
    expect(merged.every((bz) => buildPathLine([bz]).length >= 8)).toBe(true);
    expect(merged[0]!.p0).toEqual(slice.pieces[0]!.p0);
    expect(merged[merged.length - 1]!.p3).toEqual(slice.pieces[slice.pieces.length - 1]!.p3);
    expect(circleError(buildPathLine(merged), v(0, 0), 80)).toBeLessThan(0.05);
  });

  it('只有一段时原样返回', () => {
    const bz = straightBezier(v(0, 0), v(5, 0));
    expect(mergeShortPieces([bz], 8)).toEqual([bz]);
  });
});
