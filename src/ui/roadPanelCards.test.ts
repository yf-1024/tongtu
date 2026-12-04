import { describe, expect, it } from 'vitest';
import { panelCardInfos } from '../app/crossSectionInfo';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { cardForTab, roadCardGroups } from './roadPanelCards';

const net = new RoadNetwork();
const sections = panelCardInfos((id) => net.getCrossSection(id));

describe('道路面板分组', () => {
  it('单条路一组、不显示组名，主辅路另成一组；快速路列单幅预设和主路预设，只留给旧存档的预设不显示', () => {
    const groups = roadCardGroups(sections, 'expressway');
    expect(groups.map((g) => g.title)).toEqual([null, '主辅路']);
    expect(groups[0]!.cards.map((c) => [c.crossSectionId, c.info.cells])).toEqual([
      ['expressway-1way-2-12m', 1.5],
      ['expressway-1way-3', 2],
      ['expressway-1way-4-20m', 2.5],
      ['expressway-main-6', 4],
    ]);
    for (const legacy of ['expressway-6', 'expressway-1way-2', 'expressway-1way-4']) {
      expect(groups.flatMap((g) => g.cards).some((c) => c.crossSectionId === legacy)).toBe(false);
    }
  });

  it('主辅路一组：每种主路横断面一张，名称写主辅路，次干路、主干路、快速路标签下才有', () => {
    const names = (rc: 'collector' | 'arterial' | 'expressway') => roadCardGroups(sections, rc).find((g) => g.title === '主辅路')!.cards.map((c) => c.info.name);
    expect(names('collector')).toEqual(['主辅路 4 车道']);
    expect(names('arterial')).toEqual(['主辅路 6 车道', '主辅路 6 车道 · 中央护栏', '主辅路 8 车道']);
    expect(names('expressway')).toEqual(['主辅路 6 车道']);
    // 卡片上的限速是主路的
    expect(roadCardGroups(sections, 'expressway').find((g) => g.title === '主辅路')!.cards[0]!.info.speedLimitKmh).toBe(80);
    for (const rc of ['local', 'highway', 'ramp'] as const) expect(roadCardGroups(sections, rc).some((g) => g.title === '主辅路')).toBe(false);
  });

  it('匝道分匝道、集散车道两组；其他分类一组，不显示组名', () => {
    expect(roadCardGroups(sections, 'ramp').map((g) => [g.title, g.cards.map((c) => c.crossSectionId)])).toEqual([
      ['匝道', ['ramp-1-8m', 'ramp-2-12m']],
      ['集散车道', ['cd-1', 'cd-2']],
    ]);
    expect(roadCardGroups(sections, 'local')[0]!.title).toBeNull();
  });
});

describe('切换标签选中的卡片', () => {
  it('没用过时选第一张，用过时选上次用的；选中的横断面一定是这个分类里的卡片', () => {
    const first = cardForTab(sections, 'collector', undefined)!;
    expect(sections.find((c) => c.id === first)?.roadClass).toBe('collector');
    expect(roadCardGroups(sections, 'collector')[0]!.cards[0]!.crossSectionId).toBe(first);
    const last = roadCardGroups(sections, 'arterial')[0]!.cards.at(-1)!;
    expect(cardForTab(sections, 'arterial', last.crossSectionId)).toBe(last.crossSectionId);
    expect(cardForTab(sections, 'expressway', undefined)).toBe('expressway-1way-2-12m');
  });
});
