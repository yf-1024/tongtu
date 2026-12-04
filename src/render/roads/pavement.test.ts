import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { FLAT_GROUND } from '../../core/ground';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, buildScenario, v } from '../../core/testing/scenarios';
import type { MeshData } from './MeshBuilder';
import { PAVEMENT, elementLook } from './palette';
import { buildSegmentPiece } from './roadPieces';

/**
 * 守两件事：路面材质细节用的坐标在网格里对得上（着色器按它画轮迹、砖缝；没有它所有路面都退回纯色），
 * 以及哪种横断面元素算哪种路面（人行道画砖缝、非机动车道画磨损、护栏底座不画）。
 *
 * road 属性每个顶点三个数（u、v、材质类型），和顶点的顺序一致；三角形 t 的三个顶点在 t*9 起的三个三位组。
 */

/** 一条 200 m 的 collector-4（人行道 2.5、非机动车道 2.5、四条 3.5 m 车道，两侧各来一套），沿 x 轴。 */
function straight() {
  const net = new RoadNetwork();
  const id = addRoad(net, v(0, 0), v(200, 0), { cs: 'collector-4' }).newSegmentIds[0]!;
  return new GeometryCache(net).getSegment(id)!;
}

/** 材质类型为 detail 的三角形：每个三角形三个顶点的 [u, v]。 */
function triangles(mesh: MeshData, detail: number): [number, number][][] {
  const out: [number, number][][] = [];
  for (let t = 0; t < mesh.count / 3; t++) {
    const i = t * 9;
    if (Math.round(mesh.road[i + 2]!) !== detail) continue;
    out.push([
      [mesh.road[i]!, mesh.road[i + 1]!],
      [mesh.road[i + 3]!, mesh.road[i + 4]!],
      [mesh.road[i + 6]!, mesh.road[i + 7]!],
    ]);
  }
  return out;
}

describe('路面材质的坐标', () => {
  it('每种横断面元素有自己的材质类型：人行道、非机动车道、车行道；护栏底座不画细节', () => {
    const kinds = new Set(straight().surfaces.map((s) => elementLook(s.element).detail));
    expect(kinds).toEqual(new Set([PAVEMENT.sidewalk, PAVEMENT.bike, PAVEMENT.lane]));
    const net = buildScenario('tee');
    const elements = net.getCrossSection('arterial-3board-6-barrier')!.elements;
    const barrier = elements.find((e) => e.kind === 'median' && e.style === 'barrier');
    expect(elementLook(barrier!).detail).toBe(PAVEMENT.plain);
  });

  it('车行道、非机动车道和人行道的顶面带路面坐标：横向是左缘 0、右缘 1，纵向是沿路的米数', () => {
    const m = buildSegmentPiece(straight(), FLAT_GROUND).surface;
    for (const detail of [PAVEMENT.lane, PAVEMENT.bike, PAVEMENT.sidewalk]) {
      const tris = triangles(m, detail);
      expect(tris.length).toBeGreaterThan(0);
      for (const tri of tris) {
        for (const [u, along] of tri) {
          // 横向不是「没有车道坐标」的 −1
          expect(u).toBeGreaterThanOrEqual(0);
          expect(u).toBeLessThanOrEqual(1);
          // 纵向是沿路的米数，不超出路段长度
          expect(along).toBeGreaterThanOrEqual(-1e-6);
          expect(along).toBeLessThanOrEqual(200 + 1e-6);
        }
        // 一个三角形同时压着左右两条边：横向只有 0 和 1
        expect(new Set(tri.map(([u]) => Math.round(u * 1e6) / 1e6))).toEqual(new Set([0, 1]));
      }
    }
  });

  it('纵向坐标沿路累加：车道三角形从路段这一端到那一端，跨度就是路段长度', () => {
    const m = buildSegmentPiece(straight(), FLAT_GROUND).surface;
    const vs = triangles(m, PAVEMENT.lane).flat().map(([, along]) => along);
    expect(Math.min(...vs)).toBeCloseTo(0, 3);
    expect(Math.max(...vs)).toBeCloseTo(200, 3);
  });

  it('不是路面的表面按纯色画：横向坐标是 −1，着色器不加细节', () => {
    const piece = buildSegmentPiece(straight(), FLAT_GROUND);
    for (const mesh of [piece.surface, piece.markings]) {
      const plain = triangles(mesh, PAVEMENT.plain);
      expect(plain.length).toBeGreaterThan(0);
      for (const tri of plain) for (const [u, along] of tri) expect([u, along]).toEqual([-1, 0]);
    }
    // 路缘立面、标线都是纯色
    for (let t = 0; t < piece.markings.count / 3; t++) expect(Math.round(piece.markings.road[t * 9 + 2]!)).toBe(PAVEMENT.plain);
  });
});
