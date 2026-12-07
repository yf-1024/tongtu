import { describe, expect, it } from 'vitest';
import { BlockCache } from '../blocks/BlockCache';
import { checkBlockInvariants, checkBlocksClearOfRoads } from '../blocks/invariants';
import type { Vec2, Vec3 } from '../math/types';
import { pointInPolygon } from '../math/polygon';
import { RoadNetwork } from '../network/RoadNetwork';
import { validateNetwork } from '../network/validate';
import { addRoad, v } from '../testing/scenarios';
import { ACCEPT } from '../testing/tier';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import type { JunctionGeometry } from './types';

// 同一条路的转弯（决策记录"同一条路的转弯按弯道画"）：2 条臂、横断面相同、折角 ≥ 10° 的路口按弯道画。

interface BendCase {
  readonly cs: string;
  readonly deg: number;
  /** 第二条路从远端画向节点（路段方向与行驶方向相反）。 */
  readonly reversed?: boolean;
  readonly z?: number;
  /** 第二条路弯曲（两端退让不同，弯道一侧先走一段直线）。 */
  readonly curved?: boolean;
}

const L = 300;

/** (−L, 0) → (0, 0)，再从节点折 deg 度（正为左转）画 L 米。 */
function build(c: BendCase) {
  const net = new RoadNetwork();
  const z = c.z ?? 0;
  addRoad(net, v(-L, 0), v(0, 0), { cs: c.cs, z0: z });
  const a = (c.deg * Math.PI) / 180;
  const far = v(Math.cos(a) * L, Math.sin(a) * L);
  const control = c.curved ? v(Math.cos(a / 2) * L * 0.4, Math.sin(a / 2) * L * 0.4) : undefined;
  if (c.reversed) addRoad(net, far, v(0, 0), { cs: c.cs, z0: z, control });
  else addRoad(net, v(0, 0), far, { cs: c.cs, z0: z, control });
  const cache = new GeometryCache(net);
  const nid = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
  return { net, cache, j: cache.getJunction(nid)! };
}

const same = (p: Vec3, q: Vec3) => p.x === q.x && p.y === q.y && p.z === q.z;

/** 弯道每个元素条带的两端与两条路段对应元素条带的端点逐位相同，相邻条带共用边界。 */
function checkContinuity(cache: GeometryCache, j: JunctionGeometry): string[] {
  const errors: string[] = [];
  const bend = j.bend!;
  const n = bend.surfaces.length;
  bend.surfaces.forEach((s, k) => {
    if (k + 1 < n && s.right !== bend.surfaces[k + 1]!.left) errors.push(`条带 ${k} 与 ${k + 1} 不共用边界`);
  });
  j.arms.forEach((arm, i) => {
    const g = cache.getSegment(arm.segmentId)!;
    if (g.surfaces.length !== n) {
      errors.push(`路段 ${arm.segmentId} 的元素数与弯道不同`);
      return;
    }
    // arms[0] 驶向节点、arms[1] 离开节点：路段方向与行驶方向相同时元素顺序相同
    const forward = i === 0 ? arm.end === 'end' : arm.end === 'start';
    for (const seg of g.surfaces) {
      const k = forward ? seg.elementIndex : n - 1 - seg.elementIndex;
      const b = bend.surfaces[k]!;
      const at = arm.end === 'start' ? 0 : seg.left.length - 1;
      const bi = i === 0 ? 0 : b.left.length - 1;
      if (b.element.kind !== seg.element.kind || b.element.width !== seg.element.width) errors.push(`弯道元素 ${k} 与路段 ${arm.segmentId} 元素 ${seg.elementIndex} 不同`);
      const [sl, sr] = forward ? [seg.left[at]!, seg.right[at]!] : [seg.right[at]!, seg.left[at]!];
      if (!same(b.left[bi]!, sl) || !same(b.right[bi]!, sr)) errors.push(`弯道元素 ${k} 在路段 ${arm.segmentId} 的端口处没有接上`);
    }
  });
  return errors;
}

function expectBend(c: BendCase) {
  const { net, cache, j } = build(c);
  expect(j.kind).toBe('junction');
  expect(j.arms.length).toBe(2);
  expect(j.bend, `${c.cs} ${c.deg}°`).not.toBeNull();
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, cache)).toEqual([]);
  expect(checkContinuity(cache, j)).toEqual([]);
  return { net, cache, j };
}

describe('同一条路的转弯按弯道画', () => {
  it('两条 arterial-4board-6 成 90° 相接：每个元素沿圆弧接续，有纵向标线，没有停止线和控制方式', () => {
    const { j } = expectBend({ cs: 'arterial-4board-6', deg: 90 });
    expect(j.bend!.surfaces.map((s) => s.element.kind)).toEqual([
      'sidewalk', 'lane', 'median', 'median', 'median', 'lane', 'lane', 'lane', 'median', 'median', 'median',
      'lane', 'lane', 'lane', 'median', 'median', 'median', 'lane', 'sidewalk',
    ]);
    // 车行道多边形 + 两侧人行道
    expect(j.sidewalkCorners.length).toBe(2);
    const kinds = new Set(j.markings.map((m) => m.kind));
    expect([...kinds].sort()).toEqual(['edge-line', 'lane-divider']);
    // 路缘带旁的车行道边缘线：中央分隔带两侧黄色、机非分隔带旁白色
    const edges = j.markings.filter((m) => m.kind === 'edge-line');
    expect(edges.filter((m) => m.color === 'yellow')).toHaveLength(2);
    expect(edges.filter((m) => m.color === 'white')).toHaveLength(2);
    expect(j.control).toBeNull();
    expect(j.movements).toEqual([]);
    // 元素边界是同心圆弧：内侧人行道外缘（红线）的半径 = 转角半径 r / tan(折角 / 2)，90° 时就是 r
    const inner = j.bend!.surfaces[0]!.left;
    const mid = inner[Math.floor(inner.length / 2)]!;
    expect(Math.hypot(mid.x, mid.y)).toBeGreaterThan(5);
  });

  const daily: BendCase[] = [
    { cs: 'arterial-3board-6', deg: 10.5 },
    { cs: 'arterial-3board-6', deg: -150 },
    { cs: 'collector-4', deg: 45, reversed: true },
    { cs: 'local-2', deg: -90, curved: true },
    { cs: 'arterial-3board-6', deg: 120, z: 8 },
  ];
  for (const c of daily) {
    it(`${c.cs} 折角 ${c.deg}°${c.reversed ? '（反向画）' : ''}${c.curved ? '（弯路）' : ''}${c.z ? '（高架）' : ''}：几何不变量成立、各元素接续`, () => {
      expectBend(c);
    });
  }

  it.runIf(ACCEPT)('折角 10°～150°、各种横断面、左右转、正反方向：几何不变量成立、各元素接续', () => {
    const css = ['local-2', 'local-oneway-2', 'collector-4', 'collector-3board-4', 'arterial-3board-6', 'arterial-4board-8', 'expressway-1way-3'];
    for (const cs of css) {
      // 单向路反着画就是两条对头的单行路，横断面接不上，不是同一条路
      const oneway = cs.includes('oneway') || cs.includes('1way');
      for (const deg of [10.5, 20, 30, 45, 60, 75, 90, 105, 120, 135, 150]) {
        for (const sign of [1, -1]) {
          for (const reversed of oneway ? [false] : [false, true]) expectBend({ cs, deg: deg * sign, reversed });
        }
      }
    }
  });

  it('高架转弯：桥墩立在弯道中点', () => {
    const { j } = expectBend({ cs: 'collector-4', deg: 150, z: 10 });
    const p = j.pier!;
    expect(p).not.toBeNull();
    // 节点离弯道很远（折角 150°），桥墩不在节点上，而在车行道多边形里
    expect(Math.hypot(p.position.x, p.position.y)).toBeGreaterThan(10);
    expect(pointInPolygon(p.position, j.polygon.map((q): Vec2 => ({ x: q.x, y: q.y })))).toBe(true);
  });

  it('两侧横断面不同的 2 条臂仍画成一整块路口路面', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-L, 0), v(0, 0), { cs: 'collector-4' });
    addRoad(net, v(0, 0), v(0, L), { cs: 'arterial-3board-6' });
    const cache = new GeometryCache(net);
    const nid = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    const j = cache.getJunction(nid)!;
    expect(j.kind).toBe('junction');
    expect(j.bend).toBeNull();
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('增量缓存与全量重算相同；节点变成丁字路口后不再按弯道画', () => {
    const { net, cache, j } = build({ cs: 'collector-4', deg: 90 });
    expect(j.bend).not.toBeNull();
    addRoad(net, v(0, 0), v(0, -L), { cs: 'collector-4' });
    const j2 = cache.getJunction(j.nodeId)!;
    expect(j2.arms.length).toBe(3);
    expect(j2.bend).toBeNull();
    const fresh = new GeometryCache(net);
    for (const id of net.nodeIds()) expect(cache.getJunction(id)).toEqual(fresh.getJunction(id));
    for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
  });
});

describe('街坊红线沿弯道', () => {
  it('四个转角都是弯道的环路：街坊红线就是弯道内侧人行道的外缘', () => {
    const net = new RoadNetwork();
    const s = 300;
    const pts = [v(0, 0), v(s, 0), v(s, s), v(0, s)];
    for (let i = 0; i < 4; i++) addRoad(net, pts[i]!, pts[(i + 1) % 4]!, { cs: 'arterial-3board-6' });
    const geo = new GeometryCache(net);
    const blocks = new BlockCache(net, geo);
    const bs = blocks.blocks();
    expect(checkBlockInvariants(net, bs)).toEqual([]);
    expect(checkBlocksClearOfRoads(net, geo, bs)).toEqual([]);
    const block = bs.find((b) => pointInPolygon(v(s / 2, s / 2), b.polygon))!;
    expect(block).toBeDefined();
    const ring = block.polygon;
    for (const nid of net.nodeIds()) {
      const j = geo.getJunction(nid)!;
      expect(j.bend).not.toBeNull();
      const surf = j.bend!.surfaces;
      // 内侧一条外缘上的点都在街坊红线上（逐位相同）
      const edges = [surf[0]!.left, surf[surf.length - 1]!.right];
      const inner = edges.find((e) => pointInPolygon(e[Math.floor(e.length / 2)]!, ring) || ring.some((p) => p.x === e[1]!.x && p.y === e[1]!.y))!;
      for (const p of inner) expect(ring.some((q) => q.x === p.x && q.y === p.y)).toBe(true);
    }
  });
});
