import type { RoadClass } from '../core/network/types';

/** 道路分类的中文名（国标道路等级加匝道）。横断面的 name 只写变体名，单独提到时用"分类名 · 变体名"。 */
export const ROAD_CLASS_NAMES: Readonly<Record<RoadClass, string>> = {
  local: '支路',
  collector: '次干路',
  arterial: '主干路',
  expressway: '快速路',
  highway: '高速公路',
  ramp: '匝道',
};
