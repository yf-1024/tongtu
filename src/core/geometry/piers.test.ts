import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { rightNormal } from '../math/vec';
import { elementSpans } from '../network/crossSections';
import { RoadNetwork } from '../network/RoadNetwork';
import { raisedGround } from '../testing/grounds';
import { SCENARIOS, type ScenarioName, addRoad, buildScenario, planRoad, v } from '../testing/scenarios';
import { scenarioInTier } from '../testing/tier';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants, checkPierPlacement } from './invariants';
import { PIER_COLUMN_RADIUS, PIER_GANTRY_MAX_SPAN, PIER_MAX_SPAN, PIER_SIDE_CLEARANCE, columnPoint } from './piers';
import type { Pier } from './types';

const CLEAR = PIER_COLUMN_RADIUS + PIER_SIDE_CLEARANCE;

/** 全部实际桥墩（路段的按路段 id、弧长排）。 */
function allPiers(net: RoadNetwork, cache: GeometryCache): Pier[] {
  const out: Pier[] = [];
  for (const id of net.segmentIds()) out.push(...(cache.getSegmentPiers(id)?.piers ?? []));
  for (const id of net.nodeIds()) out.push(...(cache.getJunctionPiers(id)?.piers ?? []));
  return out;
}

function missingCount(net: RoadNetwork, cache: GeometryCache): number {
  let n = 0;
  for (const id of net.segmentIds()) n += cache.getSegmentPiers(id)?.missing.length ?? 0;
  for (const id of net.nodeIds()) n += cache.getJunctionPiers(id)?.missing.length ?? 0;
  return n;
}

/** 桥墩层的全部内容（比较增量与全量用）。 */
function pierDump(net: RoadNetwork, cache: GeometryCache): string {
  return JSON.stringify({
    s: net.segmentIds().map((id) => [id, cache.getSegmentPiers(id) ?? null]),
    n: net.nodeIds().map((id) => [id, cache.getJunctionPiers(id) ?? null]),
  });
}

/** 横断面某个元素（按序号）在中心线 y = 0、沿 +x 的直路上覆盖的 y 区间（右侧为 −y）。 */
function elementYRange(cs: string, net: RoadNetwork, index: number): [number, number] {
  const sp = elementSpans(net.getCrossSection(cs)!)[index]!;
  return [-sp.right, -sp.left];
}

// 有高架、立得出桥墩的场景；其余场景没有桥墩，下面的检查必然通过，它们的桥墩合法性另由几何不变量（checkPierPlacement）兜着
const names: ScenarioName[] = ['overpass', 'ramp', 'dualExpressway', 'doubleDeck', 'demo'];

describe('桥墩层：旧场景', () => {
  for (const name of names) {
    it.runIf(scenarioInTier(name))(`${name}：理想位置能立的墩逐位不变，变了的都是理想位置不能立的；桥墩不在不能立的地方；跨径不超限`, () => {
      const net = buildScenario(name);
      const cache = new GeometryCache(net);
      expect(cache.pierOwners().segments.length).toBeGreaterThan(0);
      // 用理想桥墩当实际桥墩检查一遍：违反的就是"原来落在不能立的地方"的墩
      const blockedIdeal = new Set(
        checkPierPlacement(net, cache, {
          segment: (id) => cache.getSegment(id)!.piers,
          junction: (id) => (cache.getJunction(id)!.pier ? [cache.getJunction(id)!.pier!] : []),
        }).map((m) => m.split('：')[0]),
      );
      for (const id of net.segmentIds()) {
        const ideal = cache.getSegment(id)!.piers;
        const actual = cache.getSegmentPiers(id)?.piers ?? [];
        ideal.forEach((p, k) => {
          const key = `路段 ${id} 的第 ${k} 根桥墩`;
          const same = actual.find((q) => q === p);
          if (blockedIdeal.has(key)) expect(same).toBeUndefined();
          // 相邻的墩被挪开后，为保住跨径上限，它的邻墩会被带着挪 1 m 以内（示例城市里高架快速路跨内环：450 处的墩挪到 429，
          // 490 处的墩为让跨度不超 60 m 挪到 489）
          else if (same === undefined && ideal.some((_, j) => blockedIdeal.has(`路段 ${id} 的第 ${j} 根桥墩`))) {
            expect(actual.some((q) => Math.hypot(q.position.x - p.position.x, q.position.y - p.position.y) <= 1)).toBe(true);
          } else expect(same).toBeDefined();
        });
      }
      // 没有缺墩的路段：相邻跨径 ≤ 60 m，离高架区间两端 ≤ 30 m；门式墩横梁 ≤ 40 m
      for (const id of cache.pierOwners().segments) {
        const layout = cache.getSegmentPiers(id)!;
        const span = cache.getSegment(id)!.pierSpan!;
        for (const p of layout.piers) if (p.gantry) expect(p.columns[1]! - p.columns[0]!).toBeLessThanOrEqual(PIER_GANTRY_MAX_SPAN);
        if (layout.missing.length > 0) continue;
        const st = layout.piers.map((p) => p.station!);
        expect(st[0]! - span.from).toBeLessThanOrEqual(PIER_MAX_SPAN / 2);
        expect(span.to - st[st.length - 1]!).toBeLessThanOrEqual(PIER_MAX_SPAN / 2);
        for (let i = 1; i < st.length; i++) expect(st[i]! - st[i - 1]!).toBeLessThanOrEqual(PIER_MAX_SPAN);
      }
      for (const id of net.nodeIds()) {
        const p = cache.getJunction(id)!.pier;
        if (!p) continue;
        const key = `路口 ${id} 的第 0 根桥墩`;
        expect(cache.getJunctionPiers(id)!.piers[0] === p).toBe(!blockedIdeal.has(key));
      }
    });
  }

  it('overpass：快速路跨地面道路，原来立在车道上的墩挪到路外，其余不动', () => {
    const net = buildScenario('overpass');
    const cache = new GeometryCache(net);
    const sid = net.segmentIds().find((id) => net.getSegment(id)!.crossSectionId === 'expressway-6')!;
    const g = cache.getSegment(sid)!;
    const actual = cache.getSegmentPiers(sid)!;
    expect(g.piers.length).toBe(15);
    expect(actual.piers.length).toBe(15);
    expect(actual.missing).toEqual([]);
    // 理想位置 y = 0 那根在地面道路（collector-4，宽 24 m）的车道上；挪到路外，柱子离路面边缘至少 0.95 m
    const moved = actual.piers.filter((p, k) => p !== g.piers[k]);
    expect(moved.length).toBe(1);
    const m = moved[0]!;
    expect(m.gantry).toBe(false);
    expect(Math.abs(m.position.y)).toBeGreaterThanOrEqual(12 + CLEAR - 1e-9);
    expect(Math.abs(m.position.y)).toBeLessThan(12 + CLEAR + 0.05);
    expect(m.position.z).toBeCloseTo(8 - 1, 9);
    // 跨径都 ≤ 60 m
    const ys = actual.piers.map((p) => p.position.y);
    for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeLessThanOrEqual(PIER_MAX_SPAN);
  });
});

describe('桥墩层：双层道路', () => {
  // 高架中心线偏开一点（0.3 m 平行，或者斜着从一侧跨到另一侧），检查柱子横向挪位；中心线重合的见 snapping/alongRoad.test.ts
  const uppers: [string, Vec2, Vec2][] = [
    ['local-2', v(-250, 0.3), v(250, 0.3)],
    ['collector-4', v(-250, -0.3), v(250, -0.3)],
    ['arterial-4board-6', v(-250, -0.4), v(250, 0.4)],
  ];
  for (const [upper, a, b] of uppers) {
    it(`高架（${upper}）沿 arterial-4board-6 正上方走：墩都立在中央绿化带里`, () => {
      const net = new RoadNetwork();
      addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-4board-6' });
      addRoad(net, a, b, { cs: upper, z0: 8, z1: 8 });
      const cache = new GeometryCache(net);
      expect(checkGeometryInvariants(net, cache)).toEqual([]);
      const piers = allPiers(net, cache);
      expect(piers.length).toBeGreaterThanOrEqual(Math.ceil(500 / 40));
      expect(missingCount(net, cache)).toBe(0);
      // 中央绿化带是第 9 个元素（人行道、非机动车道、机非分隔带三段、3 条车道、路缘带之后）
      const [lo, hi] = elementYRange('arterial-4board-6', net, 9);
      expect(hi - lo).toBe(4);
      for (const p of piers) {
        expect(p.gantry).toBe(false);
        expect(p.columns.length).toBe(1);
        const c = columnPoint(p, p.columns[0]!);
        expect(c.y - PIER_COLUMN_RADIUS).toBeGreaterThanOrEqual(lo + PIER_SIDE_CLEARANCE - 1e-9);
        expect(c.y + PIER_COLUMN_RADIUS).toBeLessThanOrEqual(hi - PIER_SIDE_CLEARANCE + 1e-9);
      }
    });
  }

  it('高架沿 collector-4（没有分隔带）正上方走：都是门式墩，两根柱子立在路两侧，横梁 ≤ 40 m', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: 'collector-4' });
    addRoad(net, v(-250, 0.3), v(250, 0.3), { cs: 'collector-4', z0: 8, z1: 8 });
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    const piers = allPiers(net, cache);
    expect(piers.length).toBeGreaterThanOrEqual(Math.ceil(500 / 40));
    expect(missingCount(net, cache)).toBe(0);
    for (const p of piers) {
      expect(p.gantry).toBe(true);
      expect(p.columns.length).toBe(2);
      const [l, r] = p.columns.map((u) => columnPoint(p, u));
      // 地面路宽 24 m：柱子在 |y| ≥ 12 + 0.95 处，两侧各一根
      expect(Math.min(l!.y, r!.y)).toBeLessThanOrEqual(-12 - CLEAR + 1e-9);
      expect(Math.max(l!.y, r!.y)).toBeGreaterThanOrEqual(12 + CLEAR - 1e-9);
      expect(p.columns[1]! - p.columns[0]!).toBeLessThanOrEqual(PIER_GANTRY_MAX_SPAN);
    }
    // 门式墩都在理想位置上（每处都挪不开）
    const sid = net.segmentIds().find((id) => net.getNode(net.getSegment(id)!.start)!.elevation === 8)!;
    const ideal = cache.getSegment(sid)!.piers;
    expect(cache.getSegmentPiers(sid)!.piers.map((p) => p.station)).toEqual(ideal.map((p) => p.station));
  });
});

describe('桥墩层：放不下', () => {
  /** 两条并排、间隙 1.5 m 的 collector-4（共 49.5 m 宽，间隙放不下一根柱子），高架沿间隙正上方走。 */
  function wideCorridor(): RoadNetwork {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 12.75), v(300, 12.75), { cs: 'collector-4' });
    addRoad(net, v(-300, -12.75), v(300, -12.75), { cs: 'collector-4' });
    return net;
  }

  it('门式墩也跨不过去时不立墩，记为缺墩，规划给警告"桥墩无处落地"（不拒绝）', () => {
    const net = wideCorridor();
    const plan = planRoad(net, v(-200, 0), v(200, 0), { cs: 'local-2', z0: 8, z1: 8 });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.warnings.some((w) => w.startsWith('桥墩无处落地'))).toBe(true);
    net.applyChangeset(plan.changeset, 'forward');
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    const sid = net.segmentIds().find((id) => net.getSegment(id)!.crossSectionId === 'local-2')!;
    const layout = cache.getSegmentPiers(sid)!;
    expect(layout.piers).toEqual([]);
    expect(layout.missing.length).toBe(cache.getSegment(sid)!.piers.length);
    // 再修一条与缺墩无关的地面路：不再报
    const other = planRoad(net, v(-200, 200), v(200, 200));
    expect(other.ok && other.warnings.some((w) => w.startsWith('桥墩无处落地'))).toBe(false);
  });

  it('桥墩都能立时规划不警告', () => {
    const net = buildScenario('overpass');
    const plan = planRoad(net, v(-100, 100), v(100, 100), { z0: 8, z1: 8 });
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.warnings.filter((w) => w.startsWith('桥墩'))).toEqual([]);
  });
});

describe('桥墩层：增量更新', () => {
  it('先修高架、后在桥下修路：墩挪开；撤销后回到原位', () => {
    const net = new RoadNetwork();
    const cache = new GeometryCache(net);
    addRoad(net, v(0, -300), v(0, 300), { cs: 'expressway-1way-3', z0: 8, z1: 8 });
    const before = pierDump(net, cache);
    const sid = net.segmentIds()[0]!;
    const ideal = cache.getSegment(sid)!.piers;
    expect(cache.getSegmentPiers(sid)!.piers).toEqual(ideal);
    // 理想位置 y = 0 处有一根：在它下面修一条东西向的地面路
    expect(ideal.some((p) => Math.abs(p.position.y) < 1e-9)).toBe(true);
    const events: { segments: number[]; nodes: number[] }[] = [];
    cache.events.on('change', (e) => events.push(e.piers));
    const r = addRoad(net, v(-150, 0), v(150, 0));
    expect(events.at(-1)!.segments).toEqual([sid]);
    const after = cache.getSegmentPiers(sid)!.piers;
    expect(after.some((p) => Math.abs(p.position.y) < 12 + CLEAR - 1e-9)).toBe(false);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    expect(pierDump(net, cache)).toBe(pierDump(net, new GeometryCache(net)));
    net.applyChangeset(r.changeset, 'backward');
    expect(pierDump(net, cache)).toBe(before);
    net.applyChangeset(r.changeset, 'forward');
    expect(pierDump(net, cache)).toBe(pierDump(net, new GeometryCache(net)));
  });

  it('改一条地面路只重算它附近的高架', () => {
    const net = new RoadNetwork();
    // 三条南北向高架：x = 0、x = 60、x = 600；两条东西向地面路分别在 x = 0 和 x = 600 附近
    addRoad(net, v(0, -300), v(0, 300), { cs: 'local-2', z0: 8, z1: 8 });
    addRoad(net, v(60, -300), v(60, 300), { cs: 'local-2', z0: 8, z1: 8 });
    addRoad(net, v(600, -300), v(600, 300), { cs: 'local-2', z0: 8, z1: 8 });
    addRoad(net, v(570, 0), v(630, 0));
    const cache = new GeometryCache(net);
    const [a, b, c] = net.segmentIds().filter((id) => net.getNode(net.getSegment(id)!.start)!.elevation === 8);
    const events: { segments: number[]; nodes: number[] }[] = [];
    cache.events.on('change', (e) => events.push(e.piers));
    // 在 x = 0 的高架下面修一条短的地面路（离 x = 60 的高架超过 PIER_REACH）
    const r = addRoad(net, v(-10, 0), v(10, 0));
    expect(events.at(-1)!.segments).toEqual([a]);
    expect(events.at(-1)!.nodes).toEqual([]);
    // 加长到 x = 30：两条高架都在范围里
    net.applyChangeset(r.changeset, 'backward');
    addRoad(net, v(-10, 0), v(30, 0));
    expect(events.at(-1)!.segments).toEqual([a, b]);
    expect(events.at(-1)!.segments).not.toContain(c);
    expect(pierDump(net, cache)).toBe(pierDump(net, new GeometryCache(net)));
  });

  for (const name of names) {
    it.runIf(scenarioInTier(name))(`${name}：边修路边增量更新的桥墩层与全量重算完全相同`, () => {
      const net = new RoadNetwork();
      const cache = new GeometryCache(net);
      SCENARIOS[name](net);
      expect(pierDump(net, cache)).toBe(pierDump(net, new GeometryCache(net)));
    });
  }
});

describe('桥墩层：几何不变量', () => {
  it('理想位置在车道上的墩被"桥墩不在不能立的地方"检查出来', () => {
    const net = buildScenario('overpass');
    const cache = new GeometryCache(net);
    const errors = checkPierPlacement(net, cache, {
      segment: (id) => cache.getSegment(id)!.piers,
      junction: () => [],
    });
    expect(errors.length).toBe(1);
    expect(errors[0]).toMatch(/桥墩.*立在/);
  });

  it('柱子的检查用每根柱子的实际位置：双柱墩一根在路外、一根在车道上也算不能立', () => {
    // 快速路（16 m 宽，双柱 ±4 m）与地面路斜交，理想位置的两根柱子一根在路面上
    const net = new RoadNetwork();
    addRoad(net, v(0, -300), v(0, 300), { cs: 'expressway-1way-3', z0: 8, z1: 8 });
    const cache = new GeometryCache(net);
    const sid = net.segmentIds()[0]!;
    const p = cache.getSegment(sid)!.piers.find((q) => Math.abs(q.position.y) < 1e-9)!;
    expect(p.columns.length).toBe(2);
    // 地面路中心线放在一根柱子正下方、与高架平行，另一根柱子不在路面上
    const col: Vec2 = columnPoint(p, p.columns[1]!);
    const n = rightNormal(p.direction);
    addRoad(net, v(col.x + n.x * 1.5, -100), v(col.x + n.x * 1.5, 100), { cs: 'local-2' });
    const layout = cache.getSegmentPiers(sid)!;
    expect(layout.piers.some((q) => q === p)).toBe(false);
    expect(checkPierPlacement(net, cache)).toEqual([]);
  });
});

describe('桥墩层：高架路口', () => {
  it('高架十字路口中心下面斜穿一条地面路：路口桥墩改成跨过地面路的门式墩', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'local-2', z0: 8, z1: 8 });
    addRoad(net, v(0, -150), v(0, 150), { cs: 'local-2', z0: 8, z1: 8 });
    const cache = new GeometryCache(net);
    const nid = cache.pierOwners().nodes[0]!;
    const ideal = cache.getJunction(nid)!.pier!;
    expect(cache.getJunctionPiers(nid)!.piers).toEqual([ideal]);
    addRoad(net, v(-100, -100), v(100, 100), { cs: 'local-2' });
    const layout = cache.getJunctionPiers(nid)!;
    expect(layout.missing).toEqual([]);
    expect(layout.piers.length).toBe(1);
    const p = layout.piers[0]!;
    expect(p.gantry).toBe(true);
    expect(p.columns[1]! - p.columns[0]!).toBeLessThanOrEqual(PIER_GANTRY_MAX_SPAN);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    expect(pierDump(net, cache)).toBe(pierDump(net, new GeometryCache(net)));
  });
});

// 从 render/roads/roadPieces.test.ts 搬来（M5-P13）：测的是几何层的桥墩，不是渲染
describe('桥墩按离地高度放（几何层）', () => {
  /** 地面抬高 ground 米、路面离地 lift 米的十字路口（中心在 (100, 0)）。 */
  function cross(groundHeight: number, lift: number) {
    const ground = raisedGround(groundHeight);
    const net = new RoadNetwork(ground);
    const z = groundHeight + lift;
    addRoad(net, v(0, 0), v(200, 0), { z0: z, z1: z });
    addRoad(net, v(100, -100), v(100, 100), { z0: z, z1: z });
    return new GeometryCache(net);
  }

  it('地面抬高 5 m、路面高程 7 m（离地 2 m）：路段和路口都没有桥墩', () => {
    const cache = cross(5, 2);
    for (const id of cache.segmentIds()) expect(cache.getSegment(id)!.piers).toEqual([]);
    for (const id of cache.nodeIds()) expect(cache.getJunction(id)!.pier).toBeNull();
  });

  it('地面抬高 5 m、离地 8 m：与平地上离地 8 m 的桥墩位置相同，只是整体高 5 m', () => {
    const raised = cross(5, 8);
    const flat = cross(0, 8);
    const j = raised.nodeIds().map((id) => raised.getJunction(id)!).find((g) => g.kind === 'junction')!;
    const jf = flat.nodeIds().map((id) => flat.getJunction(id)!).find((g) => g.kind === 'junction')!;
    expect(j.pier).not.toBeNull();
    expect(j.pier!.position.z).toBeCloseTo(jf.pier!.position.z + 5, 9);
    const piers = (c: GeometryCache) => c.segmentIds().flatMap((id) => c.getSegment(id)!.piers);
    const a = piers(raised);
    const b = piers(flat);
    expect(a.length).toBe(b.length);
    expect(a.length).toBeGreaterThan(0);
    a.forEach((p, i) => {
      expect(p.position.x).toBeCloseTo(b[i]!.position.x, 9);
      expect(p.position.z).toBeCloseTo(b[i]!.position.z + 5, 9);
    });
  });
});
