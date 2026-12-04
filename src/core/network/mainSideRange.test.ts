import { describe, expect, it } from 'vitest';
import { invertChangeset } from '../commands/Changeset';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { isCombinedSectionId, parseCombinedSectionId } from './combinedSection';
import { partLabels, partRange, wholeRoad } from './mainSideRange';
import { planAddRoad } from './operations';
import { layoutParallel, planParallelRoads } from './parallelRoad';
import { planJoinRange, planSetPartTraffic, planSplitRange } from './partEdit';
import { RoadNetwork } from './RoadNetwork';
import { partBansOf, partNoLaneChangeOf } from './segmentSpeed';
import type { CrossSection, SegmentId } from './types';
import { VEHICLE_TRUCK } from '../vehicleTypes';
import { validateNetwork } from './validate';

// 整条主辅路的范围、各幅的名字、按幅限行和禁止变道、分开和合成一条。

const v = (x: number, y: number): Vec2 => ({ x, y });
// 北到南：单向辅路、主路（双向 4 车道）、单向辅路
const GROUP = ['local-oneway-2', 'collector-4-32m', 'local-oneway-2'];

/** 东西走向的主辅路 x 0～600（y = 300），x = 300 处一条南北路横穿：路口两侧各一段组合路段，外侧是断头。 */
function setup(group: readonly string[] = GROUP): RoadNetwork {
  const net = new RoadNetwork();
  const roads = layoutParallel(group.map((id) => net.getCrossSection(id)!), 3).map((l, i) => ({ crossSectionId: group[i]!, ...l }));
  const plan = planParallelRoads(net, { pieces: [straightBezier(v(0, 300), v(600, 300))], roads, startElevation: 0, endElevation: 0, separate: true });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  const r = planAddRoad(net, { start: { kind: 'point', position: v(300, 0) }, end: { kind: 'point', position: v(300, 600) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

const trunks = (net: RoadNetwork) => net.segmentIds().map((id) => net.getSegment(id)!).filter((s) => isCombinedSectionId(s.crossSectionId));
/** 西侧（x < 300）的组合路段。 */
const westTrunk = (net: RoadNetwork) => trunks(net).find((s) => net.getCurve(s.id)!.bezier.p0.x + net.getCurve(s.id)!.bezier.p3.x < 600)!;

function expectClean(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
}

function apply(net: RoadNetwork, r: { ok: true; changeset: Parameters<RoadNetwork['applyChangeset']>[0] } | { ok: false; errors: string[] }) {
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return r.changeset;
}

describe('幅名', () => {
  it('东西走向：从北到南"北辅路、主路、南辅路"', () => {
    const net = setup();
    expect(partLabels(net, westTrunk(net).id).map((l) => l.name)).toEqual(['北辅路', '主路', '南辅路']);
  });
});

describe('分开和合成一条', () => {
  it('西段整条范围穿过合幅点；合成一条到断头，再分开回到原样；撤销往返', () => {
    const net = setup();
    const before = JSON.stringify(net.contentJSON());
    const trunkCount = trunks(net).length;
    const t = westTrunk(net);
    const whole = wholeRoad(net, t.id);
    // 路口旁的组合路段加上合幅点另一侧的三条路
    const plain = whole.filter((id) => !isCombinedSectionId(net.getSegment(id)!.crossSectionId));
    expect(plain.length).toBeGreaterThanOrEqual(3);
    expect(new Set(wholeRoad(net, plain[0]!))).toEqual(new Set(whole));
    // 主路这一幅穿过合幅点接上主路
    const main = parseCombinedSectionId(t.crossSectionId)!.parts.findIndex((p) => p.crossSectionId === 'collector-4-32m');
    const plainPieces = partRange(net, t.id, main).filter((p) => p.part === null).map((p) => net.getSegment(p.segmentId)!.crossSectionId);
    expect(plainPieces.length).toBeGreaterThan(0);
    expect(plainPieces.every((id) => id === 'collector-4-32m')).toBe(true);

    const join = apply(net, planJoinRange(net, plain));
    expectClean(net);
    expect(trunks(net)).toHaveLength(trunkCount);
    expect(wholeRoad(net, westTrunk(net).id).every((id) => isCombinedSectionId(net.getSegment(id)!.crossSectionId))).toBe(true);

    const split = apply(net, planSplitRange(net, wholeRoad(net, westTrunk(net).id)));
    expectClean(net);
    expect(trunks(net)).toHaveLength(trunkCount);
    expect(wholeRoad(net, westTrunk(net).id).filter((id) => !isCombinedSectionId(net.getSegment(id)!.crossSectionId)).length).toBeGreaterThanOrEqual(3);

    net.applyChangeset(invertChangeset(split), 'forward');
    net.applyChangeset(invertChangeset(join), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('选中的路没有组合路段：分开报错；没有平行路：合成一条报错', () => {
    const net = setup();
    const cross = net.segmentIds().filter((id) => net.getSegment(id)!.crossSectionId === 'collector-4' && Math.abs(net.getCurve(id)!.bezier.p0.x - 300) < 1);
    expect(planSplitRange(net, cross).ok).toBe(false);
    expect(planJoinRange(net, cross).ok).toBe(false);
  });
});

describe('按幅限行、禁止变道', () => {
  it('只改主路这一幅：组合路段存分幅数组，合幅点另一侧的主路存整段字段，辅路不变', () => {
    const net = setup();
    const t = westTrunk(net);
    const main = parseCombinedSectionId(t.crossSectionId)!.parts.findIndex((p) => p.crossSectionId === 'collector-4-32m');
    const range = partRange(net, t.id, main);
    apply(net, planSetPartTraffic(net, range, { bannedVehicleTypes: 1 << VEHICLE_TRUCK, noLaneChange: true }));
    expectClean(net);
    const seg = net.getSegment(t.id)!;
    expect(partBansOf(seg)!.map((b, i) => (i === main ? b === 1 << VEHICLE_TRUCK : b === 0))).toEqual([true, true, true]);
    expect(partNoLaneChangeOf(seg)).toEqual([0, 1, 2].map((i) => i === main));
    for (const p of range.filter((x) => x.part === null)) {
      expect(net.getSegment(p.segmentId)!.bannedVehicleTypes).toBe(1 << VEHICLE_TRUCK);
      expect(net.getSegment(p.segmentId)!.noLaneChange).toBe(true);
    }
    const others = wholeRoad(net, t.id).filter((id) => !range.some((p) => p.segmentId === id));
    for (const id of others as SegmentId[]) expect(net.getSegment(id)!.bannedVehicleTypes).toBeUndefined();
    // 存档往返
    const loaded = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(loaded.getSegment(t.id)!.partBannedVehicleTypes).toEqual(seg.partBannedVehicleTypes);
    expect(loaded.getSegment(t.id)!.partNoLaneChange).toEqual(seg.partNoLaneChange);
  });

  it('各幅改回相同：存回整段字段', () => {
    const net = setup();
    const t = westTrunk(net);
    for (const part of [0, 1, 2]) apply(net, planSetPartTraffic(net, partRange(net, t.id, part), { noLaneChange: true }));
    const seg = net.getSegment(t.id)!;
    expect(seg.partNoLaneChange).toBeUndefined();
    expect(seg.noLaneChange).toBe(true);
  });

  it('存档里的分幅限行：长度不对、和整段字段同时存在都拒绝', () => {
    const net = setup();
    const t = westTrunk(net);
    const load = (patch: Record<string, unknown>) => {
      const json = JSON.parse(JSON.stringify(net.toJSON()));
      Object.assign(json.segments.find((x: { id: number }) => x.id === t.id), patch);
      return () => RoadNetwork.fromJSON(json);
    };
    expect(load({ partBannedVehicleTypes: [0, 4] })).toThrow();
    expect(load({ partBannedVehicleTypes: [0, 4, 0], bannedVehicleTypes: 4 })).toThrow();
    expect(load({ partNoLaneChange: [true, false] })).toThrow();
    expect(load({ partBannedVehicleTypes: [0, 4, 0] })).not.toThrow();
  });
});

// 主辅路之间只能有绿化带（#195）：主路带人行道、非机动车道时合成后换成主路横断面
const FULL_MAIN = ['local-oneway-2', 'arterial-4board-6', 'local-oneway-2'];

/** 相邻两条机动车道之间的元素只有分隔带、路肩（没有非机动车道、人行道）。 */
function onlyMedianBetweenCarLanes(cs: CrossSection): boolean {
  const idx = cs.elements.flatMap((e, i) => (e.kind === 'lane' && e.use === 'car' ? [i] : []));
  return idx.every((a, k) => k === idx.length - 1 || cs.elements.slice(a + 1, idx[k + 1]).every((e) => e.kind === 'median'));
}

describe('主辅路之间只有绿化带', () => {
  it('平行开关整组合成：完整横断面的主路换成 arterial-main-6，辅路外侧仍有人行道和非机动车道', () => {
    const net = new RoadNetwork();
    const roads = layoutParallel(FULL_MAIN.map((id) => net.getCrossSection(id)!), 0).map((l, i) => ({ crossSectionId: FULL_MAIN[i]!, ...l }));
    const plan = planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(300, 0))], roads, startElevation: 0, endElevation: 0 });
    apply(net, plan);
    const [trunk] = trunks(net);
    expect(parseCombinedSectionId(trunk!.crossSectionId)!.parts.map((p) => p.crossSectionId)).toEqual(['local-oneway-2', 'arterial-main-6', 'local-oneway-2']);
    const cs = net.getCrossSection(trunk!.crossSectionId)!;
    expect(onlyMedianBetweenCarLanes(cs)).toBe(true);
    expect(cs.elements[0]!.kind).toBe('sidewalk');
    expect(cs.elements[1]).toMatchObject({ kind: 'lane', use: 'bike' });
    expectClean(net);
  });

  it('合成一条：主路换成 arterial-main-6，合幅点处几何干净，撤销回到合成前', () => {
    const net = new RoadNetwork();
    const roads = layoutParallel(FULL_MAIN.map((id) => net.getCrossSection(id)!), 3).map((l, i) => ({ crossSectionId: FULL_MAIN[i]!, ...l }));
    apply(net, planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(300, 0))], roads, startElevation: 0, endElevation: 0, separate: true }));
    const before = JSON.stringify(net.contentJSON());
    const join = apply(net, planJoinRange(net, net.segmentIds()));
    expectClean(net);
    const [trunk] = trunks(net);
    expect(parseCombinedSectionId(trunk!.crossSectionId)!.parts.map((p) => p.crossSectionId)).toEqual(['local-oneway-2', 'arterial-main-6', 'local-oneway-2']);
    expect(onlyMedianBetweenCarLanes(net.getCrossSection(trunk!.crossSectionId)!)).toBe(true);
    net.applyChangeset(invertChangeset(join), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it.each([
    ['collector-4', 'collector-main-4'],
    ['collector-3board-4', 'collector-main-4'],
    ['arterial-3board-6-barrier', 'arterial-main-6-barrier'],
    ['arterial-4board-8', 'arterial-main-8'],
  ])('平行开关整组合成：%s 的主路换成 %s，主辅之间只有分隔带', (full, main) => {
    const net = new RoadNetwork();
    const ids = ['local-oneway-2', full, 'local-oneway-2'];
    const roads = layoutParallel(ids.map((id) => net.getCrossSection(id)!), 0).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));
    apply(net, planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(300, 0))], roads, startElevation: 0, endElevation: 0 }));
    const [trunk] = trunks(net);
    expect(parseCombinedSectionId(trunk!.crossSectionId)!.parts.map((p) => p.crossSectionId)).toEqual(['local-oneway-2', main, 'local-oneway-2']);
    expect(onlyMedianBetweenCarLanes(net.getCrossSection(trunk!.crossSectionId)!)).toBe(true);
    expectClean(net);
  });

  it('组里没有单向辅路（两条平行的主干路）：不换横断面', () => {
    const net = new RoadNetwork();
    const two = ['arterial-4board-6', 'arterial-4board-6'];
    const roads = layoutParallel(two.map((id) => net.getCrossSection(id)!), 3).map((l, i) => ({ crossSectionId: two[i]!, ...l }));
    apply(net, planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(300, 0))], roads, startElevation: 0, endElevation: 0, separate: true }));
    apply(net, planJoinRange(net, net.segmentIds()));
    const [trunk] = trunks(net);
    expect(parseCombinedSectionId(trunk!.crossSectionId)!.parts.map((p) => p.crossSectionId)).toEqual(two);
  });
});
