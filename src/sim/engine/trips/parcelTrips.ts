import {
  BIKE_OVERHEAD,
  BIKE_SPEED,
  CAR_SPEED,
  DEPARTURE_SHARE,
  DETOUR,
  FREIGHT_RATE,
  FREIGHT_TRUCK_SHARE,
  GRAVITY_SPEED,
  INBOUND_SHARE,
  INSIDE_WALK_SPEED,
  MODE_PENALTY,
  MODE_SCALE,
  OUTSIDE_SHARE,
  PARK_BASE_TIME,
  RESIDENT_PURPOSE_SHARE,
  THROUGH_PEAK,
  TRIP_MODES,
  TRIP_PURPOSES,
  WALK_SPEED,
  type TripMode,
  type TripPurpose,
  type ModeTimes,
  attraction,
  commuteLimitMinutes,
  departCurve,
  estimateTimes,
  freightCurve,
  gravityDecay,
  homeCurve,
  hourOf,
  hourlyTrips,
  modeProbabilities,
  parkingSpaces,
  parkingTime,
  residentsOf,
  straightGravityTime,
  straightRoadTimes,
  throughCurve,
  type RoadTimes,
} from '../../../core/trips/tripModel';
import type { TripParcel } from '../../../core/trips/tripParcels';
import { VEHICLE_CAR, VEHICLE_SMALL_TRUCK, VEHICLE_TRUCK } from '../../../core/vehicleTypes';
import { STEP_SECONDS } from '../config';
import {
  ACCESS_SECONDS,
  EVENT_LOG_MAX,
  type OriginCounts,
  type ParcelEvent,
  type Accessibility,
  type CommuteStats,
  type ParcelStat,
  type ParcelStatsResult,
  diffPlans,
  emptyOrigin,
} from './parcelStats';
import { NETWORK_BUDGET, NetworkTimes, type NetworkTimesInfo, type PlaceAnchor } from './networkTimes';
import { WALK_SIDEWALK } from '../../graph/walkTypes';
import type { DoorReading } from '../doors/doors';
import { PERSON_SPEED_MAX, PERSON_SPEED_MIN } from '../pedestrians/pedestrians';
import { type Random } from '../random';
import type { EngineState } from '../state';

// 地块出行生成（docs/design/trips.md，docs/modules/parcel-trips.md）：按时刻、地块的建筑面积和性质放出出行，
// 抽目的地、选方式，再交给门（机动车）、Walking（步行）、Biking（自行车）。有地块时替代出入口随机出行、随机步行和随机自行车。
// 出行按非齐次泊松过程到达：全城总出行率每 RATE_REFRESH 个钟点秒重算一次；累计 率 × 步长，超过一个 Exp(1) 随机量就放出一次出行。
// 随机数只用自己的序列（TRIP_STREAM），没有地块时不取。

/** 总出行率每过这么多时刻秒重算一次（高峰里 1 个时刻分钟约 12 模拟秒）。 */
const RATE_REFRESH = 60;
/** 每步最多放出的出行数：保护计算量。超出的出行留在累计里，下一步继续放出，不丢弃。 */
const MAX_PER_STEP = 200;

/** 出行率表里的一项：什么地方出发、什么目的、每小时多少次（曲线为 1 时）。 */
interface Entry {
  readonly kind: 'parcel' | 'inbound' | 'freight' | 'through';
  /** 出发的计划项序号（kind 为 parcel、freight）；其余为 -1。 */
  readonly parcel: number;
  readonly purpose: TripPurpose;
  readonly peak: number;
  readonly curve: (hour: number) => number;
}

/** 一种出行方式的累计计数（出行生成这一侧；完成数、不可达数从 Walking、Biking、引擎读）。 */
export interface ModeCounts {
  /** 抽中这种方式、交给对应模块的出行数。 */
  generated: number;
  /** 起终点没有可用的门或路、没有交给对应模块的出行数。 */
  noRoute: number;
  /** 因总量上限放弃的出行数（步行的行人数上限）。 */
  gaveUp: number;
}

/** 地块出行的累计统计（Simulation.tripStats 补上完成数等）。 */
export interface ParcelTripCounts {
  readonly walk: ModeCounts;
  readonly bike: ModeCounts;
  readonly car: ModeCounts;
  /** 按目的的出行数（下标按 TRIP_PURPOSES）。 */
  readonly byPurpose: readonly number[];
  /** 去城外的、从城外来的地块出行，货运，过境车流的出行数（都是机动车，计入 car.generated）。 */
  readonly toOutside: number;
  readonly fromOutside: number;
  readonly freight: number;
  readonly through: number;
  /** 找不到目的地（这一类地块不存在）的出行数。 */
  readonly noDestination: number;
  /** 三种方式都不能用的出行数。 */
  readonly noMode: number;
}

/** 一个计划项的出入口，换图、改门后重新找。 */
interface Endpoint {
  readonly walk: { readonly edge: number; readonly s: number } | null;
  readonly bike: { readonly lane: number; readonly s: number } | null;
}

/** 车辆出发、到达的一端：门，或内部断头的出入口。 */
type DriveEnd = { readonly door: number } | { readonly gateway: number };

/** 一个标记点的计划项和经营数据缓存。 */
interface StatsGroup {
  readonly marker: number;
  /** 计划项序号（按计划顺序）；同一地块最多两项（商住混合）。 */
  readonly items: number[];
  residents: number;
  /** 居住计划项的序号；不是居住地块为 -1。 */
  home: number;
  /** 第一个计划项的序号，可达性从它算。 */
  readonly first: number;
  access: Accessibility | undefined;
  commute: CommuteStats | null | undefined;
}

/** 全城通勤指标每次取数最多算多少对（居住地块 × 通勤目的地）。 */
const STATS_BATCH_PAIRS = 6000;

export class ParcelTrips {
  private plan: readonly TripParcel[] = [];
  private multiplier = 1;
  readonly rng: Random;
  /** 每个计划项的小时出行量和配建车位。 */
  private hourly = new Float64Array(0);
  private spaces = new Float64Array(0);
  /** 每个目的能去的计划项序号。 */
  private candidates: number[][] = TRIP_PURPOSES.map(() => []);
  private entries: Entry[] = [];
  /** 当前的出行率表（每模拟秒的出行数）和累计；按钟点重算。 */
  private cum = new Float64Array(0);
  private total = 0;
  private tableAt = -Infinity;
  private dirty = true;
  /** 出行率表的各项要重建（计划变了，或换图后对外出入口变了）。 */
  private entriesStale = true;
  /** 非齐次泊松：已累计的期望出行数，和下一次出行需要累计到的 Exp(1) 随机量（-1 表示还没抽）。 */
  private acc = 0;
  private need = -1;
  /** 重力模型的累计权重表：(起点计划项 × 目的数 + 目的序号) → 候选项的累计权重。 */
  private gravity = new Map<number, Float64Array>();
  /** 地块之间的路网用时（networkTimes.ts）：每步分批更新，换表后重力表作废。 */
  private readonly network = new NetworkTimes();
  private networkVersion = 0;
  private readonly roadScratch: RoadTimes = { walk: 0, bike: 0, car: 0 };
  /** 步行、自行车的出入口缓存，属于某一个引擎状态（换图后作废）。 */
  private endpoints = new Map<number, Endpoint>();
  private endpointsOf: EngineState | null = null;
  /** 经营数据（parcelStats.ts）：按标记点 id 的起点出行计数，和地块事件日志；只读统计，不参与模拟。 */
  private readonly origins = new Map<number, OriginCounts>();
  private events: ParcelEvent[] = [];
  /** 每个标记点的计划项、居住人口和查询缓存；计划变了重建。 */
  private statsGroups: StatsGroup[] = [];
  private statsByMarker = new Map<number, StatsGroup>();
  private statsPopulation = 0;
  private statsLimit = 40;
  /** 每个计划项的固定值：通勤吸引量、商业面积、门内步行距离和目的地停车用时。 */
  private statJobs = new Float64Array(0);
  private statShop = new Float64Array(0);
  private statInside = new Float64Array(0);
  private statParking = new Float64Array(0);
  /** 可达性要算的目的地计划项（有岗位或商业面积）。 */
  private statAccessDests: number[] = [];
  /** 当前引擎状态下每个计划项有没有步行、自行车位置和出发/到达的车辆端（0 未查、1 没有、2 有）。 */
  private statWalkOk = new Uint8Array(0);
  private statBikeOk = new Uint8Array(0);
  private statCarFromOk = new Uint8Array(0);
  private statCarToOk = new Uint8Array(0);
  private statsFlagsReady = false;
  private statsEnvState: EngineState | null = null;
  private statsHasWalk = false;
  private statsHasBike = false;
  /** 全城通勤指标的分批进度：队列是各居住地块，算完一个累加一个，整批算完才换 statsCityAvg。 */
  private statsCityQueue: StatsGroup[] = [];
  private statsCityQueueBuilt = false;
  private statsCityPos = 0;
  private statsCityWeight = 0;
  private statsCityMinutes = 0;
  private statsCityOver = 0;
  private statsCityAvg: number | null = null;
  private statsCityOverRatio: number | null = null;
  private counts = {
    walk: { generated: 0, noRoute: 0, gaveUp: 0 },
    bike: { generated: 0, noRoute: 0, gaveUp: 0 },
    car: { generated: 0, noRoute: 0, gaveUp: 0 },
    byPurpose: TRIP_PURPOSES.map(() => 0),
    toOutside: 0,
    fromOutside: 0,
    freight: 0,
    through: 0,
    noDestination: 0,
    noMode: 0,
  };

  constructor(rng: Random) {
    this.rng = rng;
  }

  /** 有地块出行（计划不为空）：此时出入口随机出行、随机步行和随机自行车都关闭。 */
  get active(): boolean {
    return this.plan.length > 0;
  }

  get tripMultiplier(): number {
    return this.multiplier;
  }

  /** 出行倍数（交通面板的"出行倍数"）：乘在全部地块出行、货运和过境车流上。 */
  setMultiplier(multiplier: number): void {
    this.multiplier = Math.max(0, multiplier);
    this.dirty = true;
  }

  /** 换成新的出行计划（地块、性质或门变了）。重力表、出入口缓存作废，随机数序列和累计计数不变。 */
  setPlan(plan: readonly TripParcel[], time = 0): void {
    this.events.push(...diffPlans(this.plan, plan, time));
    if (this.events.length > EVENT_LOG_MAX) this.events = this.events.slice(-EVENT_LOG_MAX);
    this.plan = plan;
    this.hourly = Float64Array.from(plan, (p) => hourlyTrips(p.kind, p.area));
    this.spaces = Float64Array.from(plan, (p) => parkingSpaces(p.kind, p.area));
    this.candidates = TRIP_PURPOSES.map((purpose) => {
      const list: number[] = [];
      plan.forEach((p, i) => {
        if (attraction(purpose, p.kind, p.area) > 0) list.push(i);
      });
      return list;
    });
    const first = new Map<number, number>();
    plan.forEach((p, i) => {
      if (!first.has(p.parcel)) first.set(p.parcel, i);
    });
    this.network.setPlaces([...first.keys()], [...first.values()]);
    this.gravity.clear();
    this.endpoints.clear();
    this.buildStatsIndex();
    this.clearStatsCache();
    this.entriesStale = true;
    this.dirty = true;
  }

  /** 路网用时表的状态（测试和测量用）。 */
  networkTimesInfo(): NetworkTimesInfo {
    return this.network.info();
  }

  /** 路网用时表里两个地块（标记点 id）之间的路上用时；表里没有时为 null（测试、测量用）。 */
  roadTimesBetween(from: number, to: number): RoadTimes | null {
    const out = { walk: 0, bike: 0, car: 0 };
    return this.network.lookup(from, to, out) ? out : null;
  }

  /** 路网或门变了：步行、自行车的出入口要重新找。 */
  invalidate(): void {
    this.endpoints.clear();
    this.clearStatsCache();
  }

  /** 可达性和通勤用时作废（全城通勤指标沿用上一次算完的值，直到这一批算完）。 */
  private clearStatsCache(): void {
    for (const g of this.statsGroups) {
      g.access = undefined;
      g.commute = undefined;
    }
    const n = this.plan.length;
    this.statWalkOk = new Uint8Array(n);
    this.statBikeOk = new Uint8Array(n);
    this.statCarFromOk = new Uint8Array(n);
    this.statCarToOk = new Uint8Array(n);
    this.statsFlagsReady = false;
    this.statsCityQueueBuilt = false;
    this.statsCityPos = 0;
    this.statsCityWeight = 0;
    this.statsCityMinutes = 0;
    this.statsCityOver = 0;
  }

  counters(): ParcelTripCounts {
    return this.counts;
  }

  /** 推进一步：按钟点 clock（秒）算出行率，放出这一步到达的出行。 */
  update(st: EngineState, clock: number): void {
    if (this.plan.length === 0 || this.multiplier <= 0) return;
    this.refreshEndpoints(st);
    this.network.tick(st, NETWORK_BUDGET, (i) => this.anchor(st, i));
    if (this.network.version !== this.networkVersion) {
      this.networkVersion = this.network.version;
      this.gravity.clear();
      this.clearStatsCache();
    }
    if (this.dirty || Math.abs(clock - this.tableAt) >= RATE_REFRESH || clock < this.tableAt) this.rebuild(st, clock);
    if (this.total <= 0) return;
    this.acc += this.total * STEP_SECONDS;
    if (this.need < 0) this.need = this.rng.exponential(1);
    for (let emitted = 0; emitted < MAX_PER_STEP && this.acc >= this.need; emitted++) {
      this.acc -= this.need;
      this.need = this.rng.exponential(1);
      this.emit(st);
    }
  }

  // ---- 出行率表 ----

  /** 按钟点重算出行率表。 */
  private rebuild(st: EngineState, clock: number): void {
    this.dirty = false;
    this.tableAt = clock;
    const hour = hourOf(clock);
    const hasBorder = st.gateways.borderCount > 0;
    if (this.entriesStale) this.entries = this.buildEntries(hasBorder);
    const cum = new Float64Array(this.entries.length);
    let total = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i]!;
      total += (e.peak * e.curve(hour) * this.multiplier) / 3600;
      cum[i] = total;
    }
    this.cum = cum;
    this.total = total;
  }

  /** 出行率表里的各项：每个计划项的出发出行，城外来的通勤和购物，货运，过境。曲线值为 1 时的小时出行量。 */
  private buildEntries(hasBorder: boolean): Entry[] {
    this.entriesStale = false;
    const out: Entry[] = [];
    const inbound: Partial<Record<TripPurpose, number>> = {};
    this.plan.forEach((p, i) => {
      const hourly = this.hourly[i]!;
      if (p.kind === 'residential') {
        for (const purpose of TRIP_PURPOSES) {
          const share = RESIDENT_PURPOSE_SHARE[purpose];
          if (share === undefined || (this.candidates[TRIP_PURPOSES.indexOf(purpose)]!.length === 0 && !(hasBorder && OUTSIDE_SHARE[purpose] > 0))) continue;
          out.push({ kind: 'parcel', parcel: i, purpose, peak: hourly * share, curve: (h) => departCurve(purpose as Exclude<TripPurpose, 'home'>, h) });
          inbound[purpose] = (inbound[purpose] ?? 0) + hourly * share;
        }
        return;
      }
      if (this.candidates[TRIP_PURPOSES.indexOf('home')]!.length > 0 || hasBorder) {
        const kind = p.kind;
        out.push({ kind: 'parcel', parcel: i, purpose: 'home', peak: hourly * DEPARTURE_SHARE, curve: (h) => homeCurve(kind, h) });
      }
      const freight = FREIGHT_RATE[p.kind];
      if (hasBorder && freight !== undefined) out.push({ kind: 'freight', parcel: i, purpose: 'commute', peak: (p.area / 100) * freight, curve: freightCurve });
    });
    if (hasBorder) {
      for (const purpose of TRIP_PURPOSES) {
        const share = INBOUND_SHARE[purpose];
        const base = inbound[purpose];
        if (share === undefined || base === undefined || this.candidates[TRIP_PURPOSES.indexOf(purpose)]!.length === 0) continue;
        out.push({ kind: 'inbound', parcel: -1, purpose, peak: base * share, curve: (h) => departCurve(purpose as Exclude<TripPurpose, 'home'>, h) });
      }
      out.push({ kind: 'through', parcel: -1, purpose: 'commute', peak: THROUGH_PEAK, curve: throughCurve });
    }
    return out;
  }

  /** 引擎状态换了（换图）：出行率表里和出入口有关的项（有没有对外出入口）可能变，重建。 */
  reset(): void {
    this.entriesStale = true;
    this.dirty = true;
    this.endpoints.clear();
    this.clearStatsCache();
  }

  // ---- 放出一次出行 ----

  private emit(st: EngineState): void {
    const x = this.rng.next() * this.total;
    let lo = 0;
    let hi = this.cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid]! > x) hi = mid;
      else lo = mid + 1;
    }
    const entry = this.entries[lo]!;
    switch (entry.kind) {
      case 'through':
        this.emitThrough(st);
        return;
      case 'freight':
        this.emitFreight(st, entry.parcel);
        return;
      case 'inbound':
        this.emitInbound(st, entry.purpose);
        return;
      case 'parcel':
        this.emitParcel(st, entry.parcel, entry.purpose);
        return;
    }
  }

  private emitThrough(st: EngineState): void {
    const origin = st.demand.pickBorderOrigin(this.rng);
    const dest = origin < 0 ? -1 : st.demand.pickBorderDest(origin, this.rng);
    const type = st.demand.pickType(this.rng.next());
    this.counts.through++;
    if (origin < 0 || dest < 0) return;
    this.counts.car.generated++;
    st.queues.push(origin, dest, type);
  }

  /** 货运：工业、商业地块和城外之间的货车，一半出城、一半进城。 */
  private emitFreight(st: EngineState, parcel: number): void {
    let type = this.rng.next() < FREIGHT_TRUCK_SHARE ? VEHICLE_TRUCK : VEHICLE_SMALL_TRUCK;
    const outbound = this.rng.next() < 0.5;
    const end = this.driveEnd(st, parcel, outbound);
    // 门所在的路限行大货车（车道太窄）时改用小货车
    if (end !== null && 'door' in end && type === VEHICLE_TRUCK && (st.g.edgeVehicleTypes[st.doors.lane(end.door)]! & (1 << type)) === 0) type = VEHICLE_SMALL_TRUCK;
    const gateway = outbound ? st.demand.pickBorderDest(-1, this.rng) : st.demand.pickBorderOrigin(this.rng);
    this.counts.freight++;
    if (end === null || gateway < 0) {
      this.counts.car.noRoute++;
      this.origin(parcel).noRoute++;
      return;
    }
    this.counts.car.generated++;
    this.origin(parcel).car++;
    if (outbound) this.pushCar(st, end, { gateway }, type, this.plan[parcel]!.parcel);
    else this.pushCar(st, { gateway }, end, type);
  }

  /** 从城外来的通勤、购物：按重力模型挑地块，从对外出入口进城。 */
  private emitInbound(st: EngineState, purpose: TripPurpose): void {
    const list = this.candidates[TRIP_PURPOSES.indexOf(purpose)]!;
    let total = 0;
    for (const j of list) total += attraction(purpose, this.plan[j]!.kind, this.plan[j]!.area);
    let r = this.rng.next() * total;
    let dest = list[list.length - 1]!;
    for (const j of list) {
      r -= attraction(purpose, this.plan[j]!.kind, this.plan[j]!.area);
      if (r < 0) {
        dest = j;
        break;
      }
    }
    const origin = st.demand.pickBorderOrigin(this.rng);
    const end = this.driveEnd(st, dest, false);
    this.counts.fromOutside++;
    this.counts.byPurpose[TRIP_PURPOSES.indexOf(purpose)]!++;
    if (origin < 0 || end === null) {
      this.counts.car.noRoute++;
      return;
    }
    this.counts.car.generated++;
    this.pushCar(st, { gateway: origin }, end, VEHICLE_CAR);
  }

  private emitParcel(st: EngineState, i: number, purpose: TripPurpose): void {
    const p = TRIP_PURPOSES.indexOf(purpose);
    this.counts.byPurpose[p]!++;
    const hasBorder = st.gateways.borderCount > 0;
    const candidates = this.candidates[p]!;
    // 去城外：固定的比例，或者没有这类目的地时（比如没有学校的通勤）
    const outside = hasBorder && (this.rng.next() < OUTSIDE_SHARE[purpose] || candidates.length === 0);
    if (outside) {
      const gateway = st.demand.pickBorderDest(-1, this.rng);
      const from = this.driveEnd(st, i, true);
      this.counts.toOutside++;
      if (from === null || gateway < 0) {
        this.counts.car.noRoute++;
        this.origin(i).noRoute++;
        return;
      }
      this.counts.car.generated++;
      this.origin(i).car++;
      this.pushCar(st, from, { gateway }, VEHICLE_CAR, this.plan[i]!.parcel);
      return;
    }
    const j = this.pickDestination(i, p);
    if (j < 0) {
      this.counts.noDestination++;
      this.origin(i).noDestination++;
      return;
    }
    this.travel(st, i, j);
  }

  /** 按重力模型从起点计划项 i 抽目的 p 的目的地计划项；没有返回 -1。取 1 个随机数。 */
  private pickDestination(i: number, p: number): number {
    const key = i * TRIP_PURPOSES.length + p;
    let cum = this.gravity.get(key);
    const list = this.candidates[p]!;
    if (!cum) {
      cum = new Float64Array(list.length);
      const purpose = TRIP_PURPOSES[p]!;
      const from = this.plan[i]!;
      let total = 0;
      for (let k = 0; k < list.length; k++) {
        const to = this.plan[list[k]!]!;
        // 同一地块里的商住混合两项互相不去
        if (to.parcel !== from.parcel) total += attraction(purpose, to.kind, to.area) * gravityDecay(purpose, this.gravityTime(from, to));
        cum[k] = total;
      }
      this.gravity.set(key, cum);
    }
    const total = cum.length > 0 ? cum[cum.length - 1]! : 0;
    if (total <= 0) return -1;
    const x = this.rng.next() * total;
    let lo = 0;
    let hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid]! > x) hi = mid;
      else lo = mid + 1;
    }
    return list[lo]!;
  }

  /** 路上用时：路网用时表里有这两个地块时取表，否则按直线距离估。 */
  private roadTimes(from: TripParcel, to: TripParcel): Readonly<RoadTimes> {
    if (this.network.lookup(from.parcel, to.parcel, this.roadScratch)) return this.roadScratch;
    return straightRoadTimes(Math.hypot(to.x - from.x, to.y - from.y));
  }

  /** 重力模型用的用时：三种方式里最短的路上用时；表里没有这两个地块时按直线距离折算。 */
  private gravityTime(from: TripParcel, to: TripParcel): number {
    if (!this.network.lookup(from.parcel, to.parcel, this.roadScratch)) return straightGravityTime(Math.hypot(to.x - from.x, to.y - from.y));
    const t = this.roadScratch;
    return Math.min(t.walk, t.bike, t.car);
  }

  /** 计划项 i 的地块在三张图上的位置，路网用时表用。 */
  private anchor(st: EngineState, i: number): PlaceAnchor {
    const e = this.endpoint(st, i);
    const g = st.g;
    const frac = (door: number): number => Math.min(1, Math.max(0, st.doors.s(door) / g.edgeLength[st.doors.lane(door)]!));
    const from = this.driveEnd(st, i, true);
    const to = this.driveEnd(st, i, false);
    return {
      carFrom: from === null ? null : 'door' in from ? { ds: st.doors.ds(from.door), frac: frac(from.door) } : { ds: st.gateways.outDs[from.gateway]!, frac: 0 },
      carTo: to === null ? null : 'door' in to ? { ds: st.doors.ds(to.door), frac: frac(to.door) } : { ds: st.gateways.inDs[to.gateway]!, frac: 1 },
      walk: e.walk,
      bike: e.bike,
    };
  }

  // ---- 选方式、交给对应模块 ----

  private travel(st: EngineState, i: number, j: number): void {
    this.refreshEndpoints(st);
    const a = this.endpoint(st, i);
    const b = this.endpoint(st, j);
    const driveFrom = this.driveEnd(st, i, true);
    const driveTo = this.driveEnd(st, j, false);
    const times = this.modeTimes(st, i, j);
    const prob = modeProbabilities(times);
    let r = this.rng.next();
    let mode: TripMode | null = null;
    for (const m of TRIP_MODES) {
      if (prob[m] <= 0) continue;
      mode = m;
      r -= prob[m];
      if (r < 0) break;
    }
    if (mode === null) {
      this.counts.noMode++;
      this.origin(i).noMode++;
      return;
    }
    switch (mode) {
      case 'walk':
        this.startWalk(st, a.walk!, b.walk!, i);
        return;
      case 'bike':
        this.startBike(st, a.bike!, b.bike!, i);
        return;
      case 'car':
        this.counts.car.generated++;
        this.origin(i).car++;
        this.pushCar(st, driveFrom!, driveTo!, VEHICLE_CAR, this.plan[i]!.parcel);
        return;
    }
  }

  /** 计划项 i 到 j 三种方式的估算用时（门到门）；不能用的方式为 null。选方式和经营数据共用。 */
  private modeTimes(st: EngineState, i: number, j: number): ModeTimes {
    const from = this.plan[i]!;
    const to = this.plan[j]!;
    const a = this.endpoint(st, i);
    const b = this.endpoint(st, j);
    const inside = (p: TripParcel): number => (p.walk ? Math.hypot(p.walk.x - p.x, p.walk.y - p.y) : 0);
    const road = this.roadTimes(from, to);
    return estimateTimes({
      road: {
        walk: st.walking !== null && a.walk !== null && b.walk !== null ? road.walk : Infinity,
        bike: a.bike !== null && b.bike !== null ? road.bike : Infinity,
        car: this.driveEnd(st, i, true) !== null && this.driveEnd(st, j, false) !== null ? road.car : Infinity,
      },
      walkInside: [inside(from), inside(to)],
      parkingAtDestination: parkingTime(this.spaces[j]!, this.hourly[j]!),
    });
  }

  private startWalk(st: EngineState, a: { edge: number; s: number }, b: { edge: number; s: number }, origin: number): void {
    const walking = st.walking!;
    this.counts.walk.generated++;
    this.origin(origin).walk++;
    if (walking.count >= walking.maxWalkers) {
      this.counts.walk.gaveUp++;
      this.origin(origin).walkGaveUp++;
      return;
    }
    const free = this.rng.range(PERSON_SPEED_MIN, PERSON_SPEED_MAX);
    walking.addTrip(st.time, a.edge, a.s, b.edge, b.s, free, this.rng.nextU32(), this.plan[origin]!.parcel);
  }

  private startBike(st: EngineState, a: { lane: number; s: number }, b: { lane: number; s: number }, origin: number): void {
    this.counts.bike.generated++;
    this.origin(origin).bike++;
    const rider = st.biking.randomRider(this.rng);
    st.biking.addTrip(a.lane, a.s, b.lane, b.s, rider.speed, rider.headway, this.plan[origin]!.parcel);
  }

  /** 机动车出行交给门或出入口的排队。originParcel 是起点地块；不是从地块出发（城外来的）为 -1。 */
  private pushCar(st: EngineState, from: DriveEnd, to: DriveEnd, type: number, originParcel = -1): void {
    if ('door' in from) {
      if ('door' in to) st.doors.push(from.door, -1, to.door, type, originParcel);
      else st.doors.push(from.door, to.gateway, -1, type, originParcel);
    } else if ('door' in to) st.queues.push(from.gateway, -1, type, -1, to.door, originParcel);
    else st.queues.push(from.gateway, to.gateway, type, -1, -1, originParcel);
  }

  /**
   * 计划项 i 的机动车一端：车行门（找到了位置）或断头路成的出入口；出发时要有驶出车道，到达时要有驶入车道。没有为 null。
   */
  private driveEnd(st: EngineState, i: number, departing: boolean): DriveEnd | null {
    const p = this.plan[i]!;
    if (p.doorKey !== null) {
      const id = st.doors.idOf(p.doorKey);
      return id !== undefined && st.doors.lane(id) >= 0 ? { door: id } : null;
    }
    if (p.roadNode !== null) {
      const gateway = st.gateways.byNode.get(p.roadNode);
      if (gateway === undefined) return null;
      return (departing ? st.gateways.outDs[gateway]! : st.gateways.inDs[gateway]!) >= 0 ? { gateway } : null;
    }
    return null;
  }

  /** 缓存属于一个引擎状态，换图后重新找。 */
  private refreshEndpoints(st: EngineState): void {
    if (this.endpointsOf === st) return;
    this.endpointsOf = st;
    this.endpoints.clear();
    this.clearStatsCache();
  }

  /** 计划项 i 的人行门在步行网络上、自行车能骑的车道上的位置（缓存）。没有人行门时都为 null。 */
  private endpoint(st: EngineState, i: number): Endpoint {
    let e = this.endpoints.get(i);
    if (e) return e;
    const door = this.plan[i]!.walk;
    e = {
      walk: door && st.walking ? st.walking.nearestSidewalk(door.x, door.y) : null,
      bike: door ? st.biking.nearestPlace(door.x, door.y) : null,
    };
    this.endpoints.set(i, e);
    return e;
  }

  // ---- 经营数据（parcelStats.ts）：只读，不取随机数，不改变模拟 ----

  /** 计划项 i 所在地块的起点出行计数。 */
  private origin(i: number): OriginCounts {
    const id = this.plan[i]!.parcel;
    let o = this.origins.get(id);
    if (!o) {
      o = emptyOrigin();
      this.origins.set(id, o);
    }
    return o;
  }

  /** 按计划项建经营数据的分组和固定值（计划变了调用）。 */
  private buildStatsIndex(): void {
    const n = this.plan.length;
    const groups: StatsGroup[] = [];
    const byMarker = new Map<number, StatsGroup>();
    const jobs = new Float64Array(n);
    const shop = new Float64Array(n);
    const inside = new Float64Array(n);
    const parking = new Float64Array(n);
    const dests: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = this.plan[i]!;
      let g = byMarker.get(p.parcel);
      if (g === undefined) {
        g = { marker: p.parcel, items: [], residents: 0, home: -1, first: i, access: undefined, commute: undefined };
        byMarker.set(p.parcel, g);
        groups.push(g);
      }
      g.items.push(i);
      if (p.kind === 'residential') {
        g.residents += residentsOf(p.area);
        if (g.home < 0) g.home = i;
      }
      const job = attraction('commute', p.kind, p.area);
      jobs[i] = job;
      const shopArea = p.kind === 'commercial' || p.kind === 'shops' ? p.area : 0;
      shop[i] = shopArea;
      if (job > 0 || shopArea > 0) dests.push(i);
      inside[i] = p.walk ? Math.hypot(p.walk.x - p.x, p.walk.y - p.y) : 0;
      parking[i] = parkingTime(this.spaces[i]!, this.hourly[i]!);
    }
    let population = 0;
    for (const g of groups) population += g.residents;
    this.statsGroups = groups;
    this.statsByMarker = byMarker;
    this.statsPopulation = population;
    this.statsLimit = commuteLimitMinutes(population);
    this.statJobs = jobs;
    this.statShop = shop;
    this.statInside = inside;
    this.statParking = parking;
    this.statAccessDests = dests;
  }

  /** 当前引擎状态下有没有人行道、有没有能当起终点的自行车位置。 */
  private ensureStatsEnv(st: EngineState): void {
    if (this.statsEnvState === st) return;
    this.statsEnvState = st;
    let walk = false;
    if (st.walking !== null) {
      const kinds = st.walking.walk.edgeKind;
      const lengths = st.walking.walk.edgeLength;
      let e = kinds.indexOf(WALK_SIDEWALK);
      while (e >= 0) {
        if (lengths[e]! > 0) {
          walk = true;
          break;
        }
        e = kinds.indexOf(WALK_SIDEWALK, e + 1);
      }
    }
    this.statsHasWalk = walk;
    this.statsHasBike = this.bikeHasPlace(st);
  }

  /** 自行车能不能骑的车道上有非出入口小段（和 BikePlaces 的生成条件一致）。 */
  private bikeHasPlace(st: EngineState): boolean {
    const { g, biking } = st;
    const routes = biking.routes;
    const n = g.edgeCount;
    const dead = st.gateways.byNode;
    let onlyDead = false;
    for (let e = 0; e < n; e++) {
      if (routes.lane[e] !== 1 || g.edgeUturnZone[e] === 1 || g.edgeFirstColumn[e] !== e) continue;
      if (g.edgeLength[e]! <= 0) continue;
      // 两端都不是断头节点的车道边不会当成出入口小段，直接有起终点
      if (!dead.has(g.edgeFromNode[e]!) && !dead.has(g.edgeToNode[e]!)) return true;
      onlyDead = true;
    }
    if (!onlyDead) return false;
    const hasSucc = new Uint8Array(n);
    const hasPred = new Uint8Array(n);
    for (let e = 0; e < n; e++) {
      const start = routes.succStart[e]!;
      const end = routes.succStart[e + 1]!;
      if (end === start) continue;
      hasSucc[g.edgeFirstColumn[e]!] = 1;
      for (let k = start; k < end; k++) hasPred[g.edgeFirstColumn[routes.succTo[k]!]!] = 1;
    }
    for (let e = 0; e < n; e++) {
      if (routes.lane[e] !== 1 || g.edgeUturnZone[e] === 1 || g.edgeFirstColumn[e] !== e) continue;
      if (g.edgeLength[e]! <= 0) continue;
      const entry = hasPred[e] === 0 && hasSucc[e] === 1 && dead.has(g.edgeFromNode[e]!);
      const exit = hasSucc[e] === 0 && hasPred[e] === 1 && dead.has(g.edgeToNode[e]!);
      if (!entry && !exit) return true;
    }
    return false;
  }

  /** 把每个计划项在当前状态下有没有步行、自行车位置和车辆两端算一遍（每次缓存失效后第一次取数做）。 */
  private ensureStatsFlags(st: EngineState): void {
    if (this.statsFlagsReady) return;
    this.statsFlagsReady = true;
    this.ensureStatsEnv(st);
    const walk = this.statWalkOk;
    const bike = this.statBikeOk;
    const carFrom = this.statCarFromOk;
    const carTo = this.statCarToOk;
    const hasWalk = this.statsHasWalk;
    const hasBike = this.statsHasBike;
    const walking = st.walking !== null;
    for (let i = 0; i < this.plan.length; i++) {
      const door = this.plan[i]!.walk !== null;
      walk[i] = door && walking && hasWalk ? 2 : 1;
      bike[i] = door && hasBike ? 2 : 1;
      carFrom[i] = this.driveEnd(st, i, true) !== null ? 2 : 1;
      carTo[i] = this.driveEnd(st, i, false) !== null ? 2 : 1;
    }
  }

  /** 全城通勤指标的分批队列：首次取数时把居住地块排进来。 */
  private ensureCityQueue(): void {
    if (this.statsCityQueueBuilt) return;
    this.statsCityQueueBuilt = true;
    this.statsCityQueue = this.statsGroups.filter((g) => g.home >= 0);
    this.statsCityPos = 0;
    this.statsCityWeight = 0;
    this.statsCityMinutes = 0;
    this.statsCityOver = 0;
  }

  /** 最多算 budget 对居住地块 × 通勤目的地；算完一批才更新全城指标。 */
  private advanceCityBatch(st: EngineState, budget: number): void {
    this.ensureCityQueue();
    if (this.statsCityQueue.length === 0) {
      // 没有居住地块时旧值已经失效，直接换成空值
      this.statsCityAvg = null;
      this.statsCityOverRatio = null;
      return;
    }
    if (this.statsCityPos >= this.statsCityQueue.length) return;
    let left = budget;
    const start = this.statsCityPos;
    const cost = this.candidates[TRIP_PURPOSES.indexOf('commute')]!.length;
    const limit = this.statsLimit;
    while (this.statsCityPos < this.statsCityQueue.length) {
      const g = this.statsCityQueue[this.statsCityPos]!;
      if (g.commute === undefined) {
        // 每批至少算一个地块，目的地很多时也不会原地不动
        if (left < cost && this.statsCityPos > start) break;
        left -= cost;
        g.commute = this.commuteStats(st, g.home, limit);
      }
      const c = g.commute;
      if (c !== null && c.avgMinutes !== null) {
        this.statsCityWeight += g.residents;
        this.statsCityMinutes += g.residents * c.avgMinutes;
        this.statsCityOver += g.residents * c.overLimit!;
      }
      this.statsCityPos++;
    }
    if (this.statsCityPos >= this.statsCityQueue.length) {
      this.statsCityAvg = this.statsCityWeight > 0 ? this.statsCityMinutes / this.statsCityWeight : null;
      this.statsCityOverRatio = this.statsCityWeight > 0 ? this.statsCityOver / this.statsCityWeight : null;
    }
  }

  /** 从计划项 from 出发，15、30 分钟内能到的岗位数和商业建筑面积；三种方式门到门用时取最小，本地块算 0。 */
  private accessibility(st: EngineState, from: number): Accessibility {
    const fromP = this.plan[from]!;
    const fromParcel = fromP.parcel;
    const fromInside = this.statInside[from]!;
    const fromWalk = this.statWalkOk[from] === 2;
    const fromBike = this.statBikeOk[from] === 2;
    const fromCar = this.statCarFromOk[from] === 2;
    const dests = this.statAccessDests;
    let jobs15 = 0;
    let jobs30 = 0;
    let shop15 = 0;
    let shop30 = 0;
    for (let k = 0; k < dests.length; k++) {
      const j = dests[k]!;
      const to = this.plan[j]!;
      let best = Infinity;
      if (to.parcel === fromParcel) best = 0;
      else {
        const hit = this.network.lookup(fromParcel, to.parcel, this.roadScratch);
        let rw: number;
        let rb: number;
        let rc: number;
        if (hit) {
          rw = this.roadScratch.walk;
          rb = this.roadScratch.bike;
          rc = this.roadScratch.car;
        } else {
          const road = Math.hypot(to.x - fromP.x, to.y - fromP.y) * DETOUR;
          rw = road / WALK_SPEED;
          rb = road / BIKE_SPEED;
          rc = road / CAR_SPEED;
        }
        const inside = (fromInside + this.statInside[j]!) / INSIDE_WALK_SPEED;
        const tw = fromWalk && this.statWalkOk[j] === 2 && Number.isFinite(rw) ? rw + inside : Infinity;
        const tb = fromBike && this.statBikeOk[j] === 2 && Number.isFinite(rb) ? rb + inside + 2 * BIKE_OVERHEAD : Infinity;
        const tc = fromCar && this.statCarToOk[j] === 2 && Number.isFinite(rc) ? rc + PARK_BASE_TIME * 0.5 + this.statParking[j]! : Infinity;
        best = Math.min(tw, tb, tc);
      }
      if (best <= ACCESS_SECONDS[0]) {
        jobs15 += this.statJobs[j]!;
        shop15 += this.statShop[j]!;
      }
      if (best <= ACCESS_SECONDS[1]) {
        jobs30 += this.statJobs[j]!;
        shop30 += this.statShop[j]!;
      }
    }
    return { jobs15, jobs30, shop15, shop30 };
  }

  /** 居住计划项 home 的通勤用时和超限比例（按目的地权重和选方式概率的期望）。 */
  private commuteStats(st: EngineState, home: number, limit: number): CommuteStats {
    const from = this.plan[home]!;
    const fromParcel = from.parcel;
    const fromInside = this.statInside[home]!;
    const fromWalk = this.statWalkOk[home] === 2;
    const fromBike = this.statBikeOk[home] === 2;
    const fromCar = this.statCarFromOk[home] === 2;
    const limitSeconds = limit * 60;
    const cands = this.candidates[TRIP_PURPOSES.indexOf('commute')]!;
    let w = 0;
    let minutes = 0;
    let over = 0;
    for (let k = 0; k < cands.length; k++) {
      const j = cands[k]!;
      const to = this.plan[j]!;
      if (to.parcel === fromParcel) continue;
      const hit = this.network.lookup(fromParcel, to.parcel, this.roadScratch);
      let rw: number;
      let rb: number;
      let rc: number;
      let gravitySeconds: number;
      if (hit) {
        rw = this.roadScratch.walk;
        rb = this.roadScratch.bike;
        rc = this.roadScratch.car;
        gravitySeconds = Math.min(rw, rb, rc);
      } else {
        const dist = Math.hypot(to.x - from.x, to.y - from.y);
        gravitySeconds = dist / GRAVITY_SPEED;
        const road = dist * DETOUR;
        rw = road / WALK_SPEED;
        rb = road / BIKE_SPEED;
        rc = road / CAR_SPEED;
      }
      const rowW = this.statJobs[j]! * gravityDecay('commute', gravitySeconds);
      if (rowW <= 0) continue;
      const inside = (fromInside + this.statInside[j]!) / INSIDE_WALK_SPEED;
      const tw = fromWalk && this.statWalkOk[j] === 2 && Number.isFinite(rw) ? rw + inside : null;
      const tb = fromBike && this.statBikeOk[j] === 2 && Number.isFinite(rb) ? rb + inside + 2 * BIKE_OVERHEAD : null;
      const tc = fromCar && this.statCarToOk[j] === 2 && Number.isFinite(rc) ? rc + PARK_BASE_TIME * 0.5 + this.statParking[j]! : null;
      let best = Infinity;
      if (tw !== null) best = Math.min(best, tw + MODE_PENALTY.walk);
      if (tb !== null) best = Math.min(best, tb + MODE_PENALTY.bike);
      if (tc !== null) best = Math.min(best, tc + MODE_PENALTY.car);
      let pw = 0;
      let pb = 0;
      let pc = 0;
      let sum = 0;
      if (tw !== null) {
        pw = Math.exp(-(tw + MODE_PENALTY.walk - best) / MODE_SCALE);
        sum += pw;
      }
      if (tb !== null) {
        pb = Math.exp(-(tb + MODE_PENALTY.bike - best) / MODE_SCALE);
        sum += pb;
      }
      if (tc !== null) {
        pc = Math.exp(-(tc + MODE_PENALTY.car - best) / MODE_SCALE);
        sum += pc;
      }
      if (sum > 0) {
        pw /= sum;
        pb /= sum;
        pc /= sum;
      }
      if (tw !== null && pw > 0) {
        const q = rowW * pw;
        w += q;
        minutes += (q * tw) / 60;
        if (tw > limitSeconds) over += q;
      }
      if (tb !== null && pb > 0) {
        const q = rowW * pb;
        w += q;
        minutes += (q * tb) / 60;
        if (tb > limitSeconds) over += q;
      }
      if (tc !== null && pc > 0) {
        const q = rowW * pc;
        w += q;
        minutes += (q * tc) / 60;
        if (tc > limitSeconds) over += q;
      }
    }
    return w > 0 ? { avgMinutes: minutes / w, overLimit: over / w } : { avgMinutes: null, overLimit: null };
  }

  /** 一个地块的经营数据。 */
  private parcelStat(g: StatsGroup, st: EngineState, d: DoorReading | null): ParcelStat {
    const o = this.origins.get(g.marker) ?? emptyOrigin();
    return {
      marker: g.marker,
      kinds: g.items.map((i) => ({ kind: this.plan[i]!.kind, area: this.plan[i]!.area })),
      residents: g.residents,
      access: g.access!,
      commute: g.home >= 0 ? (g.commute ?? null) : null,
      trips: {
        walk: o.walk,
        bike: o.bike,
        car: o.car,
        completed: {
          walk: st.walking?.completedByOrigin.get(g.marker) ?? 0,
          bike: st.biking.completedByOrigin.get(g.marker) ?? 0,
          car: st.carCompletedByOrigin.get(g.marker) ?? 0,
        },
        unreachable: o.noMode + o.noRoute,
        noDestination: o.noDestination,
        gaveUp: o.walkGaveUp + (d?.gaveUp ?? 0),
      },
      door: d ? { queued: d.queued, avgWait: d.departed > 0 ? d.waitSum / d.departed : null, gaveUp: d.gaveUp, departed: d.departed, arrived: d.arrived } : null,
      events: this.events.filter((e) => e.marker === g.marker),
    };
  }

  /**
   * 地块的经营数据。marker 为 null 时给全部地块；给了标记点 id 时只算、只返回那个地块（可达性和通勤 O(n)），
   * 全城通勤指标每次最多算一批，算完才更新（之前沿用上一次的值）。
   * 通勤用时按重力模型的目的地权重和选方式概率求期望（不是实际完成的出行）；限值按地块居住人口合计定。
   */
  parcelStats(st: EngineState, time: number, marker: number | null = null): ParcelStatsResult {
    this.refreshEndpoints(st);
    this.ensureStatsFlags(st);
    const limit = this.statsLimit;
    if (marker === null) {
      for (const g of this.statsGroups) {
        if (g.access === undefined) g.access = this.accessibility(st, g.first);
        if (g.home >= 0 && g.commute === undefined) g.commute = this.commuteStats(st, g.home, limit);
      }
      this.advanceCityBatch(st, Infinity);
      const doors = new Map(st.doors.readings().map((d) => [d.key, d]));
      const parcels = this.statsGroups.map((g) => this.parcelStat(g, st, doors.get(`${g.marker}:vehicle`) ?? null));
      return {
        time,
        city: { population: this.statsPopulation, commuteLimit: limit, avgCommuteMinutes: this.statsCityAvg, commuteOverLimit: this.statsCityOverRatio },
        parcels,
        events: [...this.events],
      };
    }
    const g = this.statsByMarker.get(marker);
    if (g !== undefined) {
      if (g.access === undefined) g.access = this.accessibility(st, g.first);
      if (g.home >= 0 && g.commute === undefined) g.commute = this.commuteStats(st, g.home, limit);
    }
    this.advanceCityBatch(st, STATS_BATCH_PAIRS);
    return {
      time,
      city: { population: this.statsPopulation, commuteLimit: limit, avgCommuteMinutes: this.statsCityAvg, commuteOverLimit: this.statsCityOverRatio },
      parcels: g ? [this.parcelStat(g, st, st.doors.readingOf(`${g.marker}:vehicle`))] : [],
      events: [...this.events],
    };
  }
}
