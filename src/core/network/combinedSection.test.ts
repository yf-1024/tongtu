import { describe, expect, it } from 'vitest';
import { cloneNode, cloneSegment } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { mainAndSideRoads } from '../testing/combined';
import { canAutoCombine, canCombine, combineSections, combinedElementLayout, combinedSectionId, parseCombinedSectionId, partOffsets } from './combinedSection';
import { totalWidth } from './crossSections';
import { RoadNetwork } from './RoadNetwork';
import type { RoadNode, RoadSegment } from './types';
import { validateNetwork } from './validate';

// 组合横断面（合并路口决策记录"数据：组合横断面和合幅点"）。

const MAIN_AND_SIDES = [
  { crossSectionId: 'local-oneway-2', reversed: true },
  { crossSectionId: 'collector-4', reversed: false },
  { crossSectionId: 'local-oneway-2', reversed: false },
];

describe('组合横断面', () => {
  const net = new RoadNetwork();
  const lookup = (id: string) => net.getCrossSection(id);

  it('按元素拼接：反向的一条镜像，相邻两条的内侧人行道加间距合成绿化分隔带；等级取最高、限速取最低', () => {
    const cs = combineSections(lookup, MAIN_AND_SIDES, [3, 3])!;
    const brief = cs.elements.map((e) => (e.kind === 'lane' ? `${e.use}/${e.direction}/${e.width}` : `${e.kind}/${e.width}`));
    expect(brief).toEqual([
      'sidewalk/3',
      'bike/backward/3',
      'car/backward/3.5',
      'car/backward/3.5',
      'median/8.5',
      'bike/backward/2.5',
      'car/backward/3.5',
      'car/backward/3.5',
      'car/forward/3.5',
      'car/forward/3.5',
      'bike/forward/2.5',
      'median/8.5',
      'car/forward/3.5',
      'car/forward/3.5',
      'bike/forward/3',
      'sidewalk/3',
    ]);
    expect(cs.elements.filter((e) => e.kind === 'median').every((e) => e.kind === 'median' && e.style === 'green')).toBe(true);
    expect(totalWidth(cs)).toBe(16 + 24 + 16 + 6);
    expect(cs.roadClass).toBe('collector');
    expect(cs.speedLimitKmh).toBe(40);
    expect(cs.id).toBe('combo:local-oneway-2~r|3|collector-4|3|local-oneway-2');
    expect(parseCombinedSectionId(cs.id)).toEqual({ parts: MAIN_AND_SIDES, gaps: [3, 3] });
    // 各条路中线在组合路段上的位置
    expect(partOffsets(lookup, MAIN_AND_SIDES, [3, 3])).toEqual([-23, 0, 23]);
  });

  it('元素归属：每幅的内部元素连续，幅间分隔带没有归属，位置与 combineSections 逐位相同', () => {
    const layout = combinedElementLayout(lookup, MAIN_AND_SIDES, [3, 3])!;
    const cs = combineSections(lookup, MAIN_AND_SIDES, [3, 3])!;
    expect(layout.elements).toEqual(cs.elements);
    expect(layout.spans.map((s) => [s.left, s.right])).toEqual([
      [-31, -28],
      [-28, -25],
      [-25, -21.5],
      [-21.5, -18],
      [-18, -9.5],
      [-9.5, -7],
      [-7, -3.5],
      [-3.5, 0],
      [0, 3.5],
      [3.5, 7],
      [7, 9.5],
      [9.5, 18],
      [18, 21.5],
      [21.5, 25],
      [25, 28],
      [28, 31],
    ]);
    // 第 0 幅：人行道、非机动车道、两条机动车道（最右的人行道并进了分隔带）
    expect(layout.owners).toEqual([0, 0, 0, 0, null, 1, 1, 1, 1, 1, 1, null, 2, 2, 2, 2]);
    expect(layout.separators.map((idx) => idx.map((e) => layout.owners[e]))).toEqual([
      [null],
      [null],
    ]);
    expect(layout.separators[0]).toEqual([4]);
    expect(layout.separators[1]).toEqual([11]);
  });

  it('间距 0 时分隔带只有两侧人行道宽', () => {
    const cs = combineSections(lookup, MAIN_AND_SIDES, [0, 0])!;
    expect(cs.elements.filter((e) => e.kind === 'median').map((e) => e.width)).toEqual([5.5, 5.5]);
  });

  it('匝道、高速公路、旧的双向快速路、组合横断面本身不能合；格式不对的 id 读不回', () => {
    expect(canCombine(lookup('ramp-1-8m')!)).toBe(false);
    expect(canCombine(lookup('highway-1way-3')!)).toBe(false);
    expect(canCombine(lookup('expressway-6')!)).toBe(false);
    expect(combineSections(lookup, [MAIN_AND_SIDES[1]!, { crossSectionId: 'no-such', reversed: false }], [0])).toBeNull();
    const id = combinedSectionId(MAIN_AND_SIDES, [1, 1]);
    expect(canCombine(lookup(id)!)).toBe(false);
    for (const bad of ['combo:', 'combo:collector-4', 'combo:collector-4|x|local-2', 'combo:collector-4|-1|local-2', 'combo:collector-4|1|', 'combo:collector-4|3.0|local-2', 'combo:collector-4|03|local-2']) {
      expect(parseCombinedSectionId(bad)).toBeNull();
    }
  });

  it('单幅快速路（护栏边缘）和主路（绿化边缘）能合；自动合幅（canAutoCombine）仍不收快速路', () => {
    for (const id of ['expressway-1way-3', 'expressway-main-6', 'arterial-main-6']) expect(canCombine(lookup(id)!), id).toBe(true);
    expect(canAutoCombine(lookup('expressway-1way-3')!)).toBe(false);
    expect(canAutoCombine(lookup('arterial-main-6')!)).toBe(true);
  });

  it('辅路 | 快速路 | 快速路 | 辅路：护栏留在快速路一侧，其余宽度合成绿化带；没有辅路的双幅快速路不合', () => {
    const parts = [
      { crossSectionId: 'collector-4', reversed: false },
      { crossSectionId: 'expressway-1way-3', reversed: true },
      { crossSectionId: 'expressway-1way-3', reversed: false },
      { crossSectionId: 'collector-4', reversed: false },
    ];
    const cs = combineSections(lookup, parts, [2, 0, 2])!;
    const brief = cs.elements.filter((e) => e.kind === 'median').map((e) => (e.kind === 'median' ? `${e.style}/${e.width}` : ''));
    // 辅路人行道 2.5 + 间距 2 的绿化带 4.5，快速路护栏 0.5；两幅护栏贴合（0 间距、不加绿化带）
    expect(brief.filter((m) => m.startsWith('barrier'))).toEqual(['barrier/0.5', 'barrier/0.5', 'barrier/0.5', 'barrier/0.5']);
    expect(cs.elements.filter((e) => e.kind === 'median' && e.style === 'green').map((e) => e.width)).toEqual([4.5, 4.5]);
    expect(cs.roadClass).toBe('expressway');
    expect(totalWidth(cs)).toBe(24 + 16 + 16 + 24 + 4);
    expect(combineSections(lookup, parts.slice(1, 3), [0])).toBeNull();
    // 主路（双向，不是单幅）加辅路能合；两条单幅之外的快速路组合不受"双幅"规则限制
    expect(combineSections(lookup, [parts[0]!, { crossSectionId: 'expressway-main-6', reversed: false }], [2])).not.toBeNull();
    // 主路（绿化边缘）与辅路：人行道和半条分隔带并入同一条绿化带
    const main = combineSections(lookup, [{ crossSectionId: 'local-oneway-2', reversed: true }, { crossSectionId: 'arterial-main-6', reversed: false }], [3])!;
    const mid = main.elements.find((e) => e.kind === 'median' && e.style === 'green');
    expect(mid?.width).toBe(3 + 3 + 2.5);
  });

  it('路网按 id 生成并注册，同样的组合复用同一个；红线宽度不是整格也能注册', () => {
    const own = new RoadNetwork();
    const id = combinedSectionId(MAIN_AND_SIDES, [2.25, 2.25]);
    const a = own.getCrossSection(id)!;
    expect(totalWidth(a)).toBe(60.5);
    expect(own.getCrossSection(id)).toBe(a);
    expect(own.getCrossSection('combo:collector-4|1|no-such')).toBeUndefined();
    // 已有路段换成没注册过的组合横断面：应用变更集时按 id 生成，空间索引按组合横断面的宽度
    const net2 = new RoadNetwork();
    net2.applyChangeset(
      { nodes: { added: [{ id: 1, position: { x: 0, y: 0 }, elevation: 0, segments: [1] }, { id: 2, position: { x: 0, y: 100 }, elevation: 0, segments: [1] }], removed: [], modified: [] },
        segments: { added: [{ id: 1, start: 1, end: 2, c1: { x: 0, y: 33 }, c2: { x: 0, y: 67 }, crossSectionId: 'collector-4' }], removed: [], modified: [] } },
      'forward',
    );
    const before = net2.getSegment(1)! as RoadSegment;
    net2.applyChangeset({ nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before, after: { ...before, crossSectionId: id } }] } }, 'forward');
    expect(net2.querySegments({ minX: 28, minY: 40, maxX: 29, maxY: 41 })).toEqual([1]);
    const other = new RoadNetwork();
    expect(() => other.registerCrossSection(a)).not.toThrow();
  });
});

describe('组合横断面的存档', () => {
  it('只写被路段引用的组合横断面；读档后逐位相同', () => {
    const { net } = mainAndSideRoads(3);
    // 规划预览查过、但没有路段用的组合横断面不写进存档
    net.getCrossSection(combinedSectionId(MAIN_AND_SIDES, [9, 9]));
    const json = net.toJSON();
    expect(json.crossSections.map((c) => c.id)).toEqual(['combo:local-oneway-2~r|3|collector-4|3|local-oneway-2']);
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(json)));
    expect(back.toJSON()).toEqual(json);
    expect(validateNetwork(back)).toEqual([]);
  });

  it('撤销修出组合路段的修改后，路网内容与修改前相同', () => {
    const { net } = mainAndSideRoads(3);
    const fresh = new RoadNetwork();
    const before = fresh.contentJSON();
    const undo = new UndoStack(fresh);
    undo.execute('修路', {
      nodes: { added: net.nodeIds().map((id) => cloneNode(net.getNode(id)! as RoadNode)), removed: [], modified: [] },
      segments: { added: net.segmentIds().map((id) => cloneSegment(net.getSegment(id)! as RoadSegment)), removed: [], modified: [] },
    });
    expect(fresh.contentJSON().crossSections).toHaveLength(1);
    undo.undo();
    expect(fresh.contentJSON()).toEqual(before);
  });
});
