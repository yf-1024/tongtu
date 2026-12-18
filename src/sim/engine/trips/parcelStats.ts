import type { TripKind } from '../../../core/trips/tripModel';
import type { TripParcel } from '../../../core/trips/tripParcels';

// 地块的经营数据（docs/modules/parcel-trips.md"经营数据"）：只读统计，不改变模拟。
// 这里是数据类型、起点计数和地块事件的记录；可达性和通勤用时的计算在 ParcelTrips.parcelStats。

/** 可达性统计的两个时间范围（秒）：15 分钟、30 分钟。 */
export const ACCESS_SECONDS: readonly [number, number] = [900, 1800];
/** 地块事件日志最多保留的条数（全城共用，最新的在后）。 */
export const EVENT_LOG_MAX = 100;

/** 以某个地块为起点的出行累计（按标记点 id；计划变了也保留）。 */
export interface OriginCounts {
  walk: number;
  bike: number;
  car: number;
  /** 三种方式都不能用的出行数。 */
  noMode: number;
  /** 机动车起点或终点没有门（出入口）、没有放进排队的出行数。 */
  noRoute: number;
  /** 找不到目的地的出行数。 */
  noDestination: number;
  /** 步行因行人数上限放弃的出行数。 */
  walkGaveUp: number;
}

export function emptyOrigin(): OriginCounts {
  return { walk: 0, bike: 0, car: 0, noMode: 0, noRoute: 0, noDestination: 0, walkGaveUp: 0 };
}

export type ParcelEventKind = 'built' | 'rezoned' | 'cut';

/** 地块事件：建成（新出现的有出行的地块）、改性质（出行类型变了）、被修路切开（性质没变，用地面积变小）。 */
export interface ParcelEvent {
  /** 发生时的模拟时间（秒）。 */
  readonly time: number;
  readonly marker: number;
  readonly kind: ParcelEventKind;
}

/** 一个地块的出行类型和建筑面积：同一个标记点的各计划项（商住混合有两项）。 */
export interface ParcelKindArea {
  readonly kind: TripKind;
  readonly area: number;
}

/** 新旧出行计划比较，得出地块事件。 */
export function diffPlans(before: readonly TripParcel[], after: readonly TripParcel[], time: number): ParcelEvent[] {
  const group = (plan: readonly TripParcel[]): Map<number, { kinds: string; land: number }> => {
    const kinds = new Map<number, string[]>();
    const land = new Map<number, number>();
    for (const p of plan) {
      const list = kinds.get(p.parcel) ?? [];
      list.push(p.kind);
      kinds.set(p.parcel, list);
      land.set(p.parcel, p.landArea);
    }
    const out = new Map<number, { kinds: string; land: number }>();
    for (const [id, list] of kinds) out.set(id, { kinds: list.sort().join(','), land: land.get(id)! });
    return out;
  };
  const old = group(before);
  const events: ParcelEvent[] = [];
  for (const [marker, now] of group(after)) {
    const prev = old.get(marker);
    if (!prev) events.push({ time, marker, kind: 'built' });
    else if (prev.kinds !== now.kinds) events.push({ time, marker, kind: 'rezoned' });
    else if (now.land < prev.land * 0.99) events.push({ time, marker, kind: 'cut' });
  }
  return events;
}

/** 可达性：从这个地块出发，按路网在 15、30 分钟内能到的岗位数和商业建筑面积（含本地块）。 */
export interface Accessibility {
  readonly jobs15: number;
  readonly jobs30: number;
  /** 商业建筑面积（米²）。 */
  readonly shop15: number;
  readonly shop30: number;
}

/** 居住地块的通勤：按重力模型的目的地权重和选方式概率算出的期望，不是实际完成的出行。 */
export interface CommuteStats {
  /** 平均通勤用时（分钟，门到门）；没有可去的岗位时为 null。 */
  readonly avgMinutes: number | null;
  /** 超过限值（分钟）的出行占比（0～1）。 */
  readonly overLimit: number | null;
}

/** 一个地块的门口：排队、等待和累计车数。 */
export interface DoorStats {
  /** 门内现在排队的出行数。 */
  readonly queued: number;
  /** 已驶出的出行平均在门内等了多久（秒）；还没有车驶出时为 null。 */
  readonly avgWait: number | null;
  /** 在门内等得太久而放弃的出行数。 */
  readonly gaveUp: number;
  readonly departed: number;
  /** 到达本地块的车数。 */
  readonly arrived: number;
}

/** 一个地块的经营数据。 */
export interface ParcelStat {
  /** 标记点 id。 */
  readonly marker: number;
  readonly kinds: readonly ParcelKindArea[];
  /** 居住人口（居住面积 ÷ 户均面积 × 户均人数）；没有居住时为 0。 */
  readonly residents: number;
  readonly access: Accessibility;
  /** 居住地块有，其余为 null。 */
  readonly commute: CommuteStats | null;
  /** 以本地块为起点的出行：各方式的出行量、完成的出行、不可达（没有可用方式、没有门）、放弃（步行行人上限、门内等待过久）。 */
  readonly trips: {
    readonly walk: number;
    readonly bike: number;
    readonly car: number;
    /** 已经完成的出行：步行、骑车走到终点，车辆到达终点门或出入口。 */
    readonly completed: {
      readonly walk: number;
      readonly bike: number;
      readonly car: number;
    };
    readonly unreachable: number;
    readonly noDestination: number;
    readonly gaveUp: number;
  };
  /** 没有车行门（断头路出入口或没有门）时为 null。 */
  readonly door: DoorStats | null;
  /** 本地块的事件，时间从早到晚。 */
  readonly events: readonly ParcelEvent[];
}

/** 全城汇总。 */
export interface CityStats {
  /** 地块居住人口合计。 */
  readonly population: number;
  /** 通勤用时限值（分钟）：population 达到 100 万为 60，否则 40。 */
  readonly commuteLimit: number;
  /** 按居住出行量加权的平均通勤用时（分钟）和超限比例。 */
  readonly avgCommuteMinutes: number | null;
  readonly commuteOverLimit: number | null;
}

export interface ParcelStatsResult {
  /** 模拟时间（秒）。 */
  readonly time: number;
  readonly city: CityStats;
  readonly parcels: readonly ParcelStat[];
  /** 全城地块事件，时间从早到晚，最多保留 EVENT_LOG_MAX 条。 */
  readonly events: readonly ParcelEvent[];
}
