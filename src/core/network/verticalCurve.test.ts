import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { urbanGradeWarnings, rampLineWarnings } from './alignment';
import { buildNet } from './rampTesting';
import { surfaceProfile, toPlanBase } from './planBase';
import { curveRadius, nodeVerticalCurve, verticalCurveWarnings, verticalOffset } from './verticalCurve';
import type { RoadNode } from './types';
import { segmentElevationAt } from './view';

/** 沿 x 轴的三个节点、两条路段（节点 1、2、3，路段 1、2），中间节点 2 是变坡点。 */
function line(z: readonly [number, number, number], spacing = 100) {
  const net = buildNet(
    { 1: { x: 0, y: 0 }, 2: { x: spacing, y: 0 }, 3: { x: spacing * 2, y: 0 } },
    [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3 },
    ],
    { 1: { elevation: z[0] }, 2: { elevation: z[1] }, 3: { elevation: z[2] } },
  );
  return net;
}

describe('竖曲线', () => {
  it('坡度没有变化（或只差舍入误差）：没有竖曲线，高程是线性插值', () => {
    const net = line([0, 5, 10]);
    expect(nodeVerticalCurve(net, 2)).toBeNull();
    const seg = net.getSegment(1)!;
    expect(segmentElevationAt(net, seg, 50, net.getCurve(1)!.length)).toBeCloseTo(2.5, 12);
    expect(nodeVerticalCurve(line([0, 5, 10 + 1e-9]), 2)).toBeNull();
  });

  it('端点、断头节点、掉头开口节点之外：只有 2 条路段的节点才有竖曲线', () => {
    const net = line([0, 5, 5]);
    expect(nodeVerticalCurve(net, 1)).toBeNull();
    expect(nodeVerticalCurve(net, 3)).toBeNull();
    expect(nodeVerticalCurve(net, 2)).not.toBeNull();
  });

  it('凸形：路面在变坡点处低于节点高程 |dg|·T/4，离节点 T 以外回到坡度线', () => {
    const net = line([0, 5, 5]);
    const c = nodeVerticalCurve(net, 2)!;
    expect(c.dg).toBeCloseTo(-0.05, 12);
    // 路段只有 100 m：切线长取一半（50 m），半径低于规范值
    expect(c.half).toBeCloseTo(50, 9);
    const L = net.getCurve(1)!.length;
    const seg = net.getSegment(1)!;
    expect(segmentElevationAt(net, seg, L, L)).toBeCloseTo(5 - (0.05 * 50) / 4, 9);
    // 离节点 50 m 处（s = 50）在坡度线上：z = 0.05 × 50
    expect(segmentElevationAt(net, seg, 50, L)).toBeCloseTo(2.5, 9);
    // 离节点 25 m（s = 75）：坡度线 3.75，加修正 dg·(T − x)²/(4T)
    expect(segmentElevationAt(net, seg, 75, L)).toBeCloseTo(3.75 + verticalOffset(c, 25), 9);
    expect(verticalOffset(c, 25)).toBeCloseTo((-0.05 * 25 * 25) / 200, 12);
  });

  it('凹形：路面高于节点高程；两侧路段在节点处高程相同', () => {
    const net = line([5, 0, 5]);
    const c = nodeVerticalCurve(net, 2)!;
    expect(c.dg).toBeGreaterThan(0);
    const L1 = net.getCurve(1)!.length;
    const L2 = net.getCurve(2)!.length;
    const a = segmentElevationAt(net, net.getSegment(1)!, L1, L1);
    const b = segmentElevationAt(net, net.getSegment(2)!, 0, L2);
    expect(a).toBeCloseTo(b, 12);
    expect(a).toBeCloseTo((c.dg * c.half) / 4, 9);
  });

  it('路段足够长：半径取规范一般值，没有提示', () => {
    const net = line([0, 4, 4], 600);
    const c = nodeVerticalCurve(net, 2)!;
    // 600 m 的路段放得下一般值长度：半径正好 = 一般值，不会因路段短而变小
    expect(curveRadius(c)).toBeCloseTo((2 * c.half) / Math.abs(c.dg), 9);
    expect(c.half * 2).toBeLessThan(600);
    expect(verticalCurveWarnings(net, 2)).toEqual([]);
  });

  it('路段短、放不下规范长度：照样生成，提示半径低于一般值或极限值', () => {
    const net = line([0, 5, 5]);
    const w = verticalCurveWarnings(net, 2);
    expect(w.length).toBeGreaterThan(0);
    expect(w[0]).toMatch(/^凸形竖曲线半径 \d+\.\d m，低于(一般|极限)值/);
  });

  it('几何：路口高程是节点路面高程，路段中心线与 segmentElevationAt、surfaceProfile 一致，不变量成立', () => {
    const net = line([0, 5, 5]);
    const cache = new GeometryCache(net);
    expect(cache.getJunction(2)!.position.z).toBeCloseTo(5 - (0.05 * 50) / 4, 9);
    for (const sid of [1, 2]) {
      const g = cache.getSegment(sid)!;
      const L = net.getCurve(sid)!.length;
      const f = surfaceProfile(toPlanBase(net), sid, () => null);
      const pts = g.centerline.points;
      let s = 0;
      pts.forEach((p, i) => {
        if (i > 0) s += Math.hypot(p.x - pts[i - 1]!.x, p.y - pts[i - 1]!.y);
        expect(p.z).toBeCloseTo(segmentElevationAt(net, net.getSegment(sid)!, s, L), 6);
        expect(p.z).toBeCloseTo(f(s), 6);
      });
    }
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('改变相邻节点的高程：增量更新后几何与重新计算一致', () => {
    const net = line([0, 5, 5]);
    const cache = new GeometryCache(net);
    const node = net.getNode(1)!;
    const before = { ...node, segments: [...node.segments] } as RoadNode;
    net.applyChangeset(
      { nodes: { added: [], removed: [], modified: [{ before, after: { ...before, elevation: 2 } }] }, segments: { added: [], removed: [], modified: [] } },
      'forward',
    );
    const fresh = new GeometryCache(net);
    expect(cache.getJunction(2)!.position.z).toBeCloseTo(fresh.getJunction(2)!.position.z, 12);
    expect(cache.getSegment(2)!.centerline.points.map((p) => p.z)).toEqual(fresh.getSegment(2)!.centerline.points.map((p) => p.z));
  });
});

describe('逐段纵坡提示', () => {
  it('匝道：每段单独对照，写明第几段', () => {
    const w = rampLineWarnings({ radius: null, grade: -5, grades: [-5, 1, 4.5], speedKmh: 40, kind: 'exit', code: 'highway' });
    expect(w).toEqual(['纵坡 5.0%（第 1 段），超过出口下坡的 4%（限速 40 km/h）']);
    // 平均值不超限、单段超限的匝道也提示
    expect(rampLineWarnings({ radius: null, grade: 0, grades: [-5, 5], speedKmh: 40, kind: 'entry', code: 'highway' })).toEqual([
      '纵坡 5.0%（第 2 段），超过入口上坡的 4%（限速 40 km/h），上坡车速将降到约 32 km/h',
    ]);
  });

  it('普通路：超过一般值、极限值各一句', () => {
    const at = (grades: number[]) => grades.map((grade) => ({ grade, speedKmh: 60 }));
    expect(urbanGradeWarnings(at([2, 4.5, -5.5]))).toEqual(['纵坡 5.5%（第 3 段），超过一般值 5%（限速 60 km/h）']);
    expect(urbanGradeWarnings(at([7.5]))).toEqual(['纵坡 7.5%，超过极限值 6%（限速 60 km/h），上坡车速将降到约 40 km/h']);
  });
});
