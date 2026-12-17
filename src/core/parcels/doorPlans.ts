import { type Changeset, emptyChangeset } from '../commands/Changeset';
import type { GeometryCache } from '../geometry/GeometryCache';
import type { Vec2 } from '../math/types';
import { DOOR_SNAP, DoorPlanner, type PlacedDoor } from './doors';
import type { ParcelPlan } from './operations';
import type { ParcelCache } from './ParcelCache';
import type { Parcel, ParcelDoor, ParcelMarker, ParcelMarkerId } from './types';

// 拖门、门恢复自动：只出变更集（改标记点的 doors 字段），提交走撤销栈。

export type DoorMovePlan = { readonly ok: false; readonly errors: readonly string[] } | { readonly ok: true; readonly changeset: Changeset; readonly door: PlacedDoor };

/** 标记点和它生效的地块；标记点不存在或不生效（地块里有 id 更小的标记点、不在地块里）时返回错误原文。 */
function markerParcel(parcels: ParcelCache, id: ParcelMarkerId): { marker: ParcelMarker; parcel: Parcel } | string {
  const marker = parcels.network.parcelData.getMarker(id);
  if (!marker) return `标记点 ${id} 不存在`;
  const parcel = parcels.parcelAt(marker.position);
  if (!parcel || parcels.markersIn(parcel)[0]?.id !== id) return `标记点 ${id} 不在生效的地块上`;
  return { marker, parcel };
}

/**
 * 把地块的第 index 个门拖到 p 附近：落到地块临路的红线上离 p 最近、能开这种门的点（DOOR_SNAP 以内）。
 * 提交后这个地块全部门都按平面点记在标记点上。离路口太近只提示（返回的 door 带检查结果），不拒绝。
 */
export function planMoveDoor(parcels: ParcelCache, geometry: GeometryCache, markerId: ParcelMarkerId, index: number, p: Vec2): DoorMovePlan {
  const at = markerParcel(parcels, markerId);
  if (typeof at === 'string') return fail(at);
  const planner = new DoorPlanner(parcels, geometry);
  const doors = planner.of(at.parcel)!.doors;
  const target = doors[index];
  if (!target) return fail(`地块没有第 ${index} 个门（共 ${doors.length} 个）`);
  if (target.kind === 'road') return fail('断头路成的门随路走，改路即可');
  const placed = planner.place(at.parcel, target.kind, p, DOOR_SNAP);
  if (!placed) return fail(target.kind === 'vehicle' ? '车行门要开在地块临支路或次干路的红线上（主干路不开车行门）' : '人行门要开在地块临路的红线上');
  const stored: ParcelDoor[] = [];
  doors.forEach((d, i) => {
    if (d.kind === 'road') return;
    const q = i === index ? placed.point : d.point;
    stored.push({ kind: d.kind, x: q.x, y: q.y });
  });
  const after: ParcelMarker = { ...at.marker, doors: stored };
  return { ok: true, changeset: { ...emptyChangeset(), parcelMarkers: { added: [], removed: [], modified: [{ before: at.marker, after }] } }, door: placed };
}

/** 地块的门恢复按规则自动开：去掉标记点上存的门。 */
export function planResetDoors(parcels: ParcelCache, markerId: ParcelMarkerId): ParcelPlan {
  const at = markerParcel(parcels, markerId);
  if (typeof at === 'string') return fail(at);
  const { doors, ...rest } = at.marker;
  if (!doors) return fail('这个地块的门已经是自动开的');
  return { ok: true, changeset: { ...emptyChangeset(), parcelMarkers: { added: [], removed: [], modified: [{ before: at.marker, after: rest }] } } };
}

function fail(message: string): ParcelPlan & { ok: false } {
  return { ok: false, errors: [message] };
}
