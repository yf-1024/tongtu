import { MAIN_SIDE_PRESETS } from '../core/network/combinedSection';
import { isMotorUse, laneInfos, PANEL_CROSS_SECTIONS, totalWidth, widthCells } from '../core/network/crossSections';
import { isCustomSectionId } from '../core/network/customSection';
import type { CrossSection } from '../core/network/types';
import { COLORS, cssColor, elementLook } from '../render/roads/palette';
import { ROAD_CLASS_NAMES } from '../ui/roadClassNames';
import type { CrossSectionInfo } from '../ui/store';

/** 道路子面板卡片要显示的数据；示意条颜色取自道路渲染的调色板。name 给主辅路预设用：组合横断面自己的名称只写条数。 */
export function crossSectionInfo(cs: CrossSection, name = cs.name): CrossSectionInfo {
  const width = totalWidth(cs);
  const els = cs.elements;
  return {
    id: cs.id,
    name,
    fullName: `${ROAD_CLASS_NAMES[cs.roadClass]} · ${name}`,
    roadClass: cs.roadClass,
    width,
    // 单幅快速路、匝道可以是半格宽（1.5 格），双幅卡片翻倍后是整格
    cells: widthCells(cs),
    speedLimitKmh: cs.speedLimitKmh,
    lanes: laneInfos(cs).filter((l) => isMotorUse(l.use)).length,
    strip: els.map((e, i) => {
      const prev = i > 0 ? els[i - 1]! : null;
      // 相邻车道之间的标线：对向为黄色，同向为白色（与 core 的标线规则一致）
      let divider: string | null = null;
      if (prev?.kind === 'lane' && e.kind === 'lane') {
        divider = cssColor(prev.direction !== e.direction ? COLORS.yellow : COLORS.white);
      }
      return { width: e.width, color: cssColor(elementLook(e).color), divider };
    }),
  };
}

/** 修路面板的全部卡片：面板预设、主辅路预设，再加存档里玩家自己的预设（custom-N，按 id 的注册顺序）。lookup 要能构建组合横断面（RoadNetwork.getCrossSection）。 */
export function panelCardInfos(lookup: (id: string) => CrossSection | undefined, custom: readonly CrossSection[] = []): CrossSectionInfo[] {
  return [
    ...PANEL_CROSS_SECTIONS.map((cs) => crossSectionInfo(cs)),
    ...MAIN_SIDE_PRESETS.map((p) => ({ ...crossSectionInfo(lookup(p.id)!, p.name), speedLimitKmh: p.speedLimitKmh })),
    ...custom.filter((cs) => isCustomSectionId(cs.id)).map((cs) => crossSectionInfo(cs)),
  ];
}
