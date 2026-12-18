import type { LaneGraph } from '../../graph/types';
import { WALK_CROSSWALK, WALK_SIDEWALK, type WalkGraph } from '../../graph/walkTypes';
import { PERSON_SPEED_MAX, PERSON_SPEED_MIN, type Pedestrians } from '../pedestrians/pedestrians';
import type { Random } from '../random';
import type { SignalController } from '../signals/controller';
import { sampleDistance } from '../placeGrid';
import { Crowding } from './crowding';
import { EventHeap } from './eventHeap';
import { WalkPlaces, type WalkPose, walkLocate, walkNearest, walkPointAt } from './walkPlaces';
import { WalkSearch, routeItem } from './walkSearch';

// 步行出行（docs/modules/walk-trips.md）：行人在步行网络上从起点走到终点。
// - 出行按泊松过程到达，出行率 = 步行倍数 × 机动车出行率；起点按权重抽人行道上的位置，先抽直线距离再抽终点（walkPlaces.ts）。
// - 出发时在步行网络上寻路一次（walkSearch.ts），不可达的出行放弃并计数，不换终点重抽。
// - 事件驱动的一维移动：人在一条边上匀速走，位置 = 进入时已走的距离 + 速度 × (t − 进入时刻)；
//   只在走到边末端时处理一次（按时刻排的最小堆），每步的开销与这一步走到边末端的人数成正比，与人数无关。
// - 走到横道时交给 Pedestrians（arrive），等灯、起步、让行沿用做法 A；走完横道后 Pedestrians 记进 finished，这里接着走下一条边。
//   正走向横道的人在进入横道前那条边时登记到达时刻（Pedestrians.announce），车辆让行据此预判。
// - 通行能力：走上人行道、转角边时按这条边上的人数定速度（crowding.ts），在这条边上不变；横道的起步率在 Pedestrians 里。
// 随机数只用自己的序列（WALK_STREAM）：到达间隔、起终点、距离、速度、个体系数的种子。

/** 出行直线距离：对数正态分布的中位数、对数标准差，截断在 [DISTANCE_MIN, DISTANCE_MAX]（米，游戏取值）。 */
const DISTANCE_MEDIAN = 500;
const DISTANCE_SIGMA = 0.6;
const DISTANCE_MIN = 100;
const DISTANCE_MAX = 2000;
/** 绕行系数超过它的出行单独计数。 */
const DETOUR_LIMIT = 2;
/** 路网上同时最多的行人数：到了就不再生成新的步行出行（计入 overflow）。每个人占约 0.5 KB，步行倍数 40、出行率 3000 时 10 分钟就有 100 万人，Worker 内存和每步耗时都会失控。 */
export const MAX_WALKERS = 300_000;
/** 换图时所在人行道没了，投影到接替的人行道上允许的最大水平距离（米）。 */
const PLACE_TOLERANCE = 3;

/** 一个步行出行的人。只由 Walking 修改；快照和查询（walkerSnapshot.ts）只读。 */
export interface Person {
  readonly id: number;
  /** 自由步速（m/s），寻路代价按它算。 */
  readonly free: number;
  /** 当前边上的速度（m/s）：自由步速和这条边拥挤时的速度上限取小。 */
  speed: number;
  readonly seed: number;
  /** 出发时刻、起终点直线距离（米）。 */
  readonly depart: number;
  readonly straight: number;
  /** 起点地块的标记点 id（经营数据的完成数用）；随机步行或测试加的为 -1。 */
  readonly originParcel: number;
  /** 起点位置（core 坐标），选中时画起点标记。 */
  readonly ox: number;
  readonly oy: number;
  readonly oz: number;
  /** 路线（walkSearch.ts 的 routeItem）和当前所在的项。 */
  route: number[];
  at: number;
  /** 当前边上：计时起点的时刻和那时沿走向已走的距离，要走到的距离（沿走向从这条边的起端量）。 */
  t0: number;
  u0: number;
  uEnd: number;
  /** 终点：边和弧长（从边的 from 端量起）。 */
  destEdge: number;
  destS: number;
  /** 已走完的距离（米）。 */
  walked: number;
  /** 正在横道上（在 Pedestrians 里等或走）。 */
  crossing: boolean;
  /** 计在 Crowding 里的边；不在人行道、转角边上时为 -1。 */
  onEdge: number;
  /** 换图后路线对不上：走到当前边末端时重新寻路。 */
  broken: boolean;
  /** 登记在 Pedestrians 的到达（announce）：横道、方向、时刻；没有时 annW 为 -1。 */
  annW: number;
  annDir: 0 | 1;
  annTime: number;
}

/** 步行出行的累计统计（Simulation.walkStats）。 */
export interface WalkTripStats {
  /** 步行倍数。 */
  readonly multiplier: number;
  /** 路网上的行人（含在横道上的）。 */
  readonly walkers: number;
  /** 找到路线、出发的出行。 */
  readonly departed: number;
  readonly completed: number;
  /** 起点到终点在步行网络上不可达而放弃的出行（含换图后重新寻路不可达而移除的人）。 */
  readonly unreachable: number;
  /** 在距离区间里找不到终点而放弃的出行。 */
  readonly noDestination: number;
  /** 换图时所在的边或终点没了而移除的人。 */
  readonly editRemoved: number;
  /** 路网上的行人已满 MAX_WALKERS 而放弃的出行。 */
  readonly overflow: number;
  /** 完成的出行的平均绕行系数（实际走过的路径长 ÷ 起终点直线距离）、绕行系数大于 2 的占比、平均出行时间（秒）；还没有完成的出行时为 null。 */
  readonly averageDetour: number | null;
  readonly detourOver2Share: number | null;
  readonly averageTripTime: number | null;
  /** 人行道服务水平一至四级的长度占比（按近 60 s 的平均人数，crowding.ts）；没有人行道时为 null。 */
  readonly sidewalkLevels: readonly [number, number, number, number] | null;
  /** 走上人行道、转角边时因拥挤走得比自由步速慢的人次。 */
  readonly crowdSlowed: number;
  /** 横道端排队人数的历史最大值、一个起步窗口结束时还有人没起步的次数（Pedestrians）。 */
  readonly crosswalkMaxQueue: number;
  readonly crosswalkLeftovers: number;
}

export class Walking {
  private readonly people = new Map<number, Person>();
  private readonly heap = new EventHeap();
  private readonly search: WalkSearch;
  /** 每条边额外的寻路代价（WalkSearch 的 crossCost）；不能走的横道为 Infinity。 */
  private readonly crossCost: Float64Array;
  private readonly crowd: Crowding;
  /** stats 里服务水平占比的缓存和算它的时刻（每秒最多算一次）。 */
  private levelShares: [number, number, number, number] | null = null;
  private levelTime = -Infinity;
  private places: WalkPlaces | null = null;
  private multiplier = 0;
  private ratePerMinute = 0;
  private nextTrip = Infinity;
  private nextId = 0;
  /** 有地块出行时为真：不再随机生成步行出行，由 ParcelTrips 从地块的人行门出发（setParcelMode）。 */
  private parcelMode = false;
  /** 最近一次 update 的模拟时刻（换图时人的位置按它算）。 */
  private time = 0;
  private readonly at = { x: 0, y: 0 };
  private readonly pose: WalkPose = { x: 0, y: 0, z: 0, tx: 1, ty: 0 };
  // ---- 累计计数 ----
  private departed = 0;
  private completed = 0;
  private unreachable = 0;
  private noDestination = 0;
  private editRemoved = 0;
  private overflow = 0;
  /** 行人数上限，默认 MAX_WALKERS；测试里调小。 */
  maxWalkers = MAX_WALKERS;
  private detourSum = 0;
  private detourOver = 0;
  private tripTimeSum = 0;
  private crowdSlowed = 0;
  /** 从地块出发、已经走完的出行数，按起点地块的标记点 id（经营数据的完成数）。 */
  completedByOrigin = new Map<number, number>();

  /**
   * old 是换图前的步行出行：人按步行网络边的稳定键对应到新图（segMap 是路段切分、合并的对应，见 segmentSplits.ts），
   * 计数、出行率和下一次到达沿用。Pedestrians 已经接过横道上的人（同一横道的标识）。
   */
  constructor(
    private readonly g: LaneGraph,
    readonly walk: WalkGraph,
    signals: SignalController,
    private readonly pedestrians: Pedestrians,
    readonly rng: Random,
    old: Walking | null = null,
    segMap: ReadonlyMap<number, readonly number[]> = new Map(),
  ) {
    const waits = signals.crosswalkRouteWaits();
    const crossCost = new Float64Array(walk.edgeCount);
    for (let e = 0; e < walk.edgeCount; e++) {
      if (walk.edgeKind[e] !== WALK_CROSSWALK) continue;
      const w = walk.edgeCrosswalk[e]!;
      // 带方框的横道只有一组行人灯，人通常一次绿灯走完各段：红灯等待只算第 1 段
      crossCost[e] = pedestrians.people[w] ? (g.crosswalkLeg[w]! > 1 ? 0 : waits[w]!) : Infinity;
    }
    this.crossCost = crossCost;
    this.search = new WalkSearch(walk, crossCost);
    this.crowd = new Crowding(walk);
    if (old) this.inherit(old, segMap);
  }

  /** 步行倍数和机动车出行率（每分钟）；出行率变了从 now 起重新抽下一次到达。倍数为 0 时不取随机数，过街改回泊松到达。 */
  setRates(multiplier: number, demandPerMinute: number, now: number): void {
    this.multiplier = Math.max(0, multiplier);
    this.pedestrians.setPoisson(!(this.multiplier > 0));
    const rate = this.multiplier * Math.max(0, demandPerMinute);
    if (rate === this.ratePerMinute) return;
    this.ratePerMinute = rate;
    this.nextTrip = rate > 0 ? now + this.rng.exponential(60 / rate) : Infinity;
  }

  get walkMultiplier(): number {
    return this.multiplier;
  }

  /**
   * 地块出行开关：打开后不再随机生成步行出行，行人过街由地块的步行出行产生；关掉时从 now 起重新抽下一次到达。
   * 换图后新建的 Walking 默认是关的，由调用方重新打开（打开不取随机数）。
   */
  setParcelMode(on: boolean, now: number): void {
    if (on === this.parcelMode) return;
    this.parcelMode = on;
    this.pedestrians.setPoisson(!(on || this.multiplier > 0));
    if (!on) this.nextTrip = this.ratePerMinute > 0 ? now + this.rng.exponential(60 / this.ratePerMinute) : Infinity;
  }

  /** 步行网络边 e 的额外代价（秒）：横道的预计等待，不能走的横道为 Infinity，其余为 0。路网用时表用。 */
  extraCost(e: number): number {
    return this.crossCost[e]!;
  }

  /** 步行网络上离 (x, y) 最近的人行道位置：边和弧长；没有人行道时为 null。 */
  nearestSidewalk(x: number, y: number): { edge: number; s: number } | null {
    const walk = this.walk;
    const out = { s: 0, d: 0 };
    let best: { edge: number; s: number } | null = null;
    let bestD = Infinity;
    for (let e = 0; e < walk.edgeCount; e++) {
      if (walk.edgeKind[e] !== WALK_SIDEWALK || walk.edgeLength[e]! <= 0) continue;
      walkNearest(walk, e, x, y, out);
      if (out.d < bestD) {
        bestD = out.d;
        best = { edge: e, s: out.s };
      }
    }
    return best;
  }

  /** 路网上的人，按编号查；只读。 */
  get persons(): ReadonlyMap<number, Person> {
    return this.people;
  }

  /** 路网上的行人数（含在横道上的）。 */
  get count(): number {
    return this.people.size;
  }

  /** 推进到模拟时刻 t：接回走完横道的人，生成到 t 为止到达的出行，处理到 t 为止走到边末端的人。在 Pedestrians.update 之前调用。 */
  update(t: number): void {
    this.time = t;
    const fin = this.pedestrians.finished;
    for (let i = 0; i < fin.length; i += 2) {
      const p = this.people.get(fin[i]!);
      if (!p || !p.crossing) continue;
      p.crossing = false;
      p.walked += this.walk.edgeLength[p.route[p.at]! >> 1]!;
      this.advance(p, fin[i + 1]!);
    }
    fin.length = 0;
    while (!this.parcelMode && this.nextTrip <= t) {
      this.newTrip(this.nextTrip);
      this.nextTrip += this.rng.exponential(60 / this.ratePerMinute);
    }
    const heap = this.heap;
    while (heap.peekTime() <= t) {
      const time = heap.peekTime();
      const p = this.people.get(heap.pop());
      if (!p) continue;
      this.leaveEdge(p, time);
      p.walked += Math.max(0, p.uEnd - p.u0);
      this.advance(p, time);
    }
  }

  stats(): WalkTripStats {
    const n = this.completed;
    return {
      multiplier: this.multiplier,
      walkers: this.people.size,
      departed: this.departed,
      completed: n,
      unreachable: this.unreachable,
      noDestination: this.noDestination,
      editRemoved: this.editRemoved,
      overflow: this.overflow,
      averageDetour: n > 0 ? this.detourSum / n : null,
      detourOver2Share: n > 0 ? this.detourOver / n : null,
      averageTripTime: n > 0 ? this.tripTimeSum / n : null,
      sidewalkLevels: this.sidewalkLevels(),
      crowdSlowed: this.crowdSlowed,
      crosswalkMaxQueue: this.pedestrians.maxQueue,
      crosswalkLeftovers: this.pedestrians.leftovers,
    };
  }

  /** 每条步行网络边现在的服务水平（Crowding.level）：人行道、转角 1～4，横道 0。叠加层用。 */
  edgeLevels(): Uint8Array {
    const out = new Uint8Array(this.walk.edgeCount);
    for (let e = 0; e < out.length; e++) out[e] = this.crowd.level(e, this.time);
    return out;
  }

  /** 人行道服务水平的长度占比，同一模拟秒内复用。 */
  private sidewalkLevels(): readonly [number, number, number, number] | null {
    if (this.time - this.levelTime < 1) return this.levelShares;
    this.levelTime = this.time;
    const walk = this.walk;
    const sum: [number, number, number, number] = [0, 0, 0, 0];
    let total = 0;
    for (let e = 0; e < walk.edgeCount; e++) {
      if (walk.edgeKind[e] !== WALK_SIDEWALK) continue;
      const len = walk.edgeLength[e]!;
      sum[this.crowd.level(e, this.time) - 1]! += len;
      total += len;
    }
    this.levelShares = total > 0 ? [sum[0] / total, sum[1] / total, sum[2] / total, sum[3] / total] : null;
    return this.levelShares;
  }

  /** 生成一次在 time 出发的出行。 */
  private newTrip(time: number): void {
    if (this.people.size >= this.maxWalkers) {
      this.overflow++;
      return;
    }
    const { walk, rng } = this;
    if (!this.places) this.places = new WalkPlaces(this.g, walk);
    const places = this.places;
    if (places.count === 0) return;
    const o = places.pickPiece(rng);
    const e0 = places.edge[o]!;
    const s0 = rng.range(places.s0[o]!, places.s1[o]!);
    const d = sampleDistance(rng, DISTANCE_MEDIAN, DISTANCE_SIGMA, DISTANCE_MIN, DISTANCE_MAX);
    const free = rng.range(PERSON_SPEED_MIN, PERSON_SPEED_MAX);
    const seed = rng.nextU32();
    walkPointAt(walk, e0, s0, this.at);
    const x0 = this.at.x;
    const y0 = this.at.y;
    let k = places.pickNear(x0, y0, 0.8 * d, 1.2 * d, rng);
    if (k < 0) k = places.pickNear(x0, y0, 0.5 * d, 2 * d, rng);
    if (k < 0) {
      this.noDestination++;
      return;
    }
    this.addTrip(time, e0, s0, places.edge[k]!, rng.range(places.s0[k]!, places.s1[k]!), free, seed);
  }

  /**
   * 在 time 从边 e0 弧长 s0 出发去边 e1 弧长 s1、自由步速 free 的出行（newTrip 抽好起终点后调用；测试直接调用）。
   * 寻路不可达时计数并返回 -1，否则返回人的编号。
   */
  addTrip(time: number, e0: number, s0: number, e1: number, s1: number, free: number, seed: number, originParcel = -1): number {
    const walk = this.walk;
    if (!this.search.search(e0, s0, e1, s1, free, seed)) {
      this.unreachable++;
      return -1;
    }
    walkLocate(walk, e0, s0, this.pose);
    const x0 = this.pose.x;
    const y0 = this.pose.y;
    const z0 = this.pose.z;
    walkPointAt(walk, e1, s1, this.at);
    const p: Person = {
      id: this.nextId++,
      free,
      speed: free,
      seed,
      depart: time,
      straight: Math.hypot(this.at.x - x0, this.at.y - y0),
      originParcel,
      ox: x0,
      oy: y0,
      oz: z0,
      route: this.search.route.slice(),
      at: 0,
      t0: time,
      u0: 0,
      uEnd: 0,
      destEdge: e1,
      destS: s1,
      walked: 0,
      crossing: false,
      onEdge: -1,
      broken: false,
      annW: -1,
      annDir: 0,
      annTime: 0,
    };
    this.people.set(p.id, p);
    this.departed++;
    this.enterEdge(p, 0, time, this.offsetOf(p.route[0]!, s0));
    return p.id;
  }

  /** 走完当前边（或横道）后：重新寻路（换图后路线对不上时）、到达终点，或进入下一条边。 */
  private advance(p: Person, time: number): void {
    if (p.broken) {
      const item = p.route[p.at]!;
      const e = item >> 1;
      const s = (item & 1) === 0 ? p.uEnd : this.walk.edgeLength[e]! - p.uEnd;
      if (!this.search.search(e, s, p.destEdge, p.destS, p.free, p.seed)) {
        this.unreachable++;
        this.remove(p);
        return;
      }
      p.broken = false;
      p.route = this.search.route.slice();
      const u = this.offsetOf(p.route[0]!, s);
      // 刚走完横道：新路线第一项是顺着走完的这条横道时不再过一遍
      if (this.walk.edgeKind[e] === WALK_CROSSWALK && p.route[0] === item && u >= this.walk.edgeLength[e]!) {
        p.at = 0;
        this.advance(p, time);
        return;
      }
      this.enterEdge(p, 0, time, u);
      return;
    }
    if (p.at + 1 >= p.route.length) {
      this.complete(p, time);
      return;
    }
    this.enterEdge(p, p.at + 1, time, 0);
  }

  /**
   * 从路线第 i 项的边上沿走向已走 u0 米处、在 time 开始走这条边。
   * keepSpeed 为真（换图后接着走同一条边）时只计人数，速度沿用走上这条边时定的。
   */
  private enterEdge(p: Person, i: number, time: number, u0: number, keepSpeed = false): void {
    const walk = this.walk;
    const item = p.route[i]!;
    const e = item >> 1;
    p.at = i;
    p.t0 = time;
    p.u0 = u0;
    if (walk.edgeKind[e] === WALK_CROSSWALK) {
      const w = walk.edgeCrosswalk[e]!;
      if (this.pedestrians.people[w]) {
        this.clearAnnounce(p);
        p.crossing = true;
        p.uEnd = walk.edgeLength[e]!;
        // 横道边从横道 x = 长度一端（面向离开节点的右侧）走向 x = 0 一端：顺着边走是 Pedestrians 的 dir 1
        this.pedestrians.arrive(w, (item & 1) === 0 ? 1 : 0, time, p.id, p.free);
        return;
      }
    }
    if (!keepSpeed) p.speed = p.free;
    if (this.crowd.counts(e)) {
      const cap = this.crowd.enter(e, time);
      p.onEdge = e;
      if (!keepSpeed && cap < p.free) {
        p.speed = cap;
        this.crowdSlowed++;
      }
    }
    // 路线对不上（broken）时走到这条边的末端再重新寻路
    p.uEnd = i === p.route.length - 1 && !p.broken ? this.offsetOf(item, p.destS) : walk.edgeLength[e]!;
    const end = time + Math.max(0, p.uEnd - u0) / p.speed;
    this.heap.push(end, p.id);
    this.clearAnnounce(p);
    if (i + 1 < p.route.length && !p.broken) this.announceNext(p, end);
  }

  /** 下一条边是横道时，登记到达时刻。 */
  private announceNext(p: Person, end: number): void {
    const next = p.route[p.at + 1]!;
    const e = next >> 1;
    if (this.walk.edgeKind[e] !== WALK_CROSSWALK) return;
    const w = this.walk.edgeCrosswalk[e]!;
    const dir = (next & 1) === 0 ? 1 : 0;
    this.pedestrians.announce(w, dir, end);
    p.annW = w;
    p.annDir = dir;
    p.annTime = end;
  }

  private clearAnnounce(p: Person): void {
    if (p.annW < 0) return;
    this.pedestrians.forget(p.annW, p.annDir, p.annTime);
    p.annW = -1;
  }

  private complete(p: Person, time: number): void {
    this.completed++;
    if (p.originParcel >= 0) this.completedByOrigin.set(p.originParcel, (this.completedByOrigin.get(p.originParcel) ?? 0) + 1);
    this.tripTimeSum += time - p.depart;
    const detour = p.straight > 0 ? p.walked / p.straight : 1;
    this.detourSum += detour;
    if (detour > DETOUR_LIMIT) this.detourOver++;
    this.remove(p);
  }

  /** 走完当前人行道、转角边时从拥挤计数里去掉。 */
  private leaveEdge(p: Person, time: number): void {
    if (p.onEdge < 0) return;
    this.crowd.leave(p.onEdge, time);
    p.onEdge = -1;
  }

  private remove(p: Person): void {
    this.leaveEdge(p, this.time);
    this.clearAnnounce(p);
    this.people.delete(p.id);
  }

  /** 路线项 item 的边上弧长 s 处沿走向已走的距离。 */
  private offsetOf(item: number, s: number): number {
    return (item & 1) === 0 ? s : this.walk.edgeLength[item >> 1]! - s;
  }

  /** 换图：见构造函数。 */
  private inherit(old: Walking, segMap: ReadonlyMap<number, readonly number[]>): void {
    const now = old.time;
    this.time = now;
    this.multiplier = old.multiplier;
    this.ratePerMinute = old.ratePerMinute;
    this.nextTrip = old.nextTrip;
    this.nextId = old.nextId;
    this.departed = old.departed;
    this.completed = old.completed;
    this.unreachable = old.unreachable;
    this.noDestination = old.noDestination;
    this.editRemoved = old.editRemoved;
    this.overflow = old.overflow;
    this.detourSum = old.detourSum;
    this.detourOver = old.detourOver;
    this.tripTimeSum = old.tripTimeSum;
    this.crowdSlowed = old.crowdSlowed;
    this.completedByOrigin = old.completedByOrigin;
    const walk = this.walk;
    const ow = old.walk;
    const index = new Map<string, number>();
    walk.keys.forEach((k, e) => index.set(k, e));
    // 被切分、合并过的路段即使保留了 id，人行道的弧长也对不上，一律按位置投影（project）
    const mapEdge = (e: number) =>
      ow.edgeKind[e] === WALK_SIDEWALK && segMap.has(ow.edgeSegment[e]!) ? -1 : (index.get(ow.keys[e]!) ?? -1);
    for (let e = 0; e < ow.edgeCount; e++) {
      const m = mapEdge(e);
      if (m >= 0) this.crowd.inheritMean(m, old.crowd, e, now);
    }
    const near = { s: 0, d: 0 };
    // 所在人行道没了（路段被切分、合并）：投影到接替路段的人行道上；返回边编号，弧长写进 near.s
    const project = (e: number, s: number): number => {
      if (ow.edgeKind[e] !== WALK_SIDEWALK) return -1;
      const next = segMap.get(ow.edgeSegment[e]!);
      if (!next) return -1;
      walkPointAt(ow, e, s, this.at);
      let best = -1;
      let bestS = 0;
      let bestD = PLACE_TOLERANCE;
      for (const seg of next) {
        for (const side of ['L', 'R']) {
          const ne = index.get(`ws${seg}:${side}`);
          if (ne === undefined) continue;
          walkNearest(walk, ne, this.at.x, this.at.y, near);
          if (near.d <= bestD) {
            best = ne;
            bestS = near.s;
            bestD = near.d;
          }
        }
      }
      near.s = bestS;
      return best;
    };
    this.pedestrians.clearIncoming();
    for (const p of old.people.values()) {
      // 终点
      let destEdge = mapEdge(p.destEdge);
      let destS = destEdge >= 0 ? (p.destS * walk.edgeLength[destEdge]!) / ow.edgeLength[p.destEdge]! : 0;
      if (destEdge < 0) {
        destEdge = project(p.destEdge, p.destS);
        destS = near.s;
      }
      const item = p.route[p.at]!;
      const oe = item >> 1;
      let ne = mapEdge(oe);
      if (destEdge < 0 || (p.crossing && (ne < 0 || !this.pedestrians.people[walk.edgeCrosswalk[ne]!]))) {
        this.editRemoved++;
        continue;
      }
      // 上一次换图后还没重新寻路的人仍要重新寻路；剩余路线有边没了或横道不能走了也要
      const rest: number[] = [];
      let broken = p.broken;
      for (let i = p.at + 1; i < p.route.length && !broken; i++) {
        const m = mapEdge(p.route[i]! >> 1);
        if (m < 0 || this.crossCost[m] === Infinity) broken = true;
        else rest.push(routeItem(m, p.route[i]! & 1));
      }
      if (p.crossing) {
        const q: Person = { ...p, route: [routeItem(ne, item & 1), ...rest], at: 0, destEdge, destS, broken, onEdge: -1, annW: -1 };
        if (broken) q.route.length = 1;
        this.people.set(q.id, q);
        continue;
      }
      const u = Math.min(p.uEnd, p.u0 + p.speed * (now - p.t0));
      const ratio = ne >= 0 ? walk.edgeLength[ne]! / ow.edgeLength[oe]! : 0;
      let u0 = u * ratio;
      if (ne < 0) {
        // 当前位置投影到接替的人行道上，原地重新寻路
        const s = (item & 1) === 0 ? u : ow.edgeLength[oe]! - u;
        ne = project(oe, s);
        if (ne < 0) {
          this.editRemoved++;
          continue;
        }
        broken = true;
        u0 = near.s;
      }
      const q: Person = { ...p, route: [routeItem(ne, broken && mapEdge(oe) < 0 ? 0 : item & 1), ...rest], at: 0, destEdge, destS, broken, onEdge: -1, annW: -1 };
      if (broken) q.route.length = 1;
      this.people.set(q.id, q);
      if (broken && mapEdge(oe) < 0) {
        // 投影出来的位置：零长度走一步，马上从这里重新寻路
        q.t0 = now;
        q.u0 = u0;
        q.uEnd = u0;
        this.heap.push(now, q.id);
      } else this.enterEdge(q, 0, now, u0, true);
    }
  }
}
