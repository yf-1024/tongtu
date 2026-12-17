import type { NodeId, SegmentId } from '../core/network/types';
import { round } from './laneStats';
import type { QueryDef } from './types';

export interface BlockRow {
  readonly key: string;
  /** 扣除洞以后的面积（米²）。 */
  readonly area: number;
  readonly holes: number;
  readonly corners: readonly NodeId[];
  /** 外轮廓上的路段，逆时针，不重复。 */
  readonly segments: readonly SegmentId[];
  readonly bounds: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
}

export interface BlocksResult {
  readonly count: number;
  /** 全部街坊的面积之和（米²）。 */
  readonly totalArea: number;
  readonly items: readonly BlockRow[];
}

export const blocksQuery: QueryDef<Record<string, never>, BlocksResult> = {
  name: 'blocks',
  title: '读全部街坊（地面道路围合的区域）：数量、面积、边界路段',
  params: { type: 'object', description: '无参数', fields: {} },
  returns:
    '{ count, totalArea（米²）, items }。items 按 key 升序，每项：key（外轮廓上的有向路段，如 "3+,7-"）、area（扣除洞以后，米²）、holes（洞数）、' +
    'corners（角上的路口节点）、segments（外轮廓上的路段，逆时针、不重复）、bounds（外轮廓包围盒，米）。',
  run({ blocks }) {
    if (!blocks) throw new Error('没有街坊：这个会话没有接街坊缓存');
    const items = blocks.blocks().map(
      (b): BlockRow => ({
        key: b.key,
        area: round(b.area, 1),
        holes: b.holes.length,
        corners: b.corners,
        segments: [...new Set(b.boundary.map((e) => e.segmentId))],
        bounds: { minX: round(b.bounds.minX, 1), minY: round(b.bounds.minY, 1), maxX: round(b.bounds.maxX, 1), maxY: round(b.bounds.maxY, 1) },
      }),
    );
    return { count: items.length, totalArea: round(items.reduce((s, b) => s + b.area, 0), 1), items };
  },
};
