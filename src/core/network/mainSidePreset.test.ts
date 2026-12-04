import { describe, expect, it } from 'vitest';
import { invertChangeset } from '../commands/Changeset';
import { quadraticToCubic, straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { nodeType } from '../geometry/nodeType';
import { RoadNetwork } from './RoadNetwork';
import { isCombinedSectionId, MAIN_SIDE_PRESETS, parseCombinedSectionId } from './combinedSection';
import { isWholeCells, totalWidth } from './crossSections';
import { planAddRoad, planRemoveSegment } from './operations';
import { layoutParallel, planParallelRoads } from './parallelRoad';
import { validateNetwork } from './validate';

// 主辅路预设（docs/design/road-presets.md"主辅路"）：玩家只用预设修主辅路，单条笔一笔修成一条组合路段。

const v = (x: number, y: number): Vec2 => ({ x, y });
const PRESET = MAIN_SIDE_PRESETS.find((p) => p.id.includes('|arterial-main-6|'))!.id;

function road(net: RoadNetwork, a: Vec2, b: Vec2, cs = 'collector-4') {
  const plan = planAddRoad(net, { start: { kind: 'point', position: a }, end: { kind: 'point', position: b }, crossSectionId: cs, startElevation: 0, endElevation: 0 });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  return plan;
}

const combinedSegments = (net: RoadNetwork) => net.segmentIds().filter((id) => isCombinedSectionId(net.getSegment(id)!.crossSectionId));

describe('主辅路预设', () => {
  it('每种主路横断面一种：两侧单向辅路，主辅之间只有绿化带，红线整格', () => {
    const net = new RoadNetwork();
    expect(MAIN_SIDE_PRESETS.map((p) => parseCombinedSectionId(p.id)!.parts[1]!.crossSectionId).sort()).toEqual([
      'arterial-main-6',
      'arterial-main-6-barrier',
      'arterial-main-8',
      'collector-main-4',
      'expressway-main-6',
    ]);
    for (const p of MAIN_SIDE_PRESETS) {
      const parsed = parseCombinedSectionId(p.id)!;
      expect(parsed.parts.map((x) => [x.crossSectionId === 'local-oneway-2', x.reversed])).toEqual([
        [true, true],
        [false, false],
        [true, false],
      ]);
      expect(parsed.gaps).toEqual([0, 0]);
      const cs = net.getCrossSection(p.id)!;
      expect(isWholeCells(totalWidth(cs))).toBe(true);
      // 辅路外侧是人行道和非机动车道
      expect(cs.elements[0]!.kind).toBe('sidewalk');
      expect(cs.elements[1]).toMatchObject({ kind: 'lane', use: 'bike' });
      // 主路车道和辅路车道之间只有分隔带
      const car = cs.elements.flatMap((e, i) => (e.kind === 'lane' && e.use === 'car' ? [i] : []));
      expect(car.every((a, k) => k === car.length - 1 || cs.elements.slice(a + 1, car[k + 1]).every((e) => e.kind === 'median'))).toBe(true);
      expect(p.name).toContain('主辅路');
    }
  });

  it('单条笔一笔修成一条组合路段；撤销一次撤回', () => {
    const net = new RoadNetwork();
    const before = JSON.stringify(net.contentJSON());
    const plan = road(net, v(0, 0), v(600, 0), PRESET);
    expect(net.segmentCount).toBe(1);
    expect(combinedSegments(net)).toHaveLength(1);
    expect(validateNetwork(net)).toEqual([]);
    net.applyChangeset(invertChangeset(plan.changeset), 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('横穿一条已有路：交点是一个普通路口，没有合幅点', () => {
    const net = new RoadNetwork();
    road(net, v(300, -200), v(300, 200));
    road(net, v(0, 0), v(600, 0), PRESET);
    expect(validateNetwork(net)).toEqual([]);
    expect(net.segmentCount).toBe(4);
    expect(combinedSegments(net)).toHaveLength(2);
    expect(net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 4)).toHaveLength(1);
    expect(net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1)).toHaveLength(4);
  });

  it('拆掉横路：仍是一条组合路段', () => {
    const net = new RoadNetwork();
    road(net, v(300, -200), v(300, 200));
    road(net, v(0, 0), v(600, 0), PRESET);
    for (const id of net.segmentIds().filter((s) => !isCombinedSectionId(net.getSegment(s)!.crossSectionId))) {
      if (!net.getSegment(id)) continue;
      const rm = planRemoveSegment(net, id);
      if (!rm.ok) throw new Error(rm.errors.join('；'));
      net.applyChangeset(rm.changeset, 'forward');
    }
    expect(net.segmentCount).toBe(1);
    expect(combinedSegments(net)).toHaveLength(1);
    expect(validateNetwork(net)).toEqual([]);
  });

  for (const dir of ['从终点续画', '从起点续画'] as const) {
    it(`${dir}：与原路段接成一条`, () => {
      const net = new RoadNetwork();
      const first = road(net, v(0, 0), v(300, 0), PRESET);
      const end = dir === '从终点续画' ? first.endNodeId : first.startNodeId;
      const far = dir === '从终点续画' ? v(600, 0) : v(-300, 0);
      const second = planAddRoad(net, { start: { kind: 'node', nodeId: end }, end: { kind: 'point', position: far }, crossSectionId: PRESET, startElevation: 0, endElevation: 0 });
      if (!second.ok) throw new Error(second.errors.join('；'));
      net.applyChangeset(second.changeset, 'forward');
      expect(net.segmentCount).toBe(1);
      expect(combinedSegments(net)).toHaveLength(1);
      expect(validateNetwork(net)).toEqual([]);
      expect(net.getCurve(net.segmentIds()[0]!)!.length).toBeCloseTo(600, 0);
    });
  }
});

describe('分段换幅：续画另一种主路等级的预设', () => {
  const collector = () => MAIN_SIDE_PRESETS.find((p) => p.id.includes('|collector-main-4|'))!.id;
  const arterial = () => MAIN_SIDE_PRESETS.find((p) => p.id.includes('|arterial-main-6|'))!.id;

  it('次干路主路续主干路主路：分段点是主路的变宽点，规划通过', () => {
    const net = new RoadNetwork();
    const first = road(net, v(0, 0), v(300, 0), collector());
    const second = planAddRoad(net, { start: { kind: 'node', nodeId: first.endNodeId }, end: { kind: 'point', position: v(600, 0) }, crossSectionId: arterial(), startElevation: 0, endElevation: 0 });
    if (!second.ok) throw new Error(second.errors.join('；'));
    net.applyChangeset(second.changeset, 'forward');
    expect(net.segmentCount).toBe(2);
    expect(validateNetwork(net)).toEqual([]);
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    expect(nodeType(net, node)?.kind).toBe('transition');
    const layout = computeJunctionLayout(net, node)!;
    // 主路这一幅多两条车道：宽的一侧（新的主干路主路这一段）上驶入方向多一条、驶出方向多一条
    expect(layout.transition!.lanes.map((l) => l.kind).sort()).toEqual(['add', 'drop']);
    expect(layout.transition!.speedKmh).toBe(60);
  });

  it('反过来（主干路主路续次干路主路）：渐变段画在已有的宽路段里，规划通过', () => {
    const net = new RoadNetwork();
    const first = road(net, v(0, 0), v(300, 0), arterial());
    const second = planAddRoad(net, { start: { kind: 'node', nodeId: first.endNodeId }, end: { kind: 'point', position: v(600, 0) }, crossSectionId: collector(), startElevation: 0, endElevation: 0 });
    if (!second.ok) throw new Error(second.errors.join('；'));
    net.applyChangeset(second.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    expect(nodeType(net, node)?.kind).toBe('transition');
  });

  it('新的一段比渐变段短：拒绝，提示还差多少', () => {
    const net = new RoadNetwork();
    const first = road(net, v(0, 0), v(300, 0), collector());
    const r = planAddRoad(net, { start: { kind: 'node', nodeId: first.endNodeId }, end: { kind: 'point', position: v(380, 0) }, crossSectionId: arterial(), startElevation: 0, endElevation: 0 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('；')).toContain('渐变段至少要 92.9 m');
  });
});

describe('平行开关只修独立的平行路', () => {
  const GROUP = ['local-oneway-2', 'collector-4-32m', 'local-oneway-2'];
  const specs = (net: RoadNetwork, ids: readonly string[], gap: number) => layoutParallel(ids.map((id) => net.getCrossSection(id)!), gap).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));

  it('贴合的一组也修成几条独立的路', () => {
    const net = new RoadNetwork();
    const plan = planParallelRoads(net, { pieces: [straightBezier(v(0, 0), v(600, 0))], roads: specs(net, GROUP, 0), startElevation: 0, endElevation: 0 });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    net.applyChangeset(plan.changeset, 'forward');
    expect(net.segmentCount).toBe(3);
    expect(combinedSegments(net)).toHaveLength(0);
  });

  it('宽的一组遇到小半径弯道：拒绝', () => {
    const net = new RoadNetwork();
    const plan = planParallelRoads(net, { pieces: [quadraticToCubic(v(0, 0), v(100, 0), v(100, 30))], roads: specs(net, ['collector-4', 'collector-4', 'collector-4', 'collector-4'], 8), startElevation: 0, endElevation: 0 });
    expect(plan.ok).toBe(false);
  });
});
