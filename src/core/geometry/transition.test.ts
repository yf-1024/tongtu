import { describe, expect, it } from 'vitest';
import type { Vec2, Vec3 } from '../math/types';
import { frameAt } from '../math/curve';
import { type AddRoadRequest, planAddRoad, planRemoveSegment } from '../network/operations';
import { RoadNetwork } from '../network/RoadNetwork';
import { validateNetwork } from '../network/validate';
import type { CrossSection, NodeId, SegmentId } from '../network/types';
import { elementSpans, laneInfos } from '../network/crossSections';
import { combinedElementLayout, parseCombinedSectionId } from '../network/combinedSection';
import { planMainSideRoad } from '../testing/combined';
import { addRoad, buildScenario, roadRequest, v } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { computeJunctionLayout } from './junctionLayout';
import { type TransitionAlign, endExtension, minTaperLength, narrowingTaperLength, taperFormula, RAMP_WIDENING_TAPER, WIDENING_TAPER } from './transition';
import type { SegmentGeometry } from './types';

// 变宽点（docs/modules/ramp-geometry.md"变宽点"）：对齐方式、渐变段长度、元素对应、标线、旧存档。

/** 规划并应用；失败时抛错。 */
function apply(net: RoadNetwork, req: AddRoadRequest): void {
  const r = planAddRoad(net, req);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
}

/** 先修宽路（a → b），再从 b 往东修窄路，窄路这一端按 align 对齐。返回变宽点节点。 */
function wideThenNarrow(wide: string, narrow: string, wideLength: number, align: TransitionAlign, narrowLength = 200): { net: RoadNetwork; node: NodeId } {
  const net = new RoadNetwork();
  addRoad(net, v(-wideLength, 0), v(0, 0), { cs: wide });
  const node = net.nodeIds().find((id) => net.getNode(id)!.position.x === 0)!;
  const wcs = net.getCrossSection(wide)!;
  const ncs = net.getCrossSection(narrow)!;
  const half = (width(wcs) - width(ncs)) / 2;
  // 向东画：右侧是 −y
  const y = align === 'center' ? 0 : align === 'right' ? -half : half;
  apply(net, {
    start: { kind: 'node', nodeId: node },
    end: { kind: 'point', position: v(narrowLength, y) },
    crossSectionId: narrow,
    startElevation: 0,
    endElevation: 0,
    startAlign: align,
  });
  return { net, node };
}

function width(cs: CrossSection): number {
  return cs.elements.reduce((s, e) => s + e.width, 0);
}

/** 路段几何在节点那一端的左右外缘点（面向路段 start → end 的左右）。 */
function outerAt(g: SegmentGeometry, end: 'start' | 'end'): { left: Vec3; right: Vec3 } {
  const k = (pts: readonly Vec3[]) => (end === 'start' ? pts[0]! : pts[pts.length - 1]!);
  return { left: k(g.surfaces[0]!.left), right: k(g.surfaces[g.surfaces.length - 1]!.right) };
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

function segAt(net: RoadNetwork, node: NodeId, cs: string): SegmentId {
  return net.getNode(node)!.segments.find((s) => net.getSegment(s)!.crossSectionId === cs)!;
}

describe('渐变段长度（GB 5768.3-2025 第 7.1.2 条、表 4）', () => {
  it('表 4 最小值：表中没有的速度取不低于它的一行，超过 80 km/h 取 100 m', () => {
    expect(minTaperLength(20)).toBe(20);
    expect(minTaperLength(40)).toBe(30);
    expect(minTaperLength(45)).toBe(35);
    expect(minTaperLength(60)).toBe(40);
    expect(minTaperLength(80)).toBe(85);
    expect(minTaperLength(100)).toBe(100);
  });

  it('公式（1）：V ≤ 60 时 V²W/155，V > 60 时 0.625VW；与表 4 取大', () => {
    expect(taperFormula(60, 5)).toBeCloseTo((3600 * 5) / 155, 12);
    expect(taperFormula(80, 4)).toBeCloseTo(200, 12);
    expect(narrowingTaperLength(40, 1)).toBe(30);
    expect(narrowingTaperLength(60, 5)).toBeCloseTo(116.129, 3);
    expect(endExtension(60)).toBe(40);
    expect(endExtension(50)).toBe(20);
  });

  it('transition 场景：主干路（50 km/h）渐变段 W = 6.5 m、104.8 m，画在主干路里', () => {
    const net = buildScenario('transition');
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    const layout = computeJunctionLayout(net, node)!;
    expect(layout.kind).toBe('transition');
    // 50 km/h：V²W/155，W 为 computeJunctionLayout 算出的宽度缩减量 6.5 m
    expect(layout.transition!.required).toBeCloseTo((2500 * 6.5) / 155, 9);
    expect(layout.problem).toBeNull();
    const cache = new GeometryCache(net);
    const w = cache.getSegment(segAt(net, node, 'arterial-3board-6'))!;
    expect(w.tapers).toHaveLength(1);
    expect(w.tapers[0]!.length).toBeCloseTo(104.839, 3);
    expect(cache.getSegment(segAt(net, node, 'collector-4'))!.tapers).toEqual([]);
  });

  it('较宽的路段不够长时拒绝，提示需要的长度', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(0, 0), { cs: 'arterial-3board-6' });
    const r = planAddRoad(net, roadRequest(net, v(0, 0), v(150, 0)));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual(['车道变少的渐变段长度不足']);
    const detail = r.blocker?.detail ?? '';
    expect(detail).toContain('至少要 104.8 m');
    expect(detail).toContain('从变宽点到路的尽头只有 100.0 m');
    // 另一端是路口时按那个路口占去的长度（到转角路缘弧起点，这里 24.5 m）算：120 m 不够，140 m 够（M5-P2 之前固定按 45%，要约 233 m）
    const net2 = new RoadNetwork();
    addRoad(net2, v(-120, 0), v(0, 0), { cs: 'arterial-3board-6' });
    addRoad(net2, v(-120, -100), v(-120, 100));
    const r2 = planAddRoad(net2, roadRequest(net2, v(0, 0), v(150, 0)));
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.blocker?.detail ?? '').toContain('较宽的路从变宽点到路口只有 120.0 m，路口（到转角路缘弧起点）占去 24.5 m，只够 94.5 m');
    const net3 = new RoadNetwork();
    addRoad(net3, v(-140, 0), v(0, 0), { cs: 'arterial-3board-6' });
    addRoad(net3, v(-140, -100), v(-140, 100));
    expect(planAddRoad(net3, roadRequest(net3, v(0, 0), v(150, 0))).ok).toBe(true);
  });

  it('匝道横断面的单向加宽取 70 m（JTG/T D21 第 10.2.7 条），一般道路仍取 30 m', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), { cs: 'ramp-2-12m' });
    apply(net, { ...roadRequest(net, v(-200, 0), v(0, 0), { cs: 'ramp-1' }), startAlign: 'center' });
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    expect(computeJunctionLayout(net, node)!.transition!.required).toBe(RAMP_WIDENING_TAPER);
    expect(RAMP_WIDENING_TAPER).toBe(70);
  });

  it('单向路车流从窄路驶向宽路（全程加宽）取 30 m', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), { cs: 'expressway-1way-4-20m' });
    apply(net, { ...roadRequest(net, v(-200, 0), v(0, 0), { cs: 'expressway-1way-3' }) });
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    const t = computeJunctionLayout(net, node)!.transition!;
    expect(t.required).toBe(WIDENING_TAPER);
    expect(t.reducing).toEqual([]);
    expect(t.lanes.map((l) => l.kind)).toEqual(['add']);
  });
});

describe('三种对齐 × 单向 / 双向', () => {
  const cases: { name: string; wide: string; narrow: string; length: number }[] = [
    { name: '双向（主干路 → 次干路）', wide: 'arterial-3board-6', narrow: 'collector-4', length: 400 },
    // 单幅快速路每次只能增减一条车道（JTG D20 第 11.4.1 条），所以是 4 → 3
    { name: '单向（单幅 4 车道 → 3 车道）', wide: 'expressway-1way-4-20m', narrow: 'expressway-1way-3', length: 600 },
  ];
  for (const c of cases) {
    for (const align of ['center', 'left', 'right'] as const) {
      it(`${c.name}，${align}：变宽点、外缘在节点处相接、对齐一侧红线笔直、几何不变量`, () => {
        const { net, node } = wideThenNarrow(c.wide, c.narrow, c.length, align);
        expect(validateNetwork(net)).toEqual([]);
        const cache = new GeometryCache(net);
        expect(checkGeometryInvariants(net, cache)).toEqual([]);
        const j = cache.getJunction(node)!;
        expect(j.kind).toBe('transition');
        expect(j.polygon).toEqual([]);
        expect(j.control).toBeNull();
        const layout = computeJunctionLayout(net, node)!;
        expect(layout.transition!.align).toBe(align);
        const wid = segAt(net, node, c.wide);
        const nid = segAt(net, node, c.narrow);
        const shift = net.getSegment(nid)!.startShift;
        const half = (width(net.getCrossSection(c.wide)!) - width(net.getCrossSection(c.narrow)!)) / 2;
        expect(shift).toBe(align === 'center' ? undefined : align === 'right' ? half : -half);
        const wg = cache.getSegment(wid)!;
        const ng = cache.getSegment(nid)!;
        // 宽路终点接窄路起点，外缘逐个相接
        const a = outerAt(wg, 'end');
        const b = outerAt(ng, 'start');
        expect(dist(a.left, b.left)).toBeLessThan(1e-6);
        expect(dist(a.right, b.right)).toBeLessThan(1e-6);
        // 对齐一侧的红线在渐变段里保持笔直（宽路是直线，外缘点到中心线的距离不变）
        const curve = net.getCurve(wid)!;
        const lateral = (p: Vec3, s: number) => {
          const f = frameAt(curve, s);
          return (p.x - f.point.x) * f.tangent.y - (p.y - f.point.y) * f.tangent.x;
        };
        const leftOff = wg.surfaces[0]!.left.map((p, i) => lateral(p, wg.stations[i]!));
        const rightOff = wg.surfaces[wg.surfaces.length - 1]!.right.map((p, i) => lateral(p, wg.stations[i]!));
        const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
        if (align === 'left') expect(spread(leftOff)).toBeLessThan(1e-6);
        if (align === 'right') expect(spread(rightOff)).toBeLessThan(1e-6);
        if (align === 'center') {
          expect(spread(leftOff)).toBeGreaterThan(1);
          expect(spread(rightOff)).toBeGreaterThan(1);
        }
        // 渐变段长度按公式；对应上的车道零长度直连
        expect(wg.tapers[0]!.length).toBeCloseTo(layout.transition!.required, 9);
        for (const conn of j.connections) {
          const p = conn.path.points;
          expect(dist(p[0]!, p[p.length - 1]!)).toBeLessThan(1e-6);
        }
      });
    }
  }

  it('双向路每个方向收掉最外侧的车道，中心对齐时次干路中心线就是主干路中心线', () => {
    const { net, node } = wideThenNarrow('arterial-3board-6', 'collector-4', 300, 'center');
    const t = computeJunctionLayout(net, node)!.transition!;
    // 主干路车道（含非机动车道）：0 非机动、1–3 backward、4–6 forward、7 非机动；收掉 1（backward 最外侧）和 6（forward 最外侧）
    expect(t.lanes).toEqual([
      { laneIndex: 1, kind: 'add', toward: 'left' },
      { laneIndex: 6, kind: 'drop', toward: 'left' },
    ]);
    expect(t.reducing).toEqual(['left', 'right']);
  });

  it('单向路左侧红线对齐时收掉右侧的车道，右侧红线对齐时收掉左侧的车道（向右并入）', () => {
    const left = wideThenNarrow('expressway-1way-4-20m', 'expressway-1way-3', 600, 'left');
    expect(computeJunctionLayout(left.net, left.node)!.transition!.lanes).toEqual([{ laneIndex: 3, kind: 'drop', toward: 'left' }]);
    const right = wideThenNarrow('expressway-1way-4-20m', 'expressway-1way-3', 600, 'right');
    expect(computeJunctionLayout(right.net, right.node)!.transition!.lanes).toEqual([{ laneIndex: 0, kind: 'drop', toward: 'right' }]);
  });
});

describe('分隔带样式、路缘带不同的预设', () => {
  // 护栏和绿化带按同种元素对应；旧存档的 40 m 主干路与 32 m 次干路的机非分隔带都拆出了路缘带
  const pairs = [
    ['arterial-4board-6', 'arterial-3board-6-barrier'],
    ['arterial-4board-8', 'arterial-3board-6-barrier'],
    ['arterial-4board-6', 'arterial-3board-6'],
    ['arterial-3board-6', 'collector-3board-4'],
  ] as const;
  for (const [wide, narrow] of pairs) {
    it(`${wide} 接 ${narrow}：变宽点、几何不变量`, () => {
      const { net, node } = wideThenNarrow(wide, narrow, 400, 'center');
      expect(validateNetwork(net)).toEqual([]);
      const cache = new GeometryCache(net);
      expect(checkGeometryInvariants(net, cache)).toEqual([]);
      expect(cache.getJunction(node)!.kind).toBe('transition');
    });
  }
});

describe('较宽路段另一端是路口：掉头段让开渐变段', () => {
  // 宽路 (−L,0)→(0,0)，西端接较窄的路成变宽点，(0,0) 是丁字路口。短的 L：扣掉退让放得下掉头段、再扣渐变段就放不下
  const cases = [
    { wide: 'arterial-3board-6-barrier', narrow: 'collector-4', short: 140 },
    { wide: 'arterial-4board-6', narrow: 'collector-3board-4', short: 200 },
    { wide: 'collector-3board-4', narrow: 'local-2', short: 140 },
    { wide: 'arterial-3board-6', narrow: 'collector-4', short: 140 },
  ];
  for (const { wide, narrow, short } of cases) {
    it(`${wide} 接 ${narrow}：路段扣掉渐变段放不下掉头段时退回路口里掉头，够长时有掉头段；几何不变量、增量 = 全量`, () => {
      for (const L of [short, 400]) {
        const net = new RoadNetwork();
        const cache = new GeometryCache(net);
        // 先修丁字路口再接窄路：接窄路时西端由断头变成变宽点，路口要跟着重算掉头段
        const sid = addRoad(net, v(-L, 0), v(0, 0), { cs: wide }).newSegmentIds[0]!;
        addRoad(net, v(0, -120), v(0, 120));
        addRoad(net, v(-L - 150, 0), v(-L, 0), { cs: narrow });
        const fresh = new GeometryCache(net);
        for (const id of net.nodeIds()) expect(cache.getJunction(id)).toEqual(fresh.getJunction(id));
        for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
        expect(checkGeometryInvariants(net, cache)).toEqual([]);
        expect(cache.getSegment(sid)!.uturnZones.length).toBe(L === short ? 0 : 1);
      }
    });
  }
});

describe('标线', () => {
  it('收掉的车道与相邻车道之间画换道线（1-1），从标志位置画到节点；宽路渐变段内的分界线跟着横移', () => {
    const { net, node } = wideThenNarrow('arterial-3board-6', 'collector-4', 300, 'center');
    const cache = new GeometryCache(net);
    const wg = cache.getSegment(segAt(net, node, 'arterial-3board-6'))!;
    const change = wg.markings.filter((m) => m.kind === 'change-line');
    expect(change.length).toBeGreaterThan(50);
    for (const m of change) {
      const len = Math.hypot(m.points[m.points.length - 1]!.x - m.points[0]!.x, m.points[m.points.length - 1]!.y - m.points[0]!.y);
      expect(len).toBeLessThanOrEqual(1 + 1e-3);
    }
    // 换道线从渐变段起点再往上游 M（50 km/h 取 GB 51038-2015 第 8.18.2 条的 50 m）开始，到节点为止（宽路是从 x = −300 到 0 的直线）
    const xs = change.flatMap((m) => m.points.map((p) => p.x));
    const taper = wg.tapers[0]!.length;
    expect(Math.min(...xs)).toBeGreaterThan(-(taper + 50) - 1e-6);
    // 虚线从节点一侧排起，节点处是一段线的端点；起点处不足 0.5 m 的碎段不画
    expect(Math.min(...xs)).toBeLessThan(-(taper + 50) + 2);
    expect(Math.max(...xs)).toBeCloseTo(0, 6);
    expect(wg.tapers[0]!.signStation).toBeCloseTo(300 - taper - 50, 6);
    expect(wg.tapers[0]!.dropDirections).toEqual(['forward']);
  });

  it('缩减侧机动车道外缘本来没有标线时补白实线：宽路画满渐变段，窄路从节点延长 D', () => {
    // 自定义横断面：机动车道直接挨着人行道（没有边缘线），宽路 3+3 车道、窄路 2+2 车道
    const net = new RoadNetwork();
    const lane = (direction: 'forward' | 'backward') => ({ kind: 'lane' as const, direction, use: 'car' as const, width: 3.5 });
    net.registerCrossSection({
      id: 't-6',
      name: '测试 6',
      roadClass: 'arterial',
      speedLimitKmh: 60,
      elements: [{ kind: 'sidewalk', width: 5.5 }, lane('backward'), lane('backward'), lane('backward'), lane('forward'), lane('forward'), lane('forward'), { kind: 'sidewalk', width: 5.5 }],
    });
    net.registerCrossSection({
      id: 't-4',
      name: '测试 4',
      roadClass: 'collector',
      speedLimitKmh: 40,
      elements: [{ kind: 'sidewalk', width: 5 }, lane('backward'), lane('backward'), lane('forward'), lane('forward'), { kind: 'sidewalk', width: 5 }],
    });
    addRoad(net, v(-300, 0), v(0, 0), { cs: 't-6' });
    addRoad(net, v(0, 0), v(200, 0), { cs: 't-4' });
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    expect(computeJunctionLayout(net, node)!.kind).toBe('transition');
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    const edges = (sid: SegmentId) => cache.getSegment(sid)!.markings.filter((m) => m.kind === 'edge-line');
    const we = edges(segAt(net, node, 't-6'));
    const ne = edges(segAt(net, node, 't-4'));
    expect(we).toHaveLength(2);
    expect(ne).toHaveLength(2);
    for (const m of ne) {
      expect(m.points[0]!.x).toBeCloseTo(0, 6);
      expect(m.points[m.points.length - 1]!.x).toBeCloseTo(endExtension(60), 6);
    }
  });
});

describe('规划：对齐输入、拆路、切分、接路', () => {
  it('新路较宽、接在较窄路的路端：节点挪到新路中心线端点，已有路段加偏移，曲线不变', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'collector-4' });
    const old = net.segmentIds()[0]!;
    const before = net.getCurve(old)!.bezier;
    const node = net.nodeIds().find((id) => net.getNode(id)!.position.x === 0)!;
    // 主干路从西边画到次干路的起点，左侧红线对齐（画线方向向东，左侧是 +y）：主干路中心在 y = −8
    apply(net, {
      start: { kind: 'point', position: v(-400, -8) },
      end: { kind: 'node', nodeId: node },
      crossSectionId: 'arterial-3board-6',
      startElevation: 0,
      endElevation: 0,
      endAlign: 'left',
    });
    expect(validateNetwork(net)).toEqual([]);
    expect(net.getNode(node)!.position.y).toBeCloseTo(-8, 9);
    expect(net.getSegment(old)!.startShift).toBeCloseTo(-8, 9);
    const after = net.getCurve(old)!.bezier;
    expect(dist(after.p0, before.p0)).toBeLessThan(1e-9);
    expect(after.p3).toEqual(before.p3);
    const cache = new GeometryCache(net);
    expect(cache.getJunction(node)!.kind).toBe('transition');
    expect(computeJunctionLayout(net, node)!.transition!.align).toBe('left');
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('拆掉较宽的路：较窄一条脱钩成断头、清掉偏移，曲线不变', () => {
    const { net, node } = wideThenNarrow('arterial-3board-6', 'collector-4', 400, 'right');
    const nid = segAt(net, node, 'collector-4');
    const before = net.getCurve(nid)!.bezier;
    const r = planRemoveSegment(net, segAt(net, node, 'arterial-3board-6'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    expect(net.getSegment(nid)!.startShift).toBeUndefined();
    expect(dist(net.getCurve(nid)!.bezier.p0, before.p0)).toBeLessThan(1e-9);
  });

  it('切开较窄一条（新路横穿）：偏移只留在接变宽点的一段，端点不动', () => {
    const { net, node } = wideThenNarrow('arterial-3board-6', 'collector-4', 400, 'right', 300);
    const nid = segAt(net, node, 'collector-4');
    const p0 = net.getCurve(nid)!.bezier.p0;
    // 窄路中心线在 y = −8，从 x = 0 到 300
    addRoad(net, v(150, -150), v(150, 150), { cs: 'local-2' });
    expect(validateNetwork(net)).toEqual([]);
    const near = segAt(net, node, 'collector-4');
    expect(near).not.toBe(nid);
    expect(net.getSegment(near)!.startShift).toBe(8);
    expect(dist(net.getCurve(near)!.bezier.p0, p0)).toBeLessThan(1e-6);
    const cache = new GeometryCache(net);
    expect(cache.getJunction(node)!.kind).toBe('transition');
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('边缘对齐的变宽点上不能再接路', () => {
    const { net, node } = wideThenNarrow('arterial-3board-6', 'collector-4', 400, 'right');
    const r = planAddRoad(net, { start: { kind: 'node', nodeId: node }, end: { kind: 'point', position: v(0, 150) }, crossSectionId: 'local-2', startElevation: 0, endElevation: 0 });
    expect(r.ok).toBe(false);
  });

  it('对齐只能用在断头上；横断面相同的两条路左右对齐等于中心对齐', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(0, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, 0), v(0, 200), { cs: 'local-2' });
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    const r = planAddRoad(net, { start: { kind: 'node', nodeId: node }, end: { kind: 'point', position: v(150, -8) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0, startAlign: 'right' });
    expect(r.ok).toBe(false);
    const same = new RoadNetwork();
    addRoad(same, v(-100, 0), v(0, 0));
    const n2 = same.nodeIds().find((id) => same.getNode(id)!.position.x === 0)!;
    apply(same, { start: { kind: 'node', nodeId: n2 }, end: { kind: 'point', position: v(100, 0) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0, startAlign: 'left' });
    // 横断面相同、笔直续画：合成一段，没有偏移
    expect(same.segmentIds().map((s) => same.getSegment(s)!.startShift)).toEqual([undefined]);
  });
});

describe('带偏移的路段拆路后合成', () => {
  it('红线对齐接在宽路上的窄路（起点带偏移）被横路切开，拆掉横路后合回一段，偏移和端点不变', () => {
    const { net, node } = wideThenNarrow('arterial-3board-6', 'collector-4', 400, 'right', 300);
    const whole = segAt(net, node, 'collector-4');
    const before = net.getCurve(whole)!.bezier.p0;
    const shift = net.getSegment(whole)!.startShift;
    expect(shift).toBeDefined();
    addRoad(net, v(150, -100), v(150, 100), { cs: 'local-2' });
    expect(net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'collector-4')).toHaveLength(2);
    for (const id of net.segmentIds().filter((sid) => net.getSegment(sid)!.crossSectionId === 'local-2')) {
      const r = planRemoveSegment(net, id);
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    const narrow = net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'collector-4');
    expect(narrow).toHaveLength(1);
    const seg = net.getSegment(narrow[0]!)!;
    expect(seg.startShift).toBe(shift);
    expect(net.getCurve(seg.id)!.bezier.p0.x).toBeCloseTo(before.x, 9);
    expect(net.getCurve(seg.id)!.bezier.p0.y).toBeCloseTo(before.y, 9);
    expect(validateNetwork(net)).toEqual([]);
  });
});

describe('旧存档', () => {
  it('没有偏移的变宽点按中心对齐读入；较宽路段放不下渐变段时截短，不报错、几何不变量成立', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(0, 0), { cs: 'arterial-3board-6' });
    expect(planAddRoad(net, roadRequest(net, v(0, 0), v(150, 0))).ok).toBe(false);
    // 绕过规划直接在存档里接上（旧存档可能有的数据）：次干路接在 100 m 长的主干路端头上
    type Json = { nodes: { id: number; x: number; y: number; elevation: number; segments: number[] }[]; segments: Record<string, unknown>[]; nextNodeId: number; nextSegmentId: number };
    const json = JSON.parse(JSON.stringify(net.toJSON())) as Json;
    const node = json.nodes.find((n) => n.x === 0)!;
    const sid = json.nextSegmentId;
    const far = json.nextNodeId;
    json.nodes.push({ id: far, x: 150, y: 0, elevation: 0, segments: [sid] });
    node.segments.push(sid);
    json.segments.push({ id: sid, start: node.id, end: far, c1: v(50, 0), c2: v(100, 0), crossSectionId: 'collector-4' });
    json.nextNodeId = far + 1;
    json.nextSegmentId = sid + 1;
    const re = RoadNetwork.fromJSON(json);
    expect(validateNetwork(re)).toEqual([]);
    const layout = computeJunctionLayout(re, node.id)!;
    expect(layout.kind).toBe('transition');
    expect(layout.transition!.align).toBe('center');
    expect(layout.transition!.taper).toBeLessThan(layout.transition!.required);
    const cache = new GeometryCache(re);
    expect(checkGeometryInvariants(re, cache)).toEqual([]);
  });
});

describe('组合横断面之间的分段换幅', () => {
  /** 主辅路在 x = 400 处分段换幅：西段主路 collector-main-4，东段主路 arterial-main-6，两侧辅路相同。 */
  function widthStep(): { net: RoadNetwork; node: NodeId; west: SegmentId; east: SegmentId } {
    const net = new RoadNetwork();
    applyMainSide(net, v(0, 0), v(400, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2']);
    applyMainSide(net, v(400, 0), v(800, 0), ['local-oneway-2', 'arterial-4board-6', 'local-oneway-2']);
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    return { net, node, west: 1, east: 2 };
  }
  function applyMainSide(net: RoadNetwork, a: Vec2, b: Vec2, ids: readonly string[]): void {
    const r = planMainSideRoad(net, a, b, ids, 0);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
  }
  /** 连接表的键：`进口路段.车道>出口路段.车道`。 */
  function connections(net: RoadNetwork, node: NodeId): string[] {
    return new GeometryCache(net)
      .getJunction(node)!
      .connections.map((c) => `${c.from.segment}.${c.from.laneIndex}>${c.to.segment}.${c.to.laneIndex}`)
      .sort();
  }
  /** 组合横断面第 part 幅各元素在宽路段横断面里的序号。 */
  function partElementIndices(net: RoadNetwork, segmentId: SegmentId, part: number): number[] {
    const lookup = (id: string) => net.getCrossSection(id);
    const parsed = parseCombinedSectionId(net.getSegment(segmentId)!.crossSectionId)!;
    const layout = combinedElementLayout(lookup, parsed.parts, parsed.gaps)!;
    return layout.owners.flatMap((owner, e) => (owner === part ? [e] : []));
  }

  it('主路从 4 车道变宽到 6 车道：判成变宽点，只变主路这一幅，两侧辅路直通', () => {
    const { net, node, west, east } = widthStep();
    expect(validateNetwork(net)).toEqual([]);
    const layout = computeJunctionLayout(net, node)!;
    expect(layout.kind).toBe('transition');
    expect(layout.problem).toBeNull();
    const j = new GeometryCache(net).getJunction(node)!;
    expect(j.kind).toBe('transition');
    expect(j.control).toBeNull();
    expect(j.polygon).toEqual([]);
    // 较宽的是东段的主干路主路；变宽的是主路这一幅（中间那一幅）
    const t = layout.transition!;
    expect(layout.arms[t.wide]!.segmentId).toBe(east);
    expect(layout.arms[t.narrow]!.segmentId).toBe(west);
    expect(t.align).toBe('center');
    // 主路从 24 m 变宽到 32 m，两侧各外移 4 m；渐变段按主干路主路的 60 km/h 取
    expect(t.speedKmh).toBe(60);
    expect(t.required).toBeCloseTo(narrowingTaperLength(60, 4), 9);
    // 新增、收掉的都是主路车道：0–2 西辅路、3–8 主路、9–11 东辅路
    expect(t.lanes).toEqual([
      { laneIndex: 3, kind: 'drop', toward: 'left' },
      { laneIndex: 8, kind: 'add', toward: 'left' },
    ]);
    expect(t.reducing).toEqual(['left', 'right']);
    // 两侧辅路逐条直连（东辅路的车道号因为主路多两条车道而后移），主路里不变的车道一对一
    expect(connections(net, node)).toEqual(
      ['2.0>1.0', '2.1>1.1', '2.2>1.2', '2.4>1.3', '2.5>1.4', '1.5>2.6', '1.6>2.7', '1.7>2.9', '1.8>2.10', '1.9>2.11'].sort(),
    );
    for (const c of j.connections) expect(dist(c.path.points[0]!, c.path.points[c.path.points.length - 1]!)).toBeLessThan(1e-6);
    // 其余幅的元素在节点处的宽度与满宽相同、整体平移同样的距离：分段点不是它们的变宽点
    const spans = elementSpans(net.getCrossSection(net.getSegment(east)!.crossSectionId)!);
    for (const [part, shift] of [
      [0, 4],
      [2, -4],
    ] as const) {
      for (const e of partElementIndices(net, east, part)) {
        const [left, right] = t.nodeEdges[e]!;
        expect(right - left).toBeCloseTo(spans[e]!.right - spans[e]!.left, 9);
        expect(left - spans[e]!.left).toBeCloseTo(shift, 9);
      }
    }
    // 主路新增、收掉的车道在节点处宽度为 0
    const eastLanes = laneInfos(net.getCrossSection(net.getSegment(east)!.crossSectionId)!);
    for (const l of t.lanes) {
      const e = eastLanes[l.laneIndex]!.elementIndex;
      expect(t.nodeEdges[e]![1] - t.nodeEdges[e]![0]).toBeCloseTo(0, 9);
    }
  });

  it('几何：渐变段画在较宽的一段里，窄的一段没有；几何不变量成立', () => {
    const { net, node, west, east } = widthStep();
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    const layout = computeJunctionLayout(net, node)!;
    expect(cache.getSegment(east)!.tapers).toHaveLength(1);
    expect(cache.getSegment(east)!.tapers[0]!.length).toBeCloseTo(layout.transition!.required, 9);
    expect(cache.getSegment(west)!.tapers).toEqual([]);
    // 两侧辅路的条带宽度在渐变段里不变（只是整体平移）
    const wg = cache.getSegment(east)!;
    const left = wg.surfaces[0]!;
    const widths = left.left.map((p, i) => Math.hypot(left.right[i]!.x - p.x, left.right[i]!.y - p.y));
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1e-6);
  });

  it('辅路一幅换横断面：变宽点是这一幅，主路和另一侧辅路直通', () => {
    const net = new RoadNetwork();
    applyMainSide(net, v(0, 0), v(400, 0), ['local-oneway-1', 'arterial-4board-6', 'local-oneway-2']);
    applyMainSide(net, v(400, 0), v(800, 0), ['local-oneway-2', 'arterial-4board-6', 'local-oneway-2']);
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    expect(validateNetwork(net)).toEqual([]);
    const layout = computeJunctionLayout(net, node)!;
    expect(layout.kind).toBe('transition');
    const t = layout.transition!;
    const east = net.getNode(node)!.segments.find((s) => s !== layout.arms[t.narrow]!.segmentId)!;
    const spans = elementSpans(net.getCrossSection(net.getSegment(east)!.crossSectionId)!);
    // 变的是左侧辅路（第一幅）：主路（第二幅）和右侧辅路（第三幅）的元素宽度不变、整体平移
    for (const part of [1, 2]) {
      const shifts = partElementIndices(net, east, part).map((e) => t.nodeEdges[e]![0] - spans[e]!.left);
      for (const e of partElementIndices(net, east, part)) {
        const [left, right] = t.nodeEdges[e]!;
        expect(right - left).toBeCloseTo(spans[e]!.right - spans[e]!.left, 9);
      }
      expect(Math.max(...shifts) - Math.min(...shifts)).toBeLessThan(1e-6);
    }
    expect(new GeometryCache(net).getJunction(node)!.connections.length).toBeGreaterThan(0);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('同一幅换成同宽的另一幅（主干路主路换快速路主路）：还是变宽点，车道逐条直通、不增不减', () => {
    const net = new RoadNetwork();
    applyMainSide(net, v(0, 0), v(400, 0), ['local-oneway-2', 'arterial-4board-6', 'local-oneway-2']);
    applyMainSide(net, v(400, 0), v(800, 0), ['local-oneway-2', 'expressway-main-6', 'local-oneway-2']);
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    expect(validateNetwork(net)).toEqual([]);
    const layout = computeJunctionLayout(net, node)!;
    expect(layout.kind).toBe('transition');
    expect(layout.transition!.lanes).toEqual([]);
    expect(new GeometryCache(net).getJunction(node)!.connections).toHaveLength(12);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('不只一幅不同、幅数不同：仍按 2 条臂的路口处理，路网合法', () => {
    const net = new RoadNetwork();
    applyMainSide(net, v(0, 0), v(400, 0), ['local-oneway-1', 'collector-4', 'local-oneway-2']);
    applyMainSide(net, v(400, 0), v(800, 0), ['local-oneway-2', 'arterial-4board-6', 'local-oneway-2']);
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    expect(computeJunctionLayout(net, node)!.kind).toBe('junction');
    expect(validateNetwork(net)).toEqual([]);
    // 幅数不同（3 幅接 2 幅）
    const other = new RoadNetwork();
    applyMainSide(other, v(0, 0), v(400, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2']);
    applyMainSide(other, v(400, 0), v(800, 0), ['local-oneway-2', 'local-oneway-2']);
    const n2 = other.nodeIds().find((id) => other.getNode(id)!.segments.length === 2)!;
    expect(computeJunctionLayout(other, n2)!.kind).toBe('junction');
    expect(validateNetwork(other)).toEqual([]);
  });
});
