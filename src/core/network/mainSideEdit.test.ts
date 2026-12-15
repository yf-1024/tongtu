import { describe, expect, it } from 'vitest';
import { cloneSegment, invertChangeset } from '../commands/Changeset';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { nodeType } from '../geometry/nodeType';
import { elementSpans, isMotorUse, laneInfos, totalWidth } from './crossSections';
import { isCombinedSectionId, MAIN_SIDE_PRESETS, mainSideSection, parseCombinedSectionId, SIDE_ROAD_SECTION_ID } from './combinedSection';
import { makeMainSideProblem, planMakeMainSide, planRestorePlain, restorePlainProblem } from './mainSideEdit';
import { planSetPartTraffic } from './partEdit';
import { planAddSideOpening } from './sideOpenings';
import { planAddRoad } from './operations';
import { RoadNetwork } from './RoadNetwork';
import { buildScenario, v } from '../testing/scenarios';
import { mainAndSideRoads } from '../testing/combined';
import { validateNetwork } from './validate';
import type { CrossSection, RoadSegment, SegmentId } from './types';

// 已有的一条路整条换成两侧主辅路、换回原来的路型（docs/modules/road-planning-combine-part.md"换成主辅路、还原"）。

/** 主干路（arterial-4board-6）从 x = −400 到 400，x = −200、200 两条次干路横穿；下面这条是两个路口之间的那一段。 */
function betweenJunctions(): { net: RoadNetwork; mid: SegmentId } {
  const net = new RoadNetwork();
  addPlain(net, -400, 400);
  addPlain(net, -200, -200, 'collector-4', true);
  addPlain(net, 200, 200, 'collector-4', true);
  const mid = net.segmentIds().find((id) => {
    const seg = net.getSegment(id)!;
    const a = net.getNode(seg.start)!.position;
    const b = net.getNode(seg.end)!.position;
    return Math.abs(a.x + 200) < 1e-6 && Math.abs(b.x - 200) < 1e-6 && Math.abs(a.y) < 1e-6 && Math.abs(b.y) < 1e-6;
  });
  if (mid === undefined) throw new Error('找不到两个路口之间的那一段');
  return { net, mid };
}

function addPlain(net: RoadNetwork, x0: number, x1: number, cs = 'arterial-4board-6', vertical = false): void {
  const r = planAddRoad(net, {
    start: { kind: 'point', position: v(x0, vertical ? -220 : 0) },
    end: { kind: 'point', position: v(x1, vertical ? 220 : 0) },
    crossSectionId: cs,
    startElevation: 0,
    endElevation: 0,
  });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
}

/** 横断面里的机动车道：车道位置（相对路段中心线）和行驶方向。 */
function motorSpans(cs: CrossSection): { direction: string; left: number; right: number }[] {
  return elementSpans(cs)
    .filter((s) => s.element.kind === 'lane' && isMotorUse(s.element.use))
    .map((s) => ({ direction: s.element.kind === 'lane' ? s.element.direction : '', left: s.left, right: s.right }));
}

function expectClean(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

function converted(): { net: RoadNetwork; mid: SegmentId; before: string } {
  const { net, mid } = betweenJunctions();
  const before = JSON.stringify(net.contentJSON());
  const r = planMakeMainSide(net, mid);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return { net, mid, before };
}

describe('换成主辅路：整条路两侧各一条辅路', () => {
  it('两个路口之间的普通路整条换：三幅组合横断面、主路车道位置不动、两端路口重建、路网合法', () => {
    const { net, mid } = betweenJunctions();
    const plain = net.getCrossSection(net.getSegment(mid)!.crossSectionId)!;
    const beforeLanes = motorSpans(plain);
    const ends = [net.getSegment(mid)!.start, net.getSegment(mid)!.end];
    const r = planMakeMainSide(net, mid);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    // 整条路链（这里就只有一段）都换成了组合横断面，三幅：左辅路反向、主幅、右辅路
    expect(r.segmentIds).toEqual([mid]);
    const parsed = parseCombinedSectionId(net.getSegment(mid)!.crossSectionId)!;
    expect(parsed.parts).toEqual([
      { crossSectionId: SIDE_ROAD_SECTION_ID, reversed: true },
      { crossSectionId: 'mainside:arterial-4board-6', reversed: false },
      { crossSectionId: SIDE_ROAD_SECTION_ID, reversed: false },
    ]);
    // 主幅的机动车道在路段上的位置与改前逐位相同（主路不横移）：两侧辅路各 2 条车道在主幅之外
    const afterLanes = motorSpans(net.getCrossSection(net.getSegment(mid)!.crossSectionId)!);
    const mainOnly = afterLanes.slice(2, -2);
    expect(mainOnly.map((l) => l.direction)).toEqual(beforeLanes.map((l) => l.direction));
    mainOnly.forEach((l, i) => {
      expect(l.left).toBeCloseTo(beforeLanes[i]!.left, 9);
      expect(l.right).toBeCloseTo(beforeLanes[i]!.right, 9);
    });
    // 两端路口按新横断面重建：4 条臂，其中主路这一条是组合横断面
    for (const nid of ends) {
      expect(nodeType(net, nid)!.kind).toBe('junction');
      const layout = computeJunctionLayout(net, nid)!;
      expect(layout.arms).toHaveLength(4);
      const arm = layout.arms.find((a) => a.segmentId === mid)!;
      expect(isCombinedSectionId(arm.crossSection.id)).toBe(true);
    }
    expectClean(net);
    // 组合横断面按需生成，被引用时才写进存档
    expect([...net.segmentIds()].some((id) => net.getCrossSection(net.getSegment(id)!.crossSectionId)!.id.startsWith('combo:'))).toBe(true);
    expect(JSON.stringify(net.contentJSON())).toContain('mainside:arterial-4board-6');
  });

  it('还原原来的路型：路段、节点、曲线、横断面、属性与换之前逐位相同；撤销重做往返、存档读得回来', () => {
    const { net, mid, before } = converted();
    const after = JSON.stringify(net.contentJSON());
    const r = planRestorePlain(net, mid);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getSegment(mid)!.crossSectionId).toBe('arterial-4board-6');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
    // 存档往返：还原后没有组合路段的分幅字段，读档不报"不是组合路段"
    const loaded = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(JSON.stringify(loaded.contentJSON())).toBe(before);
    expectClean(net);
    // 撤销回到主辅路、重做回到一条普通路
    net.applyChangeset(invertChangeset(r.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(after);
    expect(planRestorePlain(net, mid).ok).toBe(true);
  });

  it('换过辅路一幅的限速、限行之后再还原：分幅字段清掉（不清存档读不回来），状态回到换之前', () => {
    const { net, mid, before } = converted();
    const part = planSetPartTraffic(net, [{ segmentId: mid, part: 1 }], { speedLimitKmh: 50, bannedVehicleTypes: 4 });
    if (!part.ok) throw new Error(part.errors.join('；'));
    net.applyChangeset(part.changeset, 'forward');
    expect(net.getSegment(mid)!.partSpeedsKmh).toBeDefined();
    const r = planRestorePlain(net, mid);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect([net.getSegment(mid)!.partSpeedsKmh, net.getSegment(mid)!.partBannedVehicleTypes, net.getSegment(mid)!.partNoLaneChange]).toEqual([undefined, undefined, undefined]);
    expect(r.warnings.join('；')).toContain('已取消');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
    const loaded = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(JSON.stringify(loaded.contentJSON())).toBe(before);
  });

  it('换成主辅路后又放了一个出口再还原：进出口取消并提示，放开口时拆出来的接缝保留', () => {
    const { net, mid } = betweenJunctions();
    const conv = planMakeMainSide(net, mid);
    if (!conv.ok) throw new Error(conv.errors.join('；'));
    net.applyChangeset(conv.changeset, 'forward');
    // 离路段起点只有 90 m：辅路新增车道放不下，建的是没有附加车道的开口（带附加车道的路不能还原）
    const add = planAddSideOpening(net, mid, 100, { from: 1, to: 0 }, null);
    if (!add.ok) throw new Error(add.errors.join('；'));
    net.applyChangeset(add.changeset, 'forward');
    const combo = net.segmentIds().find((id) => isCombinedSectionId(net.getSegment(id)!.crossSectionId))!;
    const r = planRestorePlain(net, combo);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(r.warnings.join('；')).toContain('已取消');
    // 进出口取消后节点是 2 条臂的接缝，路段回到普通横断面（还原不管放进出口时拆出来的接缝）
    expect(net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'arterial-4board-6').length).toBeGreaterThan(1);
    expect(net.nodeIds().some((nid) => net.getNode(nid)!.sideOpening !== undefined)).toBe(false);
    expectClean(net);
  });

  it('选中的是主路以外的位置（窄到一段）也换整条路：换完能点「还原原来的路型」', () => {
    const { net, mid } = betweenJunctions();
    const r = planMakeMainSide(net, mid);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    net.applyChangeset(r.changeset, 'forward');
    expect(restorePlainProblem(net, mid)).toBeNull();
    expect(makeMainSideProblem(net, mid)).toBe('这条路已经是主辅路');
  });

  it('不能换的情况：已经是主辅路、单向路、匝道、高速公路、带变速车道、接在合幅点上', () => {
    const { net, mid } = betweenJunctions();
    const side = planMakeMainSide(net, mid);
    expect(side.ok).toBe(true);
    if (!side.ok) return;
    net.applyChangeset(side.changeset, 'forward');
    expect(makeMainSideProblem(net, mid)).toContain('主辅路');

    const oneWay = new RoadNetwork();
    addPlain(oneWay, -200, 200, 'local-oneway-2');
    expect(makeMainSideProblem(oneWay, oneWay.segmentIds()[0]!)).toContain('单向路');

    const ramp = new RoadNetwork();
    addPlain(ramp, -200, 200, 'ramp-1');
    expect(makeMainSideProblem(ramp, ramp.segmentIds()[0]!)).toContain('匝道');

    const highway = new RoadNetwork();
    addPlain(highway, -200, 200, 'highway-1way-2');
    expect(makeMainSideProblem(highway, highway.segmentIds()[0]!)).toContain('高速公路');

    // 带变速车道（附加车道）的路段
    const aux = new RoadNetwork();
    addPlain(aux, -200, 200, 'collector-4');
    const sid = aux.segmentIds()[0]!;
    const segBefore = cloneSegment(aux.getSegment(sid)! as RoadSegment);
    const segAfter = { ...cloneSegment(segBefore), auxLanes: [{ width: 4, startTaper: 60 }] };
    aux.applyChangeset({ nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before: segBefore, after: segAfter }] } }, 'forward');
    expect(makeMainSideProblem(aux, sid)).toContain('变速车道');

    // 接在主辅路的合幅点上（平行路组的一幅）
    const split = mainAndSideRoads(0);
    expect(makeMainSideProblem(split.net, split.partIds[1]!)).toContain('合幅点');

    // 接在变宽点上：偏移记在另一条较窄的路上（右红线对齐），宽的这一条也要拒绝
    const narrow = new RoadNetwork();
    addPlain(narrow, -1200, 0);
    const corner = narrow.nodeIds().find((id) => Math.abs(narrow.getNode(id)!.position.x) < 1e-6 && Math.abs(narrow.getNode(id)!.position.y) < 1e-6)!;
    const half = (totalWidth(narrow.getCrossSection('arterial-4board-6')!) - totalWidth(narrow.getCrossSection('local-2')!)) / 2;
    const extend = planAddRoad(narrow, {
      start: { kind: 'node', nodeId: corner },
      end: { kind: 'point', position: v(400, -half) },
      crossSectionId: 'local-2',
      startElevation: 0,
      endElevation: 0,
      startAlign: 'right',
    });
    if (!extend.ok) throw new Error(extend.errors.join('；'));
    narrow.applyChangeset(extend.changeset, 'forward');
    const wide = narrow.segmentIds().find((id) => narrow.getNode(narrow.getSegment(id)!.end)!.position.x === 0)!;
    expect(makeMainSideProblem(narrow, wide)).toContain('变宽点');
  });

  it('不能还原的情况：普通路、「换成主辅路」之外的主辅路（预设卡片修的）没有原来的路型', () => {
    const { net, mid } = betweenJunctions();
    expect(restorePlainProblem(net, mid)).toContain('不是从主辅路换出');
    // 主辅路预设卡片一笔修出来的：主幅是主路预设，不是派生的，没有原来的路型
    const preset = new RoadNetwork();
    const r = planAddRoad(preset, {
      start: { kind: 'point', position: v(-400, 0) },
      end: { kind: 'point', position: v(400, 0) },
      crossSectionId: MAIN_SIDE_PRESETS[0]!.id,
      startElevation: 0,
      endElevation: 0,
    });
    if (!r.ok) throw new Error(r.errors.join('；'));
    preset.applyChangeset(r.changeset, 'forward');
    expect(restorePlainProblem(preset, preset.segmentIds()[0]!)).toContain('没有原路型');
    expect(planRestorePlain(preset, preset.segmentIds()[0]!).ok).toBe(false);
  });

  it('场景 mainSideConvert：两个路口之间整段是主辅路，主路车道仍在原来的位置', () => {
    const net = buildScenario('mainSideConvert');
    expect(validateNetwork(net)).toEqual([]);
    const combo = net.segmentIds().filter((id) => isCombinedSectionId(net.getSegment(id)!.crossSectionId));
    expect(combo).toHaveLength(1);
    const parsed = parseCombinedSectionId(net.getSegment(combo[0]!)!.crossSectionId)!;
    expect(parsed.parts.map((p) => p.crossSectionId)).toEqual([SIDE_ROAD_SECTION_ID, 'mainside:arterial-4board-6', SIDE_ROAD_SECTION_ID]);
    // 主路车道中心在组合横断面里与原来 6 车道主干路相同（x = 0 处）
    const lanes = laneInfos(net.getCrossSection(net.getSegment(combo[0]!)!.crossSectionId)!);
    expect(lanes.filter((l) => isMotorUse(l.use)).length).toBe(6 + 2 + 2);
    expect(totalWidth(net.getCrossSection(parsed.parts[1]!.crossSectionId)!)).toBe(totalWidth(net.getCrossSection('arterial-main-6')!));
  });
});

describe('派生主幅横断面', () => {
  it('有对应主路预设的用那个预设的元素；没有的按原横断面两侧的边缘宽度换成绿化带，总宽和车道位置不变', () => {
    const net = new RoadNetwork();
    const lookup = (id: string) => net.getCrossSection(id);
    const arterial = lookup('arterial-4board-6')!;
    const main = mainSideSection(lookup, arterial)!;
    expect(main.id).toBe('mainside:arterial-4board-6');
    expect(main.roadClass).toBe('arterial');
    expect(main.speedLimitKmh).toBe(arterial.speedLimitKmh);
    expect(main.elements).toEqual(lookup('arterial-main-6')!.elements);
    // 没有对应主路预设的（local-2）：两侧 4.5 m 的人行道 + 非机动车道换成绿化带，总宽、车道位置不变
    const local = lookup('local-2')!;
    const derived = mainSideSection(lookup, local)!;
    expect(totalWidth(derived)).toBe(totalWidth(local));
    expect(derived.elements[0]).toEqual({ kind: 'median', style: 'green', width: 4 });
    expect(derived.elements[1]).toEqual({ kind: 'median', style: 'paint', width: 0.5 });
    expect(motorSpans(derived)).toEqual(motorSpans(local));
    // 匝道、高速公路没有主幅
    expect(mainSideSection(lookup, lookup('ramp-1')!)).toBeNull();
    expect(mainSideSection(lookup, lookup('highway-1way-2')!)).toBeNull();
  });
});
