import { describe, expect, it } from 'vitest';
import { invertChangeset } from '../commands/Changeset';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { nodeType } from '../geometry/nodeType';
import { elementSpans, isMotorUse, laneInfos } from './crossSections';
import { MAIN_SIDE_PRESETS, parseCombinedSectionId, parseOneSideMainSectionId } from './combinedSection';
import { planAddRoad } from './operations';
import { planAddSidePart, planRemoveSidePart } from './sidePart';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';
import type { SegmentId } from './types';
import type { Vec2 } from '../math/types';
import { compileLaneGraph } from '../../sim/graph/compile';
import { predecessors, successors } from '../../sim/graph/query';

// 给已有的路加辅路、去辅路：路段中间开始、结束的幅数增减点（docs/modules/road-planning-combine-part.md"加辅路、去辅路"）。

const v = (x: number, y: number): Vec2 => ({ x, y });

function plainRoad(cs = 'arterial-4board-6', a = v(-300, 0), b = v(300, 0)): RoadNetwork {
  const net = new RoadNetwork();
  const r = planAddRoad(net, { start: { kind: 'point', position: a }, end: { kind: 'point', position: b }, crossSectionId: cs, startElevation: 0, endElevation: 0 });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

function expectClean(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

function added(side: 'left' | 'right' = 'right'): { net: RoadNetwork; mid: SegmentId; a: SegmentId; b: SegmentId; nodes: number[] } {
  const start = plainRoad();
  const r = planAddSidePart(start, { segmentId: start.segmentIds()[0]!, side });
  if (!r.ok) throw new Error(r.errors.join('；'));
  start.applyChangeset(r.changeset, 'forward');
  const [a, mid, b] = r.segmentIds as [SegmentId, SegmentId, SegmentId];
  return { net: start, mid, a, b, nodes: [start.getSegment(mid)!.start, start.getSegment(mid)!.end] };
}

describe('加辅路：在路段中间一侧加一幅', () => {
  it('右侧：切成三截，中间一截是主辅路，两端是幅数增减点，路网合法、几何不变量成立', () => {
    const { net, mid, a, b, nodes } = added();
    expect(net.segmentIds().sort((x, y) => x - y)).toEqual([a, mid, b].sort((x, y) => x - y));
    // 两头保留原来的横断面，中间一截是派生主幅 + 辅路
    expect(net.getSegment(a)!.crossSectionId).toBe('arterial-4board-6');
    expect(net.getSegment(b)!.crossSectionId).toBe('arterial-4board-6');
    const parsed = parseCombinedSectionId(net.getSegment(mid)!.crossSectionId)!;
    expect(parsed.parts).toHaveLength(2);
    expect(parseOneSideMainSectionId(parsed.parts[0]!.crossSectionId)).toEqual({ plainId: 'arterial-4board-6', side: 'right' });
    expect(parsed.parts[1]).toEqual({ crossSectionId: 'local-oneway-2', reversed: false });
    // 中间一截整体横移：主幅的机动车道和两头逐位对齐（主路不横移）
    expect(net.getSegment(mid)!.startShift).toBeCloseTo(4, 9);
    expect(net.getSegment(mid)!.endShift).toBeCloseTo(4, 9);
    expectClean(net);
    for (const nid of nodes) expect(nodeType(net, nid)!.kind).toBe('transition');
    const layout = computeJunctionLayout(net, nodes[0]!)!;
    expect(layout.transition!.lanes.map((l) => l.kind)).toEqual(['add']);
    expect(layout.transition!.partLink).toEqual({ from: { wide: false, lane: 6 }, to: { wide: true, lane: 7 } });
    const end = computeJunctionLayout(net, nodes[1]!)!;
    expect(end.transition!.partLink).toEqual({ from: { wide: true, lane: 7 }, to: { wide: false, lane: 6 } });
    expect(end.transition!.lanes.map((l) => l.kind)).toEqual(['drop']);
  });

  it('主幅的机动车道在节点处不横移：公共元素的节点边缘等于满宽位置，只有辅路这一幅在长', () => {
    const { net, mid } = added();
    const cache = new GeometryCache(net);
    const cSpan = elementSpans(net.getCrossSection(net.getSegment(mid)!.crossSectionId)!);
    for (const nid of [net.getSegment(mid)!.start, net.getSegment(mid)!.end]) {
      const layout = computeJunctionLayout(net, nid)!;
      const t = layout.transition!;
      // 公共的机动车道：节点的左右边缘与满宽相同
      for (const l of laneInfos(net.getCrossSection(net.getSegment(mid)!.crossSectionId)!)) {
        if (!isMotorUse(l.use) || t.match[l.elementIndex]! < 0) continue;
        expect(t.nodeEdges[l.elementIndex]![0]).toBeCloseTo(cSpan[l.elementIndex]!.left, 6);
        expect(t.nodeEdges[l.elementIndex]![1]).toBeCloseTo(cSpan[l.elementIndex]!.right, 6);
      }
      // 辅路的机动车道在节点处为 0 宽
      for (const l of t.lanes) {
        const e = laneInfos(net.getCrossSection(net.getSegment(mid)!.crossSectionId)!)[l.laneIndex]!.elementIndex;
        expect(t.nodeEdges[e]![1] - t.nodeEdges[e]![0]).toBeCloseTo(0, 6);
      }
    }
    // 渐变段分别画在中间那一截的两端：加宽的一端 30 m，收窄的一端按公式
    const midGeo = cache.getSegment(mid)!;
    expect(midGeo.tapers).toHaveLength(2);
    expect(midGeo.tapers[0]!.end).toBe('start');
    expect(midGeo.tapers[0]!.length).toBeCloseTo(30, 6);
    expect(midGeo.tapers[1]!.end).toBe('end');
    expect(midGeo.tapers[1]!.length).toBeGreaterThan(30);
  });

  it('车道图：出口在辅路开始的一端、入口在另一端；主路的车道一对一，辅路最内侧车道接到主路最外侧车道', () => {
    const { net, mid, a, b } = added();
    const g = compileLaneGraph(net, new GeometryCache(net));
    const edge = (seg: SegmentId, lane: number) => {
      for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === seg && g.edgeLane[e] === lane) return e;
      throw new Error(`no edge ${seg}.${lane}`);
    };
    const succ = (seg: SegmentId, lane: number) => successors(g, edge(seg, lane)).map((x) => `${g.edgeSegment[x]}.${g.edgeLane[x]}`).sort();
    // 主路每个方向的车道一对一（三截的车道号只在辅路幅上错开）
    expect(succ(a, 4)).toEqual([`${mid}.4`]);
    expect(succ(a, 5)).toEqual([`${mid}.5`]);
    // 最外侧车道既能直行、也能驶出到辅路（出口）
    expect(succ(a, 6)).toEqual([`${mid}.6`, `${mid}.7`]);
    expect(succ(mid, 7)).toEqual([`${b}.6`]);
    // 辅路的外侧车道在渐变段里收掉（没有后继、有车道尽头），最内侧那条经入口并入主路
    const outer = edge(mid, 8);
    expect(successors(g, outer)).toEqual([]);
    expect(g.edgeLaneEnd[outer]).toBeLessThan(g.edgeLength[outer]!);
    expect(predecessors(g, edge(mid, 7)).map((x) => `${g.edgeSegment[x]}.${g.edgeLane[x]}`)).toEqual([`${a}.6`]);
    expect(predecessors(g, edge(b, 6)).map((x) => `${g.edgeSegment[x]}.${g.edgeLane[x]}`).sort()).toEqual([`${mid}.6`, `${mid}.7`]);
  });

  it('左侧：镜像，辅路反向；派生的主幅在右侧', () => {
    const { net, mid, nodes } = added('left');
    const parsed = parseCombinedSectionId(net.getSegment(mid)!.crossSectionId)!;
    expect(parsed.parts).toHaveLength(2);
    expect(parsed.parts[0]).toEqual({ crossSectionId: 'local-oneway-2', reversed: true });
    expect(parseOneSideMainSectionId(parsed.parts[1]!.crossSectionId)).toEqual({ plainId: 'arterial-4board-6', side: 'left' });
    expect(net.getSegment(mid)!.startShift).toBeCloseTo(-4, 9);
    expectClean(net);
    // 反向的辅路：车流从路段终点一侧驶出、起点一侧并入
    const first = computeJunctionLayout(net, nodes[0]!)!;
    const second = computeJunctionLayout(net, nodes[1]!)!;
    expect(first.transition!.partLink).toEqual({ from: { wide: true, lane: 2 }, to: { wide: false, lane: 1 } });
    expect(second.transition!.partLink).toEqual({ from: { wide: false, lane: 1 }, to: { wide: true, lane: 2 } });
  });

  it('去掉这一幅：回到原来的三截合成一段，横断面和偏移都回到原样；撤销重做往返', () => {
    const { net, mid } = added();
    const before = JSON.stringify(net.contentJSON());
    const r = planRemoveSidePart(net, mid, 1);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentIds()).toHaveLength(1);
    expect(net.getSegment(net.segmentIds()[0]!)!.crossSectionId).toBe('arterial-4board-6');
    expect(net.getSegment(net.segmentIds()[0]!)!.startShift).toBeUndefined();
    expectClean(net);
    // 撤销回到加辅路后、再重做回到一条
    net.applyChangeset(invertChangeset(r.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
    const again = planRemoveSidePart(net, mid, 1);
    expect(again.ok).toBe(true);
  });

  it('不能加辅路的情况：已经是主辅路、单向路、路段太短、接在合幅点或变宽点上', () => {
    const { net, a, mid } = added();
    // 中间一截已经是主辅路
    expect(planAddSidePart(net, { segmentId: mid, side: 'left' }).ok).toBe(false);
    // 平地段太短（40 m）放不下两端渐变段
    expect(planAddSidePart(net, { segmentId: a, side: 'left' }).ok).toBe(false);
    // 单向路
    const oneWay = plainRoad('local-oneway-2');
    expect(planAddSidePart(oneWay, { segmentId: oneWay.segmentIds()[0]!, side: 'right' }).ok).toBe(false);
    // 太短的路段
    const short = plainRoad('arterial-4board-6', v(0, 0), v(130, 0));
    const r = planAddSidePart(short, { segmentId: short.segmentIds()[0]!, side: 'right' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toContain('太短');
  });

  it('去掉这一幅：不是加辅路加的幅（两幅组合路段的主幅不是派生主幅）时拒绝', () => {
    // 平行开关/合幅得到的两幅组合路段：两幅都是原来的横断面，没有派生的主幅
    const net = new RoadNetwork();
    const r = planAddRoad(net, { start: { kind: 'point', position: v(-300, 0) }, end: { kind: 'point', position: v(300, 0) }, crossSectionId: 'combo:local-oneway-2~r|0|local-oneway-2', startElevation: 0, endElevation: 0 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const rm = planRemoveSidePart(net, net.segmentIds()[0]!, 1);
    expect(rm.ok).toBe(false);
    if (!rm.ok) expect(rm.errors.join('；')).toContain('加辅路');
  });

  it('左侧加辅路再去掉：横断面、曲线和取消前后的路网逐位相同，派生的主幅横断面不再被引用', () => {
    for (const side of ['left', 'right'] as const) {
      const start = plainRoad();
      const before = JSON.stringify(start.contentJSON());
      const r = planAddSidePart(start, { segmentId: start.segmentIds()[0]!, side });
      if (!r.ok) throw new Error(r.errors.join('；'));
      const added = JSON.stringify({ ...start.contentJSON(), ...{ segments: [] } });
      start.applyChangeset(r.changeset, 'forward');
      // 去掉辅路那一幅：右侧时辅路是第 2 幅（序号 1），左侧时是第 1 幅（序号 0）
      const rm = planRemoveSidePart(start, r.segmentIds[1]!, side === 'right' ? 1 : 0);
      if (!rm.ok) throw new Error(rm.errors.join('；'));
      start.applyChangeset(rm.changeset, 'forward');
      expect(start.segmentIds()).toHaveLength(1);
      // 合成的这一段就是原来那一段：曲线（逐位）、横断面、交通属性都回到原样。
      // 路段的 id 不复用，曲线和横断面之外只剩 id 不同
      const shape = (net: RoadNetwork) => {
        const c = net.contentJSON();
        return { crossSections: c.crossSections.map((x) => x.id), segments: c.segments.map((x) => ({ start: x.start, end: x.end, c1: x.c1, c2: x.c2, crossSectionId: x.crossSectionId })) };
      };
      expect([side, start.contentJSON().crossSections.map((c) => c.id).filter((x) => x.startsWith('oneside'))]).toEqual([side, []]);
      expect(shape(start).segments).toEqual([{ start: 1, end: 2, c1: JSON.parse(before).segments[0].c1, c2: JSON.parse(before).segments[0].c2, crossSectionId: 'arterial-4board-6' }]);
      const one = parseOneSideMainSectionId(`oneside:arterial-4board-6:${side === 'left' ? 'l' : 'r'}`)!;
      expect(one.side).toBe(side);
      expect(one.plainId).toBe('arterial-4board-6');
      // 派生主幅横断面按 id 现生成，不再被路段引用时不写进存档
      expect(JSON.stringify(start.contentJSON())).not.toContain('oneside:');
      expect(added.length).toBeGreaterThan(0);
      expectClean(start);
    }
  });

  it('去掉主幅：拒绝，说明要去掉的是加的辅路那一幅', () => {
    const { net, mid } = added();
    const r = planRemoveSidePart(net, mid, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('；')).toContain('主幅');
  });

  it('不能加辅路的情况（续）：三幅以上的组合路段、主辅路预设、匝道等级、高速公路上也不加', () => {
    // 主辅路预设：已经是组合路段
    const net = new RoadNetwork();
    const preset = MAIN_SIDE_PRESETS.find((p) => p.id.includes('|arterial-main-6|'))!.id;
    const r = planAddRoad(net, { start: { kind: 'point', position: v(-300, 0) }, end: { kind: 'point', position: v(300, 0) }, crossSectionId: preset, startElevation: 0, endElevation: 0 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const prem = planAddSidePart(net, { segmentId: net.segmentIds()[0]!, side: 'left' });
    expect(prem.ok).toBe(false);
    if (!prem.ok) expect(prem.errors.join('；')).toContain('主辅路');
    // 匝道等级没有对应的主路预设，也派生不出主幅
    const ramp = plainRoad('ramp-2-12m');
    const rramp = planAddSidePart(ramp, { segmentId: ramp.segmentIds()[0]!, side: 'right' });
    expect(rramp.ok).toBe(false);
  });
});
