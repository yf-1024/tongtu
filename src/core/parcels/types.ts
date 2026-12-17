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

/**
 * 标记点：所在地块的规划数据。没有标记点的地块是未规划的地块。
 * 用地性质、指标、排法、门由后续任务（#586、#588）加字段；复制标记点时除 id 和 position 外的字段原样复制。
 */
export interface ParcelMarker {
  readonly id: ParcelMarkerId;
  readonly position: Vec2;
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
