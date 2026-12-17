import { DEFAULT_COMMERCIAL_SHARE, type IntensitySpec } from '../core/parcels/landUse';
import type { Intensity, LandUse, ParcelMarker } from '../core/parcels/types';

// 区划工具推给面板的数据。

/** 画笔：选中的用地性质（'none' 是清除规划）、强度档和商住混合的商业占比。use 为 null 时不在刷用地。 */
export interface ZoningBrush {
  readonly use: LandUse | 'none' | null;
  readonly intensity: Intensity;
  readonly commercialShare: number;
}

/** 改画笔：性质、档；shareDelta 是商业占比在当前值上的加减。 */
export type ZoningBrushPatch = Partial<Omit<ZoningBrush, 'commercialShare'>> & { readonly shareDelta?: number };

/** 选中地块的读数（面板用）。 */
export interface SelectedParcelInfo {
  readonly area: number;
  /** 未规划时为 null。 */
  readonly marker: ParcelMarker | null;
  readonly spec: IntensitySpec | null;
  readonly floorArea: { readonly total: number; readonly commercial: number; readonly residential: number } | null;
  readonly warnings: readonly string[];
}

export interface ZoningPanelInfo {
  readonly brush: ZoningBrush;
  readonly selected: SelectedParcelInfo | null;
}

export const EMPTY_ZONING_PANEL: ZoningPanelInfo = { brush: { use: null, intensity: 'mid', commercialShare: DEFAULT_COMMERCIAL_SHARE }, selected: null };
