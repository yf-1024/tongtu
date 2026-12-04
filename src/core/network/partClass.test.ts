import { describe, expect, it } from 'vitest';
import { combinedSplitNet } from '../testing/combined';
import { approachRoadClass, lengthRange } from './approachRules';
import { laneInfos } from './crossSections';
import { laneRoadClassesOf } from './segmentSpeed';

// 组合路段按幅判断道路等级（#187）：快速路主路加单行辅路。

const GROUP = [
  { crossSectionId: 'local-oneway-2', reversed: true },
  { crossSectionId: 'expressway-main-6', reversed: false },
  { crossSectionId: 'local-oneway-2', reversed: false },
] as const;

describe('组合路段每条车道的道路等级', () => {
  const { net, trunk } = combinedSplitNet(GROUP, [3, 3]);
  const seg = net.getSegment(trunk)!;

  it('组合横断面整体取最高的一幅，每条车道取所在幅的等级', () => {
    expect(net.getCrossSection(seg.crossSectionId)!.roadClass).toBe('expressway');
    const classes = laneRoadClassesOf(net, seg)!;
    expect(classes).toHaveLength(laneInfos(net.getCrossSection(seg.crossSectionId)!).length);
    expect(classes.filter((c) => c === 'expressway')).toHaveLength(6);
    expect(classes.filter((c) => c === 'local')).toHaveLength(6);
  });

  it('不是组合路段时没有逐车道等级', () => {
    const plain = combinedSplitNet(GROUP, [3, 3]).net.getSegment(10)!;
    expect(laneRoadClassesOf(net, plain)).toBeNull();
  });

  it('进口道展宽的规范取新车道旁那一幅的等级：左转在主路一侧，右转在辅路一侧', () => {
    expect(approachRoadClass(net, seg, 'end', 'left')).toBe('expressway');
    expect(approachRoadClass(net, seg, 'end', 'right')).toBe('local');
    expect(lengthRange(approachRoadClass(net, seg, 'end', 'right'))).toEqual(lengthRange('local'));
  });
});
