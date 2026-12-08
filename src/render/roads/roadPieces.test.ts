import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import type { Vec2 } from '../../core/math/types';
import { normalize, rightNormal, sub } from '../../core/math/vec';
import { planApproachWidening } from '../../core/network/laneOperations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, buildScenario, v } from '../../core/testing/scenarios';
import type { JunctionGeometry, Marking, SegmentGeometry, StripMargin } from '../../core/geometry/types';
import { BUILTIN_CROSS_SECTIONS } from '../../core/network/crossSections';
import { buildNet, divergeNet, mergeNet } from '../../core/network/rampTesting';
import { mainAndSideRoads } from '../../core/testing/combined';
import type { CrossSection, RoadNode } from '../../core/network/types';
import { tangentControlPoint } from '../../core/network/view';
import type { MeshData } from './MeshBuilder';
import { FLAT_GROUND, type Ground } from '../../core/ground';
import { raisedGround, tiltedGround } from '../../core/testing/grounds';
import { buildJunctionPiece, buildSegmentPiece, stripRanges } from './roadPieces';
import { COLORS, CURB_TOP_WIDTH, elementLook } from './palette';
import { uturnSetting } from '../../core/geometry/constants';

/**
 * 网格里法向水平且与 dir 平行（|cos| > 0.9）、重心离 at 不到 radius 米的三角形个数，即该处的端面三角形。
 * MeshData 是 Three.js 坐标：core (x, y, z) → (x, z, -y)。
 */
function endWallTriangles(mesh: MeshData, at: Vec2, dir: Vec2, radius = 15): number {
  let n = 0;
  for (let t = 0; t < mesh.count / 3; t++) {
    const i = t * 9;
    const nx = mesh.normal[i]!;
    const ny = -mesh.normal[i + 2]!;
    const nz = mesh.normal[i + 1]!;
    if (Math.abs(nz) > 1e-6) continue;
    if (Math.abs(nx * dir.x + ny * dir.y) < 0.9) continue;
    const cx = (mesh.position[i]! + mesh.position[i + 3]! + mesh.position[i + 6]!) / 3;
    const cy = -(mesh.position[i + 2]! + mesh.position[i + 5]! + mesh.position[i + 8]!) / 3;
    if (Math.hypot(cx - at.x, cy - at.y) < radius) n++;
  }
  return n;
}

/** 0 → 100 → 100 + 100·(cos, sin) 两段路，在 x = 100 处形成延续节点。 */
function twoSegments(bendDeg: number, z: number) {
  const net = new RoadNetwork();
  const rad = (bendDeg * Math.PI) / 180;
  const dir2 = { x: Math.cos(rad), y: Math.sin(rad) };
  const a = addRoad(net, v(0, 0), v(100, 0), { z0: z }).newSegmentIds[0]!;
  const b = addRoad(net, v(100, 0), v(100 + 100 * dir2.x, 100 * dir2.y), { z0: z, mergeSeams: false }).newSegmentIds[0]!;
  const cache = new GeometryCache(net);
  return { a: cache.getSegment(a)!, b: cache.getSegment(b)!, dir2 };
}

describe('路段网格的端面', () => {
  for (const bendDeg of [0, 5]) {
    it(`地面路（折角 ${bendDeg}°）：延续节点处不画人行道端面，断头处画`, () => {
      const { a, b, dir2 } = twoSegments(bendDeg, 0);
      expect(a.endKind).toBe('continuation');
      expect(b.startKind).toBe('continuation');
      const pa = buildSegmentPiece(a, FLAT_GROUND);
      const pb = buildSegmentPiece(b, FLAT_GROUND);
      expect(endWallTriangles(pa.surface, v(100, 0), v(1, 0))).toBe(0);
      expect(endWallTriangles(pb.surface, v(100, 0), dir2)).toBe(0);
      // collector-4 两侧各一条人行道，每面端面 2 个三角形
      expect(endWallTriangles(pa.surface, v(0, 0), v(1, 0))).toBe(4);
      const end = b.centerline.points[b.centerline.points.length - 1]!;
      expect(endWallTriangles(pb.surface, end, dir2)).toBe(4);
    });
  }

  it('高架路：延续节点处不画桥面端面和人行道端面，断头处画', () => {
    const { a, b, dir2 } = twoSegments(5, 8);
    expect(b.startKind).toBe('continuation');
    const pa = buildSegmentPiece(a, FLAT_GROUND);
    const pb = buildSegmentPiece(b, FLAT_GROUND);
    const seam = v(100, 0);
    expect(endWallTriangles(pa.structure, seam, v(1, 0))).toBe(0);
    expect(endWallTriangles(pb.structure, seam, dir2)).toBe(0);
    // 断头处：两条人行道端面各 2 个三角形 + 桥面端面 2 个三角形
    expect(endWallTriangles(pa.structure, v(0, 0), v(1, 0))).toBe(6);
  });
});

/**
 * 三个顶点都落在线段 a–b 上（水平距离 < 1 cm）、法向水平且与这条边垂直的三角形个数，即立在这条边上的立面三角形。
 * 沿路段方向的路缘立面在边的端点处可能只有约 1 cm 长、顶点也落在容差里，它的法向与边平行，不算。
 */
function wallTrianglesOnEdge(mesh: MeshData, a: Vec2, b: Vec2): number {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const along = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  const onEdge = (x: number, y: number): boolean => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - a.x - dx * t, y - a.y - dy * t) < 0.01;
  };
  let n = 0;
  for (let t = 0; t < mesh.count / 3; t++) {
    const i = t * 9;
    if (Math.abs(mesh.normal[i + 1]!) > 1e-6) continue;
    if (Math.abs(mesh.normal[i]! * along.x - mesh.normal[i + 2]! * along.y) > 0.1) continue;
    let all = true;
    for (let k = 0; k < 3 && all; k++) all = onEdge(mesh.position[i + k * 3]!, -mesh.position[i + k * 3 + 2]!);
    if (all) n++;
  }
  return n;
}

/** 路口每条臂两侧路段人行道的起点边（外缘点到车行道边缘点；转角路缘弧起点在端口外时在弧起点）。 */
function sidewalkPortEdges(j: JunctionGeometry): [Vec2, Vec2][] {
  const out: [Vec2, Vec2][] = [];
  for (const arm of j.arms) {
    for (const [o, c] of [
      [arm.sidewalkStartLeft.outer, arm.sidewalkStartLeft.inner],
      [arm.sidewalkStartRight.outer, arm.sidewalkStartRight.inner],
    ] as const) {
      if (Math.hypot(o.x - c.x, o.y - c.y) > 0.01) out.push([o, c]);
    }
  }
  return out;
}

describe('路口端口处的人行道立面（接缝）', () => {
  for (const name of ['tee', 'threeBoard', 'curved'] as const) {
    it(`${name}：路口转角和路段在端口边上都没有立面`, () => {
      const cache = new GeometryCache(buildScenario(name));
      const j = cache.nodeIds().map((id) => cache.getJunction(id)!).find((g) => g.kind === 'junction' && g.arms.length >= 3)!;
      expect(j.sidewalkCorners.length).toBeGreaterThan(0);
      const edges = sidewalkPortEdges(j);
      expect(edges.length).toBeGreaterThan(0);
      const jp = buildJunctionPiece(j, FLAT_GROUND);
      for (const [o, c] of edges) expect(wallTrianglesOnEdge(jp.surface, o, c)).toBe(0);
      for (const arm of j.arms) {
        const sp = buildSegmentPiece(cache.getSegment(arm.segmentId)!, FLAT_GROUND);
        for (const [o, c] of edges) expect(wallTrianglesOnEdge(sp.surface, o, c)).toBe(0);
      }
    });
  }

  it('延续节点、断头、变宽点的节点网格没有立面（接缝处人行道上不露细线）', () => {
    const nets = [buildScenario('continuation'), buildScenario('transition')];
    const kinds = new Set<string>();
    for (const net of nets) {
      const cache = new GeometryCache(net);
      for (const id of cache.nodeIds()) {
        const j = cache.getJunction(id)!;
        if (j.kind === 'junction' || j.kind === 'merge' || j.kind === 'diverge') continue;
        kinds.add(j.kind);
        const jp = buildJunctionPiece(j, FLAT_GROUND);
        expect(jp.surface.count + jp.structure.count).toBe(0);
      }
    }
    expect([...kinds].sort()).toEqual(['continuation', 'dead-end', 'transition']);
  });

  for (const z of [0, 8]) {
    it(`同一条路转弯（arterial-3board-6 成 90°${z ? '，高架' : ''}）：弯道和路段在端口上都没有立面，弯道的元素条带接着画`, () => {
      const net = new RoadNetwork();
      addRoad(net, v(-200, 0), v(0, 0), { cs: 'arterial-3board-6', z0: z });
      addRoad(net, v(0, 0), v(0, 200), { cs: 'arterial-3board-6', z0: z });
      const cache = new GeometryCache(net);
      const nid = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
      const j = cache.getJunction(nid)!;
      expect(j.bend).not.toBeNull();
      const jp = buildJunctionPiece(j, FLAT_GROUND);
      const all = (p: { surface: MeshData; structure: MeshData }, a: Vec2, b: Vec2) => wallTrianglesOnEdge(p.surface, a, b) + wallTrianglesOnEdge(p.structure, a, b);
      for (const arm of j.arms) {
        expect(all(jp, arm.portLeft, arm.portRight)).toBe(0);
        const g = cache.getSegment(arm.segmentId)!;
        const n = { start: cache.getJunction(net.getSegment(arm.segmentId)!.start), end: cache.getJunction(net.getSegment(arm.segmentId)!.end), segment: (id: number) => cache.getSegment(id) };
        expect(all(buildSegmentPiece(g, FLAT_GROUND, n), arm.portLeft, arm.portRight)).toBe(0);
        // 修路预览没有相邻对象：按普通路口画，绿化带朝向路口的端面照画
        expect(all(buildSegmentPiece(g, FLAT_GROUND), arm.portLeft, arm.portRight)).toBeGreaterThan(0);
      }
      // 弯道画了全部 13 个元素的顶面（每个四边形 2 个三角形朝上），不是一整块沥青；绿化分隔带的四边形另有两侧石边
      const up = (m: MeshData) => {
        let k = 0;
        for (let t = 0; t < m.count / 3; t++) if (m.normal[t * 9 + 1]! > 0.99) k++;
        return k;
      };
      const quads = j.bend!.surfaces.reduce((s, x) => s + x.left.length - 1, 0);
      const curbQuads = j.bend!.surfaces.reduce(
        (s, x) => s + (x.element.kind === 'median' && x.element.style === 'green' ? x.left.length - 1 : 0),
        0,
      );
      const noPier = buildJunctionPiece(j, FLAT_GROUND, []);
      expect(up(z ? noPier.structure : noPier.surface)).toBe(quads * 2 + curbQuads * 4);
    });
  }

  it('路口没有人行道转角（退化成凸包）时，由路口一侧补画端口立面', () => {
    const cache = new GeometryCache(buildScenario('tee'));
    const j = cache.nodeIds().map((id) => cache.getJunction(id)!).find((g) => g.kind === 'junction' && g.arms.length >= 3)!;
    const hull: JunctionGeometry = { ...j, sidewalkCorners: [] };
    const jp = buildJunctionPiece(hull, FLAT_GROUND);
    const edges = sidewalkPortEdges(j);
    for (const [o, c] of edges) expect(wallTrianglesOnEdge(jp.surface, o, c)).toBe(2);
  });
});

/** 一条 200 m 的直路，两端离地 lift 米。 */
function roadPieceOn(ground: Ground, lift: number) {
  const net = new RoadNetwork(ground);
  const a = v(0, 0);
  const b = v(200, 0);
  const id = addRoad(net, a, b, { z0: ground.heightAt(a.x, a.y) + lift, z1: ground.heightAt(b.x, b.y) + lift }).newSegmentIds[0]!;
  return buildSegmentPiece(new GeometryCache(net).getSegment(id)!, ground);
}

/** 网格顶点（Three.js 坐标）换回 core 坐标。 */
function vertices(mesh: MeshData): { x: number; y: number; z: number }[] {
  const out = [];
  for (let i = 0; i < mesh.count; i++) out.push({ x: mesh.position[i * 3]!, y: -mesh.position[i * 3 + 2]!, z: mesh.position[i * 3 + 1]! });
  return out;
}

describe('桥面和桥墩按离地高度画', () => {
  it('地面抬高 5 m：贴地的路没有桥面结构；离地 8 m 的路与平地上 8 m 的路结构相同，桥墩画到地面', () => {
    const flat0 = roadPieceOn(FLAT_GROUND, 0);
    const raised0 = roadPieceOn(raisedGround(5), 0);
    expect(flat0.structure.count).toBe(0);
    expect(raised0.structure.count).toBe(0);
    expect(raised0.surface.count).toBe(flat0.surface.count);

    const flat8 = roadPieceOn(FLAT_GROUND, 8);
    const raised8 = roadPieceOn(raisedGround(5), 8);
    expect(flat8.structure.count).toBeGreaterThan(0);
    expect(raised8.structure.count).toBe(flat8.structure.count);
    expect(Math.min(...vertices(flat8.structure).map((p) => p.z))).toBe(0);
    expect(Math.min(...vertices(raised8.structure).map((p) => p.z))).toBe(5);
  });

  it('倾斜地面：离地 8 m 的高架整段是桥面，桥墩立在各自位置的地面上', () => {
    const g = tiltedGround(0, 0.04, 0);
    const piece = roadPieceOn(g, 8);
    expect(piece.surface.count).toBe(0);
    const pts = vertices(piece.structure);
    const above = pts.map((p) => p.z - g.heightAt(p.x, p.y));
    expect(Math.min(...above)).toBeGreaterThan(-1e-3);
    // 桥墩柱脚：贴着地面的顶点，分布在不同高度上
    const feet = pts.filter((p, i) => Math.abs(above[i]!) < 1e-3);
    expect(feet.length).toBeGreaterThan(0);
    expect(new Set(feet.map((p) => Math.round(p.z))).size).toBeGreaterThan(1);
  });
});

// ---------- M5：分合流节点、三角区、分幅点 ----------

/** 网格里所有三角形（core 坐标）和法向。 */
function triangles(mesh: MeshData): { p: { x: number; y: number; z: number }[]; n: { x: number; y: number; z: number } }[] {
  const out = [];
  const vs = vertices(mesh);
  for (let t = 0; t < mesh.count / 3; t++) {
    const i = t * 9;
    out.push({ p: [vs[t * 3]!, vs[t * 3 + 1]!, vs[t * 3 + 2]!], n: { x: mesh.normal[i]!, y: -mesh.normal[i + 2]!, z: mesh.normal[i + 1]! } });
  }
  return out;
}

/** 法向水平、三个顶点都离 at 不到 radius 米的三角形（立面）个数。 */
function wallsNear(mesh: MeshData, at: Vec2, radius: number): number {
  return triangles(mesh).filter((t) => Math.abs(t.n.z) < 1e-6 && t.p.every((p) => Math.hypot(p.x - at.x, p.y - at.y) < radius)).length;
}

function rampCache(net: RoadNetwork) {
  const cache = new GeometryCache(net);
  const neighbors = (sid: number) => {
    const g = cache.getSegment(sid)!;
    const at = (end: 'start' | 'end') =>
      cache
        .nodeIds()
        .map((id) => cache.getJunction(id)!)
        .find((j) => j.arms.some((a) => a.segmentId === sid && a.end === end));
    return { g, n: { start: at('start'), end: at('end'), segment: (id: number) => cache.getSegment(id) } };
  };
  return { cache, neighbors };
}

describe('被裁的条带', () => {
  for (const [name, make, node] of [
    ['出口', divergeNet, 3],
    ['入口', mergeNet, 2],
  ] as const) {
    it(`${name}：每条条带定位到它所在的采样点，被裁条带从三角区裁剪点开始`, () => {
      const { cache } = rampCache(make());
      const j = cache.getJunction(node)!;
      for (const sid of cache.segmentIds()) {
        const g = cache.getSegment(sid)!;
        const ranges = stripRanges(g);
        g.surfaces.forEach((s, k) => {
          const [i0, i1] = ranges[k]!;
          expect(i1 - i0 + 1).toBe(s.left.length);
          // 条带端点在对应采样点的横断面上：与中心线点的连线垂直于切向
          const c = g.centerline.points;
          for (const [li, i] of [
            [0, i0],
            [s.left.length - 1, i1],
          ] as const) {
            const a = c[Math.max(0, i - 1)]!;
            const b = c[Math.min(c.length - 1, i + 1)]!;
            const tl = Math.hypot(b.x - a.x, b.y - a.y);
            const p = s.right[li]!;
            const along = ((p.x - c[i]!.x) * (b.x - a.x) + (p.y - c[i]!.y) * (b.y - a.y)) / tl;
            expect(Math.abs(along)).toBeLessThan(0.5);
          }
        });
        if (ranges.some(([i0, i1]) => i0 > 0 || i1 < g.stations.length - 1)) {
          const clipped = j.gore!.mainArm === j.arms.findIndex((a) => a.segmentId === sid) ? j.gore!.mainClip : j.gore!.rampClip;
          const end = j.arms.find((a) => a.segmentId === sid)!.end;
          const idx = ranges.find(([i0, i1]) => i0 > 0 || i1 < g.stations.length - 1)!;
          const s = end === 'start' ? g.stations[idx[0]]! : g.length - g.stations[idx[1]]!;
          expect(s).toBeCloseTo(clipped, 6);
        }
      }
    });
  }

  it('出口：分流节点处路段不画端面，被裁的护栏在鼻端画端面', () => {
    const { cache, neighbors } = rampCache(divergeNet());
    const j = cache.getJunction(3)!;
    const nodeAt = v(380, 0);
    for (const sid of [2, 3, 4]) {
      const { g, n } = neighbors(sid);
      const piece = buildSegmentPiece(g, FLAT_GROUND, n);
      // 节点所在的横线（x = 380）上没有立面
      const onNodeLine = triangles(piece.surface).filter(
        (t) => Math.abs(t.n.z) < 1e-6 && t.p.every((p) => Math.abs(p.x - nodeAt.x) < 1e-6),
      );
      expect(onNodeLine.length, `路段 ${sid}`).toBe(0);
    }
    // 鼻端：主线和匝道各有护栏端面（每面 2 个三角形）
    const nose = j.gore!.nose;
    for (const sid of [3, 4]) {
      const { g, n } = neighbors(sid);
      const piece = buildSegmentPiece(g, FLAT_GROUND, n);
      const tangentWalls = triangles(piece.surface).filter((t) => {
        if (Math.abs(t.n.z) > 1e-6) return false;
        return t.p.every((p) => Math.hypot(p.x - nose.x, p.y - nose.y) < 5) && t.p.some((p) => p.z > 0.7);
      });
      expect(tangentWalls.length, `路段 ${sid}`).toBeGreaterThan(0);
    }
  });
});

describe('三角区', () => {
  it('地面三角区：路面三角形覆盖三角区多边形，没有立面；标线里有 V 形线', () => {
    const { cache } = rampCache(divergeNet());
    const j = cache.getJunction(3)!;
    const piece = buildJunctionPiece(j, FLAT_GROUND);
    expect(piece.structure.count).toBe(0);
    const tris = triangles(piece.surface);
    expect(tris.every((t) => t.n.z > 0.99)).toBe(true);
    const area = tris.reduce((s, t) => {
      const [a, b, c] = t.p;
      return s + Math.abs((b!.x - a!.x) * (c!.y - a!.y) - (c!.x - a!.x) * (b!.y - a!.y)) / 2;
    }, 0);
    const poly = (pts: readonly Vec2[]) =>
      Math.abs(pts.reduce((s, p, i) => s + p.x * pts[(i + 1) % pts.length]!.y - pts[(i + 1) % pts.length]!.x * p.y, 0)) / 2;
    // 网格是 Float32
    expect(area).toBeCloseTo(poly(j.polygon), 3);
    expect(piece.markings.count).toBeGreaterThan(0);
  });

  it('高架三角区：桥面底面覆盖三角区，侧面只在鼻端露出的边上', () => {
    const net = divergeNet();
    // 主线和匝道整体抬高 8 m
    const all = new Map([1, 2, 3, 4, 5].map((id) => [id, net.getNode(id)!]));
    net.applyChangeset(
      {
        nodes: { added: [], removed: [], modified: [...all.values()].map((n) => {
          const before = n as RoadNode;
          return { before, after: { ...before, elevation: 8 } };
        }) },
        segments: { added: [], removed: [], modified: [] },
      },
      'forward',
    );
    const { cache } = rampCache(net);
    const j = cache.getJunction(3)!;
    expect(j.kind).toBe('diverge');
    const piece = buildJunctionPiece(j, FLAT_GROUND);
    expect(piece.surface.count).toBe(0);
    const tris = triangles(piece.structure);
    const bottoms = tris.filter((t) => t.n.z < -0.99);
    const tops = tris.filter((t) => t.n.z > 0.99);
    expect(bottoms.length).toBe(tops.length);
    const walls = tris.filter((t) => Math.abs(t.n.z) < 1e-6);
    // 鼻端一条边，2 个三角形
    expect(walls.length).toBe(2);
    // 没有桥墩：分合流节点的桥墩由路段放
    expect(j.pier).toBeNull();
  });
});

describe('分幅点', () => {
  function splitNet(twoWay: string, extraCs?: CrossSection) {
    const N = { x: 300, y: 0 };
    const east = { x: 1, y: 0 };
    const net = buildNet(
      { 1: { x: 0, y: 0 }, 2: N, 3: { x: 700, y: -8 }, 4: { x: 700, y: 8 } },
      [
        { id: 1, from: 1, to: 2, cs: 'expressway-6' },
        { id: 2, from: 2, to: 3, c1: tangentControlPoint(N, east, 8, 100, 'start'), c2: { x: 550, y: -8 }, startShift: 8 },
        { id: 3, from: 4, to: 2, c1: { x: 550, y: 8 }, c2: tangentControlPoint(N, { x: -1, y: 0 }, 8, 100, 'end'), endShift: 8 },
      ],
    );
    if (extraCs) {
      net.registerCrossSection(extraCs);
      const before = net.getSegment(1)!;
      net.applyChangeset(
        { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before, after: { ...before, crossSectionId: twoWay } }] } },
        'forward',
      );
    }
    return net;
  }

  it('双向路有中央护栏：两幅内侧护栏正好接上，节点处没有端面', () => {
    const { cache, neighbors } = rampCache(splitNet('expressway-6'));
    expect(cache.getJunction(2)!.kind).toBe('dual-split');
    for (const sid of [1, 2, 3]) {
      const { g, n } = neighbors(sid);
      const piece = buildSegmentPiece(g, FLAT_GROUND, n);
      expect(wallsNear(piece.surface, v(300, 0), 17), `路段 ${sid}`).toBe(0);
    }
  });

  it('双向路没有中央护栏：两幅内侧护栏在端口处画收口端面', () => {
    const base = BUILTIN_CROSS_SECTIONS.find((c) => c.id === 'expressway-6')!;
    const mid = base.elements.findIndex((e) => e.kind === 'median' && e.style === 'barrier' && e.width === 1);
    const elements = [...base.elements.slice(0, mid - 1), { kind: 'median', style: 'paint', width: 2.5 } as const, ...base.elements.slice(mid + 2)];
    const cs: CrossSection = { ...base, id: 'test-6-paint', elements };
    const { cache, neighbors } = rampCache(splitNet('test-6-paint', cs));
    expect(cache.getJunction(2)!.kind).toBe('dual-split');
    for (const sid of [2, 3]) {
      const { g, n } = neighbors(sid);
      const piece = buildSegmentPiece(g, FLAT_GROUND, n);
      // 内侧护栏（0.5 m 宽）端面 2 个三角形，在中心线附近
      expect(wallsNear(piece.surface, v(300, 0), 1), `路段 ${sid}`).toBe(2);
      // 外侧护栏与双向路外侧护栏接上，没有端面
      expect(wallsNear(piece.surface, v(300, sid === 2 ? -16 : 16), 1), `路段 ${sid}`).toBe(0);
    }
    const { g, n } = neighbors(1);
    expect(wallsNear(buildSegmentPiece(g, FLAT_GROUND, n).surface, v(300, 0), 17)).toBe(0);
  });
});

describe('合幅点（3 幅接组合路段）', () => {
  it('组合路段的绿化分隔带在两条路的间距处画端面，各幅内侧人行道对着分隔带不画', () => {
    // 组合路段向北到 (0, 200)；西辅路与主路之间的间距在 x = −15～−12，分隔带在 x = −18～−9.5
    const { cache, neighbors } = rampCache(mainAndSideRoads(3).net);
    expect(cache.getJunction(2)!.kind).toBe('dual-split');
    const trunk = neighbors(1);
    expect(wallsNear(buildSegmentPiece(trunk.g, FLAT_GROUND, trunk.n).surface, v(-13.5, 200), 1.6)).toBeGreaterThan(0);
    for (const sid of [10, 11, 12]) {
      const { g, n } = neighbors(sid);
      const piece = buildSegmentPiece(g, FLAT_GROUND, n);
      expect(wallsNear(piece.surface, v(-16.5, 200), 1.4), `路段 ${sid}`).toBe(0);
    }
  });
});

describe('V 形线', () => {
  it('尖端按斜接放宽：两条边的带子在尖端处都是满宽', () => {
    const tip = { x: 0, y: 0, z: 0 };
    const m = {
      kind: 'gore-chevron' as const,
      color: 'white' as const,
      width: 0.45,
      points: [{ x: -3, y: 3, z: 0 }, { x: -1.5, y: 1.5, z: 0 }, tip, { x: -1.5, y: -1.5, z: 0 }, { x: -3, y: -3, z: 0 }],
    };
    const j = { ...junctionWithMarkings([m]) };
    const piece = buildJunctionPiece(j, FLAT_GROUND);
    const vs = vertices(piece.markings);
    // 尖端两侧的点离尖端 = 半宽 / sin(45°)
    const nearTip = vs.filter((p) => Math.hypot(p.x - tip.x, p.y - tip.y) < 0.5);
    const far = Math.max(...nearTip.map((p) => Math.hypot(p.x - tip.x, p.y - tip.y)));
    expect(far).toBeCloseTo(0.225 / Math.sin(Math.PI / 4), 3);
  });
});

function junctionWithMarkings(markings: Marking[]): JunctionGeometry {
  const cache = new GeometryCache(buildScenario('tee'));
  const j = cache.nodeIds().map((id) => cache.getJunction(id)!).find((g) => g.kind === 'dead-end')!;
  return { ...j, markings };
}

describe('桥墩层的桥墩（渲染）', () => {
  /** 高架（collector-4，z = 8）沿地面 collector-4 正上方走：桥墩层给出门式墩。 */
  function doubleDeck() {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: 'collector-4' });
    addRoad(net, v(-250, 0.3), v(250, 0.3), { cs: 'collector-4', z0: 8, z1: 8 });
    const cache = new GeometryCache(net);
    const sid = net.segmentIds().find((id) => net.getNode(net.getSegment(id)!.start)!.elevation === 8)!;
    return { cache, sid };
  }

  /** 结构网格的顶点（core 坐标）。 */
  function vertices(mesh: MeshData): { x: number; y: number; z: number }[] {
    const out = [];
    for (let i = 0; i < mesh.count; i++) out.push({ x: mesh.position[i * 3]!, y: -mesh.position[i * 3 + 2]!, z: mesh.position[i * 3 + 1]! });
    return out;
  }

  it('门式墩：两根柱子画到路两侧的地面，横梁跨过两根柱子', () => {
    const { cache, sid } = doubleDeck();
    const layout = cache.getSegmentPiers(sid)!;
    expect(layout.piers.every((p) => p.gantry)).toBe(true);
    const piece = buildSegmentPiece(cache.getSegment(sid)!, FLAT_GROUND, undefined, layout.piers);
    const vs = vertices(piece.structure);
    const feet = vs.filter((p) => p.z < 0.01);
    expect(feet.length).toBeGreaterThan(0);
    // 柱脚都在地面路面外（路宽 24 m，柱子外缘离路边至少 0.25 m）
    expect(feet.every((p) => Math.abs(p.y) >= 12 + 0.25 - 1e-6)).toBe(true);
    expect(feet.some((p) => p.y > 0)).toBe(true);
    expect(feet.some((p) => p.y < 0)).toBe(true);
    // 横梁（桥面底部以下 0.9 m 内）从一根柱子外缘跨到另一根
    const beam = vs.filter((p) => p.z > 7 - 0.9 - 1e-6 && p.z < 7 + 1e-6 && Math.abs(p.x - layout.piers[0]!.position.x) < 1);
    expect(Math.min(...beam.map((p) => p.y))).toBeLessThanOrEqual(-12.95 - 0.7 + 1e-6);
    expect(Math.max(...beam.map((p) => p.y))).toBeGreaterThanOrEqual(12.95 + 0.7 - 1e-6);
  });

  it('没有给出桥墩层时（修路预览）画理想桥墩', () => {
    const { cache, sid } = doubleDeck();
    const g = cache.getSegment(sid)!;
    const feet = vertices(buildSegmentPiece(g, FLAT_GROUND).structure).filter((p) => p.z < 0.01);
    // 理想位置是双柱（±6 m），立在地面路的车道上
    expect(feet.some((p) => Math.abs(p.y) < 8)).toBe(true);
  });
});

describe('进口道展宽渐变段的路面折点', () => {
  // 简化采样点只看最外缘时，内侧分隔带、护栏的折点被当成共线点丢掉，它们在折点之间斜着拉成长弦，与按自己折点画的标线对不上
  it.each(['arterial-4board-6', 'arterial-3board-6-barrier'])('%s：分隔带边缘在渐变段两端的折点保留在网格里', (cs) => {
    const net = new RoadNetwork();
    addRoad(net, v(-400, 0), v(400, 0), { cs });
    addRoad(net, v(-100, -150), v(-100, 150), { cs: 'collector-4' });
    addRoad(net, v(100, -150), v(100, 150), { cs: 'collector-4' });
    const sid = net.segmentIds().find((s) => {
      const g = net.getSegment(s)!;
      const xs = [g.start, g.end].map((n) => net.getNode(n)!.position.x).sort((a, b) => a - b);
      return Math.abs(xs[0]! + 100) < 1 && Math.abs(xs[1]! - 100) < 1;
    })!;
    const r = planApproachWidening(net, sid, 'end', { turn: 'left', length: 70, taper: 35 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const g = new GeometryCache(net).getSegment(sid)!;
    const mesh = vertices(buildSegmentPiece(g, FLAT_GROUND).surface);
    const median = g.surfaces.find((st) => st.element.kind === 'median' && st.element.style !== 'paint' && Math.abs(st.left[0]!.y) < 4)!;
    // 实体分隔带右缘折点：二阶差分不为 0 的采样点（渐变段起点和终点）
    const kinks = median.right.filter((p, i, a) => i > 0 && i < a.length - 1 && Math.abs(a[i + 1]!.y - 2 * p.y + a[i - 1]!.y) > 1e-3);
    expect(kinks.length).toBeGreaterThanOrEqual(2);
    for (const k of kinks) expect(mesh.some((m) => Math.hypot(m.x - k.x, m.y - k.y) < 0.02)).toBe(true);
  });
});

describe('主路下穿：暗埋段上方的宽分隔带（#253、#291）', () => {
  const { cache, neighbors } = rampCache(buildScenario('mainSideUnderpass'));
  const sid = cache.segmentIds().find((id) => (cache.getSegment(id)!.coveredStrips ?? []).length > 0)!;
  const { g, n } = neighbors(sid);
  const piece = buildSegmentPiece(g, FLAT_GROUND, n);
  const tops = triangles(piece.surface)
    .map((t, k) => ({ ...t, color: [piece.surface.color[k * 9]!, piece.surface.color[k * 9 + 1]!, piece.surface.color[k * 9 + 2]!] as const }))
    .filter((t) => t.n.z > 0.5);
  /** 盖住 q 的朝上三角形里最高的顶面离 z 的高度；没有盖住时 null。 */
  const coverAt = (q: Vec2, z: number): number | null => {
    const hit = tops.filter(({ p: [a, b, c] }) => {
      const s = (u: Vec2, w: Vec2) => (w.x - u.x) * (q.y - u.y) - (w.y - u.y) * (q.x - u.x);
      const d = [s(a!, b!), s(b!, c!), s(c!, a!)];
      return d.every((x) => x >= 0) || d.every((x) => x <= 0);
    });
    return hit.length > 0 ? Math.max(...hit.map((t) => t.p[0]!.z)) - z : null;
  };
  /** 盖住 q 的朝上三角形里最高的顶面的颜色；没有盖住时 null。 */
  const topColorAt = (q: Vec2): readonly [number, number, number] | null => {
    const hit = tops.filter(({ p: [a, b, c] }) => {
      const s = (u: Vec2, w: Vec2) => (w.x - u.x) * (q.y - u.y) - (w.y - u.y) * (q.x - u.x);
      const d = [s(a!, b!), s(b!, c!), s(c!, a!)];
      return d.every((x) => x >= 0) || d.every((x) => x <= 0);
    });
    if (hit.length === 0) return null;
    return hit.reduce((m, t) => (t.p[0]!.z > m.p[0]!.z ? t : m)).color;
  };
  const ranges = stripRanges(g);
  /** 条带第 gi 个采样点上横向偏移 o 的点；o 落在条带外时按条带边取（与渲染一致）。 */
  const pointAt = (stripIndex: number, gi: number, o: number): { q: Vec2; z: number } => {
    const strip = g.surfaces[stripIndex]!;
    const i0 = ranges[stripIndex]![0];
    const l = strip.left[gi - i0]!;
    const r = strip.right[gi - i0]!;
    const w = Math.hypot(r.x - l.x, r.y - l.y);
    const t = w < 1e-6 ? 0.5 : (Math.max(-w / 2, Math.min(w / 2, o)) + w / 2) / w;
    return { q: { x: l.x + (r.x - l.x) * t, y: l.y + (r.y - l.y) * t }, z: l.z };
  };
  const stripWidth = (stripIndex: number, gi: number): number => {
    const strip = g.surfaces[stripIndex]!;
    const i0 = ranges[stripIndex]![0];
    const l = strip.left[gi - i0]!;
    const r = strip.right[gi - i0]!;
    return Math.hypot(r.x - l.x, r.y - l.y);
  };
  /** 条带第 gi 个采样点上窄条画出来的宽度：max(0, 条带边 − 主幅外缘)。 */
  const marginWidth = (m: { strip: number; from: number; left: readonly number[]; right: readonly number[] }, gi: number, side: 'left' | 'right'): number => {
    const w = stripWidth(m.strip, gi);
    const o = m[side][gi - m.from]!;
    return side === 'left' ? Math.max(-w / 2, o) + w / 2 : w / 2 - Math.min(w / 2, o);
  };

  it('暗埋段顶上按路面画：与车道同高同色的沥青，没有立缘石和圆弧端头（#329）', () => {
    const span = g.coveredStrips![0]!;
    const strip = g.surfaces[span.strip]!;
    expect(elementLook(strip.element).height).toBeGreaterThan(0.1);
    const i = Math.floor((span.from + span.to - 1) / 2);
    const w = stripWidth(span.strip, i);
    for (const o of [-0.45 * w, 0, 0.45 * w]) {
      const p = pointAt(span.strip, i, o);
      expect(coverAt(p.q, p.z)).toBeCloseTo(0, 2);
      const got = topColorAt(p.q);
      if (!got) throw new Error('该处没有顶面');
      for (let c = 0; c < 3; c++) expect(got[c]!).toBeCloseTo(COLORS.asphalt[c]!, 5);
    }
    // 暗埋段顶上的收口（掉头段上游端的小圆弧）不画：端头的采样点落在暗埋段范围里
    const inCovered = (j: number): boolean => j >= span.from && j < span.to;
    let checked = 0;
    for (const e of g.stripEnds.filter((x) => x.strip === span.strip)) {
      if (!inCovered(e.base) || !inCovered(e.tip)) continue;
      const j = Math.floor((e.base + e.tip) / 2);
      const p = pointAt(span.strip, j, 0);
      expect(coverAt(p.q, p.z)).toBeCloseTo(0, 2);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('禁止掉头、没有掉头段时，暗埋段顶上的端口没有立缘石端面（#329）', () => {
    const saved = uturnSetting.defaultEnabled;
    uturnSetting.defaultEnabled = false;
    try {
      const net = buildScenario('mainSideUnderpass');
      const c = new GeometryCache(net);
      const sid = c.segmentIds().find((id) => {
        const sg = c.getSegment(id)!;
        return (sg.coveredStrips ?? []).some((s) => s.to >= sg.stations.length - 1);
      })!;
      const sg = c.getSegment(sid)!;
      const span = sg.coveredStrips!.find((s) => s.to >= sg.stations.length - 1)!;
      const piece2 = buildSegmentPiece(sg, FLAT_GROUND);
      // 端口（条带末端）处不该有立缘石色的竖面：法向水平、平面过端口中心、底面在路面上、高出 0.2 m
      const strip = sg.surfaces[span.strip]!;
      const end = strip.left.length - 1;
      const l = strip.left[end]!;
      const r = strip.right[end]!;
      const at = { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 };
      const faces = triangles(piece2.surface).filter((t) => {
        if (Math.abs(t.n.z) >= 1e-6) return false;
        const len = Math.hypot(t.n.x, t.n.y);
        const a = t.p[0]!;
        const plane = Math.abs((at.x - a.x) * t.n.x + (at.y - a.y) * t.n.y) / len;
        return plane < 0.5 && t.p.every((p) => p.z > l.z - 0.01) && Math.max(...t.p.map((p) => p.z)) > l.z + 0.05;
      });
      expect(faces).toHaveLength(0);
    } finally {
      uturnSetting.defaultEnabled = saved;
    }
  });

  it('敞开段上方的分隔带不画：槽口上方中间没有任何高出的面，也没有浮在槽上的端头', () => {
    const strip = g.coveredStrips![0]!.strip;
    const hidden = (g.hiddenStrips ?? []).filter((h) => h.strip === strip);
    // 两侧的绿化窄条只铺在条带边和槽墙之间，条带中间（主幅所在）什么都不画
    let checked = 0;
    for (const h of hidden) {
      for (const i of [h.from + 1, Math.floor((h.from + h.to) / 2)]) {
        const p = pointAt(strip, i, 0);
        expect(coverAt(p.q, p.z)).toBeNull();
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('合幅点一侧有余宽时补成绿化窄条：条带边到槽墙外缘（主幅在地面时是主幅外缘）是绿化面，内缘那一段不重复画（#291）', () => {
    const height = elementLook(g.surfaces[0]!.element).height;
    const margins = g.marginStrips ?? [];
    let checked = 0;
    let pavedChecked = 0;
    for (const m of margins) {
      const stripHeight = elementLook(g.surfaces[m.strip]!.element).height;
      for (let i = m.from; i + 1 <= m.to; i++) {
        for (const side of ['left', 'right'] as const) {
          // 相邻两个采样点之间取中点：端点在网格里是四边形边界，中点在四边形内部
          if (Math.min(marginWidth(m, i, side), marginWidth(m, i + 1, side)) < 0.5) continue;
          const half0 = stripWidth(m.strip, i) / 2;
          const half1 = stripWidth(m.strip, i + 1) / 2;
          const o0 = m[side][i - m.from]!;
          const o1 = m[side][i + 1 - m.from]!;
          const mid = (half: number, o: number): number => (side === 'left' ? Math.max(-half, o) - half : Math.min(half, o) + half) / 2;
          const a = pointAt(m.strip, i, mid(half0, o0));
          const b = pointAt(m.strip, i + 1, mid(half1, o1));
          const q = { x: (a.q.x + b.q.x) / 2, y: (a.q.y + b.q.y) / 2 };
          const z = (a.z + b.z) / 2;
          // 槽内段（主幅在地下、墙外缘到车道边不足 1.5 m）铺路面：与车道路面同高同色，没有立缘石（#306）
          const paved = m[side === 'left' ? 'pavedLeft' : 'pavedRight'];
          const isPaved = (j: number): boolean => paved?.[j - m.from] === true;
          // 槽内段靠绿化那一端的采样点内缘收到条带边（绿化在这里收尖），这一格和下一格的宽度是过渡的，不判
          const edgePaved = (j: number): boolean => isPaved(j) && ((j > m.from && !isPaved(j - 1)) || (j < m.to && !isPaved(j + 1)));
          const p0 = isPaved(i);
          const p1 = isPaved(i + 1);
          if (p0 && p1 && !edgePaved(i) && !edgePaved(i + 1)) {
            expect(coverAt(q, z)).toBeCloseTo(0, 2);
            const got = topColorAt(q);
            if (!got) throw new Error('该处没有顶面');
            expect(got).toHaveLength(3);
            for (let c = 0; c < 3; c++) expect(got[c]!).toBeCloseTo(COLORS.asphalt[c]!, 5);
            pavedChecked++;
            continue;
          }
          // 槽内段靠绿化一端收尖的那一格内缘是斜的，这一格不判
          if (p0 || p1) continue;
          expect(coverAt(q, z)).toBeCloseTo(stripHeight, 2);
          // 内缘跳变的一格（主幅出地面、接上它自己的绿化带，或反过来）内缘是斜的，这一格不判
          if (Math.abs(o1 - o0) > 0.05) continue;
          // 内缘靠里的那一段（主幅上自己的绿化带或槽里的主幅）不重复盖
          const inner0 = side === 'left' ? Math.max(-half0, o0) + 0.5 : Math.min(half0, o0) - 0.5;
          const inner1 = side === 'left' ? Math.max(-half1, o1) + 0.5 : Math.min(half1, o1) - 0.5;
          const c = pointAt(m.strip, i, inner0);
          const d = pointAt(m.strip, i + 1, inner1);
          const qq = { x: (c.q.x + d.q.x) / 2, y: (c.q.y + d.q.y) / 2 };
          const zz = (c.z + d.z) / 2;
          expect(coverAt(qq, zz)).toBeNull();
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(pavedChecked).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
  });

  /** 第 at 个采样点的右向单位法线（横断面坐标沿它量）。 */
  const normalAt = (at: number): Vec2 => {
    const pts = g.centerline.points;
    const a = pts[Math.max(0, at - 1)]!;
    const b = pts[Math.min(pts.length - 1, at + 1)]!;
    return rightNormal(normalize(sub(b, a)));
  };
  /** 第 at 个采样点在组合横断面坐标 o 处的点。 */
  const sectionPoint = (at: number, o: number): { q: Vec2; z: number } => {
    const c = g.centerline.points[at]!;
    const nrm = normalAt(at);
    return { q: { x: c.x + nrm.x * o, y: c.y + nrm.y * o }, z: c.z };
  };
  /** 把一条分隔带整体横向平移 shift 米，并换成给定的不画范围和窄条范围。 */
  const shifted = (strip: number, shift: number, margin: StripMargin): SegmentGeometry => {
    const i0 = stripRanges(g)[strip]![0];
    const move = (p: { x: number; y: number; z: number }, i: number) => {
      const nrm = normalAt(i + i0);
      return { x: p.x + nrm.x * shift, y: p.y + nrm.y * shift, z: p.z };
    };
    return {
      ...g,
      surfaces: g.surfaces.map((s, k) => (k === strip ? { ...s, left: s.left.map(move), right: s.right.map(move) } : s)),
      hiddenStrips: [{ strip, from: margin.from, to: margin.to }],
      coveredStrips: [],
      marginStrips: [margin],
      stripEnds: [],
    };
  };
  /** 朝上的三角形里盖住 q 的顶面高出 z 多少；没有时 null。 */
  const coverIn = (piece: { surface: MeshData }, q: Vec2, z: number): number | null => {
    const top = triangles(piece.surface).filter((t) => t.n.z > 0.5);
    const hit = top.filter(({ p: [a, b, c] }) => {
      const s = (u: Vec2, w: Vec2) => (w.x - u.x) * (q.y - u.y) - (w.y - u.y) * (q.x - u.x);
      const d = [s(a!, b!), s(b!, c!), s(c!, a!)];
      return d.every((x) => x >= 0) || d.every((x) => x <= 0);
    });
    return hit.length > 0 ? Math.max(...hit.map((t) => t.p[0]!.z)) - z : null;
  };

  it('余宽在一格里从零变宽：窄条收尖后整格画出（#291）', () => {
    const strip = g.hiddenStrips![0]!.strip;
    const span = (g.hiddenStrips ?? []).find((h) => h.strip === strip && h.to - h.from >= 3)!;
    const from = span.from;
    const hgt = elementLook(g.surfaces[strip]!.element).height;
    const w0 = stripWidth(strip, from);
    const w1 = stripWidth(strip, from + 1);
    // 左侧余宽从 0 变 1.75 m（主幅比分隔带窄、余宽刚刚出现），右侧一直收完
    const margin: StripMargin = {
      strip,
      from,
      to: from + 2,
      left: [-w0 / 2, -w1 / 2 + 1.75, -w1 / 2 + 1.75],
      right: [w0 / 2, w1 / 2, w1 / 2],
    };
    const piece = buildSegmentPiece(shifted(strip, 0, margin), FLAT_GROUND, n);
    // 三角形三个角：两端的车道边和宽端的窄条内缘
    const a = sectionPoint(from, -w0 / 2);
    const b = sectionPoint(from + 1, -w1 / 2);
    const c = sectionPoint(from + 1, -w1 / 2 + 1.75);
    const q = { x: (a.q.x + b.q.x + c.q.x) / 3, y: (a.q.y + b.q.y + c.q.y) / 3 };
    expect(coverIn(piece, q, (a.z + b.z + c.z) / 3)).toBeCloseTo(hgt, 2);
  });

  it('两侧辅路不等宽、中分带偏离中线时，窄条仍落在车道边和内缘之间（#291）', () => {
    const strip = g.hiddenStrips![0]!.strip;
    const span = (g.hiddenStrips ?? []).find((h) => h.strip === strip && h.to - h.from >= 3)!;
    const from = span.from;
    const shift = 1.75;
    const hgt = elementLook(g.surfaces[strip]!.element).height;
    const half = (i: number) => stripWidth(strip, i) / 2;
    // 左、右内缘各离车道边 4 m
    const margin: StripMargin = {
      strip,
      from,
      to: from + 2,
      left: [0, 1, 2].map((j) => shift - half(from + j) + 4),
      right: [0, 1, 2].map((j) => shift + half(from + j) - 4),
    };
    const piece = buildSegmentPiece(shifted(strip, shift, margin), FLAT_GROUND, n);
    const at = from + 1;
    const inL = sectionPoint(at, shift - half(at) + 2);
    const inR = sectionPoint(at, shift + half(at) - 3);
    expect(coverIn(piece, inL.q, inL.z)).toBeCloseTo(hgt, 2);
    expect(coverIn(piece, inR.q, inR.z)).toBeCloseTo(hgt, 2);
    // 内缘再往里（主幅、槽那边）不铺
    const overL = sectionPoint(at, shift - half(at) + 4.5);
    const overR = sectionPoint(at, shift + half(at) - 4.5);
    expect(coverIn(piece, overL.q, overL.z)).toBeNull();
    expect(coverIn(piece, overR.q, overR.z)).toBeNull();
  });
});

describe('分隔带顶面的立缘石（#292）', () => {
  interface TopTri {
    readonly a: Vec2;
    readonly b: Vec2;
    readonly c: Vec2;
    readonly z: number;
    readonly color: readonly [number, number, number];
  }

  /** 网格里所有朝上的顶面（core 坐标），带颜色。 */
  function topTriangles(mesh: MeshData): TopTri[] {
    const vs = vertices(mesh);
    const out: TopTri[] = [];
    for (let t = 0; t < mesh.count / 3; t++) {
      const i = t * 9;
      if (mesh.normal[i + 1]! < 0.99) continue;
      const [a, b, c] = [vs[t * 3]!, vs[t * 3 + 1]!, vs[t * 3 + 2]!] as const;
      out.push({ a, b, c, z: Math.max(a.z, b.z, c.z), color: [mesh.color[i]!, mesh.color[i + 1]!, mesh.color[i + 2]!] });
    }
    return out;
  }

  /** q 处最高的朝上顶面的颜色；没有顶面时 null。 */
  function colorAt(tops: readonly TopTri[], q: Vec2): readonly [number, number, number] | null {
    let best: TopTri | null = null;
    for (const t of tops) {
      const s = (u: Vec2, w: Vec2) => (w.x - u.x) * (q.y - u.y) - (w.y - u.y) * (q.x - u.x);
      const d = [s(t.a, t.b), s(t.b, t.c), s(t.c, t.a)];
      if (!(d.every((x) => x >= -1e-6) || d.every((x) => x <= 1e-6))) continue;
      if (!best || t.z > best.z) best = t;
    }
    return best?.color ?? null;
  }

  function expectColor(got: readonly [number, number, number] | null, want: readonly [number, number, number]): void {
    if (!got) throw new Error('该处没有顶面');
    for (let k = 0; k < 3; k++) expect(got[k]!).toBeCloseTo(want[k]!, 5);
  }

  /** 两个采样点之间的横断面：l、r 是条带两缘的中点，避开四边形边界。 */
  function rowMid(strip: { left: readonly { x: number; y: number }[]; right: readonly { x: number; y: number }[] }, k: number) {
    const mid = (p: { x: number; y: number }, q: { x: number; y: number }): Vec2 => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
    const l = mid(strip.left[k]!, strip.left[k + 1]!);
    const r = mid(strip.right[k]!, strip.right[k + 1]!);
    const w = Math.hypot(r.x - l.x, r.y - l.y);
    /** 从左边量 o 米处的点。 */
    const at = (o: number): Vec2 => ({ x: l.x + ((r.x - l.x) * o) / w, y: l.y + ((r.y - l.y) * o) / w });
    return { w, at };
  }

  it('绿化分隔带两侧各画 0.15 m 宽的立缘石顶面，中间仍是绿化', () => {
    const net = new RoadNetwork();
    const sid = addRoad(net, v(0, 0), v(100, 0), { cs: 'arterial-4board-6' }).newSegmentIds[0]!;
    const g = new GeometryCache(net).getSegment(sid)!;
    const tops = topTriangles(buildSegmentPiece(g, FLAT_GROUND).surface);
    const index = g.surfaces.findIndex((s) => s.element.kind === 'median' && s.element.width === 4)!;
    const [i0, i1] = stripRanges(g)[index]!;
    const strip = g.surfaces[index]!;
    const k = Math.floor((i0 + i1) / 2) - i0;
    const { w, at } = rowMid(strip, k);
    expectColor(colorAt(tops, at(0.05)), COLORS.curb);
    expectColor(colorAt(tops, at(w / 2)), COLORS.green);
    expectColor(colorAt(tops, at(w - 0.05)), COLORS.curb);
    // 石边正好 0.15 m 宽：再往里 5 cm 是绿化
    expectColor(colorAt(tops, at(0.2)), COLORS.green);
    expectColor(colorAt(tops, at(w - 0.2)), COLORS.green);
  });

  it('窄于 0.5 m 的分隔带不画顶面石边', () => {
    const net = new RoadNetwork();
    // 16 m 宽的横断面：中央绿化带只有 0.4 m，两边是 1.8 m 的划线分隔带
    const cs: CrossSection = {
      id: 'test-narrow-median',
      name: '窄分隔带',
      roadClass: 'collector',
      speedLimitKmh: 40,
      elements: [
        { kind: 'sidewalk', width: 2.5 },
        { kind: 'lane', direction: 'backward', use: 'car', width: 3.5 },
        { kind: 'median', style: 'paint', width: 1.8 },
        { kind: 'median', style: 'green', width: 0.4 },
        { kind: 'median', style: 'paint', width: 1.8 },
        { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
        { kind: 'sidewalk', width: 2.5 },
      ],
    };
    net.registerCrossSection(cs);
    const sid = addRoad(net, v(0, 0), v(100, 0), { cs: cs.id }).newSegmentIds[0]!;
    const g = new GeometryCache(net).getSegment(sid)!;
    const tops = topTriangles(buildSegmentPiece(g, FLAT_GROUND).surface);
    const index = g.surfaces.findIndex((s) => s.element.kind === 'median' && s.element.style === 'green')!;
    const [i0, i1] = stripRanges(g)[index]!;
    const strip = g.surfaces[index]!;
    const k = Math.floor((i0 + i1) / 2) - i0;
    const { w, at } = rowMid(strip, k);
    expect(w).toBeCloseTo(0.4, 6);
    for (const o of [0.05, w / 2, w - 0.05]) expectColor(colorAt(tops, at(o)), COLORS.green);
  });

  it('半圆端头沿周边都有立缘石顶面，中间仍是绿化', () => {
    const net = new RoadNetwork();
    const sid = addRoad(net, v(0, 0), v(100, 0), { cs: 'arterial-4board-6' }).newSegmentIds[0]!;
    const g = new GeometryCache(net).getSegment(sid)!;
    const tops = topTriangles(buildSegmentPiece(g, FLAT_GROUND).surface);
    const end = g.stripEnds.find(
      (e) => e.tip === 0 && g.surfaces[e.strip]!.element.kind === 'median' && g.surfaces[e.strip]!.element.width === 4,
    )!;
    const ring = end.polygon;
    // 底边（ring[0] → ring[1]）与条带相接，不画石边；其余每条边向里半宽处都是石边
    for (let k = 1; k < ring.length; k++) {
      const a = ring[k]!;
      const b = ring[(k + 1) % ring.length]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      const q = { x: (a.x + b.x) / 2 - (dy / len) * (CURB_TOP_WIDTH / 2), y: (a.y + b.y) / 2 + (dx / len) * (CURB_TOP_WIDTH / 2) };
      expectColor(colorAt(tops, q), COLORS.curb);
    }
    const c = ring.reduce((s, p) => ({ x: s.x + p.x / ring.length, y: s.y + p.y / ring.length }), { x: 0, y: 0 });
    expectColor(colorAt(tops, c), COLORS.green);
  });

  it('主辅路进出口的分隔带块沿周边也有立缘石顶面', () => {
    const net = buildScenario('sideRoadOpening');
    const cache = new GeometryCache(net);
    const nodes = net.nodeIds().filter((id) => net.getNode(id)!.sideOpening);
    expect(nodes.length).toBeGreaterThan(0);
    let checked = 0;
    for (const id of nodes) {
      const j = cache.getJunction(id)!;
      const tops = topTriangles(buildJunctionPiece(j, FLAT_GROUND, []).surface);
      for (const piece of j.bend?.sidePieces ?? []) {
        if (piece.element.kind !== 'median' || piece.element.style !== 'green') continue;
        const ring = piece.polygon;
        for (let k = 1; k < ring.length; k++) {
          const a = ring[k]!;
          const b = ring[(k + 1) % ring.length]!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy);
          if (len < 1e-6) continue;
          const q = { x: (a.x + b.x) / 2 - (dy / len) * (CURB_TOP_WIDTH / 2), y: (a.y + b.y) / 2 + (dx / len) * (CURB_TOP_WIDTH / 2) };
          expectColor(colorAt(tops, q), COLORS.curb);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
