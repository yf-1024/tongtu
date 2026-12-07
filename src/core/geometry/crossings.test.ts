import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { distanceToPolygonBoundary, overlapArea, pointInPolygon } from '../math/polygon';
import { cross, dot, normalize, sub } from '../math/vec';
import type { RoadNetwork } from '../network/RoadNetwork';
import { junctionFrom } from '../testing/junctions';
import { type ScenarioName, buildScenario } from '../testing/scenarios';
import { scenarioInTier } from '../testing/tier';
import { GeometryCache } from './GeometryCache';
import {
  CROSSING_MIN_LINE_LENGTH,
  CROSSWALK_LINE_GAP,
  CROSSWALK_LINE_WIDTH,
  CROSSWALK_NARROW_WIDTH,
  CROSSWALK_OFFSET,
  STOP_LINE_WIDTH,
} from './constants';
import { crosswalksAt, junctionCrosswalks } from './crosswalkFlow';
import { type CrossingBand, crosswalkMarkings, crosswalkWidthFor, junctionCrossings } from './crossings';
import { computeJunctionLayout } from './junctionLayout';
import type { JunctionGeometry, Marking } from './types';

// 人行横道线（docs/modules/junction-markings.md"人行横道"）。

const xy = (p: { x: number; y: number }): Vec2 => ({ x: p.x, y: p.y });
const depthOf = (b: CrossingBand, p: Vec2) => dot(sub(p, b.origin), b.inward);
const lateralOf = (b: CrossingBand, p: Vec2) => cross(b.inward, sub(p, b.origin));

/** 标线带子的四个角（折线只有两点）。 */
function corners(m: Marking): Vec2[] {
  const a = xy(m.points[0]!);
  const b = xy(m.points[m.points.length - 1]!);
  const d = normalize(sub(b, a));
  const n = { x: -d.y * (m.width / 2), y: d.x * (m.width / 2) };
  return [
    { x: a.x + n.x, y: a.y + n.y },
    { x: a.x - n.x, y: a.y - n.y },
    { x: b.x + n.x, y: b.y + n.y },
    { x: b.x - n.x, y: b.y - n.y },
  ];
}

/** 一个普通路口的全部检查；返回横道带，给调用方再查。 */
function checkJunction(net: RoadNetwork, cache: GeometryCache, g: JunctionGeometry): readonly CrossingBand[] {
  const layout = computeJunctionLayout(net, g.nodeId)!;
  const { bands } = junctionCrossings(layout);
  const markings = crosswalkMarkings(layout).filter((m) => m.kind === 'crosswalk');
  const where = `路口 ${g.nodeId}`;
  // 几何里的横道线就是 crossings.ts 给出的
  expect(g.markings.filter((m) => m.kind === 'crosswalk'), where).toEqual(markings);
  const poly = g.polygon.map(xy);
  const walks = g.sidewalkCorners.map((c) => c.map(xy));
  // 不画到人行道上：线的四个角都在车行道里（容差 2 cm），不在人行道转角里
  for (const m of markings) {
    for (const q of corners(m)) {
      const edge = distanceToPolygonBoundary(q, poly);
      expect(pointInPolygon(q, poly) || edge < 0.02, `${where} ${m.kind} 出了车行道 ${edge}`).toBe(true);
      for (const w of walks) expect(pointInPolygon(q, w) && distanceToPolygonBoundary(q, w) > 0.02, `${where} 压到人行道`).toBe(false);
    }
  }
  // 不同臂的横道带不重叠
  for (let i = 0; i < bands.length; i++) {
    for (let k = i + 1; k < bands.length; k++) expect(overlapArea(bands[i]!.outline, bands[k]!.outline), where).toBeLessThan(1e-3);
  }
  for (const b of bands) {
    const arm = g.arms[b.arm]!;
    expect(arm.segmentId).toBe(b.segmentId);
    expect(dot(b.inward, arm.direction)).toBeCloseTo(-1, 9);
    const stripes = markings.filter((m) => {
      // 轮廓按 0.5 m 采样，弯曲的边界附近线的中点可能略在轮廓外；平行于这条臂的才是它的人行横道线
      const a = xy(m.points[0]!);
      const z = xy(m.points[m.points.length - 1]!);
      const mid = { x: (a.x + z.x) / 2, y: (a.y + z.y) / 2 };
      const near = pointInPolygon(mid, b.outline as Vec2[]) || distanceToPolygonBoundary(mid, b.outline as Vec2[]) < 0.3;
      return near && Math.abs(cross(normalize(sub(z, a)), b.inward)) < 1e-6;
    });
    // 横向范围：两端接到车行道边界（转角处人行道的内缘），误差 ≤ 0.2 m
    // 截断处在转角分界线上
    const onCut = (p: Vec2, tol: number) => b.cuts.some((c) => Math.abs(dot(sub(p, c.point), c.normal)) < tol);
    const inCuts = (p: Vec2) => b.cuts.every((c) => dot(sub(p, c.point), c.normal) >= -1e-9);
    for (const p of b.outline) expect(distanceToPolygonBoundary(p, poly) < 0.2 || onCut(p, 1e-6) || Math.abs(depthOf(b, p) - b.far) < 1e-6 || Math.abs(depthOf(b, p) - CROSSWALK_OFFSET) < 1e-6).toBe(true);
    // 截断后近边两端仍接到路缘（把两侧人行道连起来），误差 ≤ 0.2 m
    const nearEdge = b.outline.filter((p) => Math.abs(depthOf(b, p) - CROSSWALK_OFFSET) < 1e-6).sort((p, q) => lateralOf(b, p) - lateralOf(b, q));
    expect(distanceToPolygonBoundary(nearEdge[0]!, poly), where).toBeLessThan(0.2 + 1e-9);
    expect(distanceToPolygonBoundary(nearEdge[nearEdge.length - 1]!, poly), where).toBeLessThan(0.2 + 1e-9);
    {
      const width = b.far - b.near;
      expect(b.near).toBeCloseTo(CROSSWALK_OFFSET, 9);
      const full = crosswalkWidthFor(net.getCrossSection(net.getSegment(b.segmentId)!.crossSectionId)!.roadClass);
      expect([full, CROSSWALK_NARROW_WIDTH]).toContain(width);
      expect(stripes.length, where).toBeGreaterThan(2);
      const lengths = stripes.map((m) => Math.hypot(m.points[1]!.x - m.points[0]!.x, m.points[1]!.y - m.points[0]!.y));
      for (const [k, m] of stripes.entries()) {
        expect(m.width).toBe(CROSSWALK_LINE_WIDTH);
        // 平行于行车方向，长度不超过人行横道宽、不短于 0.5 m（截断后更短的不画）
        const d = normalize(sub(xy(m.points[1]!), xy(m.points[0]!)));
        expect(Math.abs(cross(d, b.inward))).toBeLessThan(1e-9);
        expect(lengths[k]!).toBeLessThanOrEqual(width + 1e-9);
        expect(lengths[k]!).toBeGreaterThanOrEqual(CROSSING_MIN_LINE_LENGTH - 1e-9);
        for (const q of corners(m)) expect(inCuts(q)).toBe(true);
        for (const p of m.points) {
          expect(depthOf(b, xy(p))).toBeGreaterThanOrEqual(b.near - 1e-9);
          expect(depthOf(b, xy(p))).toBeLessThanOrEqual(b.far + 1e-9);
        }
      }
      // 中间的线是全长；线间距 0.6 m（相邻两线中心相距 1.05 m，裁掉的只在两端），整条横道连续不断开
      expect(Math.max(...lengths)).toBeCloseTo(width, 6);
      const us = stripes.map((m) => lateralOf(b, xy(m.points[0]!))).sort((p, q) => p - q);
      const pitch = CROSSWALK_LINE_WIDTH + CROSSWALK_LINE_GAP;
      // 方框范围内不画线：跨过方框的相邻两线间距不小于方框宽加一个线间距（主辅路横道有几个方框就逐个查）
      const cw = junctionCrosswalks(layout)[bands.indexOf(b)]!;
      for (let k = 1; k < us.length; k++) {
        const gap = us[k]! - us[k - 1]!;
        // 方框的横向范围换算到 lateralOf（横道 x 减半长），落在相邻两线之间的方框被这个间隙跨过
        const crossed = cw.refuges.filter((r) => r.from - cw.length / 2 > us[k - 1]! && r.to - cw.length / 2 < us[k]!);
        if (crossed.length > 0) {
          const widest = Math.max(...crossed.map((r) => r.to - r.from));
          expect(gap, `${where} 方框处横道线间距`).toBeGreaterThanOrEqual(widest + CROSSWALK_LINE_GAP - 1e-6);
        } else expect(gap, `${where} 横道线间距`).toBeCloseTo(pitch, 6);
      }
      // 两端：最外一条线外侧再放一条，两侧边缘都在车行道里、分界线以内的长度不到 0.5 m
      const at = (t: number, u: number) => ({ x: b.origin.x + b.inward.x * t - b.inward.y * u, y: b.origin.y + b.inward.y * t + b.inward.x * u });
      for (const [u, s] of [
        [us[0]!, -1],
        [us[us.length - 1]!, 1],
      ] as const) {
        const c = u + s * (CROSSWALK_LINE_WIDTH + CROSSWALK_LINE_GAP);
        let room = 0;
        const step = 0.05;
        for (let t = b.near; t <= b.far + 1e-9; t += step) {
          const inside = (v: number) => pointInPolygon(at(t, v), poly) && inCuts(at(t, v));
          if (inside(c - CROSSWALK_LINE_WIDTH / 2) && inside(c + CROSSWALK_LINE_WIDTH / 2)) room += step;
        }
        expect(room, `${where} 横道线没有排到边界`).toBeLessThan(CROSSING_MIN_LINE_LENGTH + 2 * step);
      }
      // 停止线下游边到人行横道 1～3 m（GB 5768.3-2025 第 6.4.4 条）
      const seg = cache.getSegment(b.segmentId)!;
      const stops = seg.markings.filter((m) => m.kind === 'stop-line' && m.points.every((p) => Math.abs(depthOf(b, xy(p))) < 3));
      for (const m of stops) {
        const edge = Math.max(...m.points.map((p) => depthOf(b, xy(p)))) + STOP_LINE_WIDTH / 2;
        const gap = b.near - edge;
        expect(gap).toBeGreaterThanOrEqual(1);
        expect(gap).toBeLessThanOrEqual(3);
      }
    }
  }
  // 待行区从人行横道远边量起不短于 6 m
  for (const c of g.connections) if (c.waitStop !== undefined) expect(c.waitStop - (c.crosswalkExit ?? 0)).toBeGreaterThanOrEqual(6 - 1e-9);
  // 待行区边线不从任何横道带上穿过（M5-P10 第 1 条）：线上的点都不在横道带轮廓里（容差 2 cm）
  for (const m of g.markings) {
    if (m.kind !== 'waiting-zone') continue;
    for (const p of m.points) {
      for (const b of bands) {
        const q = xy(p);
        const inside = pointInPolygon(q, b.outline as Vec2[]) && distanceToPolygonBoundary(q, b.outline as Vec2[]) > 0.02;
        expect(inside, `${where} ${m.kind} 穿过臂 ${b.segmentId} 的横道带`).toBe(false);
      }
    }
  }
  return bands;
}

interface ScenarioCheck {
  readonly net: RoadNetwork;
  readonly cache: GeometryCache;
  readonly byNode: Map<number, readonly CrossingBand[]>;
}

// 示例城市检查一遍要 30 s 左右，两条测试共用同一次结果
const checked = new Map<ScenarioName, ScenarioCheck>();

function checkScenario(name: ScenarioName): ScenarioCheck {
  const done = checked.get(name);
  if (done) return done;
  const net = buildScenario(name);
  const cache = new GeometryCache(net);
  const byNode = new Map<number, readonly CrossingBand[]>();
  for (const id of net.nodeIds()) {
    const g = cache.getJunction(id);
    if (!g || g.kind !== 'junction' || g.arms.length < 3) continue;
    byNode.set(id, checkJunction(net, cache, g));
  }
  expect(byNode.size).toBeGreaterThan(0);
  const result = { net, cache, byNode };
  checked.set(name, result);
  return result;
}

describe('人行横道（M5-P6）', () => {
  for (const name of ['cross', 'tee', 'fiveWay', 'skew', 'threeBoard', 'mixedClass', 'corridor', 'dualExpressway', 'mainSideRoad', 'demo'] as ScenarioName[]) {
    it.runIf(scenarioInTier(name))(`${name}：线宽、间距、位置，接到车行道边界、不压人行道，横道带不重叠`, () => {
      const all = checkScenario(name).byNode;
      // 每个普通路口至少有一条臂画了人行横道
      for (const bands of all.values()) expect(bands.length).toBeGreaterThan(0);
    });
  }

  const classOf = (net: RoadNetwork, b: CrossingBand) => net.getCrossSection(net.getSegment(b.segmentId)!.crossSectionId)!.roadClass;
  const round = (x: number) => Math.round(x * 1000) / 1000;
  const widthOf = (b: CrossingBand) => round(b.far - b.near);

  it('三块板主干路十字：四条臂都是 5 m 人行横道（转角处按分界线截断，不收窄）', () => {
    const bands = [...checkScenario('threeBoard').byNode.values()][0]!;
    expect(bands.map(widthOf)).toEqual([5, 5, 5, 5]);
  });

  it('次干路十字：四条臂都是 4 m 人行横道', () => {
    const bands = [...checkScenario('cross').byNode.values()][0]!;
    expect(bands.map(widthOf)).toEqual([4, 4, 4, 4]);
  });

  it('T 形：主干路两条臂 5 m，支路 3 m', () => {
    const net = buildScenario('tee');
    const cache = new GeometryCache(net);
    const id = net.nodeIds().find((n) => net.getNode(n)!.segments.length === 3)!;
    const bands = checkJunction(net, cache, cache.getJunction(id)!);
    expect(bands).toHaveLength(3);
    for (const b of bands) {
      expect(widthOf(b)).toBe(classOf(net, b) === 'arterial' ? 5 : 3);
    }
  });

  it('wye（30° 锐角）：三条臂都有 4 m 人行横道', () => {
    const bands = [...checkScenario('wye').byNode.values()][0]!;
    expect(bands).toHaveLength(3);
    for (const b of bands) expect(widthOf(b)).toBe(4);
  });

  it.runIf(scenarioInTier('demo'))('示例城市：画了人行横道的主干路臂都是 5 m，不收窄', () => {
    const { net, cache, byNode } = checkScenario('demo');
    const arterial = [...byNode.values()].flat().filter((b) => classOf(net, b) === 'arterial');
    expect(arterial.length).toBeGreaterThan(50);
    for (const b of arterial) expect(widthOf(b)).toBe(5);
    // (425, 425)（内环角上斜向放射线斜着接入、主干路臂退让小）的主干路臂也都画人行横道
    const skew = net.nodeIds().find((id) => {
      const p = net.getNode(id)!.position;
      return Math.abs(p.x - 425) < 1 && Math.abs(p.y - 425) < 1;
    })!;
    const arms = cache.getJunction(skew)!.arms.filter((a) => net.getCrossSection(net.getSegment(a.segmentId)!.crossSectionId)!.roadClass === 'arterial');
    expect(arms.length).toBeGreaterThan(0);
    expect(byNode.get(skew)!.filter((b) => classOf(net, b) === 'arterial')).toHaveLength(arms.length);
  });

  it('dualExpressway 两个匝道落地路口：主干路两条臂都是 5 m 人行横道（M5-P14）', () => {
    const net = buildScenario('dualExpressway');
    const all = [...checkScenario('dualExpressway').byNode.values()].flat();
    const arterial = all.filter((b) => classOf(net, b) === 'arterial');
    expect(arterial).toHaveLength(4);
    for (const b of arterial) expect(widthOf(b)).toBe(5);
  });
  it('转角一侧没有人行道的臂不画人行横道', () => {
    // 匝道（没有人行道）穿过、支路从一侧接入：匝道两条臂之间、支路对面的转角没有人行道
    const { net, j } = junctionFrom([
      [-150, 0, 150, 0, 'ramp-1'],
      [0, 0, 0, 120, 'local-2'],
    ]);
    const cache = new GeometryCache(net);
    const bands = checkJunction(net, cache, cache.getJunction(j.nodeId)!);
    const ramp = net.segmentIds().filter((s) => net.getSegment(s)!.crossSectionId === 'ramp-1');
    expect(bands.filter((b) => ramp.includes(b.segmentId))).toEqual([]);
    expect(bands.length).toBeGreaterThan(0);
  });
});

describe('横道上画线方框（安全岛）', () => {
  it('横穿 4 板 8 车道主干路的横道有方框：方框落在中央分隔带上，宽度不小于 1.5 m；次干路横道没有', () => {
    const { net, j } = junctionFrom([
      [-150, 0, 150, 0, 'collector-4'],
      [0, -150, 0, 150, 'arterial-4board-8'],
    ]);
    const walks = crosswalksAt(net, j.nodeId);
    const main = walks.filter((w) => w.length > 30);
    expect(main).toHaveLength(2);
    for (const w of main) {
      expect(w.refuges).toHaveLength(1);
      expect(w.refuges[0]!.to - w.refuges[0]!.from).toBeGreaterThanOrEqual(1.5);
      expect(w.walkLength).toBeLessThan(w.length);
    }
    expect(walks.filter((w) => w.length <= 30).every((w) => w.refuges.length === 0)).toBe(true);
    // 主干路沿 y 轴，分隔带在 x = 0 附近：方框线的 x 都在分隔带宽度内
    const box = j.markings.filter((m) => m.kind === 'crosswalk-refuge');
    expect(box.length).toBe(main.length * 4);
    const maxWidth = Math.max(...main.map((w) => w.refuges[0]!.to - w.refuges[0]!.from));
    for (const m of box) for (const p of m.points) expect(Math.abs(p.x)).toBeLessThanOrEqual(maxWidth / 2 + 0.3);
  });
});
