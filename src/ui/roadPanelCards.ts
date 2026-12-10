import { isCombinedSectionId } from '../core/network/combinedSection';
import { isCollectorSection } from '../core/network/crossSections';
import { CUSTOM_ROAD_CLASSES, isCustomSectionId } from '../core/network/customSection';
import type { RoadClass } from '../core/network/types';
import type { CrossSectionInfo } from './store';

/** 道路子面板的一张横断面卡片。 */
export interface RoadCardEntry {
  readonly key: string;
  readonly crossSectionId: string;
  readonly info: CrossSectionInfo;
}

/** 卡片分组；title 为 null 时不显示组名。 */
export interface RoadCardGroup {
  readonly title: string | null;
  readonly cards: readonly RoadCardEntry[];
}

/** 玩家自己的预设那一组的组名。 */
export const MY_PRESETS_TITLE = '我的预设';

/** 某个分类标签页里的卡片：单条路一组（不显示组名），有主辅路预设时再加"主辅路"一组；支路、次干路、主干路最后还有"我的预设"一组；匝道分成"匝道""集散车道"两组。 */
export function roadCardGroups(sections: readonly CrossSectionInfo[], roadClass: RoadClass): RoadCardGroup[] {
  const inClass = sections.filter((c) => c.roadClass === roadClass);
  const cards = (list: readonly CrossSectionInfo[]) => list.map((info) => ({ key: info.id, crossSectionId: info.id, info }));
  if (roadClass === 'ramp') {
    const collector = inClass.filter((c) => isCollectorSection(c.id));
    const ramps = inClass.filter((c) => !isCollectorSection(c.id));
    return [
      ...(ramps.length ? [{ title: '匝道', cards: cards(ramps) }] : []),
      ...(collector.length ? [{ title: '集散车道', cards: cards(collector) }] : []),
    ];
  }
  const single = inClass.filter((c) => !isCombinedSectionId(c.id) && !isCustomSectionId(c.id));
  const mainSide = inClass.filter((c) => isCombinedSectionId(c.id));
  const mine = inClass.filter((c) => isCustomSectionId(c.id));
  return [
    ...(single.length ? [{ title: null, cards: cards(single) }] : []),
    ...(mainSide.length ? [{ title: '主辅路', cards: cards(mainSide) }] : []),
    // 能自定义的分类始终有这一组（卡片可以是空的），新建按钮放在组里
    ...(CUSTOM_ROAD_CLASSES.includes(roadClass) ? [{ title: MY_PRESETS_TITLE, cards: cards(mine) }] : []),
  ];
}

/** 切换到 roadClass 标签时该选中的卡片：这个分类上次用过的，没用过就是第一张；分类里没有卡片时为 null。 */
export function cardForTab(sections: readonly CrossSectionInfo[], roadClass: RoadClass, lastUsed: string | undefined): string | null {
  if (lastUsed) return lastUsed;
  return roadCardGroups(sections, roadClass)[0]?.cards[0]?.crossSectionId ?? null;
}
