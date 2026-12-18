import { DoorPlanner } from '../../core/parcels/doors';
import { LAYOUT_NAMES, LAYOUTS } from '../../core/parcels/layouts';
import { type MassDoor, planMassing } from '../../core/parcels/massing';
import { roadKeepOuts } from '../../core/parcels/roadKeepOut';
import { planSetParcelLayout } from '../../core/parcels/operations';
import type { Layout, ParcelMarkerId } from '../../core/parcels/types';
import { round } from '../laneStats';
import type { ActionDef, QueryDef } from '../types';

// 地块的排法（docs/design/zoning.md"指标和建筑"）：改排法，和读每个已规划地块排出的楼、容积率、密度。

export const setParcelLayoutAction: ActionDef<{ id: number; layout: Layout | 'default' }> = {
  name: 'setParcelLayout',
  title: '改地块排法',
  params: {
    type: 'object',
    description: '改一个已规划地块的排法；楼栋、内部路、花园、配套按新排法重排',
    fields: {
      id: { type: 'integer', min: 1, description: '标记点 id（parcels 查询的 markers）' },
      layout: { type: 'enum', values: [...LAYOUTS, 'default'], description: '排法', valueNotes: { rows: LAYOUT_NAMES.rows, courtyard: LAYOUT_NAMES.courtyard, points: LAYOUT_NAMES.points, default: '按性质和档取默认' } },
    },
  },
  returns: '无；用 parcelMassing 查询看排出的结果',
  plan: (world, a) => {
    if (!world.parcels) return { ok: false, errors: ['没有地块：这个会话没有接地块缓存'] };
    const r = planSetParcelLayout(world.parcels, a.id, a.layout === 'default' ? null : a.layout);
    return r.ok ? { ok: true, changeset: r.changeset, warnings: [] } : r;
  },
};

export interface ParcelMassingResult {
  readonly parcels: readonly {
    readonly marker: ParcelMarkerId;
    readonly layout: Layout;
    readonly area: number;
    readonly targetFloorArea: number;
    readonly floorArea: number;
    readonly far: number;
    readonly coverage: number;
    readonly maxHeight: number;
    readonly buildings: readonly { readonly kind: string; readonly service: string | null; readonly x: number; readonly y: number; readonly width: number; readonly depth: number; readonly angle: number; readonly floors: number; readonly height: number }[];
    readonly gardens: number;
    readonly roads: number;
  }[];
}

export const parcelMassingQuery: QueryDef<Record<string, never>, ParcelMassingResult> = {
  name: 'parcelMassing',
  title: '读每个已规划地块排出的体块建筑：楼栋、实际容积率和建筑密度',
  params: { type: 'object', description: '无参数', fields: {} },
  returns:
    '{ parcels }：每个已规划地块 marker、layout（rows 行列式、courtyard 围合式、points 点式）、area、targetFloorArea（容积率 × 面积）、floorArea（排出的）、far（实际容积率）、' +
    'coverage（建筑密度）、maxHeight、buildings（kind、service 配套种类 community 社区服务站 / kindergarten 幼儿园 / null、shop 是否临街底层商店（开了沿街底商）、x、y 中心、width 长、depth 进深、angle 长边方向弧度、floors、height 米）、gardens、roads 的个数。',
  run({ parcels, geometry }) {
    if (!parcels) throw new Error('没有地块：这个会话没有接地块缓存');
    return {
      parcels: new DoorPlanner(parcels, geometry).all().map(({ parcel, marker, doors, shopEdges, frontage }) => {
        const massDoors: MassDoor[] = doors.map((d) => ({ kind: d.kind, point: d.point, outward: d.outward }));
        const m = planMassing(parcel, marker, massDoors, shopEdges, roadKeepOuts(parcels.network, geometry, parcel.bounds), frontage);
        return {
          marker: marker.id,
          layout: m.layout,
          area: round(parcel.area, 1),
          targetFloorArea: round(m.stats.targetArea, 0),
          floorArea: round(m.stats.floorArea, 0),
          far: round(m.stats.far, 3),
          coverage: round(m.stats.coverage, 3),
          maxHeight: round(m.stats.maxHeight, 1),
          buildings: m.buildings.map((b) => ({
            kind: b.kind,
            service: b.service ?? null,
            shop: b.shop === true,
            x: round(b.center.x, 1),
            y: round(b.center.y, 1),
            width: round(b.width, 1),
            depth: round(b.depth, 1),
            angle: round(b.angle, 3),
            floors: b.floors,
            height: round(b.height, 1),
          })),
          gardens: m.gardens.length,
          roads: m.roads.length,
        };
      }),
    };
  },
};
