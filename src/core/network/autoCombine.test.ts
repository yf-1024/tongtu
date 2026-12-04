import { describe, expect, it } from 'vitest';
import { cloneSegment, emptyChangeset, invertChangeset } from '../commands/Changeset';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { nodeType } from '../geometry/nodeType';
import { quadraticToCubic, straightBezier } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import type { Vec2 } from '../math/types';
import { approachOptions, approachRoom } from './approachRules';
import { APPROACH_MARGIN } from './autoCombine';
import { isCombinedSectionId, parseCombinedSectionId } from './combinedSection';
import { planApproachWidening } from './laneOperations';
import { laneInfos, totalWidth } from './crossSections';
import { planDragCombinePoint } from './combineDrag';
import { partAt } from './partEdit';
import { planMoveNode } from './moveNode';
import { planAddRoad, planRemoveSegment } from './operations';
import { layoutParallel, type ParallelRoadSpec, planParallelRoads } from './parallelRoad';
import { planRedrawAny } from './rampRedraw';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

// 自动合幅（合并路口决策记录）：一组平行路与别的路平交时合成一个路口。

const v = (x: number, y: number): Vec2 => ({ x, y });
const GROUP = ['local-oneway-2', 'collector-4-32m', 'local-oneway-2'];

function specs(net: RoadNetwork, ids: readonly string[], gap: number): ParallelRoadSpec[] {
  return layoutParallel(ids.map((id) => net.getCrossSection(id)!), gap).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));
}

function buildGroup(net: RoadNetwork, from: Vec2, to: Vec2, gap: number, ids: readonly string[] = GROUP) {
  const plan = planParallelRoads(net, { pieces: [straightBezier(from, to)], roads: specs(net, ids, gap), startElevation: 0, endElevation: 0, separate: true });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  return plan;
}

type End = Vec2 | { readonly segmentId: number; readonly t: number };
const target = (e: End) => ('segmentId' in e ? { kind: 'segment' as const, segmentId: e.segmentId, t: e.t } : { kind: 'point' as const, position: e });

function road(net: RoadNetwork, a: End, b: End, cs = 'collector-4') {
  const plan = planAddRoad(net, { start: target(a), end: target(b), crossSectionId: cs, startElevation: 0, endElevation: 0 });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  return plan;
}

const segs = (net: RoadNetwork) => net.segmentIds().map((id) => net.getSegment(id)!);

function kinds(net: RoadNetwork): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of net.nodeIds()) {
    const k = nodeType(net, id)!.kind;
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

const errorsOf = (r: { readonly ok: boolean; readonly errors?: readonly string[] }) => (r.ok ? '' : (r.errors ?? []).join('；'));

function expectClean(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

describe('一条路横穿一组平行路', () => {
  for (const gap of [0, 3, 10, 20]) {
    it(`红线间距 ${gap} m：一个 4 臂路口、两个合幅点，拆掉横穿的路后拆回`, () => {
      const net = new RoadNetwork();
      buildGroup(net, v(0, 300), v(600, 300), gap);
      const before = JSON.stringify(net.contentJSON());
      const plan = road(net, v(300, 0), v(300, 600));
      expectClean(net);
      expect(kinds(net)).toEqual({ 'dead-end': 8, junction: 1, 'dual-split': 2 });
      const combined = segs(net).filter((s) => isCombinedSectionId(s.crossSectionId));
      expect(combined).toHaveLength(2);
      // 撤销恢复原样
      net.applyChangeset(invertChangeset(plan.changeset), 'forward');
      expect(JSON.stringify(net.contentJSON())).toBe(before);
      net.applyChangeset(plan.changeset, 'forward');
      // 拆掉横穿的路（两段）：组合路段拆回，各条平行路各成一段
      const cross = segs(net).filter((s) => s.crossSectionId === 'collector-4' && Math.abs(net.getNode(s.start)!.position.x - net.getNode(s.end)!.position.x) < 1);
      expect(cross).toHaveLength(2);
      for (const s of cross) {
        const r = planRemoveSegment(net, s.id);
        if (!r.ok) throw new Error(r.errors.join('；'));
        net.applyChangeset(r.changeset, 'forward');
      }
      expectClean(net);
      expect(net.segmentCount).toBe(3);
      expect(segs(net).some((s) => isCombinedSectionId(s.crossSectionId))).toBe(false);
    });
  }
});

describe('一组平行路横穿已有道路', () => {
  for (const gap of [0, 3, 10, 20]) {
    it(`红线间距 ${gap} m：横穿一条路，一个路口；横穿另一组，两个方向都合幅，只有一个路口`, () => {
      const net = new RoadNetwork();
      road(net, v(0, 300), v(600, 300));
      buildGroup(net, v(300, 0), v(300, 600), gap);
      expectClean(net);
      expect(kinds(net)).toEqual({ 'dead-end': 8, junction: 1, 'dual-split': 2 });

      const two = new RoadNetwork();
      buildGroup(two, v(0, 300), v(600, 300), gap);
      const before = JSON.stringify(two.contentJSON());
      const plan = buildGroup(two, v(300, 0), v(300, 600), gap);
      expectClean(two);
      // 每条路的路段按笔的方向首尾相接，从笔起点一侧的节点开始
      if (!plan.ok) throw new Error();
      for (const r of plan.roads) {
        let at = r.startNodeId;
        for (const id of r.segmentIds) {
          const s = two.getSegment(id)!;
          expect([s.start, s.end]).toContain(at);
          at = s.start === at ? s.end : s.start;
        }
        expect(at).toBe(r.endNodeId);
      }
      expect(kinds(two)).toEqual({ 'dead-end': 12, junction: 1, 'dual-split': 4 });
      two.applyChangeset(invertChangeset(plan.changeset), 'forward');
      expect(JSON.stringify(two.contentJSON())).toBe(before);
    });
  }
});

describe('合并后的路口', () => {
  it('车道连接：直行主路接主路、辅路接辅路；右转只从辅路、左转只从主路', () => {
    const net = new RoadNetwork();
    buildGroup(net, v(0, 300), v(600, 300), 3);
    road(net, v(300, 0), v(300, 600));
    const j = net.nodeIds().find((id) => nodeType(net, id)!.kind === 'junction')!;
    const cache = new GeometryCache(net);
    const partOf = (sid: number, laneIndex: number): number | null => {
      const seg = net.getSegment(sid)!;
      if (!isCombinedSectionId(seg.crossSectionId)) return null;
      const cs = net.getCrossSection(seg.crossSectionId)!;
      const lane = laneInfos(cs)[laneIndex]!;
      // 按车道左边缘落在哪一幅的红线范围内数出第几条路
      const parsed = parseCombinedSectionId(seg.crossSectionId)!;
      let part = 0;
      let x = -totalWidth(cs) / 2;
      parsed.parts.forEach((p, i) => {
        const w = totalWidth(net.getCrossSection(p.crossSectionId)!);
        if (lane.left >= x) part = i;
        x += w + (parsed.gaps[i] ?? 0);
      });
      return part;
    };
    const conns = cache.getJunction(j)!.connections;
    let straight = 0;
    for (const c of conns) {
      const from = partOf(c.from.segment, c.from.laneIndex);
      if (from === null) continue;
      const to = partOf(c.to.segment, c.to.laneIndex);
      if (c.turn === 'straight') {
        expect(to).toBe(from);
        straight++;
      }
      if (c.turn === 'right') expect(from).not.toBe(1);
      if (c.turn === 'left') expect(from).toBe(1);
    }
    expect(straight).toBeGreaterThan(0);
  });
});

describe('相邻的交点和曲线', () => {
  // 两条横穿的路相距 d：合幅范围之间的分开段不到 COMBINE_MIN_RUN 时整段是一条组合路段（两个合幅点），否则各合各的（四个）
  for (const [d, splits] of [
    [60, 2],
    [140, 2],
    [200, 4],
  ] as const) {
    it(`两条路相距 ${d} m 横穿一组：${splits} 个合幅点；拆掉两条路后拆回`, () => {
      const net = new RoadNetwork();
      buildGroup(net, v(0, 300), v(800, 300), 3);
      const before = JSON.stringify(net.contentJSON());
      road(net, v(300, 0), v(300, 600));
      road(net, v(300 + d, 0), v(300 + d, 600));
      expectClean(net);
      expect(kinds(net)).toEqual({ 'dead-end': 10, junction: 2, 'dual-split': splits });
      for (const x of [300, 300 + d]) {
        for (;;) {
          const s = segs(net).find((g) => g.crossSectionId === 'collector-4' && Math.abs(net.getNode(g.start)!.position.x - x) < 1 && Math.abs(net.getNode(g.end)!.position.x - x) < 1);
          if (!s) break;
          const r = planRemoveSegment(net, s.id);
          if (!r.ok) throw new Error(r.errors.join('；'));
          net.applyChangeset(r.changeset, 'forward');
        }
      }
      expectClean(net);
      expect(segs(net).some((g) => isCombinedSectionId(g.crossSectionId))).toBe(false);
      expect(net.segmentCount).toBe(3);
      expect(net.nodeCount).toBe(JSON.parse(before).nodes.length);
    });
  }

  it('一组横穿两条相距 60 m 的路：中间不再分开', () => {
    const net = new RoadNetwork();
    road(net, v(0, 200), v(600, 200));
    road(net, v(0, 260), v(600, 260));
    buildGroup(net, v(300, 0), v(300, 700), 3);
    expectClean(net);
    expect(kinds(net)).toEqual({ 'dead-end': 10, junction: 2, 'dual-split': 2 });
  });

  it('T 接：从一侧接到辅路上、穿过辅路接到主路上，都只有一个路口', () => {
    for (const cs of ['local-oneway-2', 'collector-4-32m']) {
      const net = new RoadNetwork();
      buildGroup(net, v(0, 300), v(600, 300), 3);
      const sid = segs(net).find((g) => g.crossSectionId === cs && net.getNode(g.start)!.position.y >= 300)!.id;
      road(net, v(300, 500), { segmentId: sid, t: 0.5 });
      expectClean(net);
      expect(kinds(net)).toEqual({ 'dead-end': 7, junction: 1, 'dual-split': 2 });
    }
  });

  it('曲线：一条路横穿曲线平行路组（各条路由几段组成）、曲线平行路组横穿一条路', () => {
    const a = new RoadNetwork();
    const plan = planParallelRoads(a, { pieces: [quadraticToCubic(v(0, 0), v(300, 300), v(600, 300))], roads: specs(a, GROUP, 3), startElevation: 0, endElevation: 0, separate: true });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    a.applyChangeset(plan.changeset, 'forward');
    road(a, v(330, 0), v(330, 600));
    expectClean(a);
    expect(kinds(a)).toMatchObject({ junction: 1, 'dual-split': 2 });

    const b = new RoadNetwork();
    road(b, v(0, 300), v(800, 300));
    const p2 = planParallelRoads(b, { pieces: [quadraticToCubic(v(200, 0), v(300, 300), v(600, 600))], roads: specs(b, GROUP, 3), startElevation: 0, endElevation: 0, separate: true });
    if (!p2.ok) throw new Error(p2.errors.join('；'));
    b.applyChangeset(p2.changeset, 'forward');
    expectClean(b);
    expect(kinds(b)).toMatchObject({ junction: 1, 'dual-split': 2 });
  });
});

describe('合幅后的整组编辑', () => {
  function setup() {
    const net = new RoadNetwork();
    buildGroup(net, v(0, 300), v(600, 300), 3);
    road(net, v(300, 0), v(300, 600));
    return net;
  }
  const apply = (net: RoadNetwork, r: { readonly ok: boolean; readonly changeset?: import('../commands/Changeset').Changeset; readonly errors?: readonly string[] }) => {
    if (!r.ok) throw new Error(errorsOf(r));
    net.applyChangeset(r.changeset!, 'forward');
  };

  it('拖路口节点：组合路段整体跟着变，网络仍合法', () => {
    const net = setup();
    const j = net.nodeIds().find((id) => nodeType(net, id)!.kind === 'junction')!;
    apply(net, planMoveNode(net, { nodeId: j, position: v(310, 304) }));
    expectClean(net);
  });

  it('拖合幅点：沿组合路段主干滑动，改变合幅范围', () => {
    const net = setup();
    const split = net.nodeIds().filter((id) => nodeType(net, id)!.kind === 'dual-split')[0]!;
    const p = net.getNode(split)!.position;
    apply(net, planMoveNode(net, { nodeId: split, position: v(p.x + (p.x < 300 ? -20 : 20), p.y) }));
    expectClean(net);
  });

  it('编辑模式拖合幅点：沿路滑动；普通节点返回 null', () => {
    const net = setup();
    const split = net.nodeIds().filter((id) => nodeType(net, id)!.kind === 'dual-split')[0]!;
    const p = net.getNode(split)!.position;
    const r = planDragCombinePoint(net, split, v(p.x + (p.x < 300 ? -20 : 20), p.y));
    apply(net, r!);
    expectClean(net);
    const j = net.nodeIds().find((id) => nodeType(net, id)!.kind === 'junction')!;
    expect(planDragCombinePoint(net, j, v(300, 300))).toBeNull();
  });

  it('按点击位置找幅：点在组合路段的哪侧就是哪一幅', () => {
    const net = setup();
    const trunk = segs(net).find((s) => isCombinedSectionId(s.crossSectionId))!;
    const c = net.getCurve(trunk.id)!;
    const mid = c.points[Math.floor(c.points.length / 2)]!;
    const a = c.points[Math.floor(c.points.length / 2) - 1]!;
    const dx = mid.x - a.x;
    const dy = mid.y - a.y;
    const n = Math.hypot(dx, dy);
    const right = { x: dy / n, y: -dx / n };
    const at = (k: number) => partAt(net, trunk.id, v(mid.x + right.x * k, mid.y + right.y * k));
    expect(at(0)).toBe(1);
    expect(at(-20)).toBe(0);
    expect(at(20)).toBe(2);
  });

  it('重画组合路段', () => {
    const net = setup();
    const trunk = segs(net).find((s) => isCombinedSectionId(s.crossSectionId))!;
    apply(net, planRedrawAny(net, { segmentId: trunk.id, vias: [] }));
    expectClean(net);
  });
});

describe('拆路和较短的路', () => {
  it('拆掉横穿的路后撤销，恢复合幅后的路网', () => {
    const net = new RoadNetwork();
    buildGroup(net, v(0, 300), v(600, 300), 3);
    road(net, v(300, 0), v(300, 600));
    const before = JSON.stringify(net.contentJSON());
    const cross = segs(net).find((s) => s.crossSectionId === 'collector-4' && Math.abs(net.getNode(s.start)!.position.x - net.getNode(s.end)!.position.x) < 1)!;
    const r = planRemoveSegment(net, cross.id);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expectClean(net);
    net.applyChangeset(invertChangeset(r.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('合幅点上的一幅不能单独拆；拆掉组合路段后各条路在原合幅点处断开', () => {
    const net = new RoadNetwork();
    buildGroup(net, v(0, 300), v(600, 300), 3);
    road(net, v(300, 0), v(300, 600));
    const part = segs(net).find((s) => s.crossSectionId === 'local-oneway-2')!;
    expect(errorsOf(planRemoveSegment(net, part.id))).toMatch(/不能单独拆/);
    const trunk = segs(net).find((s) => isCombinedSectionId(s.crossSectionId))!;
    const r = planRemoveSegment(net, trunk.id);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expectClean(net);
    expect(kinds(net)).toEqual({ 'dead-end': 11, junction: 1, 'dual-split': 1 });
  });

  it('参考路在交点附近结束、旁边的路还很长：不合幅，不去掉旁边的路靠外的部分', () => {
    const net = new RoadNetwork();
    road(net, v(0, 300), v(330, 300), 'local-oneway-2');
    road(net, v(0, 330), v(600, 330), 'local-oneway-2');
    const r = planAddRoad(net, { start: { kind: 'point', position: v(300, 0) }, end: { kind: 'point', position: v(300, 600) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
    expect(errorsOf(r)).toMatch(/合幅/);
  });
});

describe('组合路段按路口重新定长度', () => {
  const trunks = (net: RoadNetwork) => segs(net).filter((s) => isCombinedSectionId(s.crossSectionId));
  /** 拆掉 x 处南北向的横穿路（几段都拆），返回最后一次拆路的变更集。 */
  function removeCross(net: RoadNetwork, x: number) {
    let last = null;
    for (;;) {
      const s = segs(net).find((g) => g.crossSectionId === 'collector-4' && Math.abs(net.getNode(g.start)!.position.x - x) < 1 && Math.abs(net.getNode(g.end)!.position.x - x) < 1);
      if (!s) return last!;
      const before = JSON.stringify(net.contentJSON());
      const r = planRemoveSegment(net, s.id);
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
      last = { changeset: r.changeset, before };
    }
  }

  it('两条路相距 140 m 横穿（一段组合路段），拆掉一条后组合路段缩到只包住剩下的路口；撤销恢复', () => {
    const net = new RoadNetwork();
    buildGroup(net, v(0, 300), v(800, 300), 3);
    road(net, v(300, 0), v(300, 600));
    const single = trunks(net).map((s) => net.getCurve(s.id)!.length);
    road(net, v(440, 0), v(440, 600));
    expect(kinds(net)).toMatchObject({ junction: 2, 'dual-split': 2 });
    const last = removeCross(net, 440);
    expectClean(net);
    expect(kinds(net)).toEqual({ 'dead-end': 8, junction: 1, 'dual-split': 2 });
    // 与只修一条横穿路时一样长
    expect(trunks(net).map((s) => net.getCurve(s.id)!.length).sort()).toEqual(single.map((x) => expect.closeTo(x, 1)));
    net.applyChangeset(invertChangeset(last.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(last.before);
  });

  it('三条路各相距 140 m 横穿，拆掉中间一条后中间拆回，两侧各留一个新合幅点', () => {
    const net = new RoadNetwork();
    buildGroup(net, v(0, 300), v(900, 300), 3);
    // 各条路设了单独限速，中间拆回的一截要沿用
    const e = emptyChangeset();
    net.applyChangeset({ ...e, segments: { ...e.segments, modified: segs(net).map((s) => ({ before: cloneSegment(s), after: { ...cloneSegment(s), speedLimitKmh: 30 } })) } }, 'forward');
    for (const x of [300, 440, 580]) road(net, v(x, 0), v(x, 600));
    expect(kinds(net)).toMatchObject({ junction: 3, 'dual-split': 2 });
    const last = removeCross(net, 440);
    expectClean(net);
    expect(kinds(net)).toEqual({ 'dead-end': 10, junction: 2, 'dual-split': 4 });
    for (const s of trunks(net)) expect(net.getCurve(s.id)!.length).toBeLessThan(60);
    for (const s of segs(net)) if (!isCombinedSectionId(s.crossSectionId) && s.crossSectionId !== 'collector-4') expect(s.speedLimitKmh).toBe(30);
    net.applyChangeset(invertChangeset(last.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(last.before);
  });
});

describe('合幅点随进口道展宽加长', () => {
  it('组合路段在路口一端加展宽：合幅点外推到放得下展宽段、渐变段和 10 m 余量；取消后缩回；撤销往返', () => {
    const net = new RoadNetwork();
    buildGroup(net, v(0, 300), v(600, 300), 3);
    road(net, v(300, 0), v(300, 600));
    const t = segs(net).find((s) => isCombinedSectionId(s.crossSectionId) && nodeType(net, s.end)!.kind === 'junction')!;
    const L0 = net.getCurve(t.id)!.length;
    const room = approachRoom(net, t, 'end');
    const left = approachOptions(net, t, 'end')!.find((o) => o.turn === 'left')!;
    expect(left.reasons).toEqual([]);
    expect(left.maxLength).toBeGreaterThan(100);
    const before = JSON.stringify(net.contentJSON());
    const w = planApproachWidening(net, t.id, 'end', { turn: 'left', length: 70, taper: left.taper });
    if (!w.ok) throw new Error(w.errors.join('；'));
    net.applyChangeset(w.changeset, 'forward');
    expectClean(net);
    const grown = net.getSegment(w.segmentId)!;
    expect(grown.endApproach?.turn ?? grown.startApproach?.turn).toBe('left');
    expect(net.getCurve(grown.id)!.length).toBeCloseTo(L0 - room + 70 + left.taper + APPROACH_MARGIN, 0);
    expect(kinds(net)).toEqual({ 'dead-end': 8, junction: 1, 'dual-split': 2 });
    const widened = JSON.stringify(net.contentJSON());

    const c = planApproachWidening(net, w.segmentId, grown.endApproach ? 'end' : 'start', null);
    if (!c.ok) throw new Error(c.errors.join('；'));
    net.applyChangeset(c.changeset, 'forward');
    expectClean(net);
    expect(net.getCurve(c.segmentId)!.length).toBeCloseTo(L0, 1);
    net.applyChangeset(invertChangeset(c.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(widened);
    net.applyChangeset(invertChangeset(w.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('推出去后与下一个合幅点之间不到 50 m 时接成一段；合幅点外侧放不下时拒绝，说明原因', () => {
    const net = new RoadNetwork();
    buildGroup(net, v(0, 300), v(600, 300), 3);
    road(net, v(300, 0), v(300, 600));
    road(net, v(480, 0), v(480, 600));
    // 两个路口各合各的，中间分开段约 76 m；路口 300 东侧的组合路段往东推 70 多米后不到 50 m，接到路口 480 的组合路段上
    expect(kinds(net)).toMatchObject({ junction: 2, 'dual-split': 4 });
    const east = segs(net).find((s) => isCombinedSectionId(s.crossSectionId) && nodeType(net, s.start)!.kind === 'junction' && net.getNode(s.start)!.position.x < 310)!;
    const w = planApproachWidening(net, east.id, 'start', { turn: 'left', length: 70, taper: 25 });
    if (!w.ok) throw new Error(w.errors.join('；'));
    net.applyChangeset(w.changeset, 'forward');
    expectClean(net);
    expect(kinds(net)).toMatchObject({ junction: 2, 'dual-split': 2 });

    // 主路在 tipX 处接一条较窄的路（变宽点，不是断头也不是合幅点）
    function narrowTip(tipX: number) {
      const b = new RoadNetwork();
      buildGroup(b, v(0, 300), v(tipX, 300), 3);
      const tip = b.nodeIds().find((id) => { const p = b.getNode(id)!.position; return Math.abs(p.x - tipX) < 0.5 && Math.abs(p.y - 300) < 0.5; })!;
      const ext = planAddRoad(b, { start: { kind: 'node', nodeId: tip }, end: { kind: 'point', position: v(tipX + 180, 300) }, crossSectionId: 'local-2', startElevation: 0, endElevation: 0 });
      if (!ext.ok) throw new Error(ext.errors.join('；'));
      b.applyChangeset(ext.changeset, 'forward');
      road(b, v(300, 0), v(300, 600));
      const t = segs(b).find((s) => isCombinedSectionId(s.crossSectionId) && nodeType(b, s.start)!.kind === 'junction' && b.getCurve(s.id)!.length < 60)!;
      return { b, t };
    }
    // 离变宽点太近：推不过去
    const near = narrowTip(420);
    expect(errorsOf(planApproachWidening(near.b, near.t.id, 'start', { turn: 'left', length: 70, taper: 25 }))).toMatch(/加长不了/);
    // 离得远：界面给的上限推得开
    const far = narrowTip(520);
    const max = approachOptions(far.b, far.t, 'start')!.find((o) => o.turn === 'left')!;
    expect(max.reasons).toEqual([]);
    expect(planApproachWidening(far.b, far.t.id, 'start', { turn: 'left', length: max.maxLength, taper: max.taper }).ok).toBe(true);
  });
});

describe('曲线平行路组', () => {
  /** 曲线 bez 上弧长比例 t 处、垂直于曲线、两侧各 150 m 的横穿路两端。 */
  function across(bez: ReturnType<typeof quadraticToCubic>, t: number): [Vec2, Vec2] {
    const c = buildSampledCurve(bez);
    const k = Math.round(t * (c.points.length - 1));
    const a = c.points[k - 1]!;
    const b = c.points[k + 1]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    const n = v(-(b.y - a.y) / l, (b.x - a.x) / l);
    const m = c.points[k]!;
    return [v(m.x - n.x * 150, m.y - n.y * 150), v(m.x + n.x * 150, m.y + n.y * 150)];
  }

  it('弯曲大（半径约 150 m）：组合路段与直线组一样只包住路口，不被再推出 50 m；再修一条横穿路接长已有组合路段', () => {
    const net = new RoadNetwork();
    const bez = quadraticToCubic(v(0, 300), v(300, 450), v(600, 300));
    const plan = planParallelRoads(net, { pieces: [bez], roads: specs(net, GROUP, 3), startElevation: 0, endElevation: 0, separate: true });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    net.applyChangeset(plan.changeset, 'forward');
    road(net, ...across(bez, 0.5));
    expectClean(net);
    const lengths = segs(net).filter((s) => isCombinedSectionId(s.crossSectionId)).map((s) => net.getCurve(s.id)!.length);
    expect(lengths).toHaveLength(2);
    for (const l of lengths) expect(l).toBeLessThan(56);
    // 离第一条约 90 m：合幅范围接到已有合幅点上，两段组合路段的间距按已有的取，接成一段
    road(net, ...across(bez, 0.64));
    expectClean(net);
    expect(kinds(net)).toMatchObject({ junction: 2, 'dual-split': 2 });
  });
});
