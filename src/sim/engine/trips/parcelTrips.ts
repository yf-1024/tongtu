import {
  DEPARTURE_SHARE,
  FREIGHT_RATE,
  FREIGHT_TRUCK_SHARE,
  INBOUND_SHARE,
  OUTSIDE_SHARE,
  RESIDENT_PURPOSE_SHARE,
  THROUGH_PEAK,
  TRIP_MODES,
  TRIP_PURPOSES,
  type TripMode,
  type TripPurpose,
  attraction,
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
  straightGravityTime,
  straightRoadTimes,
  throughCurve,
  type RoadTimes,
} from '../../../core/trips/tripModel';
import type { TripParcel } from '../../../core/trips/tripParcels';
import { VEHICLE_CAR, VEHICLE_SMALL_TRUCK, VEHICLE_TRUCK } from '../../../core/vehicleTypes';
import { STEP_SECONDS } from '../config';
import { NETWORK_BUDGET, NetworkTimes, type NetworkTimesInfo, type PlaceAnchor } from './networkTimes';
import { PERSON_SPEED_MAX, PERSON_SPEED_MIN } from '../pedestrians/pedestrians';
import { type Random } from '../random';
import type { EngineState } from '../state';

// 地块出行生成（docs/design/trips.md，docs/modules/parcel-trips.md）：按时刻、地块的建筑面积和性质放出出行，
// 抽目的地、选方式，再交给门（机动车）、Walking（步行）、Biking（自行车）。有地块时替代出入口随机出行、随机步行和随机自行车。
// 出行按非齐次泊松过程到达：全城总出行率每 RATE_REFRESH 个钟点秒重算一次；累计 率 × 步长，超过一个 Exp(1) 随机量就放出一次出行。
// 随机数只用自己的序列（TRIP_STREAM），没有地块时不取。

/** 总出行率每过这么多时刻秒重算一次（高峰里 1 个时刻分钟约 12 模拟秒）。 */
const RATE_REFRESH = 60;
/** 每步最多放出的出行数：保护计算量，超出的部分丢弃。 */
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
  setPlan(plan: readonly TripParcel[]): void {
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
    }
    if (this.dirty || Math.abs(clock - this.tableAt) >= RATE_REFRESH || clock < this.tableAt) this.rebuild(st, clock);
    if (this.total <= 0) return;
    this.acc += this.total * STEP_SECONDS;
    if (this.need < 0) this.need = this.rng.exponential(1);
    let emitted = 0;
    while (this.acc >= this.need) {
      this.acc -= this.need;
      this.need = this.rng.exponential(1);
      if (emitted++ >= MAX_PER_STEP) {
        this.acc = 0;
        break;
      }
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
      return;
    }
    this.counts.car.generated++;
    if (outbound) this.pushCar(st, end, { gateway }, type);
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
        return;
      }
      this.counts.car.generated++;
      this.pushCar(st, from, { gateway }, VEHICLE_CAR);
      return;
    }
    const j = this.pickDestination(i, p);
    if (j < 0) {
      this.counts.noDestination++;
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
    const from = this.plan[i]!;
    const to = this.plan[j]!;
    const a = this.endpoint(st, i);
    const b = this.endpoint(st, j);
    const driveFrom = this.driveEnd(st, i, true);
    const driveTo = this.driveEnd(st, j, false);
    const inside = (p: TripParcel): number => (p.walk ? Math.hypot(p.walk.x - p.x, p.walk.y - p.y) : 0);
    const road = this.roadTimes(from, to);
    const times = estimateTimes({
      road: {
        walk: st.walking !== null && a.walk !== null && b.walk !== null ? road.walk : Infinity,
        bike: a.bike !== null && b.bike !== null ? road.bike : Infinity,
        car: driveFrom !== null && driveTo !== null ? road.car : Infinity,
      },
      walkInside: [inside(from), inside(to)],
      parkingAtDestination: parkingTime(this.spaces[j]!, this.hourly[j]!),
    });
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
      return;
    }
    switch (mode) {
      case 'walk':
        this.startWalk(st, a.walk!, b.walk!);
        return;
      case 'bike':
        this.startBike(st, a.bike!, b.bike!);
        return;
      case 'car':
        this.counts.car.generated++;
        this.pushCar(st, driveFrom!, driveTo!, VEHICLE_CAR);
        return;
    }
  }

  private startWalk(st: EngineState, a: { edge: number; s: number }, b: { edge: number; s: number }): void {
    const walking = st.walking!;
    this.counts.walk.generated++;
    if (walking.count >= walking.maxWalkers) {
      this.counts.walk.gaveUp++;
      return;
    }
    const free = this.rng.range(PERSON_SPEED_MIN, PERSON_SPEED_MAX);
    walking.addTrip(st.time, a.edge, a.s, b.edge, b.s, free, this.rng.nextU32());
  }

  private startBike(st: EngineState, a: { lane: number; s: number }, b: { lane: number; s: number }): void {
    this.counts.bike.generated++;
    const rider = st.biking.randomRider(this.rng);
    st.biking.addTrip(a.lane, a.s, b.lane, b.s, rider.speed, rider.headway);
  }

  /** 机动车出行交给门或出入口的排队。 */
  private pushCar(st: EngineState, from: DriveEnd, to: DriveEnd, type: number): void {
    if ('door' in from) {
      if ('door' in to) st.doors.push(from.door, -1, to.door, type);
      else st.doors.push(from.door, to.gateway, -1, type);
    } else if ('door' in to) st.queues.push(from.gateway, -1, type, -1, to.door);
    else st.queues.push(from.gateway, to.gateway, type);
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
}
