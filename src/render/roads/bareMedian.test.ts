import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../core/math/types';
import { distanceToSegment, isSelfIntersecting, overlapArea, pointInPolygon, signedArea } from '../../core/math/polygon';
import { BARE_BAND, BARE_SPLIT_WIDTH, bandInner, bareEnd } from './bareMedian';

const p = (x: number, y: number): Vec3 => ({ x, y, z: 0 });

/**
 * 沿 +x 走的分隔带（左缘 y = w/2、右缘 y = −w/2）在 x = 0 收口、往 −x 方向伸出端头（逆时针，点 0、点 1 是 x = 0 处的底边）：
 * 半圆头（corner 为 null）或平端面加两角圆弧。
 */
function endPolygon(w: number, corner: number | null, segs = 16): Vec3[] {
  const h = w / 2;
  const pts: Vec3[] = [p(0, h), p(0, -h)];
  if (corner === null) {
    for (let i = 1; i < segs; i++) {
      const a = -Math.PI / 2 - (Math.PI * i) / segs;
      pts.push(p(h * Math.cos(a), h * Math.sin(a)));
    }
    return ccw(pts);
  }
  const L = 2;
  for (let i = 0; i <= segs; i++) {
    const a = -Math.PI / 2 - (Math.PI / 2) * (i / segs);
    pts.push(p(-L + corner * Math.cos(a), -h + corner + corner * Math.sin(a)));
  }
  for (let i = 0; i <= segs; i++) {
    const a = Math.PI - (Math.PI / 2) * (i / segs);
    pts.push(p(-L + corner * Math.cos(a), h - corner + corner * Math.sin(a)));
  }
  return ccw(pts);
}

/** 同 stripEnds.ts：顺时针时换成逆时针，底边仍是点 0、点 1。 */
const ccw = (pts: Vec3[]): Vec3[] => (signedArea(pts) >= 0 ? pts : [pts[1]!, pts[0]!, ...pts.slice(2).reverse()]);

describe('暗埋段上方的宽分隔带只画两边的窄带', () => {
  it('窄带内缘离两边各 BARE_BAND；分隔带不够宽时整条画实体', () => {
    const inner = bandInner(p(0, 15), p(0, -15))!;
    expect(inner[0].y).toBeCloseTo(15 - BARE_BAND, 9);
    expect(inner[1].y).toBeCloseTo(-15 + BARE_BAND, 9);
    expect(bandInner(p(0, 0), p(0, BARE_SPLIT_WIDTH - 0.01))).toBeNull();
  });

  for (const [name, corner] of [
    ['半圆头', null],
    ['平端面、两角半径 1 m（比窄带还窄）', 1],
  ] as const) {
    it(`${name}：端头窄带不自交，宽处处是 BARE_BAND，底边接直段窄带的内缘`, () => {
      const w = 30;
      const poly = endPolygon(w, corner);
      expect(signedArea(poly)).toBeGreaterThan(0);
      const end = bareEnd(poly, [p(0, 15)], [p(0, -15)])!;
      expect(isSelfIntersecting(end.band)).toBe(false);
      expect(signedArea(end.band)).toBeGreaterThan(0);
      // 内缘每个点都在端头里、离外轮廓不近于窄带宽
      const arc = [...poly.slice(1), poly[0]!];
      const toArc = (q: Vec3) => Math.min(...arc.slice(1).map((b, i) => distanceToSegment(q, arc[i]!, b)));
      for (const q of end.band.filter((b) => !poly.includes(b))) {
        // 两头的点在底边上（钉在直段窄带的内缘，离斜着出发的第一段轮廓近几毫米），其余在端头里
        const onBase = Math.abs(q.x) < 1e-9;
        if (!onBase) expect(pointInPolygon(q, poly)).toBe(true);
        expect(toArc(q)).toBeGreaterThanOrEqual(BARE_BAND - (onBase ? 0.01 : 1e-6));
      }
      // 与直段窄带相接的两条边落在底边上，内缘端点与 bandInner 一致
      const inner = bandInner(p(0, 15), p(0, -15))!;
      const ends = end.caps.map(([a, b]) => (a.x === 0 && Math.abs(Math.abs(a.y) - 15) < 1e-9 ? b : a));
      expect(ends.every((q) => Math.abs(q.x) < 1e-9)).toBe(true);
      expect(ends.map((q) => q.y).sort((a, b) => a - b)).toEqual([expect.closeTo(inner[1].y, 9), expect.closeTo(inner[0].y, 9)]);
      expect(end.pavement).toBeNull();
    });
  }

  it('端头底边比分隔带窄（沿掉头路径的轮廓没贴到两边）时不拆成窄带：两头接不上直段窄带', () => {
    expect(bareEnd(endPolygon(30, null), [p(0, 16)], [p(0, -16)])).toBeNull();
  });

  it('端头外的路面只铺轮廓以外：与端头不重叠，两者合起来正好是这一段分隔带', () => {
    const poly = endPolygon(30, null);
    const nearL = [p(0, 15), p(-8, 15), p(-17, 15)];
    const nearR = [p(0, -15), p(-8, -15), p(-17, -15)];
    const end = bareEnd(poly, nearL, nearR)!;
    const pavement = end.pavement!;
    expect(isSelfIntersecting(pavement)).toBe(false);
    expect(overlapArea(pavement, poly)).toBeLessThan(1e-6);
    expect(Math.abs(signedArea(pavement)) + signedArea(poly)).toBeCloseTo(17 * 30, 6);
  });
});
