import { describe, expect, it } from 'vitest';
import { crossSectionInfo } from '../app/crossSectionInfo';
import { PANEL_CROSS_SECTIONS } from '../core/network/crossSections';
import { cardForTab, roadCardGroups } from './roadPanelCards';

const sections = PANEL_CROSS_SECTIONS.map(crossSectionInfo);

describe('道路面板分组', () => {
  it('每个分类一组、不显示组名；快速路列单幅预设和主路预设，只留给旧存档的预设不显示', () => {
    const groups = roadCardGroups(sections, 'expressway');
    expect(groups.map((g) => g.title)).toEqual([null]);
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
