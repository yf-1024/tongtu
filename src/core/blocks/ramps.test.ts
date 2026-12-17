import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import type { JunctionGeometry } from '../geometry/types';
import { distanceToPolygonBoundary, pointInPolygon } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { auxCenter, buildNet, type SegSpec } from '../network/rampTesting';
import { addRoad, buildScenario, v } from '../testing/scenarios';
import { validateNetwork } from '../network/validate';
import type { RoadNetwork } from '../network/RoadNetwork';
import type { RoadNode } from '../network/types';
import type { ReadonlyRoadNode } from '../network/view';
import { tangentControlPoint } from '../network/view';
import { BlockCache, computeBlocks } from './BlockCache';
import { checkBlockInvariants, checkBlocksClearOfRoads } from './invariants';
import type { Block } from './types';

// 街坊识别遇到分合流节点和分幅点（M5-T8）。

const E = { x: 1, y: 0 };
const W = { x: -1, y: 0 };

/**
 * 主线 1(0,0) → 8(1100,0) 自西向东；分流点 3(380,0) 驶出的匝道绕到 5(560,−150) 再在合流点 4(740,0) 驶回主线。
 * 匝道与主线之间（立交圈内）是一个面；外面用支路 1 → 9 → 10 → 8 围起来，是另一个面。
 */
function bypassNet(): RoadNetwork {
  const shift = auxCenter();
  const D = { x: 380, y: 0 };
  const M = { x: 740, y: 0 };
  return buildNet(
    {
      1: { x: 0, y: 0 },
      2: { x: 300, y: 0 },
      3: D,
      4: M,
      5: { x: 560, y: -150 },
      7: { x: 810, y: 0 },
      8: { x: 1100, y: 0 },
      9: { x: 0, y: -300 },
      10: { x: 1100, y: -300 },
    },
    [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3, aux: [{ width: 4, startTaper: 80 }] },
      { id: 3, from: 3, to: 4 },
      { id: 4, from: 3, to: 5, cs: 'ramp-1', c1: tangentControlPoint(D, E, shift, 60, 'start'), c2: { x: 480, y: -150 }, startShift: shift },
      { id: 5, from: 5, to: 4, cs: 'ramp-1', c1: { x: 640, y: -150 }, c2: tangentControlPoint(M, E, shift, 60, 'end'), endShift: shift },
      { id: 6, from: 4, to: 7, aux: [{ width: 4, endTaper: 70 }] },
      { id: 7, from: 7, to: 8 },
      { id: 8, from: 1, to: 9, cs: 'local-2' },
      { id: 9, from: 9, to: 10, cs: 'local-2' },
      { id: 10, from: 10, to: 8, cs: 'local-2' },
    ],
  );
}

/**
 * 双向路 1(0,0) → 2(300,0) 分成两幅，到 6(1000,0) 再收成双向路到 7(1300,0)。
 * 两幅中心线在 x = 650 处离双向路中心线 spread 米（spread = 8 时两幅护栏全程贴合）。
 */
function dualNet(spread: number, swapIds = false): RoadNetwork {
  const N = { x: 300, y: 0 };
  const P = { x: 1000, y: 0 };
  // swapIds：交换两幅的路段编号，臂的顺序不能依赖编号
  const [south1, north1, south2, north2] = swapIds ? [3, 2, 5, 4] : [2, 3, 4, 5];
  return buildNet({ 1: { x: 0, y: 0 }, 2: N, 3: { x: 650, y: -spread }, 4: { x: 650, y: spread }, 6: P, 7: { x: 1300, y: 0 } }, [
    { id: 1, from: 1, to: 2, cs: 'expressway-6' },
    { id: south1, from: 2, to: 3, c1: tangentControlPoint(N, E, 8, 100, 'start'), c2: { x: 550, y: -spread }, startShift: 8 },
    { id: north1, from: 4, to: 2, c1: { x: 550, y: spread }, c2: tangentControlPoint(N, W, 8, 100, 'end'), endShift: 8 },
    { id: south2, from: 3, to: 6, c1: { x: 750, y: -spread }, c2: tangentControlPoint(P, E, 8, 100, 'end'), endShift: 8 },
    { id: north2, from: 6, to: 4, c1: tangentControlPoint(P, W, 8, 100, 'start'), c2: { x: 750, y: spread }, startShift: 8 },
    { id: 6, from: 6, to: 7, cs: 'expressway-6' },
  ]);
}

/** 圆心在原点、半径 r 的一圈单幅路（4 段贝塞尔近似圆），ccw 为行车方向。 */
function ring(r: number, base: number, ccw: boolean): { nodes: Record<number, Vec2>; segs: SegSpec[] } {
  const k = 0.5522847498 * r;
  const pts = [{ x: r, y: 0 }, { x: 0, y: r }, { x: -r, y: 0 }, { x: 0, y: -r }];
  const tan = [{ x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }, { x: 1, y: 0 }];
  const nodes: Record<number, Vec2> = {};
  pts.forEach((p, i) => (nodes[base + i] = p));
  const segs: SegSpec[] = [];
  for (let i = 0; i < 4; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % 4]!;
    const c1 = { x: a.x + tan[i]!.x * k, y: a.y + tan[i]!.y * k };
    const c2 = { x: b.x - tan[(i + 1) % 4]!.x * k, y: b.y - tan[(i + 1) % 4]!.y * k };
    const j = base + ((i + 1) % 4);
    segs.push(ccw ? { id: base + i, from: base + i, to: j, c1, c2 } : { id: base + i, from: j, to: base + i, c1: c2, c2: c1 });
  }
  return { nodes, segs };
}

function expectValid(net: RoadNetwork, geo: GeometryCache, bs: readonly Block[]) {
  expect(checkBlockInvariants(net, bs)).toEqual([]);
  expect(checkBlocksClearOfRoads(net, geo, bs)).toEqual([]);
}

const strictlyInside = (p: Vec2, b: Block) => pointInPolygon(p, b.polygon) && distanceToPolygonBoundary(p, b.polygon) > 0.01;

describe('分合流节点', () => {
  const net = bypassNet();
  const geo = new GeometryCache(net);
  const bs = computeBlocks(net, geo);
  const junctions = [3, 4].map((n) => geo.getJunction(n)!);
  const inner = bs.find((b) => b.key === '3-,4+,5+')!;
  const outer = bs.find((b) => b.key !== '3-,4+,5+')!;

  it('立交圈内、圈外各识别出一个街坊，满足不变量，不压路面', () => {
    expect(junctions.map((j) => j.kind)).toEqual(['diverge', 'merge']);
    expect(bs.length).toBe(2);
    expect(inner).toBeDefined();
    expect(outer.boundary.length).toBe(9);
    expectValid(net, geo, bs);
    // 路段每个路面条带的边缘点、三角区的顶点都不在街坊内部
    for (const sid of net.segmentIds()) {
      for (const s of geo.getSegment(sid)!.surfaces) {
        for (const p of [...s.left, ...s.right]) for (const b of bs) expect(strictlyInside(p, b)).toBe(false);
      }
    }
    for (const j of junctions) for (const p of j.polygon) for (const b of bs) expect(strictlyInside(p, b)).toBe(false);
  });

  it('红线在鼻端闭合：三角区一侧的两个外缘端口点在红线上前后相接', () => {
    for (const j of junctions) {
      const g = j.gore!;
      const a = j.arms[g.mainArm]!;
      const r = j.arms[g.rampArm]!;
      // 三角区一侧：主线臂离开节点方向的右侧、匝道臂的左侧（分流）；合流时反过来
      const mainPt = g.kind === 'diverge' ? a.portRight : a.portLeft;
      const rampPt = g.kind === 'diverge' ? r.portLeft : r.portRight;
      const gap = Math.hypot(mainPt.x - rampPt.x, mainPt.y - rampPt.y);
      // 出口匝道侧有偏置加宽 0.6 m（表 10.9.1-1），匝道一侧的裁剪线垂直于匝道，两个端口点相差更多
      expect(gap).toBeGreaterThan(0.05);
      expect(gap).toBeLessThan(g.kind === 'diverge' ? 1.5 : 1);
      const i = inner.polygon.findIndex((q) => Math.hypot(q.x - mainPt.x, q.y - mainPt.y) < 1e-6);
      expect(i).toBeGreaterThanOrEqual(0);
      const n = inner.polygon.length;
      const neighbours = [inner.polygon[(i + 1) % n]!, inner.polygon[(i - 1 + n) % n]!];
      expect(neighbours.some((q) => Math.hypot(q.x - rampPt.x, q.y - rampPt.y) < 1e-6)).toBe(true);
      // 鼻端在红线外（三角区是路面），离红线是鼻端处路肩加护栏的宽度（出口另加偏置加宽 0.6 m）
      expect(pointInPolygon(g.nose, inner.polygon)).toBe(false);
      expect(distanceToPolygonBoundary(g.nose, inner.polygon)).toBeLessThan(g.kind === 'diverge' ? 3.1 : 2.5);
    }
  });

  it('增量更新：先修主线和支路、再接上匝道，结果与全量识别相同', () => {
    const full = bypassNet();
    const partial = bypassNet();
    const ramps = [4, 5].map((id) => partial.getSegment(id)!);
    const copy = (n: ReadonlyRoadNode): RoadNode => structuredClone(n) as RoadNode;
    const rampNode = copy(partial.getNode(5)!);
    const nodesBefore = [3, 4].map((id) => copy(partial.getNode(id)!));
    partial.applyChangeset(
      {
        nodes: {
          added: [],
          removed: [rampNode],
          modified: nodesBefore.map((n) => ({ before: n, after: { ...n, segments: n.segments.filter((s) => s !== 4 && s !== 5) } })),
        },
        segments: { added: [], removed: ramps, modified: [] },
      },
      'forward',
    );
    const pg = new GeometryCache(partial);
    const cache = new BlockCache(partial, pg);
    expect(cache.size).toBe(1);
    partial.applyChangeset(
      {
        nodes: {
          added: [rampNode],
          removed: [],
          modified: nodesBefore.map((n) => ({ before: copy(partial.getNode(n.id)!), after: n })),
        },
        segments: { added: ramps, removed: [], modified: [] },
      },
      'forward',
    );
    const expected = computeBlocks(full, new GeometryCache(full));
    expect(JSON.stringify(cache.blocks())).toBe(JSON.stringify(expected));
    cache.dispose();
  });
});

describe('分幅点', () => {
  it('臂的顺序按两幅的左右，与路段编号无关', () => {
    for (const swap of [false, true]) {
      const net = dualNet(8, swap);
      expect(validateNetwork(net)).toEqual([]);
      const geo = new GeometryCache(net);
      for (const nid of [2, 6]) {
        const j: JunctionGeometry = geo.getJunction(nid)!;
        expect(j.kind).toBe('dual-split');
        // 逆时针：面向两幅离开节点的方向，左边一幅 → 双向路 → 右边一幅（节点 2 向东看，节点 6 向西看）；从双向路的前一条臂读起
        const ys = j.arms.map((a) => Math.sign(Math.round(a.portCenter.y)));
        const k = (ys.indexOf(0) + 2) % 3;
        expect([...ys.slice(k), ...ys.slice(0, k)]).toEqual(nid === 2 ? [1, 0, -1] : [-1, 0, 1]);
      }
    }
  });

  it('两幅护栏贴合或只分开一点：两幅之间的细长面不算街坊', () => {
    for (const spread of [8, 9]) {
      for (const swap of [false, true]) {
        const net = dualNet(spread, swap);
        const geo = new GeometryCache(net);
        const bs = computeBlocks(net, geo);
        expect(bs).toEqual([]);
      }
    }
  });

  it('两幅分开走线、围出宽阔的面：照常是街坊', () => {
    const net = dualNet(40);
    const geo = new GeometryCache(net);
    const bs = computeBlocks(net, geo);
    expect(bs.length).toBe(1);
    expectValid(net, geo, bs);
  });

  it('两幅自成一圈（内外两圈单幅路护栏贴合）：两圈之间的细环不算街坊，内圈里面是街坊', () => {
    const a = ring(208, 10, true);
    const b = ring(192, 20, false);
    const net = buildNet({ ...a.nodes, ...b.nodes }, [...a.segs, ...b.segs]);
    const geo = new GeometryCache(net);
    const bs = computeBlocks(net, geo);
    expect(bs.map((x) => x.key)).toEqual(['20-,21-,22-,23-']);
    expectValid(net, geo, bs);
  });
});

describe('主辅路', () => {
  it('主辅路组合路段（带进出口、辅路接入口）围出的街坊：红线沿辅路外缘，满足不变量，不压路面', () => {
    // sideRoadOpening：东西向主辅路，x = −200、300 两条支路横穿，分隔带上 4 个进出口；南北各加一条路围成街坊，
    // 北侧 x = 50 一条支路只接北侧辅路（辅路接入口），把北面的街坊一分为二
    const net = buildScenario('sideRoadOpening');
    addRoad(net, v(-300, 200), v(400, 200));
    addRoad(net, v(-300, -200), v(400, -200));
    addRoad(net, v(50, 200), v(50, 0), { cs: 'local-2' });
    const geo = new GeometryCache(net);
    const bs = computeBlocks(net, geo);
    expect(bs).toHaveLength(3);
    expect(checkBlockInvariants(net, bs)).toEqual([]);
    expect(checkBlocksClearOfRoads(net, geo, bs)).toEqual([]);
    for (const p of [v(-80, 100), v(180, 100), v(50, -100)]) expect(bs.filter((b) => pointInPolygon(p, b.polygon))).toHaveLength(1);
  });
});
