import { VEHICLE_BIKE, VEHICLE_SPECS } from '../../../core/vehicleTypes';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph } from '../../graph/types';
import { sampleDistance } from '../placeGrid';
import type { Random } from '../random';
import type { EngineState } from '../state';
import { VEHICLE_DYNAMICS } from '../vehicleTypes';
import { FLAG_ROUTE_INVALID } from '../vehicles';
import { BikePlaces } from './bikePlaces';
import type { BikeRoutes } from './bikeRoutes';

// 自行车出行（docs/modules/bikes.md"自行车出行"）：自行车是 VehicleStore 里车型为 VEHICLE_BIKE 的车，跟驰、路口、横道与机动车同一套；
// 这里管出行的生成、路边出发和到达、寻路和统计。
// - 出行按泊松过程到达，出行率 = 自行车倍数 × 机动车出行率；起点按权重抽自行车能骑的车道上的位置，先抽直线距离再抽终点（bikePlaces.ts）。
// - 出发时寻路一次（bikeRoutes.ts），不可达的出行放弃并计数，不换终点重抽；之后只在走错车道和换图时重新寻路。
// - 在起点车道的弧长处放车：从最右一列起找前后空间够的一列，都不够时在出发点等；车头到达终点弧长时移除。
// 随机数只用自己的序列（BIKE_STREAM）：到达间隔、起终点、距离、个体参数。倍数为 0 时不取。

/** 出行直线距离：对数正态分布的中位数、对数标准差，截断在 [DISTANCE_MIN, DISTANCE_MAX]（米，游戏取值）。 */
const DISTANCE_MEDIAN = 2000;
const DISTANCE_SIGMA = 0.6;
const DISTANCE_MIN = 300;
const DISTANCE_MAX = 6000;
/** 每辆自行车的期望速度（m/s）均匀抽：CJJ 37 表 4.4.4 二、三级服务水平。 */
const SPEED_MIN = 3.5;
const SPEED_MAX = 5.5;
/** 自行车的车头时距基准值（秒）：单列跟驰，饱和流量约 2000 辆/h（CJJ 37 第 4.4.1 条一条自行车道 1400～1800 辆/h 同量级）。 */
const BIKE_HEADWAY = 1.0;
/** 因路网里自行车数到达上限而连续等出发超过这个时长（秒）的出行放弃。 */
const DEPART_WAIT_MAX = 60;

/** 等着出发的自行车出行：起点、终点、路线和个体参数。 */
interface Departure {
  lane: number;
  s: number;
  goal: number;
  goalS: number;
  route: Int32Array;
  readonly speed: number;
  readonly headway: number;
  /** 起点车道的列数（0 = 还没数过），和各列上次查到的"弧长在放车点之后的第一辆车"（hasRoom 的起点）；换图后清零。 */
  cols: number;
  hints: Int32Array | null;
  /** 开始因总量上限等待的模拟时刻；因起点车道放不下而等待时每步重置。 */
  since: number;
  /** 起点地块的标记点 id（经营数据的完成数用）；随机自行车或测试加的为 -1。 */
  originParcel: number;
}

/** 自行车出行的累计统计（Simulation.bikeStats）。 */
export interface BikeTripStats {
  /** 自行车倍数。 */
  readonly multiplier: number;
  /** 路网上的自行车。 */
  readonly riders: number;
  /** 找到路线、在出发点等空间的出行。 */
  readonly waiting: number;
  /** 驶入路网的出行。 */
  readonly departed: number;
  readonly completed: number;
  /** 起点到终点不可达而放弃的出行（含走错车道、换图后重新寻路不可达而移除的自行车）。 */
  readonly unreachable: number;
  /** 在距离区间里找不到终点而放弃的出行。 */
  readonly noDestination: number;
  /** 换图时所在的边或终点没了而移除的自行车、放弃的等待出发的出行。 */
  readonly editRemoved: number;
  /** 路线作废后骑到没有后继的车道末端而移除的自行车。 */
  readonly lost: number;
  /** 在停止线前等出口太久、被兜底移出路网的自行车（junction/gridlock.ts）。 */
  readonly gridlockRemoved: number;
  /** 等出发超过 DEPART_WAIT_MAX 而放弃的出行。 */
  readonly gaveUp: number;
  /** 驶入沿横道掉头连接边的累计次数。 */
  readonly rides: number;
  /** 完成的出行从驶入路网到到达的平均时间（秒）；还没有完成的出行时为 null。 */
  readonly averageTripTime: number | null;
  /** 骑过的里程里混行车道所占的比例；还没有骑过时为 null。 */
  readonly mixedShare: number | null;
}

export class Biking {
  private places: BikePlaces | null = null;
  private multiplier = 0;
  private ratePerMinute = 0;
  private nextTrip = Infinity;
  /** 有地块出行时为真：不再随机生成自行车出行，由 ParcelTrips 从地块门前的车道出发（setParcelMode）。 */
  private parcelMode = false;
  private waiting: Departure[] = [];
  // ---- 累计计数 ----
  private departed = 0;
  private completed = 0;
  private unreachable = 0;
  private noDestination = 0;
  private editRemoved = 0;
  private lost = 0;
  private gridlockRemoved = 0;
  private gaveUp = 0;
  /** 路网里最多容纳的自行车数（自行车能走的车道边（非机动车道、混行车道）总长 ÷ config.bikeSpacing，取值依据见 docs/modules/bikes-demand.md）；达到时新出行在出发点等。 */
  private readonly capacity: number;
  private rides = 0;
  private tripTimeSum = 0;
  private ridden = 0;
  private riddenMixed = 0;
  /** 从地块出发、已经骑到的出行数，按起点地块的标记点 id（经营数据的完成数）。 */
  completedByOrigin = new Map<number, number>();

  constructor(
    private readonly st: EngineState,
    readonly routes: BikeRoutes,
    readonly rng: Random,
  ) {
    const { g } = st;
    let columnLength = 0;
    const bikeBit = 1 << VEHICLE_BIKE;
    for (let e = 0; e < g.edgeCount; e++) if (g.edgeKind[e] === EDGE_LANE && (g.edgeVehicleTypes[e]! & bikeBit) !== 0) columnLength += g.edgeLength[e]!;
    this.capacity = columnLength / st.config.bikeSpacing;
  }

  /**
   * 自行车倍数和机动车出行率（每分钟）；出行率变了从 now 起重新抽下一次到达。倍数为 0 时不取随机数。
   * 不看路网里有没有能骑的车道：没有时每次到达都不生成出行（newTrip），修出能骑的路后不用重设倍数就开始生成。
   */
  setRates(multiplier: number, demandPerMinute: number, now: number): void {
    this.multiplier = Math.max(0, multiplier);
    const rate = this.multiplier * Math.max(0, demandPerMinute);
    if (rate === this.ratePerMinute) return;
    this.ratePerMinute = rate;
    this.nextTrip = rate > 0 ? now + this.rng.exponential(60 / rate) : Infinity;
  }

  get bikeMultiplier(): number {
    return this.multiplier;
  }

  /** 地块出行开关：打开后不再随机生成自行车出行；关掉时从 now 起重新抽下一次到达。换图后新建的 Biking 默认是关的（继承了旧的到达时刻）。 */
  setParcelMode(on: boolean, now: number): void {
    if (on === this.parcelMode) return;
    this.parcelMode = on;
    if (!on) this.nextTrip = this.ratePerMinute > 0 ? now + this.rng.exponential(60 / this.ratePerMinute) : Infinity;
  }

  /** 自行车能骑的车道上离 (x, y) 最近的位置（取小段中点）：车道边（第 0 列）和弧长；没有自行车能骑的车道时为 null。出入口小段不算。 */
  nearestPlace(x: number, y: number): { lane: number; s: number } | null {
    const { st, routes } = this;
    if (!this.places) this.places = new BikePlaces(st.g, routes, st.gateways);
    const places = this.places;
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < places.count; i++) {
      if (places.gateway[i] === 1) continue;
      const s = (places.s0[i]! + places.s1[i]!) / 2;
      const d = Math.hypot(routes.pointX(places.edge[i]!, s) - x, routes.pointY(places.edge[i]!, s) - y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best < 0 ? null : { lane: places.edge[best]!, s: (places.s0[best]! + places.s1[best]!) / 2 };
  }

  /** 抽一个骑车人的期望速度和车头时距（取 2 个随机数）。 */
  randomRider(rng: Random): { speed: number; headway: number } {
    const spread = this.st.config.headwaySpread;
    return { speed: rng.range(SPEED_MIN, SPEED_MAX), headway: BIKE_HEADWAY * rng.range(1 - spread, 1 + spread) };
  }

  /** 生成到模拟时刻 t 为止到达的出行，再按先后放出等着出发、前后有空间的自行车。在车辆移动之前调用。 */
  update(t: number): void {
    while (!this.parcelMode && this.nextTrip <= t) {
      this.newTrip();
      this.nextTrip += this.rng.exponential(60 / this.ratePerMinute);
    }
    if (this.waiting.length === 0) return;
    // 在途数每秒重数一次，两次之间按本步放出的车数递减
    if (t - this.countedAt >= 1) {
      this.countedAt = t;
      this.room = this.capacity - this.countRiders();
    }
    const giveUpAt = t - DEPART_WAIT_MAX;
    let k = 0;
    for (const d of this.waiting) {
      const full = this.room <= 0;
      if (this.tryDepart(d)) continue;
      if (!full) d.since = t;
      else if (d.since < giveUpAt) {
        this.gaveUp++;
        continue;
      }
      this.waiting[k++] = d;
    }
    this.waiting.length = k;
  }

  /** 还能放进路网的自行车数：每秒重数一次（countedAt 是上次数的时刻），之间放一辆减一。 */
  private room = 0;
  private countedAt = -Infinity;

  private countRiders(): number {
    const { store } = this.st;
    let n = 0;
    for (let v = 0; v < store.highWater; v++) if (store.alive[v] === 1 && store.type[v] === VEHICLE_BIKE) n++;
    return n;
  }

  stats(): BikeTripStats {
    const n = this.completed;
    const riders = this.countRiders();
    return {
      multiplier: this.multiplier,
      riders,
      waiting: this.waiting.length,
      departed: this.departed,
      completed: n,
      unreachable: this.unreachable,
      noDestination: this.noDestination,
      editRemoved: this.editRemoved,
      lost: this.lost,
      gridlockRemoved: this.gridlockRemoved,
      gaveUp: this.gaveUp,
      rides: this.rides,
      averageTripTime: n > 0 ? this.tripTimeSum / n : null,
      mixedShare: this.ridden > 0 ? this.riddenMixed / this.ridden : null,
    };
  }

  /** 生成一次出行。 */
  private newTrip(): void {
    const { st, rng, routes } = this;
    if (!this.places) this.places = new BikePlaces(st.g, routes, st.gateways);
    const places = this.places;
    if (places.count === 0) return;
    const o = places.pickPiece(rng);
    if (o < 0) return;
    const lane = places.edge[o]!;
    const s = rng.range(places.s0[o]!, places.s1[o]!);
    const d = sampleDistance(rng, DISTANCE_MEDIAN, DISTANCE_SIGMA, DISTANCE_MIN, DISTANCE_MAX);
    const speed = rng.range(SPEED_MIN, SPEED_MAX);
    const spread = st.config.headwaySpread;
    const headway = BIKE_HEADWAY * rng.range(1 - spread, 1 + spread);
    const x0 = routes.pointX(lane, s);
    const y0 = routes.pointY(lane, s);
    let k = places.pickNear(x0, y0, 0.8 * d, 1.2 * d, rng);
    if (k < 0) k = places.pickNear(x0, y0, 0.5 * d, 2 * d, rng);
    if (k < 0) {
      this.noDestination++;
      return;
    }
    this.addTrip(lane, s, places.edge[k]!, rng.range(places.s0[k]!, places.s1[k]!), speed, headway);
  }

  /**
   * 从车道边 lane 的弧长 s 处去车道边 goal 的弧长 goalS 处的出行（newTrip 抽好起终点后调用；测试直接调用）。
   * 寻路不可达时计数并返回 false，否则排进等待出发的队列，本步就试着出发。
   */
  addTrip(lane: number, s: number, goal: number, goalS: number, speed: number, headway: number, originParcel = -1): boolean {
    const len = VEHICLE_SPECS[VEHICLE_BIKE]!.length;
    // 车尾不伸到上一条边上
    const at = Math.min(Math.max(s, len), this.st.g.edgeLength[lane]!);
    if (!this.routes.search(lane, at, goal, goalS, speed)) {
      this.unreachable++;
      return false;
    }
    const route = this.routes.path.slice(0, this.routes.pathLength);
    this.waiting.push({ lane: this.st.g.edgeFirstColumn[lane]!, s: at, goal, goalS, route, speed, headway, cols: 0, hints: null, since: this.st.time, originParcel });
    return true;
  }

  /** 出发点所在车道有一列前后有空间时在那一列放车，返回 true。d.lane 是第 0 列，各列紧跟在它后面。 */
  private tryDepart(d: Departure): boolean {
    const { st } = this;
    const { g, store, lists } = st;
    if (this.room <= 0) return false;
    const len = VEHICLE_SPECS[VEHICLE_BIKE]!.length;
    if (d.cols === 0) {
      let last = d.lane;
      while (last + 1 < g.edgeCount && g.edgeFirstColumn[last + 1] === d.lane) last++;
      d.cols = last - d.lane + 1;
      d.hints = new Int32Array(d.cols).fill(-1);
    }
    const last = d.lane + d.cols - 1;
    let lane = -1;
    let s = 0;
    for (let x = last; x >= d.lane; x--) {
      s = Math.min(Math.max((d.s * g.edgeLength[x]!) / g.edgeLength[d.lane]!, len), g.edgeLength[x]!);
      if (this.hasRoom(x, s, len, d.hints!, x - d.lane)) {
        lane = x;
        break;
      }
    }
    if (lane === -1) return false;
    const slot = store.add();
    store.type[slot] = VEHICLE_BIKE;
    store.length[slot] = len;
    store.accel[slot] = VEHICLE_DYNAMICS[VEHICLE_BIKE]!.accel;
    store.maxSpeed[slot] = d.speed;
    store.headway[slot] = d.headway;
    store.originParcel[slot] = d.originParcel;
    store.departTime[slot] = st.time;
    store.edgeEnterTime[slot] = st.time;
    store.goalS[slot] = d.goalS;
    st.pool.assign(store, slot, d.route, d.route.length);
    store.s[slot] = s;
    lists.insert(store, slot, lane);
    this.departed++;
    this.room--;
    this.addRidden(lane, -s);
    return true;
  }

  /**
   * 车道 lane 上车头放在 s 处、车长 len 的自行车前后有没有空间：到前车车尾不小于最小间距；
   * 后车按舒适减速度停得下、并保持最小间距和车头时距。不看相邻的边。
   */
  private hasRoom(lane: number, s: number, len: number, hints: Int32Array, col: number): boolean {
    const { store, lists, config: c, edgeStop } = this.st;
    const stop = edgeStop[lane]!;
    if (stop !== Infinity && stop < s + c.idmMinGap && stop > s - len - c.idmMinGap) return false;
    const ahead = this.firstBeyondNear(lane, s, hints, col);
    if (ahead !== -1 && store.s[ahead]! - store.length[ahead]! - s < c.idmMinGap) return false;
    const behind = ahead === -1 ? lists.front[lane]! : store.behind[ahead]!;
    if (behind === -1) return true;
    const vb = store.v[behind]!;
    return s - len - store.s[behind]! >= c.idmMinGap + vb * store.headway[behind]! + (vb * vb) / (2 * c.idmDecel);
  }

  /**
   * 等了很久的出发点每步都问同一处：从上次的结果出发沿链表挪到位，结果与 lists.firstBeyond 相同；
   * 上次的车已离开这条边（或槽位被别的边复用）时才从头找。
   */
  private firstBeyondNear(lane: number, s: number, hints: Int32Array, col: number): number {
    const { store, lists } = this.st;
    let v = hints[col]!;
    if (v === -1 || store.alive[v] !== 1 || store.edge[v] !== lane) {
      v = lists.firstBeyond(store, lane, s);
    } else if (store.s[v]! > s) {
      for (let b = store.behind[v]!; b !== -1 && store.s[b]! > s; b = store.behind[v]!) v = b;
    } else {
      do v = store.ahead[v]!;
      while (v !== -1 && store.s[v]! <= s);
    }
    hints[col] = v;
    return v;
  }

  /**
   * crossEdges 每步先问：自行车 slot 在路线最后一条车道边上、车头已到终点弧长时完成出行并移除，返回 true。
   * 在连接边上（路线游标已指向它的出口车道）时还没到。
   */
  arrive(slot: number): boolean {
    const { store, pool } = this.st;
    const last = store.routeLength[slot]! - 1;
    if (store.cursor[slot] !== last || store.s[slot]! < store.goalS[slot]!) return false;
    const e = store.edge[slot]!;
    if (this.st.g.edgeFirstColumn[e] !== pool.get(store.routeStart[slot]!, last)) return false;
    this.finish(slot, e, true);
    return true;
  }

  /** 自行车 slot 骑到边 e 的末端时没有下一条边：在终点所在的边上算完成（终点就在末端），否则算迷路。移除车辆。 */
  endOfLane(slot: number, e: number): void {
    const { store, pool } = this.st;
    const last = store.routeLength[slot]! - 1;
    const done = store.cursor[slot] === last && this.st.g.edgeFirstColumn[e] === pool.get(store.routeStart[slot]!, last) && (store.flags[slot]! & FLAG_ROUTE_INVALID) === 0;
    this.finish(slot, e, done);
  }

  private finish(slot: number, e: number, done: boolean): void {
    const { st } = this;
    if (done) {
      this.completed++;
      const origin = st.store.originParcel[slot]!;
      if (origin >= 0) this.completedByOrigin.set(origin, (this.completedByOrigin.get(origin) ?? 0) + 1);
      this.tripTimeSum += st.time - st.store.departTime[slot]!;
      this.addRidden(e, Math.min(st.store.goalS[slot]!, st.g.edgeLength[e]!));
    } else {
      this.lost++;
    }
    this.st.removeVehicle(slot);
  }

  /** 自行车驶入沿横道掉头的连接边（movement.ts）。 */
  onRide(): void {
    this.rides++;
  }

  /** 自行车驶出边 e（整条骑过）。 */
  onExit(e: number): void {
    this.addRidden(e, this.st.g.edgeLength[e]!);
  }

  private addRidden(e: number, meters: number): void {
    this.addMeters(meters, this.routes.mixed[e] === 1);
  }

  private addMeters(meters: number, mixed: boolean): void {
    this.ridden += meters;
    if (mixed) this.riddenMixed += meters;
  }

  /**
   * 没骑完就移除的自行车（不可达、修路时移除）：补上所在边上已骑的 s 米。出发时记过起点弧长的负数、
   * 整条边驶出时才记整条长度（onExit），不补时在起点边上被移除的车只剩那笔负数。mixed：所在边是不是混行车道。
   */
  dropRider(s: number, mixed: boolean): void {
    this.addMeters(s, mixed);
  }

  /** 兜底移除在停止线前等出口太久的自行车（junction/gridlock.ts）。 */
  removeStuck(slot: number): void {
    const { store } = this.st;
    this.dropRider(store.s[slot]!, this.routes.mixed[store.edge[slot]!] === 1);
    this.gridlockRemoved++;
    this.st.removeVehicle(slot);
  }

  /**
   * 走错车道（路线已作废）时从当前位置重新寻路到原终点：在连接边上从它的出口车道起点算。
   * 不可达时计数并移除，返回 false。
   */
  reroute(slot: number): boolean {
    const { g, store, pool } = this.st;
    const goal = pool.get(store.routeStart[slot]!, store.routeLength[slot]! - 1);
    if (!this.routeFrom(slot, store.edge[slot]!, store.s[slot]!, goal, g)) {
      this.unreachable++;
      this.addRidden(store.edge[slot]!, store.s[slot]!);
      this.st.removeVehicle(slot);
      return false;
    }
    return true;
  }

  /** 从边 e 的弧长 s 处（在连接边上时从出口车道起点）寻路到车道边 goal 的 goalS[slot] 处，成功时换上路线。 */
  private routeFrom(slot: number, e: number, s: number, goal: number, g: LaneGraph): boolean {
    const { store, pool } = this.st;
    const onConnection = g.edgeKind[e] === EDGE_CONNECTION;
    const start = onConnection ? g.edgeOutLane[e]! : e;
    if (!this.routes.search(start, onConnection ? 0 : s, goal, store.goalS[slot]!, store.maxSpeed[slot]!)) return false;
    pool.assign(store, slot, this.routes.path, this.routes.pathLength);
    store.flags[slot]! &= ~FLAG_ROUTE_INVALID;
    return true;
  }

  /**
   * 换图（graphChange.ts）：自行车 slot 已按机动车的规则对应到新图的边 e、弧长 s 上（还没放进边的列表）。
   * 终点按边的稳定键和弧长比例对应，再从新位置重新寻路。终点对应不上或不可达时计数并返回 false，由调用方移除。
   */
  moveBike(old: EngineState, slot: number, e: number, s: number, toNew: Int32Array): boolean {
    const { store, pool } = old;
    const oldGoal = pool.get(store.routeStart[slot]!, store.routeLength[slot]! - 1);
    const goal = toNew[oldGoal]!;
    if (goal < 0 || this.routes.lane[goal] !== 1) {
      this.editRemoved++;
      return false;
    }
    store.goalS[slot] = (store.goalS[slot]! * this.st.g.edgeLength[goal]!) / old.g.edgeLength[oldGoal]!;
    if (!this.routeFrom(slot, e, s, goal, this.st.g)) {
      this.unreachable++;
      return false;
    }
    return true;
  }

  /** 换图时所在的边没了、或放不下而移除的自行车（graphChange.ts 移除车辆后调用）。 */
  countEditRemoved(): void {
    this.editRemoved++;
  }

  /** 换图：接过旧图上的倍数、出行率、下一次到达和计数；等待出发的出行按稳定键对应起终点后重新寻路。 */
  inherit(old: Biking, toNew: Int32Array): void {
    this.multiplier = old.multiplier;
    this.ratePerMinute = old.ratePerMinute;
    this.nextTrip = old.nextTrip;
    this.departed = old.departed;
    this.completed = old.completed;
    this.unreachable = old.unreachable;
    this.noDestination = old.noDestination;
    this.editRemoved = old.editRemoved;
    this.lost = old.lost;
    this.gridlockRemoved = old.gridlockRemoved;
    this.gaveUp = old.gaveUp;
    this.rides = old.rides;
    this.tripTimeSum = old.tripTimeSum;
    this.ridden = old.ridden;
    this.riddenMixed = old.riddenMixed;
    this.completedByOrigin = old.completedByOrigin;
    const g = this.st.g;
    const og = old.st.g;
    for (const d of old.waiting) {
      const lane = toNew[d.lane]!;
      const goal = toNew[d.goal]!;
      if (lane < 0 || goal < 0 || this.routes.lane[lane] !== 1 || this.routes.lane[goal] !== 1) {
        this.editRemoved++;
        continue;
      }
      // 车尾不伸到上一条边上（同 addTrip）
      const s = Math.min(Math.max((d.s * g.edgeLength[lane]!) / og.edgeLength[d.lane]!, VEHICLE_SPECS[VEHICLE_BIKE]!.length), g.edgeLength[lane]!);
      const goalS = (d.goalS * g.edgeLength[goal]!) / og.edgeLength[d.goal]!;
      if (!this.routes.search(lane, s, goal, goalS, d.speed)) {
        this.unreachable++;
        continue;
      }
      this.waiting.push({ ...d, lane, s, goal, goalS, route: this.routes.path.slice(0, this.routes.pathLength), cols: 0, hints: null });
    }
  }
}
