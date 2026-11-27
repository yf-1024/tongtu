import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { straightBezier } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { isSelfIntersecting, signedArea } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { isMotorUse, laneInfos } from '../network/crossSections';
import { planSetSegmentTraffic, planSetTurnBan } from '../network/laneOperations';
import type { RoadNetwork } from '../network/RoadNetwork';
import type { CrossSection, NodeId, SegmentId } from '../network/types';
import { armAt } from '../testing/junctions';
import { type ScenarioName, buildScenario } from '../testing/scenarios';
import { MARKING_WIDTH } from './constants';
import { GeometryCache } from './GeometryCache';
import { buildJunctionGeometry } from './junction';
import {
  FIRST_GROUP_GAP,
  PREVIEW_SPACING,
  approachLaneTurns,
  arrowScaleForSpeed,
  arrowShape,
  arrowTemplate,
  buildLaneArrows,
} from './laneArrows';
import type { LaneArrow, LaneArrowShape, LaneTurns, Marking, Polyline3, SegmentEndCap, TurnType } from './types';

const SHAPES: readonly LaneArrowShape[] = [
  'straight',
  'left',
  'right',
  'straight-left',
  'straight-right',
  'uturn',
  'straight-uturn',
  'left-uturn',
  'left-right',
];

const xs = (shape: LaneArrowShape) => arrowTemplate(shape).outline.map((p) => p.x);
const ys = (shape: LaneArrowShape) => arrowTemplate(shape).outline.map((p) => p.y);
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

function triangleArea(pts: readonly Vec2[], t: readonly number[], i: number): number {
  const a = pts[t[i]!]!;
  const b = pts[t[i + 1]!]!;
  const c = pts[t[i + 2]!]!;
  return ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
}

describe('导向箭头的形状', () => {
  it.each(SHAPES)('%s：逆时针简单多边形，三角形恰好铺满', (shape) => {
    const t = arrowTemplate(shape);
    expect(isSelfIntersecting(t.outline)).toBe(false);
    const area = signedArea(t.outline);
    expect(area).toBeGreaterThan(0);
    expect(t.triangles.length).toBe(3 * (t.outline.length - 2));
    let sum = 0;
    for (let i = 0; i < t.triangles.length; i += 3) {
      const a = triangleArea(t.outline, t.triangles, i);
      expect(a).toBeGreaterThan(0);
      sum += a;
    }
    expect(sum).toBeCloseTo(area, 9);
    expect(Math.min(...ys(shape))).toBe(0);
    expect(near(Math.max(...ys(shape)), 3)).toBe(true);
    // 包围盒横向居中
    expect(near(Math.min(...xs(shape)) + Math.max(...xs(shape)), 0)).toBe(true);
  });

  // 图 42 的标注尺寸（厘米）；图 43、图 44 是 2 倍、3 倍，下面按倍数核对图上印的数值
  it('与 GB 5768.3-2025 图 42 的标注一致', () => {
    const cm = (v: number) => Math.round(v * 1000) / 10;
    const width = (s: LaneArrowShape) => cm(arrowTemplate(s).width);
    // 直行：全长 300，箭头长 120，箭杆宽 15，两翼各 15
    const s = arrowTemplate('straight').outline;
    expect(cm(s[1]!.x - s[0]!.x)).toBe(15);
    expect(cm(s[4]!.y - s[3]!.y)).toBe(120);
    expect(width('straight')).toBe(45);
    // 直左：20 + 40 + 15 + 两翼伸出 15；左转：20 + 40 + 15；左右转：20 + 40 + 15 + 40 + 20
    expect(width('straight-left')).toBe(90);
    expect(width('left')).toBe(75);
    expect(width('left-right')).toBe(135);
    // 左转箭头竖向：50 + 30 + 30 + 45
    const l = ys('left').map(cm);
    expect(Math.max(...l.filter((y) => y > 140))).toBe(300);
    expect(l).toContain(145);
    // 掉头：总宽 90 加左翼 20，箭杆宽 20，箭头底边离顶 100、长 120
    expect(width('uturn')).toBe(110);
    const u = arrowTemplate('uturn').outline;
    expect(cm(u[1]!.x - u[0]!.x)).toBe(20);
    expect(ys('uturn').map(cm)).toEqual(expect.arrayContaining([200, 80]));
    // 掉头组合：掉头部分高 147
    for (const shape of ['straight-uturn', 'left-uturn'] as const) {
      const below = ys(shape).filter((y) => y < 1.5);
      expect(cm(Math.max(...below))).toBe(147);
    }
  });

  it('按限速选图：≤ 40 图 42，40～100 图 43，≥ 100 图 44', () => {
    expect([30, 40, 41, 60, 80, 99, 100, 120].map(arrowScaleForSpeed)).toEqual([1, 1, 2, 2, 2, 2, 3, 3]);
    // 图 43、图 44 印的全长、直行箭头长、左右转宽
    expect([1, 2, 3].map((k) => Math.round(300 * k))).toEqual([300, 600, 900]);
    expect([2, 3].map((k) => Math.round(arrowTemplate('left-right').width * 100 * k))).toEqual([270, 405]);
    expect([2, 3].map((k) => Math.round(arrowTemplate('uturn').width * 100 * k))).toEqual([220, 330]);
  });

  it('转向组合对应表 1；表 1 没有的组合不画', () => {
    const cases: [TurnType[], LaneArrowShape | null][] = [
      [['straight'], 'straight'],
      [['left'], 'left'],
      [['right'], 'right'],
      [['uturn'], 'uturn'],
      [['left', 'straight'], 'straight-left'],
      [['straight', 'right'], 'straight-right'],
      [['uturn', 'straight'], 'straight-uturn'],
      [['uturn', 'left'], 'left-uturn'],
      [['left', 'right'], 'left-right'],
      // 有左转时掉头不另画
      [['uturn', 'left', 'straight'], 'straight-left'],
      [['uturn', 'left', 'right'], 'left-right'],
      [['left', 'straight', 'right'], null],
      [['uturn', 'left', 'straight', 'right'], null],
      [['uturn', 'right'], null],
      [['uturn', 'straight', 'right'], null],
      [[], null],
    ];
    for (const [turns, shape] of cases) expect(arrowShape(turns)).toBe(shape);
  });
});

// ---------- 合成的直路段 ----------

const CS: CrossSection = {
  id: 'test',
  roadClass: 'collector',
  name: 'test',
  speedLimitKmh: 40,
  elements: [
    { kind: 'lane', direction: 'backward', use: 'car', width: 3.5 },
    { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
  ],
};

function straightArrows(len: number, turns: TurnType[], opts: { speed?: number; width?: number; solid?: number } = {}): LaneArrow[] {
  const cs: CrossSection = {
    ...CS,
    elements: CS.elements.map((e) => (e.kind === 'lane' ? { ...e, width: opts.width ?? 3.5 } : e)),
  };
  const curve = buildSampledCurve(straightBezier({ x: 0, y: 0 }, { x: len, y: 0 }));
  const cap: SegmentEndCap = { cutback: 0, kind: 'junction', armCount: 4, miter: null, laneTurns: [{ laneIndex: 1, turns }] };
  const free: SegmentEndCap = { cutback: 0, kind: 'dead-end', armCount: 1, miter: null };
  return buildLaneArrows({
    curve,
    crossSection: cs,
    s0: 0,
    s1: len,
    zAt: () => 0,
    startCap: free,
    endCap: cap,
    approachSolidLength: opts.solid,
    speedKmh: opts.speed ?? 40,
  });
}

describe('导向箭头的位置和组数', () => {
  it('第一组离停止线 3 m，第二组尾端与实线起点平齐，第三组再往上游 30 m', () => {
    const a = straightArrows(100, ['straight']);
    expect(a.map((x) => x.group)).toEqual([0, 1, 2]);
    // 停止线中心离端口 1 m
    expect(a[0]!.tipStation).toBeCloseTo(100 - 1 - FIRST_GROUP_GAP, 9);
    expect(a[0]!.tailStation).toBeCloseTo(100 - 1 - FIRST_GROUP_GAP - 3, 9);
    expect(a[1]!.tailStation).toBeCloseTo(100 - 30, 9);
    expect(a[2]!.tailStation).toBeCloseTo(100 - 30 - PREVIEW_SPACING, 9);
    // 箭头尖端朝向路口（+x），在车道中线 y = −1.75 上
    for (const x of a) {
      const tip = x.points.reduce((p, q) => (q.x > p.x ? q : p));
      expect(tip.x).toBeCloseTo(x.tipStation, 9);
      expect(tip.y).toBeCloseTo(-1.75, 9);
    }
  });

  it('进口道短时少画几组，放不下一组就不画', () => {
    expect(straightArrows(40, ['straight']).length).toBe(2);
    expect(straightArrows(10, ['straight']).length).toBe(1);
    expect(straightArrows(7.5, ['straight']).length).toBe(0);
    // 实线很短：第二组会挤到第一组上，只画第一组
    expect(straightArrows(100, ['straight'], { solid: 10 }).length).toBe(1);
    // 没有实线：只画第一组
    expect(straightArrows(100, ['straight'], { solid: 0 }).length).toBe(1);
  });

  it('限速 60 km/h 用图 43（全长 6 m）；车道太窄放不下时退到小一号的图', () => {
    const a = straightArrows(100, ['left', 'right'], { speed: 60 });
    expect(a[0]!.tipStation - a[0]!.tailStation).toBeCloseTo(6, 9);
    const narrow = straightArrows(100, ['left', 'right'], { speed: 60, width: 2.8 });
    expect(narrow[0]!.tipStation - narrow[0]!.tailStation).toBeCloseTo(3, 9);
    expect(straightArrows(100, ['left', 'right'], { width: 1.4 })).toEqual([]);
  });
});

// ---------- 场景 ----------

/** 点到折线的最近距离和最近点的弧长。 */
function project(line: Polyline3, p: Vec2): { dist: number; s: number } {
  let best = { dist: Infinity, s: 0 };
  for (let i = 0; i + 1 < line.points.length; i++) {
    const a = line.points[i]!;
    const b = line.points[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const u = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    const d = Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u);
    if (d < best.dist) best = { dist: d, s: line.lengths[i]! + (line.lengths[i + 1]! - line.lengths[i]!) * u };
  }
  return best;
}

const STOP_KINDS = new Set<Marking['kind']>(['stop-line', 'yield-line', 'stop-sign-line']);

/** 每条机动车道的导向箭头与车道连接一致、在车道范围内、不压停止线和让行线。 */
function checkArrows(net: RoadNetwork, cache: GeometryCache): number {
  let count = 0;
  for (const sid of cache.segmentIds()) {
    const g = cache.getSegment(sid)!;
    const seg = net.getSegment(sid)!;
    const cs = net.getCrossSection(seg.crossSectionId)!;
    const expected = new Map<number, LaneArrowShape | null>();
    for (const [nid, end] of [
      [seg.start, 'start'],
      [seg.end, 'end'],
    ] as const) {
      const j = cache.getJunction(nid)!;
      if (j.kind !== 'junction' || j.arms.length < 3) continue;
      for (const lt of approachLaneTurns(j, laneInfos(cs), sid, end)) expected.set(lt.laneIndex, arrowShape(lt.turns));
    }
    for (const a of g.laneArrows) {
      count++;
      expect(a.shape).toBe(expected.get(a.laneIndex));
      const lane = g.lanes.find((l) => l.laneIndex === a.laneIndex)!;
      expect(isMotorUse(lane.use)).toBe(true);
      expect(signedArea(a.points)).toBeGreaterThan(0);
      const stops = g.markings.filter((m) => STOP_KINDS.has(m.kind)).map((m) => project(lane.path, { x: (m.points[0]!.x + m.points[1]!.x) / 2, y: (m.points[0]!.y + m.points[1]!.y) / 2 }));
      const stopS = Math.min(...stops.filter((st) => st.dist < lane.width).map((st) => st.s));
      for (const p of a.points) {
        const pr = project(lane.path, p);
        // 在车道里：不压两侧车道线
        expect(pr.dist).toBeLessThan(lane.width / 2 - MARKING_WIDTH / 2);
        // 在停止线（让行线）上游，与线的边缘至少隔 1 m
        expect(pr.s).toBeLessThan(stopS - 0.3 - 1);
        expect(pr.s).toBeGreaterThan(0);
      }
    }
    for (const [laneIndex, shape] of expected) {
      const groups = g.laneArrows.filter((a) => a.laneIndex === laneIndex);
      if (shape === null) expect(groups).toEqual([]);
    }
  }
  return count;
}

describe('场景里的导向箭头', () => {
  it.each(['cross', 'tee', 'threeBoard', 'fiveWay', 'curved', 'mixedClass', 'oneway', 'ramp', 'skew'] as ScenarioName[])(
    '%s：种类等于车道连接的转向，在车道里，不压停止线',
    (name) => {
      const net = buildScenario(name);
      const cache = new GeometryCache(net);
      expect(checkArrows(net, cache)).toBeGreaterThan(0);
    },
  );

  it('cross：每个进口左车道直左、右车道直右，各三组，图 42 尺寸', () => {
    const net = buildScenario('cross');
    const cache = new GeometryCache(net);
    const all = cache.segmentIds().flatMap((id) => cache.getSegment(id)!.laneArrows);
    expect(all.length).toBe(4 * 2 * 3);
    const shapes = new Set(all.map((a) => a.shape));
    expect(shapes).toEqual(new Set(['straight-left', 'straight-right']));
    for (const a of all) expect(Math.abs(a.tipStation - a.tailStation)).toBeCloseTo(3, 9);
  });

  it('threeBoard：限速 50 km/h 用图 43，三条车道左转加掉头、直行、直右', () => {
    const net = buildScenario('threeBoard');
    const cache = new GeometryCache(net);
    const all = cache.segmentIds().flatMap((id) => cache.getSegment(id)!.laneArrows);
    for (const a of all) expect(Math.abs(a.tipStation - a.tailStation)).toBeCloseTo(6, 9);
    expect(new Set(all.map((a) => a.shape))).toEqual(new Set(['left-uturn', 'straight', 'straight-right']));
  });

  it('坡道：箭头高程等于路面高程', () => {
    const net = buildScenario('ramp');
    const cache = new GeometryCache(net);
    const slope = cache.segmentIds().map((id) => cache.getSegment(id)!).find((g) => g.laneArrows.length > 0 && g.centerline.points.some((p) => p.z > 0.1))!;
    expect(slope).toBeDefined();
    for (const a of slope.laneArrows) {
      for (const p of a.points) {
        const pr = project(slope.centerline, p);
        const i = slope.centerline.lengths.findIndex((l) => l >= pr.s);
        const k = Math.max(1, i);
        const p0 = slope.centerline.points[k - 1]!;
        const p1 = slope.centerline.points[k]!;
        const u = (pr.s - slope.centerline.lengths[k - 1]!) / (slope.centerline.lengths[k]! - slope.centerline.lengths[k - 1]! || 1);
        expect(p.z).toBeCloseTo(p0.z + (p1.z - p0.z) * u, 2);
      }
    }
  });
});

// ---------- 车道连接变化 ----------

function arrowsOf(cache: GeometryCache, sid: SegmentId): LaneArrow[] {
  return [...cache.getSegment(sid)!.laneArrows];
}

function centerNode(net: RoadNetwork): NodeId {
  return net.nodeIds().reduce((a, b) => (net.getNode(b)!.segments.length > net.getNode(a)!.segments.length ? b : a));
}

function sameAsFull(net: RoadNetwork, cache: GeometryCache): void {
  const full = new GeometryCache(net);
  for (const id of full.segmentIds()) expect(cache.getSegment(id)).toEqual(full.getSegment(id));
  full.dispose();
}

describe('车道连接变化后箭头跟着变', () => {
  it('禁止左转：左车道变成直行加掉头；撤销恢复；增量缓存与全量重算一致', () => {
    const net = buildScenario('cross');
    const cache = new GeometryCache(net);
    const nid = centerNode(net);
    const j = buildJunctionGeometry(net, nid)!;
    const west = armAt(j, 180);
    const lanesOf = (as: LaneArrow[]) => [...new Set(as.map((a) => `${a.laneIndex}:${a.shape}`))].sort();
    const before = lanesOf(arrowsOf(cache, west));
    expect(before.some((x) => x.endsWith('straight-left'))).toBe(true);

    const r = planSetTurnBan(net, nid, west, 'left', true);
    if (!r.ok) throw new Error(r.errors.join());
    const stack = new UndoStack(net);
    stack.execute('禁止左转', r.changeset);
    const after = lanesOf(arrowsOf(cache, west));
    expect(after.some((x) => x.endsWith('straight-left'))).toBe(false);
    expect(after.some((x) => x.endsWith('straight-uturn'))).toBe(true);
    sameAsFull(net, cache);

    // 再禁止掉头：左车道只剩直行
    const r2 = planSetTurnBan(net, nid, west, 'uturn', true);
    if (!r2.ok) throw new Error(r2.errors.join());
    stack.execute('禁止掉头', r2.changeset);
    expect(lanesOf(arrowsOf(cache, west)).filter((x) => x.endsWith(':straight')).length).toBe(1);
    sameAsFull(net, cache);

    stack.undo();
    stack.undo();
    expect(lanesOf(arrowsOf(cache, west))).toEqual(before);
    sameAsFull(net, cache);
  });

  it('路段限速改成 60 km/h：这条路段的箭头换成图 43', () => {
    const net = buildScenario('cross');
    const cache = new GeometryCache(net);
    const sid = cache.segmentIds()[0]!;
    const r = planSetSegmentTraffic(net, sid, { speedLimitKmh: 60 });
    if (!r.ok) throw new Error(r.errors.join());
    net.applyChangeset(r.changeset, 'forward');
    for (const a of arrowsOf(cache, sid)) expect(Math.abs(a.tipStation - a.tailStation)).toBeCloseTo(6, 9);
    sameAsFull(net, cache);
  });
});

// approachLaneTurns 的结果与车道连接逐条对应
describe('approachLaneTurns', () => {
  it('cross 的每个进口道：左车道掉头、左转、直行，右车道直行、右转', () => {
    const net = buildScenario('cross');
    const j = buildJunctionGeometry(net, centerNode(net))!;
    for (const arm of j.arms) {
      const seg = net.getSegment(arm.segmentId)!;
      const cs = net.getCrossSection(seg.crossSectionId)!;
      const lt: LaneTurns[] = approachLaneTurns(j, laneInfos(cs), arm.segmentId, arm.end);
      // 按 laneIndex 升序；start 端驶入的是 backward 车道，laneIndex 越大越靠行驶方向左侧
      const turns = lt.map((x) => x.turns);
      if (arm.end === 'start') turns.reverse();
      expect(turns).toEqual([
        ['uturn', 'left', 'straight'],
        ['straight', 'right'],
      ]);
      const motor = laneInfos(cs).filter((l) => isMotorUse(l.use));
      expect(lt.every((x) => motor.some((l) => l.laneIndex === x.laneIndex))).toBe(true);
    }
  });
});
