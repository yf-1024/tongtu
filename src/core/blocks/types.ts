import type { Bounds } from '../math/curve';
import type { Vec2 } from '../math/types';
import type { NodeId, SegmentId } from '../network/types';

// 街坊识别的输出类型（决策记录"街坊识别"）。
// 街坊是从路网和几何缓存推导出来的缓存，不进存档。

/** 参与围合的道路（地面道路）：两端节点的离地高度绝对值都不超过此值（米）；高架和隧道都不围合。 */
export const GROUND_MAX_HEIGHT = 0.5;

/** 扣除洞以后面积小于此值（1 格²，米²）的面不算街坊。 */
export const MIN_BLOCK_AREA = 64;

/**
 * 平均宽度（2 × 扣除洞以后的面积 / 外轮廓和洞的总周长，米）小于此值的面不算街坊。
 * 双幅路两幅护栏贴合，两幅之间围出的面宽接近 0（弯道上只有毫米到厘米级的缝隙）；8 m × 8 m 的街坊平均宽度是 4 m。
 */
export const MIN_BLOCK_WIDTH = 2;

/**
 * 边界上的一条路段：街坊在这条路段的哪一侧（面向路段 start → end 看的左 / 右）。
 * 沿边界前进的方向是 from → to；外轮廓上逆时针，洞上顺时针（街坊始终在前进方向的左侧）。
 */
export interface BlockBoundaryEdge {
  readonly segmentId: SegmentId;
  readonly side: 'left' | 'right';
  readonly from: NodeId;
  readonly to: NodeId;
}

export interface Block {
  /**
   * 外轮廓上全部有向路段的集合（按路段 id、再按方向排序），形如 "3+,7-,12+"：
   * "+" 表示沿 start → end 方向经过（街坊在路段左侧），"-" 表示反向（在右侧）。
   * 每条有向路段只属于一个面，所以 key 唯一；外轮廓的拓扑不变时 key 不变（洞的变化不改变 key）。
   */
  readonly key: string;
  /**
   * 道路红线围成的外轮廓：逆时针、不自相交，可以是凹多边形，首尾不重复。
   * 从 boundary[0] 那条路段的红线开始（顶点顺序是确定的）；直线上的中间点已删去，弯道保留采样点。
   */
  readonly polygon: readonly Vec2[];
  /** 洞（不连通的内部道路的外轮廓）：顺时针、不自相交，位于外轮廓之内，按洞的 key 排序。 */
  readonly holes: readonly (readonly Vec2[])[];
  /** 与 holes 一一对应：每个洞的边界路段，沿洞的轮廓顺时针排列。 */
  readonly holeBoundaries: readonly (readonly BlockBoundaryEdge[])[];
  /** 洞的 key（格式同 key），与 holes 一一对应。 */
  readonly holeKeys: readonly string[];
  /** 扣除洞以后的面积（米²）。 */
  readonly area: number;
  /** 外轮廓上的路段，逆时针。从 id 最小的有向路段开始；断头路伸进街坊时同一路段出现两次（两侧）。 */
  readonly boundary: readonly BlockBoundaryEdge[];
  /** 外轮廓经过的路口节点（几何类型为 junction 的节点），按 boundary 中第一次经过的顺序，不重复。 */
  readonly corners: readonly NodeId[];
  /** 外轮廓的包围盒。 */
  readonly bounds: Bounds;
}

/** 街坊变更事件：只携带 key，key 按字符串升序。changed = key 不变但内容（形状、洞、面积……）变了。 */
export interface BlockChangeEvent {
  readonly added: string[];
  readonly removed: string[];
  readonly changed: string[];
}

export interface BlockEvents {
  change: BlockChangeEvent;
}
