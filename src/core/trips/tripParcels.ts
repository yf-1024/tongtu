import { floorArea } from '../parcels/landUse';
import type { ParcelDoors } from '../parcels/doors';
import type { FacilityKind, ParcelMarker } from '../parcels/types';
import type { TripKind } from './tripModel';

// 地块出行计划（docs/design/trips.md）：把已规划的地块整理成模拟需要的数据，随地块修改同步给模拟（Simulation.syncTripParcels）。
// 一个地块一项；商住混合拆成居住、商业两项，共用同一个门。

/** 出行计划里的一项：一块有出行的建筑面积和它的门。 */
export interface TripParcel {
  /** 标记点 id；商住混合的两项共用同一个 id（互相不当目的地）。 */
  readonly parcel: number;
  readonly kind: TripKind;
  /** 这一项的地上建筑面积（米²）。 */
  readonly area: number;
  /** 地块内部一点，估算距离用。 */
  readonly x: number;
  readonly y: number;
  /** 地块用地面积（米²）：被修路切小时变小，地块事件据此判断"被切开"。 */
  readonly landArea: number;
  /** 车行门的 key（"标记点 id:vehicle"，对应 Simulation.syncDoors 的门）；没有车行门时为 null。 */
  readonly doorKey: string | null;
  /** 断头路成的门：断头节点；没有时为 null。 */
  readonly roadNode: number | null;
  /** 人行门的平面位置；没有时为 null。 */
  readonly walk: { readonly x: number; readonly y: number } | null;
}

/** 设施种类对应的出行类型；派出所、消防站没有出行（只作设施，不做出警）。 */
const FACILITY_TRIP_KINDS: Readonly<Partial<Record<FacilityKind, TripKind>>> = {
  primary: 'primarySchool',
  middle: 'middleSchool',
  hospital: 'hospital',
  government: 'government',
};

/**
 * 标记点对应的出行类型和建筑面积；绿地没有出行。
 * 沿街底商（shopFrontage 是临次干路、支路的红线长度）单独算一项，从原性质的面积里扣掉。
 */
export function tripKinds(marker: ParcelMarker, parcelArea: number, shopFrontage = 0): { kind: TripKind; area: number }[] {
  const area = floorArea(marker, parcelArea, shopFrontage);
  const shop = area.shop > 0 ? [{ kind: 'shops' as const, area: area.shop }] : [];
  switch (marker.use) {
    case 'residential':
      return [{ kind: 'residential', area: area.residential }, ...shop];
    case 'commercial':
      return [{ kind: 'commercial', area: area.total }];
    case 'office':
      return [{ kind: 'office', area: area.total - area.shop }, ...shop];
    case 'industrial':
      return [{ kind: 'industrial', area: area.total }];
    case 'mixed':
      return [
        { kind: 'residential', area: area.residential },
        { kind: 'commercial', area: area.commercial - area.shop },
        ...shop,
      ];
    case 'public': {
      const kind = FACILITY_TRIP_KINDS[marker.facility!.kind];
      return kind ? [{ kind, area: area.total }] : [];
    }
    case 'green':
      return [];
  }
}

/** 全部已规划地块的出行计划，顺序按 DoorPlanner.all。 */
export function tripParcels(list: readonly ParcelDoors[]): TripParcel[] {
  const out: TripParcel[] = [];
  for (const { parcel, marker, doors, shopFrontage } of list) {
    const kinds = tripKinds(marker, parcel.area, shopFrontage);
    if (kinds.length === 0) continue;
    const vehicle = doors.find((d) => d.kind === 'vehicle');
    const road = vehicle ? undefined : doors.find((d) => d.kind === 'road');
    const pedestrian = doors.find((d) => d.kind === 'pedestrian');
    for (const { kind, area } of kinds) {
      if (area <= 0) continue;
      out.push({
        parcel: marker.id,
        kind,
        area,
        x: parcel.point.x,
        y: parcel.point.y,
        landArea: parcel.area,
        doorKey: vehicle ? `${marker.id}:vehicle` : null,
        roadNode: road?.node ?? null,
        walk: pedestrian ? { x: pedestrian.point.x, y: pedestrian.point.y } : null,
      });
    }
  }
  return out;
}
