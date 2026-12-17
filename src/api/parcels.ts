import { DoorPlanner } from '../core/parcels/doors';
import { floorArea } from '../core/parcels/landUse';
import type { Intensity, LandUse, ParcelFacility, ParcelMarkerId, SplitLineId } from '../core/parcels/types';
import { round } from './laneStats';
import type { QueryDef } from './types';

export interface ParcelRow {
  /** 所在街坊的 key。 */
  readonly block: string;
  /** 在街坊里的序号（按包围盒左下角排序）。 */
  readonly index: number;
  /** 扣除洞以后的面积（米²）。 */
  readonly area: number;
  /** 生效的标记点；未规划的地块为 null。 */
  readonly marker: ParcelMarkerId | null;
  /** 用地性质；未规划为 null。 */
  readonly use: LandUse | null;
  /** 地上建筑面积（米²）：面积 × 容积率；未规划为 0。 */
  readonly floorArea: number;
  /** 其中商业建筑面积（米²）：商业、商住混合的商业部分，加上沿街底商；未规划为 0。 */
  readonly commercialFloorArea: number;
  /** 设施种类和规模档（use 为 public 时有）；供按种类找目的地。 */
  readonly facility: ParcelFacility | null;
  /** 开了沿街底商。 */
  readonly shops: boolean;
  /** 地块内部的一个点（米）。 */
  readonly point: { readonly x: number; readonly y: number };
  readonly bounds: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
}

export interface ParcelsResult {
  readonly count: number;
  /** 全部地块的面积之和（米²）。 */
  readonly totalArea: number;
  readonly items: readonly ParcelRow[];
  readonly splitLines: readonly { readonly id: SplitLineId; readonly points: readonly { readonly x: number; readonly y: number }[] }[];
  readonly markers: readonly {
    readonly id: ParcelMarkerId;
    readonly x: number;
    readonly y: number;
    readonly use: LandUse;
    readonly intensity: Intensity;
    readonly far: number;
    readonly height: number;
    readonly commercialShare?: number;
    readonly facility?: ParcelFacility;
    readonly shops?: boolean;
  }[];
}

export const parcelsQuery: QueryDef<Record<string, never>, ParcelsResult> = {
  name: 'parcels',
  title: '读全部地块（街坊被切分线切开的各块）、切分线和标记点',
  params: { type: 'object', description: '无参数', fields: {} },
  returns:
    '{ count, totalArea（米²）, items, splitLines, markers }。items 按街坊 key、再按序号排列，每项：block（街坊 key）、index（街坊内序号）、area（米²）、' +
    'marker（生效的标记点 id，未规划为 null）、use（用地性质，未规划为 null；public 是设施）、floorArea（地上建筑面积 米²）、commercialFloorArea（其中商业，含沿街底商）、facility（设施 { kind: primary/middle/hospital/government/police/fire, scale: 规模档 id }，不是设施为 null）、shops（是否开了沿街底商）、point（地块内部一点）、bounds。splitLines：id、points（存档里的折线，伸进路面的部分不起作用）。markers：id、x、y、use、intensity（low/mid/high）、far（容积率）、height（限高 米）、commercialShare（商住混合的商业占比）、facility、shops。',
  run({ parcels, geometry }) {
    if (!parcels) throw new Error('没有地块：这个会话没有接地块缓存');
    const planner = new DoorPlanner(parcels, geometry);
    const items = parcels.all().map((p): ParcelRow => {
      const m = parcels.markersIn(p)[0];
      const area = m ? floorArea(m, p.area, m.shops ? planner.shopFrontage(p) : 0) : null;
      return {
        block: p.blockKey,
        index: p.index,
        area: round(p.area, 1),
        marker: m?.id ?? null,
        use: m?.use ?? null,
        floorArea: area ? round(area.total, 0) : 0,
        commercialFloorArea: area ? round(area.commercial, 0) : 0,
        facility: m?.facility ?? null,
        shops: m?.shops === true,
        point: { x: round(p.point.x, 2), y: round(p.point.y, 2) },
        bounds: { minX: round(p.bounds.minX, 1), minY: round(p.bounds.minY, 1), maxX: round(p.bounds.maxX, 1), maxY: round(p.bounds.maxY, 1) },
      };
    });
    const data = parcels.network.parcelData;
    return {
      count: items.length,
      totalArea: round(items.reduce((s, p) => s + p.area, 0), 1),
      items,
      splitLines: data.splitLines().map((l) => ({ id: l.id, points: l.points.map((q) => ({ x: round(q.x, 2), y: round(q.y, 2) })) })),
      markers: data.markers().map(({ id, position, ...plan }) => ({ id, x: round(position.x, 2), y: round(position.y, 2), ...plan })),
    };
  },
};
