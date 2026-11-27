import { describe, expect, it } from 'vitest';
import { cloneNode, cloneSegment } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { mainAndSideRoads } from '../testing/combined';
import { canCombine, combineSections, combinedSectionId, parseCombinedSectionId, partOffsets } from './combinedSection';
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

  it('间距 0 时分隔带只有两侧人行道宽', () => {
    const cs = combineSections(lookup, MAIN_AND_SIDES, [0, 0])!;
    expect(cs.elements.filter((e) => e.kind === 'median').map((e) => e.width)).toEqual([5.5, 5.5]);
  });

  it('快速路、匝道、组合横断面本身不能合；格式不对的 id 读不回', () => {
    expect(canCombine(lookup('expressway-1way-3')!)).toBe(false);
    expect(canCombine(lookup('ramp-1-8m')!)).toBe(false);
    expect(combineSections(lookup, [MAIN_AND_SIDES[1]!, { crossSectionId: 'expressway-1way-3', reversed: false }], [0])).toBeNull();
    expect(combineSections(lookup, [MAIN_AND_SIDES[1]!, { crossSectionId: 'no-such', reversed: false }], [0])).toBeNull();
    const id = combinedSectionId(MAIN_AND_SIDES, [1, 1]);
    expect(canCombine(lookup(id)!)).toBe(false);
    for (const bad of ['combo:', 'combo:collector-4', 'combo:collector-4|x|local-2', 'combo:collector-4|-1|local-2', 'combo:collector-4|1|', 'combo:collector-4|3.0|local-2', 'combo:collector-4|03|local-2']) {
      expect(parseCombinedSectionId(bad)).toBeNull();
    }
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
