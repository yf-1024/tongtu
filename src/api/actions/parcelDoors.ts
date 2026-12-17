import { planMoveDoor, planResetDoors } from '../../core/parcels/doorPlans';
import { DoorPlanner, doorWarnings, type PlacedDoor } from '../../core/parcels/doors';
import type { ParcelMarkerId } from '../../core/parcels/types';
import { round } from '../laneStats';
import type { ActionDef, QueryDef } from '../types';

// 地块的门（docs/design/zoning.md"门"）：拖门、恢复自动开门，和读全部已规划地块的门。门存在标记点上，修改走撤销栈。

export const moveParcelDoorAction: ActionDef<{ marker: number; door: number; x: number; y: number }> = {
  name: 'moveParcelDoor',
  title: '拖门',
  params: {
    type: 'object',
    description: '把地块的一个门挪到 (x, y) 附近：落在地块临路红线上离它最近、能开这种门的点（15 m 以内）；提交后这个地块的门都存在标记点上',
    fields: {
      marker: { type: 'integer', min: 1, description: '地块的标记点 id（parcelDoors 查询的 marker）' },
      door: { type: 'integer', min: 0, description: '门的序号（parcelDoors 查询 doors 的下标）；断头路成的门不能拖' },
      x: { type: 'number', unit: '米', description: '向东为正' },
      y: { type: 'number', unit: '米', description: '向北为正' },
    },
  },
  returns: 'warnings：车行门离路口停止线不够 CJJ 152 第 4.2.17 条要求时的提示（不拒绝）；extra.point 是落下的位置',
  plan: (world, a) => {
    if (!world.parcels) return { ok: false, errors: ['没有地块：这个会话没有接地块缓存'] };
    const r = planMoveDoor(world.parcels, world.geometry, a.marker, a.door, a);
    if (!r.ok) return r;
    return { ok: true, changeset: r.changeset, warnings: doorWarnings(r.door), extra: { point: { x: round(r.door.point.x, 2), y: round(r.door.point.y, 2) } } };
  },
};

export const resetParcelDoorsAction: ActionDef<{ marker: number }> = {
  name: 'resetParcelDoors',
  title: '门恢复自动',
  params: { type: 'object', description: '去掉标记点上存的门，地块的门按规则重新自动开', fields: { marker: { type: 'integer', min: 1, description: '地块的标记点 id' } } },
  returns: '无',
  plan: (world, a) => {
    if (!world.parcels) return { ok: false, errors: ['没有地块：这个会话没有接地块缓存'] };
    const r = planResetDoors(world.parcels, a.marker);
    return r.ok ? { ok: true, changeset: r.changeset, warnings: [] } : r;
  },
};

export interface DoorRow {
  readonly kind: PlacedDoor['kind'];
  readonly x: number;
  readonly y: number;
  readonly segment: number;
  readonly direction: PlacedDoor['direction'];
  readonly roadClass: PlacedDoor['roadClass'];
  readonly auto: boolean;
  readonly node: number | null;
  readonly checks: readonly { readonly node: number; readonly distance: number; readonly required: number }[];
  readonly warnings: readonly string[];
}

export interface ParcelDoorsResult {
  readonly parcels: readonly { readonly marker: ParcelMarkerId; readonly block: string; readonly index: number; readonly doors: readonly DoorRow[] }[];
}

export const parcelDoorsQuery: QueryDef<Record<string, never>, ParcelDoorsResult> = {
  name: 'parcelDoors',
  title: '读全部已规划地块的门：位置、临哪条路、离路口的距离检查',
  params: { type: 'object', description: '无参数', fields: {} },
  returns:
    '{ parcels }：每个已规划地块 marker（标记点 id）、block、index 和 doors。每个门：kind（vehicle 车行门、pedestrian 人行门、road 断头路成的门）、x、y（红线上的点；road 是断头端点）、' +
    'segment、direction（门一侧的行驶方向：车只从这个方向的最右车道汇入、驶离）、roadClass、auto（按规则自动开的）、node（road 的断头节点，其余 null）、' +
    'checks（车行门两侧最近的平面路口：node、distance 到停止线的米数、required 规范要求）、warnings（不满足要求的提示）。车行门在 doors 查询里的 key 是"marker:下标"。',
  run({ parcels, geometry }) {
    if (!parcels) throw new Error('没有地块：这个会话没有接地块缓存');
    return {
      parcels: new DoorPlanner(parcels, geometry).all().map((p) => ({
        marker: p.marker.id,
        block: p.parcel.blockKey,
        index: p.parcel.index,
        doors: p.doors.map(
          (d): DoorRow => ({
            kind: d.kind,
            x: round(d.point.x, 2),
            y: round(d.point.y, 2),
            segment: d.segment,
            direction: d.direction,
            roadClass: d.roadClass,
            auto: d.auto,
            node: d.node ?? null,
            checks: d.checks.map((c) => ({ node: c.node, distance: round(c.distance, 1), required: c.required })),
            warnings: doorWarnings(d),
          }),
        ),
      })),
    };
  },
};
