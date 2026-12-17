import { DEFAULT_COMMERCIAL_SHARE, type IntensitySpec } from '../core/parcels/landUse';
import type { RoadClass } from '../core/network/types';
import type { DoorKind, Intensity, LandUse, ParcelFacility, ParcelMarker } from '../core/parcels/types';

// 区划工具推给面板的数据。

/** 画笔：选中的用地性质（'none' 是清除规划）、强度档和商住混合的商业占比。use 为 null 时不在刷用地。 */
export interface ZoningBrush {
  readonly use: LandUse | 'none' | null;
  readonly intensity: Intensity;
  readonly commercialShare: number;
  /** 拿着设施画笔：点地块里的位置放设施；此时 use 为 null。 */
  readonly facility: ParcelFacility | null;
}

/** 改画笔：性质、档；shareDelta 是商业占比在当前值上的加减。 */
export type ZoningBrushPatch = Partial<Omit<ZoningBrush, 'commercialShare'>> & { readonly shareDelta?: number };

/** 选中地块的读数（面板用）。 */
export interface SelectedParcelInfo {
  readonly area: number;
  /** 未规划时为 null。 */
  readonly marker: ParcelMarker | null;
  readonly spec: IntensitySpec | null;
  readonly floorArea: { readonly total: number; readonly commercial: number; readonly residential: number; readonly shop: number } | null;
  /** 临次干路、支路的红线长度（米），沿街底商的面积按它算。 */
  readonly shopFrontage: number;
  readonly warnings: readonly string[];
  /** 地块的门：种类、所临道路等级、是否自动开的；kind 为 'road' 是断头路成的门。 */
  readonly doors: readonly { readonly kind: DoorKind | 'road'; readonly roadClass: RoadClass; readonly auto: boolean }[];
  /** 车行门离路口不够远的提示（CJJ 152 第 4.2.17 条）。 */
  readonly doorWarnings: readonly string[];
}

export interface ZoningPanelInfo {
  readonly brush: ZoningBrush;
  readonly selected: SelectedParcelInfo | null;
}

export const EMPTY_ZONING_PANEL: ZoningPanelInfo = { brush: { use: null, intensity: 'mid', commercialShare: DEFAULT_COMMERCIAL_SHARE, facility: null }, selected: null };
