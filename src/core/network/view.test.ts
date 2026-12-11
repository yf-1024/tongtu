import { describe, expect, it } from 'vitest';
import { FLAT_GROUND } from '../ground';
import { bezierDerivative } from '../math/bezier';
import type { Vec2 } from '../math/types';
import type { CrossSection, RoadNode, RoadSegment } from './types';
import { type NetworkView, segmentBezier, tangentControlPoint } from './view';

function view(nodes: RoadNode[]): NetworkView {
  return {
    getNode: (id) => nodes.find((n) => n.id === id),
    getSegment: () => undefined,
    getCrossSection: (): CrossSection | undefined => undefined,
    getCurve: () => undefined,
    ground: FLAT_GROUND,
    rules: {},
  };
}

const A: RoadNode = { id: 1, position: { x: 10, y: 20 }, elevation: 0, segments: [1] };
const B: RoadNode = { id: 2, position: { x: 110, y: 20 }, elevation: 0, segments: [1] };
const v = view([A, B]);

function seg(extra: Partial<RoadSegment>): RoadSegment {
  return { id: 1, start: 1, end: 2, c1: { x: 40, y: 20 }, c2: { x: 80, y: 20 }, crossSectionId: 'x', ...extra };
}

function unit(d: Vec2): Vec2 {
  const l = Math.hypot(d.x, d.y);
  return { x: d.x / l, y: d.y / l };
}

describe('曲线端点偏移', () => {
  it('没有偏移（或偏移为 0）时端点就是节点位置', () => {
    for (const s of [seg({}), seg({ startShift: 0, endShift: 0 })]) {
      const b = segmentBezier(v, s);
      expect(b.p0).toBe(A.position);
      expect(b.p3).toBe(B.position);
      expect(b.p1).toBe(s.c1);
      expect(b.p2).toBe(s.c2);
    }
  });

  /** 端点离节点 |shift|，"端点 − 节点"垂直于端点处切向，偏移为正时在切向右侧。 */
  function expectShifted(p: Vec2, node: Vec2, tangent: Vec2, shift: number): void {
    const off = { x: p.x - node.x, y: p.y - node.y };
    expect(Math.hypot(off.x, off.y)).toBeCloseTo(Math.abs(shift), 10);
    expect(off.x * tangent.x + off.y * tangent.y).toBeCloseTo(0, 10);
    // 右法向 = (t.y, −t.x)
    expect(off.x * tangent.y - off.y * tangent.x).toBeCloseTo(shift, 10);
  }

  it('向右为正：端点离节点 |shift|，且与端点处的切向垂直', () => {
    const b = segmentBezier(v, seg({ startShift: 6, endShift: -2 }));
    expectShifted(b.p0, A.position, unit(bezierDerivative(b, 0)), 6);
    expectShifted(b.p3, B.position, unit(bezierDerivative(b, 1)), -2);
    // 路段向东：起点右偏在南边（−y），终点左偏在北边
    expect(b.p0.y).toBeLessThan(A.position.y);
    expect(b.p3.y).toBeGreaterThan(B.position.y);
  });

  it('控制点与节点重合时依次改用下一个点求方向', () => {
    // c1 与起点重合：用 c2
    const b = segmentBezier(v, seg({ c1: { x: 10, y: 20 }, c2: { x: 10, y: 60 }, startShift: 3 }));
    expect(Math.hypot(b.p0.x - 10, b.p0.y - 20)).toBeCloseTo(3, 10);
    const toC2 = unit({ x: 10 - b.p0.x, y: 60 - b.p0.y });
    expectShifted(b.p0, A.position, toC2, 3);
    // c1、c2 都与起点重合：用终点
    const c = segmentBezier(v, seg({ c1: { x: 10, y: 20 }, c2: { x: 10, y: 20 }, startShift: 3 }));
    expectShifted(c.p0, A.position, unit({ x: B.position.x - c.p0.x, y: B.position.y - c.p0.y }), 3);
    // 终点一端：c2 与终点重合时用 c1
    const d = segmentBezier(v, seg({ c1: { x: 110, y: -20 }, c2: { x: 110, y: 20 }, endShift: 3 }));
    expectShifted(d.p3, B.position, unit({ x: d.p3.x - 110, y: d.p3.y + 20 }), 3);
  });

  it('控制点离节点不超过 |shift| 时没有切点，沿"点 − 节点"的右法向移开', () => {
    const b = segmentBezier(v, seg({ c1: { x: 12, y: 20 }, c2: { x: 13, y: 20 }, startShift: 3 }));
    // c1、c2 都在 3 m 以内，改用终点求切点
    expectShifted(b.p0, A.position, unit({ x: B.position.x - b.p0.x, y: B.position.y - b.p0.y }), 3);
  });

  it('tangentControlPoint：移开后的端点处切向等于给定方向，控制点距离等于给定值', () => {
    const tangents = [unit({ x: 1, y: 0.2 }), unit({ x: -0.3, y: 1 }), { x: 0, y: -1 }];
    for (const t of tangents) {
      for (const shift of [6.25, -3]) {
        const c1 = tangentControlPoint(A.position, t, shift, 40, 'start');
        const s = segmentBezier(v, seg({ c1, startShift: shift }));
        const d0 = bezierDerivative(s, 0);
        const u0 = unit(d0);
        expect(u0.x).toBeCloseTo(t.x, 12);
        expect(u0.y).toBeCloseTo(t.y, 12);
        expect(Math.hypot(c1.x - s.p0.x, c1.y - s.p0.y)).toBeCloseTo(40, 10);
        // 端点正好在 节点 + shift × 切向的右法向（与主线相切时就是附加车道中心）
        expect(s.p0.x).toBeCloseTo(A.position.x + shift * t.y, 10);
        expect(s.p0.y).toBeCloseTo(A.position.y - shift * t.x, 10);

        const c2 = tangentControlPoint(B.position, t, shift, 40, 'end');
        const e = segmentBezier(v, seg({ c2, endShift: shift }));
        const u1 = unit(bezierDerivative(e, 1));
        expect(u1.x).toBeCloseTo(t.x, 12);
        expect(u1.y).toBeCloseTo(t.y, 12);
        expect(Math.hypot(e.p3.x - c2.x, e.p3.y - c2.y)).toBeCloseTo(40, 10);
        expect(e.p3.x).toBeCloseTo(B.position.x + shift * t.y, 10);
        expect(e.p3.y).toBeCloseTo(B.position.y - shift * t.x, 10);
      }
    }
    // 控制点距离小于偏移也可以
    const c1 = tangentControlPoint(A.position, { x: 1, y: 0 }, 6, 3, 'start');
    const s = segmentBezier(v, seg({ c1, startShift: 6 }));
    expect(s.p0.x).toBeCloseTo(10, 10);
    expect(s.p0.y).toBeCloseTo(14, 10);
  });

  it('tangentControlPoint：控制点距离不大于 0 时报错', () => {
    expect(() => tangentControlPoint(A.position, { x: 1, y: 0 }, 6, 0, 'start')).toThrow(RangeError);
  });
});
