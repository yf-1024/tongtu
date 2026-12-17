import type { Intensity, LandUse, Layout } from './types';

// 排法的名称和默认值（docs/design/zoning.md"指标和建筑"）。

export const LAYOUTS: readonly Layout[] = ['rows', 'courtyard', 'points'];

export const LAYOUT_NAMES: Readonly<Record<Layout, string>> = { rows: '行列式', courtyard: '围合式', points: '点式' };

/** 没选排法时的默认：居住低档行列、中档围合、高档点式；商业围合；办公点式；工业行列；商住混合围合。 */
export function defaultLayout(use: LandUse, intensity: Intensity): Layout {
  if (use === 'residential') return intensity === 'low' ? 'rows' : intensity === 'mid' ? 'courtyard' : 'points';
  if (use === 'office') return 'points';
  if (use === 'industrial') return 'rows';
  return 'courtyard';
}
