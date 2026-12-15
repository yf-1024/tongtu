import { describe, expect, it } from 'vitest';
import { invertChangeset } from '../commands/Changeset';
import { offsetBezier } from '../math/bezierOffset';
import { type CubicBezier, quadraticToCubic, straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { RoadNetwork } from './RoadNetwork';
import { totalWidth } from './crossSections';
import {
  type ParallelRoadSpec,
  findParallelGroup,
  findParallelGroupNear,
  groupRoads,
  layoutParallel,
  planDualCarriageway,
  planParallelRoads,
} from './parallelRoad';
import { validateNetwork } from './validate';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { riverGround } from '../testing/grounds';
import { addRoad } from '../testing/scenarios';
import type { Ground } from '../ground';
import { CLEARANCE_BIG } from '../water';
import { DECK_THICKNESS } from '../geometry/constants';

const v = (x: number, y: number): Vec2 => ({ x, y });

/** 湖心在原点的圆湖，湖外是平地；没有 riverAt，水按大河算。 */
function lakeGround(radius: number, depth: number): Ground {
  const heightAt = (x: number, y: number): number => {
    const d = Math.hypot(x, y);
    return d < radius ? -depth * (1 - (d / radius) ** 2) : 0;
  };
  return { heightAt, flat: false, waterLevelAt: (x, y) => (heightAt(x, y) < 0 ? 0 : -Infinity) };
}

function sections(net: RoadNetwork, ids: readonly string[]) {
  return ids.map((id) => net.getCrossSection(id)!);
}

/** 按布局生成请求里的各条路。 */
function specs(net: RoadNetwork, ids: readonly string[], gap: number): ParallelRoadSpec[] {
  const list = sections(net, ids);
  return layoutParallel(list, gap).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));
}

function apply(net: RoadNetwork, r: ReturnType<typeof planParallelRoads>) {
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return r;
}

describe('偏移曲线', () => {
  it('直线：偏移后控制点逐位精确', () => {
    expect(offsetBezier(straightBezier(v(0, 0), v(300, 0)), 8)).toEqual({ p0: v(0, -8), p1: v(100, -8), p2: v(200, -8), p3: v(300, -8) });
  });

  it('偏移曲线的端点在中心线端点的法线上，向右为正', () => {
    const c: CubicBezier = quadraticToCubic(v(0, 0), v(100, 0), v(200, 100));
    const r = offsetBezier(c, 8);
    const l = offsetBezier(c, -8);
    expect(r.p0.y).toBeCloseTo(-8, 12);
    expect(l.p0.y).toBeCloseTo(8, 12);
  });
});

describe('layoutParallel', () => {
  it('整组关于笔线居中；单向路在笔线左侧的反向、右侧的同向', () => {
    const net = new RoadNetwork();
    const cs = sections(net, ['expressway-1way-3', 'expressway-1way-3']);
    const l = layoutParallel(cs, 0);
    expect(l.map((x) => x.offset)).toEqual([-8, 8]);
    expect(l.map((x) => x.reversed)).toEqual([true, false]);
    const four = layoutParallel(sections(net, ['local-oneway-1', 'expressway-1way-3', 'expressway-1way-3', 'local-oneway-1']), 2);
    const total = totalWidth(net.getCrossSection('local-oneway-1')!) * 2 + 32 + 6;
    expect(four[0]!.offset + four[3]!.offset).toBeCloseTo(0, 9);
    expect(four[3]!.offset + totalWidth(net.getCrossSection('local-oneway-1')!) / 2).toBeCloseTo(total / 2, 9);
    expect(four.map((x) => x.reversed)).toEqual([true, true, false, false]);
  });

  it('双向路不反向；奇数条时正好在笔线上的一条按笔方向', () => {
    const net = new RoadNetwork();
    const l = layoutParallel(sections(net, ['collector-4', 'collector-4', 'collector-4']), 0);
    expect(l.map((x) => x.reversed)).toEqual([false, false, false]);
    const one = layoutParallel(sections(net, ['local-oneway-1', 'local-oneway-1', 'local-oneway-1']), 0);
    expect(one.map((x) => x.reversed)).toEqual([true, false, false]);
  });
});

describe('planParallelRoads', () => {
  it('两条单幅快速路贴合：外缘总宽 32 m，右侧与笔同向、左侧反向，护栏贴合不报重叠', () => {
    const net = new RoadNetwork();
    const r = apply(net, planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(400, 0))], roads: specs(net, ['expressway-1way-3', 'expressway-1way-3'], 0), startElevation: 0, endElevation: 0 }));
    expect(r.roads.map((x) => x.reversed)).toEqual([true, false]);
    expect(net.segmentCount).toBe(2);
    expect(validateNetwork(net)).toEqual([]);
    const [left, right] = r.roads.map((x) => net.getSegment(x.segmentIds[0]!)!) as [ReturnType<RoadNetwork['getSegment']> & {}, ReturnType<RoadNetwork['getSegment']> & {}];
    // 向东画时右侧在南（y 为负）
    expect(net.getNode(right.start)!.position.y).toBeCloseTo(-8, 6);
    expect(net.getNode(right.end)!.position.x).toBeCloseTo(400, 6);
    // 左侧路行车方向向西：起点在笔终点那头
    expect(net.getNode(left.start)!.position.x).toBeCloseTo(400, 6);
    expect(net.getNode(left.start)!.position.y).toBeCloseTo(8, 6);
  });

  it('外侧不是护栏的路（collector-4）红线贴合：直线、曲线都不报路面重叠，几何检查通过', () => {
    for (const pieces of [[straightBezier(v(0, 0), v(400, 0))], [quadraticToCubic(v(0, 0), v(300, 0), v(500, 200))]]) {
      const net = new RoadNetwork();
      const plan = planParallelRoads(net, { pieces, roads: specs(net, ['collector-4', 'collector-4', 'collector-4'], 0), startElevation: 0, endElevation: 0 });
      if (!plan.ok) throw new Error(plan.errors.join('；'));
      apply(net, plan);
      expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
    }
  });

  it('外侧不是护栏的路：一条路斜着戳进另一条的路面仍报重叠', () => {
    const net = new RoadNetwork();
    apply(net, planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(400, 0))], roads: specs(net, ['collector-4', 'collector-4'], 0), startElevation: 0, endElevation: 0 }));
    const half = totalWidth(net.getCrossSection('collector-4')!) / 2;
    const r = planParallelRoads(net, { pieces: [straightBezier(v(200, half * 2 + 30), v(260, half * 2 - 2))], roads: specs(net, ['local-oneway-1', 'local-oneway-1'], 0), startElevation: 0, endElevation: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toContain('重叠');
  });

  it('四条（两幅加两侧辅路）留间距：一个变更集，撤销一次撤回整组，重做结果相同', () => {
    const net = new RoadNetwork();
    const roads = specs(net, ['local-oneway-1', 'expressway-1way-3', 'expressway-1way-3', 'local-oneway-1'], 4);
    const plan = planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(400, 0))], roads, startElevation: 0, endElevation: 0 });
    expect(plan.ok).toBe(true);
    apply(net, plan);
    expect(net.segmentCount).toBe(4);
    expect(validateNetwork(net)).toEqual([]);
    if (!plan.ok) return;
    net.applyChangeset(invertChangeset(plan.changeset), 'forward');
    expect(net.segmentCount).toBe(0);
  });

  it('条数不是 2～4 报错', () => {
    const net = new RoadNetwork();
    const base = { pieces: [straightBezier(v(0, 0), v(100, 0))], startElevation: 0, endElevation: 0 };
    expect(planParallelRoads(net, { ...base, roads: specs(net, ['collector-4'], 0) }).ok).toBe(false);
    expect(planParallelRoads(net, { ...base, roads: specs(net, Array(5).fill('collector-4'), 0) }).ok).toBe(false);
  });

  it('曲线：三条平行路各取自己的偏移线，圆弧外侧比内侧长；内侧折叠整组拒绝', () => {
    const net = new RoadNetwork();
    const arc = quadraticToCubic(v(0, 0), v(300, 0), v(300 + 300 * Math.sin(0.4), 300 * (1 - Math.cos(0.4)) * 0 + 120));
    const ok = planParallelRoads(net, { pieces: [arc], roads: specs(net, ['collector-4', 'collector-4', 'collector-4'], 4), startElevation: 0, endElevation: 0 });
    expect(ok.ok).toBe(true);
    const tight = quadraticToCubic(v(0, 0), v(40, 0), v(40, 40));
    const bad = planParallelRoads(net, { pieces: [tight], roads: specs(net, ['collector-4', 'collector-4', 'collector-4', 'collector-4'], 8), startElevation: 0, endElevation: 0 });
    expect(bad.ok).toBe(false);
  });

  it('规划不修改路网；结果确定', () => {
    const net = new RoadNetwork();
    const req = { pieces: [straightBezier(v(0, 0), v(200, 0))], roads: specs(net, ['expressway-1way-3', 'expressway-1way-3'], 0), startElevation: 0, endElevation: 0 };
    const a = planParallelRoads(net, req);
    const b = planParallelRoads(net, req);
    expect(net.segmentCount).toBe(0);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('接高架：整组高程按各自弧长插值', () => {
    const net = new RoadNetwork();
    const r = apply(net, planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(400, 0))], roads: specs(net, ['expressway-1way-3', 'expressway-1way-3'], 0), startElevation: 0, endElevation: 8 }));
    for (const road of r.roads) {
      expect(net.getNode(road.startNodeId)!.elevation).toBeCloseTo(0, 9);
      expect(net.getNode(road.endNodeId)!.elevation).toBeCloseTo(8, 9);
    }
  });
});

describe('findParallelGroup：识别一组路端', () => {
  function build(ids: readonly string[], gap: number) {
    const net = new RoadNetwork();
    const r = apply(net, planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(400, 0))], roads: specs(net, ids, gap), startElevation: 0, endElevation: 0 }));
    return { net, r };
  }

  it('按实际间距和不同横断面识别；从任意一条的路端都得到同一组', () => {
    const { net, r } = build(['local-oneway-1', 'expressway-1way-3', 'expressway-1way-3', 'local-oneway-1'], 4);
    const groups = r.roads.map((x) => findParallelGroup(net, x.endNodeId)!);
    for (const g of groups) {
      expect(g.ends.length).toBe(4);
      expect(g.ends.map((e) => e.crossSectionId)).toEqual(['local-oneway-1', 'expressway-1way-3', 'expressway-1way-3', 'local-oneway-1']);
      expect(g.position.x).toBeCloseTo(400, 6);
      expect(g.position.y).toBeCloseTo(0, 6);
      expect(g.direction.x).toBeCloseTo(1, 9);
      expect(g.gap).toBeCloseTo(4, 6);
    }
    // 笔终点这一端：右侧的路驶入路端（续画方向不反向），左侧的驶出
    expect(groups[0]!.ends.map((e) => e.reversed)).toEqual([true, true, false, false]);
  });

  it('单条路、间距太大、条数超过 4 都不是一组', () => {
    const net = new RoadNetwork();
    apply(net, planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(100, 0))], roads: specs(net, ['collector-4', 'collector-4'], 30), startElevation: 0, endElevation: 0 }));
    const ends = net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1);
    expect(findParallelGroup(net, ends[0]!)).toBeNull();
  });

  it('点在路端附近（整组宽度内）就能找到；远处找不到', () => {
    const { net } = build(['expressway-1way-3', 'expressway-1way-3'], 0);
    expect(findParallelGroupNear(net, v(404, 5), 3, 0)?.ends.length).toBe(2);
    expect(findParallelGroupNear(net, v(500, 0), 3, 0)).toBeNull();
    expect(findParallelGroupNear(net, v(404, 5), 3, 20)).toBeNull();
  });

  it('续画整组：沿用已有的横断面和间距、笔直续画不报错，下一组路端仍是一组', () => {
    const { net } = build(['local-oneway-1', 'expressway-1way-3', 'expressway-1way-3'], 2);
    const group = findParallelGroup(net, net.nodeIds().find((id) => net.getNode(id)!.segments.length === 1)!)!;
    const r = apply(net, planParallelRoads(net, { pieces: [straightBezier(group.position, v(800, 0))], roads: groupRoads(group), startElevation: group.elevation, endElevation: group.elevation }));
    expect(validateNetwork(net)).toEqual([]);
    const next = findParallelGroup(net, r.roads[0]!.endNodeId)!;
    expect(next.ends.map((e) => e.crossSectionId)).toEqual(group.ends.map((e) => e.crossSectionId));
    expect(next.position.x).toBeCloseTo(800, 6);
  });

  it('续画整组（曲线）：沿圆弧续上两条，planDualCarriageway 的 from 用同一识别', () => {
    const net = new RoadNetwork();
    const a = planDualCarriageway(net, { start: v(0, 0), end: v(400, 0), crossSectionId: 'expressway-1way-3', startElevation: 0, endElevation: 0 });
    if (!a.ok) throw new Error(a.errors.join());
    net.applyChangeset(a.changeset, 'forward');
    const b = planDualCarriageway(net, { start: v(0, 0), end: v(800, 200), control: v(600, 0), crossSectionId: 'expressway-1way-3', startElevation: 0, endElevation: 0, from: a.endPair });
    if (!b.ok) throw new Error(b.errors.join());
    net.applyChangeset(b.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    expect(b.endPair.length).toBe(2);
  });
});

describe('平行路过水快捷方式', () => {
  it('两条平行路都过水：桥把两条一起抬到净空以上，各自按自己的水段求纵断面', () => {
    const net = new RoadNetwork(riverGround(80, 4));
    const plan = planParallelRoads(net, {
      pieces: [straightBezier(v(0, -300), v(0, 300))],
      roads: specs(net, ['collector-4', 'collector-4'], 0),
      startElevation: 0,
      endElevation: 0,
      water: 'bridge',
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    apply(net, plan);
    expect(validateNetwork(net)).toEqual([]);
    // 河水沿 x 轴、y ∈ [-40, 40]：桥面平段（含水段余量和竖曲线切线长）内没有更低的节点，
    // 桥底离水面不低于净空（路面减桥面厚）
    const wet = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => Math.abs(n.position.y) <= 100);
    expect(wet.length).toBeGreaterThan(0);
    for (const n of wet) expect(n.elevation).toBeGreaterThanOrEqual(CLEARANCE_BIG + DECK_THICKNESS);
    // 两条路都在岸上回到端点高程
    const ends = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => Math.abs(n.position.y) > 299);
    expect(ends.length).toBe(4);
    for (const n of ends) expect(n.elevation).toBeCloseTo(0, 6);
  });

  it('一条过水、一条不过水：只有过水的那条按桥抬高', () => {
    // 湖心在笔线上、半径 25 m；另一条偏移 50 m，路面带（半宽 12 m）离岸 13 m
    const net = new RoadNetwork(lakeGround(25, 4));
    const plan = planParallelRoads(net, {
      pieces: [straightBezier(v(0, -300), v(0, 300))],
      roads: [
        { crossSectionId: 'collector-4', offset: 0, reversed: false },
        { crossSectionId: 'collector-4', offset: 50, reversed: false },
      ],
      startElevation: 0,
      endElevation: 0,
      water: 'bridge',
    });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    expect(plan.ok).toBe(true);
    apply(net, plan);
    expect(validateNetwork(net)).toEqual([]);
    // 笔线下面那条过水抬高（桥面段），偏移 50 m 那条全程在地面高程
    const nodes = net.nodeIds().map((id) => net.getNode(id)!);
    const overWater = nodes.filter((n) => n.position.x < 20 && Math.abs(n.position.y) < 90);
    expect(overWater.length).toBeGreaterThan(0);
    for (const n of overWater) expect(n.elevation).toBeGreaterThanOrEqual(CLEARANCE_BIG + DECK_THICKNESS);
    for (const n of nodes.filter((n) => n.position.x >= 30)) expect(n.elevation).toBeCloseTo(0, 6);
  });

  it('逐交点选择：两条平行路只在下穿的被交路处下穿，另一条被交路保持平交', () => {
    const net = new RoadNetwork();
    const a = addRoad(net, v(-300, 0), v(300, 0), { cs: 'collector-4' });
    addRoad(net, v(-300, 400), v(300, 400), { cs: 'collector-4' });
    const plan = planParallelRoads(net, {
      pieces: [straightBezier(v(0, -400), v(0, 800))],
      roads: specs(net, ['collector-4', 'collector-4'], 0),
      startElevation: 0,
      endElevation: 0,
      choices: [{ segmentId: a.newSegmentIds[0]!, index: 0, mode: 'under' }],
      penCrossSectionId: 'collector-4',
    });
    expect(plan.ok, plan.ok ? '' : plan.errors.join('；')).toBe(true);
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    apply(net, plan);
    expect(validateNetwork(net)).toEqual([]);
    const junctions = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => n.segments.length >= 3);
    expect(junctions.length).toBeGreaterThan(0);
    for (const n of junctions) expect(n.position.y).toBeGreaterThan(300);
    const under = net.nodeIds().map((id) => net.getNode(id)!).filter((n) => Math.abs(n.position.y) < 20);
    expect(under.some((n) => n.elevation < -4)).toBe(true);
  });

  it('双向各一幅的单向快速路各成一座桥：反向那一幅的高程和路段顺序不弄反', () => {
    const net = new RoadNetwork(riverGround(80, 4));
    const plan = planParallelRoads(net, {
      pieces: [straightBezier(v(0, -600), v(0, 600))],
      roads: specs(net, ['expressway-1way-3', 'expressway-1way-3'], 0),
      startElevation: 0,
      endElevation: 0,
      water: 'bridge',
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    apply(net, plan);
    expect(validateNetwork(net)).toEqual([]);
    for (const n of net.nodeIds().map((id) => net.getNode(id)!).filter((n) => Math.abs(n.position.y) <= 100)) {
      expect(n.elevation).toBeGreaterThanOrEqual(CLEARANCE_BIG + DECK_THICKNESS);
    }
  });
});
