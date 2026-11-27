import { isMotorUse, laneInfos, totalWidth, widthCells } from '../core/network/crossSections';
import type { CrossSection } from '../core/network/types';
import { COLORS, cssColor, elementLook } from '../render/roads/palette';
import { ROAD_CLASS_NAMES } from '../ui/roadClassNames';
import type { CrossSectionInfo } from '../ui/store';

/** 道路子面板卡片要显示的数据；示意条颜色取自道路渲染的调色板。 */
export function crossSectionInfo(cs: CrossSection): CrossSectionInfo {
  const width = totalWidth(cs);
  const els = cs.elements;
  return {
    id: cs.id,
    name: cs.name,
    fullName: `${ROAD_CLASS_NAMES[cs.roadClass]} · ${cs.name}`,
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
