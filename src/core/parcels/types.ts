import type { Bounds } from '../math/curve';
import type { Vec2 } from '../math/types';

// 地块（docs/design/zoning.md"街坊和地块"）。存档只存切分线和标记点，地块形状由街坊和切分线算出。

export type SplitLineId = number;
export type ParcelMarkerId = number;

/**
 * 切分线：一条折线，按坐标存，不挂在街坊上。只有落在街坊里、两端接到红线或别的切分线的部分起作用；
 * 伸进路面、悬空的部分不切分（拆路留下的中线伸进路口，以后再拆路口两边的路时它会接上）。
 */
export interface SplitLine {
  readonly id: SplitLineId;
  /** 至少两个点，相邻点不重合。 */
  readonly points: readonly Vec2[];
}

/** 用地性质（docs/design/zoning.md"三种放法"）：居住、商业、办公、工业、绿地、商住混合、公共服务（设施，08 类）。 */
export type LandUse = 'residential' | 'commercial' | 'office' | 'industrial' | 'green' | 'mixed' | 'public';
/** 排法：行列式、围合式、点式（docs/design/zoning.md"指标和建筑"）。 */
export type Layout = 'rows' | 'courtyard' | 'points';

/** 设施种类：小学、初中、医院、政务中心、派出所、消防站（docs/design/zoning.md"三种放法"）。 */
export type FacilityKind = 'primary' | 'middle' | 'hospital' | 'government' | 'police' | 'fire';

/** 设施地块上记的设施：种类和规模档 id（core/parcels/facilities.ts 的 FacilityScale.id）。 */
export interface ParcelFacility {
  readonly kind: FacilityKind;
  readonly scale: string;
}
/** 强度档：低、中、高。 */
export type Intensity = 'low' | 'mid' | 'high';

/**
 * 标记点：所在地块的规划数据。没有标记点的地块是未规划的地块。
 * 复制标记点时除 id 和 position 外的字段原样复制；排法、门由后续任务加字段。
 */
export interface ParcelMarker {
  readonly id: ParcelMarkerId;
  readonly position: Vec2;
  readonly use: LandUse;
  readonly intensity: Intensity;
  /** 容积率：选档时取档的上限，玩家可改到档外。 */
  readonly far: number;
  /** 限高（米）。 */
  readonly height: number;
  /** 商业建筑面积占地上建筑面积的比例（0～1），只有商住混合有。 */
  readonly commercialShare?: number;
  /** 设施种类和规模档；用地性质为 public 时必有，其余性质没有。 */
  readonly facility?: ParcelFacility;
  /** 沿街底商：临次干路、支路一侧的楼栋底层是商店（面积计入商业建筑面积）；只有居住、商住混合、办公地块能开。 */
  readonly shops?: boolean;
  /** 玩家拖过的门（按平面点记，落在地块临路的红线上）；没有这个字段时门全部按规则自动开（core/parcels/doors.ts）。 */
  readonly doors?: readonly ParcelDoor[];
  /** 玩家选的排法；没有时按用地性质和强度档取默认（core/parcels/massing.ts 的 defaultLayout）。 */
  readonly layout?: Layout;
}

/** 门的种类：车行门、人行门（docs/design/zoning.md"门"）。 */
export type DoorKind = 'vehicle' | 'pedestrian';

/** 存在标记点上的一个门：种类和平面位置（米）。 */
export interface ParcelDoor {
  readonly kind: DoorKind;
  readonly x: number;
  readonly y: number;
}

/** 一个地块：街坊被切分线切开后的一块。由街坊和切分线算出，不进存档。 */
export interface Parcel {
  /** 所在街坊的 key。 */
  readonly blockKey: string;
  /** 在街坊里的序号（按包围盒左下角排序）；街坊或切分线一变就可能变。 */
  readonly index: number;
  /** 外轮廓：逆时针、首尾不重复。 */
  readonly polygon: readonly Vec2[];
  /** 洞：顺时针。 */
  readonly holes: readonly (readonly Vec2[])[];
  /** 扣除洞以后的面积（米²）。 */
  readonly area: number;
  readonly bounds: Bounds;
  /** 地块内部的一个点（离边界尽量远），新建标记点放在这里。 */
  readonly point: Vec2;
}
