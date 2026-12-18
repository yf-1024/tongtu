import type { LaneGraph } from '../graph/types';
import { DEFAULT_CONFIG, STEP_SECONDS, type SimConfig } from './config';
import { type InvariantReport, checkInvariants, newReport, violationCount } from './invariants';
import { moveVehicles } from './movement';
import { type JunctionStats, type TrafficOverview, junctionStats, trafficOverview } from './junctionStats';
import { type LaneLoad, laneLoad } from './laneLoad';
import { type RoadUse, roadUse } from './roadUse';
import { Rerouter } from './routing/rerouter';
import { edgeTargetDs } from './routing/routeGraph';
import { moveToGraph } from './graphChange';
import type { SplitRecord } from './segmentSplits';
import { BIKE_STREAM, DEMAND_STREAM, PEDESTRIAN_STREAM, TRIP_STREAM, WALK_STREAM, deriveSeed, Random } from './random';
import { type PeopleView, SIGNAL_FLOATS, personViews, recordViews, signalView, snapshotBytes, walkerViews, writeHeader } from '../snapshot';
import { RecentTrips } from './recentTrips';
import { SnapshotWriter } from './snapshotWriter';
import { initVehicle, setEntrySpeed, spawnFromQueues } from './spawning';
import { type DoorOp, type DoorReading, type DoorResult, type DoorSpec, type KeyedDoor, type TripEnd } from './doors/doors';
import { spawnFromDoors } from './doors/doorSpawning';
import { EngineState } from './state';
import { type NetworkTimesInfo } from './trips/networkTimes';
import { ParcelTrips, type ParcelTripCounts } from './trips/parcelTrips';
import type { ParcelStatsResult } from './trips/parcelStats';
import type { TripParcel } from '../../core/trips/tripParcels';
import { FLAG_ROUTE_INVALID } from './vehicles';
import { type VehicleInfo, vehicleInfo } from './vehicleInfo';
import type { CrosswalkReading } from './pedestrians/pedestrians';
import type { WalkTripStats } from './walking/walking';
import type { BikeTripStats } from './biking/biking';
import type { EdgeTraffic } from './edgeStats';
import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import { type WalkerInfo, walkerInfo, writeWalkers } from './walking/walkerSnapshot';
import { type ClockState, DEFAULT_CLOCK, advanceClock } from '../../core/dayClock';

// 交通模拟引擎（docs/modules/sim-engine.md）：纯类，不依赖 DOM，能在 Node 里直接运行。
// 同样的车道图、配置、种子和推进序列得到逐项相同的车辆状态和统计（stepMs 除外，它是实际耗时）。

export interface OpCounts {
  /** 寻路次数（A* 和最近终点搜索）。 */
  readonly searches: number;
  /** 寻路弹出的顶点数。 */
  readonly expanded: number;
  /** 寻路入堆次数。 */
  readonly pushed: number;
  /** LaneFit.shortfall 调用次数（缓存未命中）。 */
  readonly shortfallCalls: number;
  /** LaneFit.chainShortfall 计算次数（缓存未命中）。 */
  readonly chainCalls: number;
  /** conflictsClear 调用次数。 */
  readonly conflictChecks: number;
  /** 按终点的下界表的计算次数（routing/goalBounds.ts）。 */
  readonly boundBuilds: number;
}

export interface SimStats {
  /** 模拟时间（秒）。 */
  readonly time: number;
  /** 路网上的机动车数（自行车见 Simulation.bikeStats）。 */
  readonly vehicles: number;
  /** 路网上机动车的平均车速（m/s）；没有车时为 0。 */
  readonly averageSpeed: number;
  /** 在出入口排队、还没进入路网的出行数。 */
  readonly queued: number;
  readonly completedTrips: number;
  /** 最近 recentTripWindow 秒（模拟时间）内完成的出行从进入路网到到达终点的平均时间（秒）；这段时间内没有完成的出行时为 0。 */
  readonly averageTripTime: number;
  /** 防重叠兜底触发的次数。 */
  readonly antiOverlap: number;
  /** antiOverlap 里自行车的次数。 */
  readonly antiOverlapBikes: number;
  /** 路口防死锁兜底触发的次数。 */
  readonly deadlockBreaks: number;
  /** deadlockBreaks 按类别拆分：含行人、含自行车（不含行人时）、只有机动车；三项之和等于 deadlockBreaks。 */
  readonly deadlockBreaksPedestrians: number;
  readonly deadlockBreaksBikes: number;
  readonly deadlockBreaksVehicles: number;
  /** 在停止线前等出口太久、被兜底移出路网的车辆数，含自行车（gridlock.ts）。 */
  readonly gridlockRemovals: number;
  /** 不变量（应为 0）：红灯时驶入路口的次数，不含黄灯前已来不及停下的车（docs/modules/junction-signals.md）。 */
  readonly redLightEntries: number;
  /** 不变量（应为 0）：停车让行的进口没在停止线前停住就驶入路口的次数。 */
  readonly stopSignSkips: number;
  /**
   * 按进口道路等级（下标是 ROAD_CLASS_RANK：0 匝道 … 4 快速路、5 高速公路）的平均路口延误（秒）：
   * 车辆在路口进口车道上比按期望速度行驶多用的时间，除以已通过和正在进口车道上的车数。没有车的等级为 0。
   */
  readonly junctionDelay: readonly number[];
  /** 按进口道路等级的路口通过次数。 */
  readonly junctionPasses: readonly number[];
  /** 调试模式下累计的不变量违反次数（config.debugInvariants 关闭时为 0）。 */
  readonly invariantViolations: number;
  /** 变道次数，其中强制变道（为了进入路线的下一条有向路段）的次数。 */
  readonly laneChanges: number;
  readonly mandatoryLaneChanges: number;
  /** 走错车道、沿本车道通过路口后改路线的次数。 */
  readonly wrongLaneReroutes: number;
  /** 计算过的路线数（不含出发时的寻路）。 */
  readonly reroutes: number;
  /** 其中路线与原来剩下的路线不同的次数（决策记录"寻路考虑拥堵"）。 */
  readonly rerouteChanges: number;
  /** 新路线省得不够、沿原路线走的次数（换路阈值），也算在 reroutes 里。 */
  readonly rerouteKeeps: number;
  /** 等待计算的重新寻路请求数。 */
  readonly pendingReroutes: number;
  /** 终点不可达、换终点后仍不可达而移除的车辆和丢弃的出行。 */
  readonly unroutable: number;
  /** 换终点后仍不可达、改去代价最小的能到的出入口（不移除）的车辆次数（M5-T14）。 */
  readonly nearestExitReroutes: number;
  /** 路线作废后开进断头车道而移除的车辆。 */
  readonly lostVehicles: number;
  /** 不变量（应为 0）：驶过加速车道的车道尽头而移除的车辆。 */
  readonly laneEndRuns: number;
  /** 出入口排队已满而丢弃的出行。 */
  readonly droppedTrips: number;
  /** 路网修改后所在边已不存在而移除的车辆。 */
  readonly editRemovedVehicles: number;
  /** 路网修改后起点出入口已不存在、或没有可选终点而丢弃的排队出行。 */
  readonly editDroppedTrips: number;
  readonly gateways: number;
  /** 不生成车辆的原因（例如出入口少于 2 个）；正常时为 null。 */
  readonly demandDisabledReason: string | null;
  /** 上一步的实际耗时（毫秒）。 */
  readonly stepMs: number;
}

/** 一种出行方式的出行统计（ParcelTripStats）。 */
export interface ModeTripStats {
  /** 地块出行抽中这种方式的出行数。 */
  readonly generated: number;
  /** 完成数：步行、自行车是各自模块的累计；开车是全部机动车出行（含过境、货运和测试里直接加的）。 */
  readonly completed: number;
  /** 不可达：起终点没有可用的门或路，或寻路找不到路线。开车的部分是全部机动车出行。 */
  readonly unreachable: number;
  /** 放弃：步行是行人数上限；自行车是等出发过久；开车是在门内等过久。 */
  readonly gaveUp: number;
}

/** 地块出行的统计（Simulation.tripStats）。 */
export interface ParcelTripStats {
  /** 有地块出行（出行计划不为空）。 */
  readonly active: boolean;
  readonly multiplier: number;
  /** 门内等待出发的机动车出行数。 */
  readonly doorWaiting: number;
  readonly walk: ModeTripStats;
  readonly bike: ModeTripStats;
  readonly car: ModeTripStats;
  readonly counts: ParcelTripCounts;
}

/** 一个对外出入口的累计车数（Simulation.borderTraffic）。 */
export interface BorderTraffic {
  /** 出入口的节点 id。 */
  readonly node: number;
  /** 从这里驶入路网（进城）的车数。 */
  readonly departed: number;
  /** 到达这里、驶出路网（出城）的车数。 */
  readonly arrived: number;
}

export class Simulation {
  readonly config: SimConfig;
  private st: EngineState;
  private readonly rerouter: Rerouter;
  /** 调试模式（config.debugInvariants）下每步累计的不变量检查结果。 */
  readonly invariants: InvariantReport = newReport();
  private readonly snapshotWriter = new SnapshotWriter();
  private pendingTime = 0;
  private lastStepMs = 0;
  /** 最近一步处理完寻路请求后，因寻路额度用完还在排队的车数：改道请求 + 没轮到的出入口排头。 */
  private lastRouteWaiting = 0;
  /** 最近完成的出行；属于模拟而不是某一张车道图，换图后继续累计。 */
  private readonly recentTrips: RecentTrips;
  /** 快照写哪个范围里的人行道行人（setPeopleView）；null 时不写。 */
  private peopleView: PeopleView | null = EVERYWHERE;
  /** 一天里的时刻（秒，core/dayClock.ts）；属于模拟而不是某一张车道图。锁定时不走。 */
  private clockTime = DEFAULT_CLOCK;
  private clockLocked = false;
  /** 地块出行生成（trips/parcelTrips.ts）；属于模拟而不是某一张车道图，换图后继续用。 */
  private readonly parcelTrips: ParcelTrips;

  constructor(graph: LaneGraph, config: Partial<SimConfig> = {}, seed = 1) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.st = new EngineState(
      graph,
      this.config,
      new Random(seed),
      new Random(deriveSeed(seed, DEMAND_STREAM)),
      undefined,
      undefined,
      new Random(deriveSeed(seed, PEDESTRIAN_STREAM)),
      null,
      new Random(deriveSeed(seed, WALK_STREAM)),
      null,
      new Map(),
      new Random(deriveSeed(seed, BIKE_STREAM)),
    );
    this.rerouter = new Rerouter(this.st);
    this.st.demand.setMix(this.config.vehicleMix);
    this.st.demand.setUturnShare(this.config.uturnShare);
    this.st.demand.setRate(this.config.demandPerMinute, 0);
    this.st.walking?.setRates(this.config.walkMultiplier, this.config.demandPerMinute, 0);
    this.st.biking.setRates(this.config.bikeMultiplier, this.config.demandPerMinute, 0);
    this.recentTrips = new RecentTrips(this.config.recentTripWindow);
    this.parcelTrips = new ParcelTrips(new Random(deriveSeed(seed, TRIP_STREAM)));
    this.parcelTrips.setMultiplier(this.config.tripMultiplier);
  }

  /** 引擎内部状态。测试和调试用，外部只读；setGraph 之后换成新车道图上的状态。 */
  get engine(): EngineState {
    return this.st;
  }

  /**
   * 路网修改后换成重新编译的车道图，映射规则见 graphChange.ts。
   * splits：上次换图以来按顺序发生的路段切分与合并（segmentSplits.ts）。
   */
  setGraph(graph: LaneGraph, splits: readonly SplitRecord[] = []): void {
    this.st = moveToGraph(this.st, graph, this.rerouter, splits);
    this.parcelTrips.reset();
    this.parcelTrips.prepareStats(this.st);
    this.applyParcelMode();
  }

  /**
   * 同步地块出行计划（core/trips/tripParcels.ts）：有计划时出入口随机出行、随机步行、随机自行车关闭，由地块出行生成；计划为空时恢复。
   * 车行门要先用 syncDoors 同步。
   */
  syncTripParcels(plan: readonly TripParcel[]): void {
    this.parcelTrips.setPlan(plan, this.st.time);
    this.parcelTrips.prepareStats(this.st);
    this.applyParcelMode();
  }

  /** 地块的经营数据：每个地块的可达性、通勤、起点出行、门口排队、事件，和全城汇总（trips/parcelStats.ts）。只读，不改变模拟。marker 给定时只算、只返回那个地块。 */
  parcelStats(marker: number | null = null): ParcelStatsResult {
    return this.parcelTrips.parcelStats(this.st, this.st.time, marker);
  }

  /** 地块之间路网用时表的状态：大小、已算完的轮数、最近一轮的步数和耗时、正在算的一轮的进度（测量、测试用）。 */
  networkTimesInfo(): NetworkTimesInfo {
    return this.parcelTrips.networkTimesInfo();
  }

  /** 路网用时表里两个地块（标记点 id）之间步行、骑车、开车的路上用时（秒，Infinity 为到不了）；表里没有为 null。 */
  roadTimesBetween(from: number, to: number): { walk: number; bike: number; car: number } | null {
    return this.parcelTrips.roadTimesBetween(from, to);
  }

  /** 出行倍数（SimConfig.tripMultiplier）：乘在全部地块出行、货运和过境车流上。 */
  setTripMultiplier(multiplier: number): void {
    this.parcelTrips.setMultiplier(multiplier);
  }

  private applyParcelMode(): void {
    const st = this.st;
    const on = this.parcelTrips.active;
    st.demand.parcelMode = on;
    st.walking?.setParcelMode(on, st.time);
    st.biking.setParcelMode(on, st.time);
  }

  /** 地块出行的统计：各方式的出行数、完成数、不可达数、放弃数，门内等待数。walk、bike 是同一时刻的 walkStats()、bikeStats()（调用方已取过时传进来，免得重复计算）。 */
  tripStats(walk: WalkTripStats | null, bike: BikeTripStats): ParcelTripStats {
    const st = this.st;
    const c = this.parcelTrips.counters();
    return {
      active: this.parcelTrips.active,
      multiplier: this.parcelTrips.tripMultiplier,
      doorWaiting: st.doors.queued,
      walk: { generated: c.walk.generated, completed: walk?.completed ?? 0, unreachable: (walk?.unreachable ?? 0) + c.walk.noRoute, gaveUp: c.walk.gaveUp },
      bike: { generated: c.bike.generated, completed: bike.completed, unreachable: bike.unreachable + c.bike.noRoute, gaveUp: bike.gaveUp },
      car: { generated: c.car.generated, completed: st.completedTrips, unreachable: st.unroutable + c.car.noRoute, gaveUp: st.doors.gaveUp },
      counts: c,
    };
  }

  get time(): number {
    return this.engine.time;
  }

  /** 一天里的时刻（秒）和是否锁定。 */
  get clock(): ClockState {
    return { time: this.clockTime, locked: this.clockLocked };
  }

  /** 把时刻改成 time（秒，[0, 86400)）；只改时刻，不改模拟秒，路上的车不变。 */
  setClockTime(time: number): void {
    this.clockTime = time;
  }

  /** 锁定时时钟停在当前时刻，车照常跑。 */
  setClockLocked(locked: boolean): void {
    this.clockLocked = locked;
  }

  setDemandRate(perMinute: number): void {
    const st = this.engine;
    st.demand.setRate(perMinute, st.time);
    st.walking?.setRates(st.walking.walkMultiplier, perMinute, st.time);
    st.biking.setRates(st.biking.bikeMultiplier, perMinute, st.time);
  }

  /** 步行倍数（SimConfig.walkMultiplier）：步行出行率 = 倍数 × 机动车出行率；不模拟行人时不起作用。 */
  setWalkMultiplier(multiplier: number): void {
    const st = this.engine;
    st.walking?.setRates(multiplier, st.demand.rate, st.time);
  }

  /** 步行出行的累计统计；不模拟行人时为 null。 */
  walkStats(): WalkTripStats | null {
    return this.st.walking?.stats() ?? null;
  }

  /** 自行车倍数（SimConfig.bikeMultiplier）：自行车出行率 = 倍数 × 机动车出行率；车道图没有自行车能骑的车道时不起作用。 */
  setBikeMultiplier(multiplier: number): void {
    const st = this.engine;
    st.biking.setRates(multiplier, st.demand.rate, st.time);
  }

  /** 自行车出行的累计统计。 */
  bikeStats(): BikeTripStats {
    return this.st.biking.stats();
  }

  /** 每条步行网络边现在的服务水平（Walking.edgeLevels）；没有步行出行时为 null。 */
  walkLevels(): Uint8Array | null {
    return this.st.walking?.edgeLevels() ?? null;
  }

  /** 分析图层用的机动车边车速比和流量（EdgeStats.traffic）。 */
  edgeTraffic(): EdgeTraffic {
    return this.st.edgeStats.traffic(this.st.lists);
  }

  /** 每条机动车边的车速、流量、车数和排队数（laneLoad.ts）。 */
  laneLoad(): LaneLoad {
    return laneLoad(this.st);
  }

  /** 经过路段 segment 的车（roadUse.ts）。 */
  roadUse(segment: number): RoadUse {
    return roadUse(this.st, segment);
  }

  /** 路口 node 各进口的排队、延误和转向流量（junctionStats.ts）。 */
  junctionStats(node: number): JunctionStats {
    return junctionStats(this.st, node);
  }

  /** 全城概况：整体车速比、平均延误最大的 limit 个路口；limit 为 null 时全部（junctionStats.ts）。 */
  overview(limit: number | null): TrafficOverview {
    return trafficOverview(this.st, limit);
  }

  /** 交通组成：小客车、小货车、大货车、大客车的比例；只影响之后生成的出行。 */
  setVehicleMix(mix: readonly number[]): void {
    this.engine.demand.setMix(mix);
  }

  /** 寻路累计用的毫秒数（RouteSearch.elapsedMs）；换车道图后从 0 重新累计，调用方取同一张图上前后两次的差。 */
  get routeMs(): number {
    return this.st.search.elapsedMs;
  }

  /** 最近一步结束时因寻路额度用完还在等寻路的车数。 */
  get routeWaiting(): number {
    return this.lastRouteWaiting;
  }

  /** 推进一个固定步长。 */
  step(): void {
    const t0 = performance.now();
    const st = this.engine;
    st.routeBudget = this.config.routeBudget;
    st.demand.generate(st.time, st.queues);
    this.parcelTrips.update(st, this.clockTime);
    this.rerouter.processUrgent();
    const spawnWaiting = spawnFromQueues(st);
    spawnFromDoors(st);
    st.biking.update(st.time);
    this.rerouter.processPeriodic();
    // 在移动之前取：此刻改道队列只会因额度用完而有剩余，移动中新加的请求还没轮过
    this.lastRouteWaiting = this.rerouter.waitingVehicles() + spawnWaiting;
    st.time += STEP_SECONDS;
    st.steps++;
    if (!this.clockLocked) this.clockTime = advanceClock(this.clockTime, STEP_SECONDS);
    const trips = st.completedTrips;
    const tripTime = st.tripTimeSum;
    moveVehicles(st, this.rerouter, STEP_SECONDS);
    st.junctions.countCrosswalkOverlaps();
    this.recentTrips.record(st.time, st.completedTrips - trips, st.tripTimeSum - tripTime);
    st.edgeStats.tick(STEP_SECONDS, st.time, st.store, st.lists);
    if (this.config.debugInvariants) checkInvariants(st, this.invariants);
    this.lastStepMs = performance.now() - t0;
  }

  /**
   * 推进 simSeconds 秒的模拟时间，最多 maxSteps 步，返回实际推进的步数。
   * 不足一步的零头留到下次；超过 maxSteps 的部分丢弃，模拟跟不上时变慢，而不是越积越多。
   */
  advance(simSeconds: number, maxSteps: number): number {
    this.pendingTime += simSeconds;
    let n = Math.floor(this.pendingTime / STEP_SECONDS + 1e-9);
    if (n > maxSteps) {
      n = maxSteps;
      this.pendingTime = 0;
    } else {
      this.pendingTime = Math.max(0, this.pendingTime - n * STEP_SECONDS);
    }
    for (let k = 0; k < n; k++) this.step();
    return n;
  }

  /** 在出入口 originNode 增加一次去 destNode 的出行（两者都是出入口的节点 id），车型默认小客车。 */
  addTrip(originNode: number, destNode: number, type = 0): void {
    const gw = this.engine.gateways;
    const o = gw.byNode.get(originNode);
    const d = gw.byNode.get(destNode);
    if (o === undefined || d === undefined) throw new Error(`节点 ${originNode} 或 ${destNode} 不是出入口`);
    this.engine.queues.push(o, d, type);
  }

  /**
   * 在路段 segment 的 direction 方向（DIR_FORWARD 从 start 到 end）放一个门，位置是离平面点 (x, y) 最近的最右车道上的点。
   * 返回门 id（不复用）。这个方向没有能放门的车道时抛错。设计见 docs/modules/doors.md。
   */
  addDoor(spec: DoorSpec): number {
    return this.engine.doors.add(spec);
  }

  /** 拆掉门 id：门内排队的出行丢弃，正开往它、排在出入口等着去它的出行改去随机的出入口。 */
  removeDoor(id: number): void {
    const st = this.engine;
    st.doors.remove(id);
    this.parcelTrips.invalidate();
    const store = st.store;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.destDoor[v] !== id) continue;
      st.doors.toGateway(v);
      this.rerouter.requestUrgent(v);
    }
  }

  /**
   * 同步地块的门（docs/modules/parcels-doors.md"接进模拟"）：列表里新的 key 放门，平面点或方向变了的挪门（门内排队保留，开往它的车重新寻路），
   * 不在列表里的 key 拆门。这个方向找不到车道的门这次不放（已有的留在原处），下次同步再试。不带 key 的门不动；从没同步过地块的门时列表为空，什么也不做。
   */
  syncDoors(list: readonly KeyedDoor[]): void {
    const doors = this.engine.doors;
    const want = new Set(list.map((d) => d.key));
    for (const [key, id] of [...doors.keyedDoors()]) if (!want.has(key)) this.removeDoor(id);
    for (const d of list) {
      const id = doors.idOf(d.key);
      if (id === undefined) {
        if (doors.canPlace(d.spec)) doors.add(d.spec, d.key);
      } else if (!doors.sameSpot(id, d.spec) && doors.canPlace(d.spec)) {
        doors.move(id, d.spec);
        this.rerouteToDoor(id);
      }
    }
    this.parcelTrips.invalidate();
  }

  /** 正开往门 id 的车路线作废、尽快重新寻路（门挪了位置）。 */
  private rerouteToDoor(id: number): void {
    const st = this.engine;
    const store = st.store;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.destDoor[v] !== id) continue;
      store.flags[v]! |= FLAG_ROUTE_INVALID;
      this.rerouter.requestUrgent(v);
    }
  }

  /**
   * 增加一次出行：起点、终点是出入口（节点 id）或门（门 id），至少一端是门；车型默认小客车。
   * 起点是门的出行排在门内，起点是出入口的排在出入口的排队里。
   */
  addDoorTrip(from: TripEnd, to: TripEnd, type = 0): void {
    const st = this.engine;
    const gw = st.gateways;
    const gateway = (end: { node: number }): number => {
      const i = gw.byNode.get(end.node);
      if (i === undefined) throw new Error(`节点 ${end.node} 不是出入口`);
      return i;
    };
    const door = (end: { door: number }): number => {
      if (!st.doors.has(end.door)) throw new Error(`门 ${end.door} 不存在`);
      return end.door;
    };
    const destDoor = 'door' in to ? door(to) : -1;
    const dest = 'node' in to ? gateway(to) : -1;
    if ('door' in from) st.doors.push(door(from), dest, destDoor, type);
    else if (destDoor >= 0) st.queues.push(gateway(from), -1, type, -1, destDoor);
    else throw new Error('起点和终点至少一端是门');
  }

  /** 全部门的读数（位置、门内排队、累计驶出和到达）。 */
  doors(): DoorReading[] {
    return this.engine.doors.readings();
  }

  /** 执行一项门操作（Worker 消息和游戏接口的入口），出错抛错，错误信息给调用方。 */
  doorOp(op: DoorOp): DoorResult {
    let id: number | null = null;
    switch (op.kind) {
      case 'list':
        break;
      case 'add':
        id = this.addDoor(op.spec);
        break;
      case 'remove':
        if (!this.engine.doors.has(op.id)) throw new Error(`门 ${op.id} 不存在`);
        this.removeDoor(op.id);
        break;
      case 'sync':
        this.syncDoors(op.doors);
        break;
      case 'trips': {
        // 出入口的排队满了会丢弃出行：放不下时整批不加，报出原因
        const q = this.engine.queues;
        const gw = 'node' in op.from ? this.engine.gateways.byNode.get(op.from.node) : undefined;
        if (gw !== undefined && q.length[gw]! + op.count > q.limit) throw new Error(`出入口 ${(op.from as { node: number }).node} 的排队只能再放 ${q.limit - q.length[gw]!} 个出行`);
        for (let k = 0; k < op.count; k++) this.addDoorTrip(op.from, op.to, op.vehicleType);
        break;
      }
    }
    return { id, doors: this.doors() };
  }

  /**
   * 直接在边 e 的弧长 s 处放一辆去出入口 destNode 的车（测试和调试用）。
   * 车型默认小客车。按有向路段寻路，不限制所在车道；speed 为 null 时按前方空间取驶入速度。终点不可达时返回 -1。
   */
  insertVehicle(e: number, s: number, speed: number | null, destNode: number, type = 0): number {
    const st = this.engine;
    const d = st.gateways.byNode.get(destNode);
    if (d === undefined) throw new Error(`节点 ${destNode} 不是出入口`);
    const slot = st.store.add(type);
    initVehicle(st, slot, -1, d, type);
    const ok = st.search.search(edgeTargetDs(st.g, st.rg, e), st.gateways.inDs[d]!, st.edgeStats, st.store.routeSeed[slot]!, -1, type);
    if (!ok) {
      st.store.remove(slot);
      return -1;
    }
    st.pool.assign(st.store, slot, st.search.path, st.search.pathLength);
    st.store.s[slot] = s;
    st.lists.insert(st.store, slot, e);
    if (speed === null) setEntrySpeed(st, slot);
    else st.store.v[slot] = speed;
    return slot;
  }

  /** 在边 e 的弧长 s 处放一个静止障碍（车尾在 s）；s 为 null 时移除。 */
  setObstacle(e: number, s: number | null): void {
    this.engine.edgeStop[e] = s === null ? Infinity : s;
  }

  /** 编号为 id 的车辆的起终点、剩余路线和路程（vehicleInfo.ts）；车辆不存在或已到达时为 null。 */
  vehicleInfo(id: number): VehicleInfo | null {
    return vehicleInfo(this.st, id);
  }

  /** 节点 node 上有行人的横道的统计（Pedestrians.readings）；不考虑行人时为 null。 */
  crosswalkStats(node: number): CrosswalkReading[] | null {
    return this.st.pedestrians?.readings(node) ?? null;
  }

  /** 编号为 id 的步行出行的人的状态和剩余路线（walkerSnapshot.ts）；不在路网上或不模拟行人时为 null。 */
  walkerInfo(id: number): WalkerInfo | null {
    const st = this.st;
    return st.walking && st.pedestrians ? walkerInfo(st.walking, st.pedestrians, st.time, id) : null;
  }

  /** 之后的快照只写 view 范围里的人行道行人，null 时不写（镜头太高）；默认全部写。不影响模拟。 */
  setPeopleView(view: PeopleView | null): void {
    this.peopleView = view;
  }

  /** 当前状态的快照需要的字节数（人行道行人按全部人数算，不看视野）。 */
  snapshotBytes(): number {
    const st = this.st;
    return snapshotBytes(st.store.count, st.signals.count, st.pedestrians?.count() ?? 0, st.walking?.count ?? 0);
  }

  /**
   * 把快照写进 buffer（格式见 ../snapshot.ts）。容量不够时不写，返回 false，由调用方换一块不小于 snapshotBytes() 的缓冲区再写。
   */
  writeSnapshot(buffer: ArrayBuffer): boolean {
    const st = this.st;
    const count = st.store.count;
    const signals = st.signals;
    const people = st.pedestrians?.count() ?? 0;
    const walkerCap = st.walking?.count ?? 0;
    if (buffer.byteLength < snapshotBytes(count, signals.count, people, walkerCap)) return false;
    const { f32, u32 } = recordViews(buffer, count);
    const written = this.snapshotWriter.write(st, f32, u32);
    if (written !== count) throw new Error(`快照写入了 ${written} 辆车，车辆数是 ${count}`);
    const sig = signalView(buffer, count, signals.count);
    for (let i = 0; i < signals.count; i++) {
      sig[i * SIGNAL_FLOATS] = signals.node[i]!;
      sig[i * SIGNAL_FLOATS + 1] = signals.phase[i]!;
      sig[i * SIGNAL_FLOATS + 2] = signals.stage[i]!;
      sig[i * SIGNAL_FLOATS + 3] = signals.elapsed[i]!;
    }
    if (st.pedestrians) {
      const pv = personViews(buffer, count, signals.count, people);
      st.pedestrians.writePeople(pv.f32, pv.u32, st.time);
    }
    let walkers = 0;
    if (st.walking) {
      const wv = walkerViews(buffer, count, signals.count, people, walkerCap);
      walkers = writeWalkers(st.walking, st.time, this.peopleView, wv.f32, wv.u32);
    }
    writeHeader(buffer, st.time, count, st.steps, this.stats(), st.demand.disabledCode, signals.count, people, walkers, this.clock);
    return true;
  }

  /** 累计操作次数（机器无关），性能回归测试用；与 stats() 分开，不进快照。 */
  opCounts(): OpCounts {
    const st = this.engine;
    return {
      searches: st.search.searches,
      expanded: st.search.expandedTotal,
      pushed: st.search.pushedTotal,
      shortfallCalls: st.nav.fit.shortfallCalls,
      chainCalls: st.nav.fit.chainCalls,
      conflictChecks: st.junctions.conflictChecks,
      boundBuilds: st.search.bounds!.builds,
    };
  }

  /** 每个对外出入口累计驶出、驶入的车数，按节点 id 升序；不进 stats()，由快照消息单独带给界面。 */
  borderTraffic(): BorderTraffic[] {
    const st = this.engine;
    const gw = st.gateways;
    const out: BorderTraffic[] = [];
    for (let i = 0; i < gw.count; i++) {
      if (gw.side[i]! < 0) continue;
      out.push({ node: gw.node[i]!, departed: st.gatewayDeparted[i]!, arrived: st.gatewayArrived[i]! });
    }
    return out;
  }

  stats(): SimStats {
    const st = this.engine;
    const store = st.store;
    let speedSum = 0;
    let count = 0;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.type[v] === VEHICLE_BIKE) continue;
      speedSum += store.v[v]!;
      count++;
    }
    return {
      time: st.time,
      vehicles: count,
      averageSpeed: count > 0 ? speedSum / count : 0,
      queued: st.queues.total,
      completedTrips: st.completedTrips,
      averageTripTime: this.recentTrips.average(),
      antiOverlap: st.antiOverlap,
      antiOverlapBikes: st.antiOverlapBikes,
      deadlockBreaks: st.junctions.deadlockBreaks,
      deadlockBreaksPedestrians: st.junctions.deadlockBreaksPedestrians,
      deadlockBreaksBikes: st.junctions.deadlockBreaksBikes,
      deadlockBreaksVehicles: st.junctions.deadlockBreaksVehicles,
      gridlockRemovals: st.junctions.gridlockRemovals,
      redLightEntries: st.junctions.redLightEntries,
      stopSignSkips: st.junctions.stopSignSkips,
      junctionDelay: st.junctions.averageDelay(),
      junctionPasses: Array.from(st.junctions.passes),
      invariantViolations: violationCount(this.invariants),
      laneChanges: st.laneChanger.changes,
      mandatoryLaneChanges: st.laneChanger.mandatoryChanges,
      wrongLaneReroutes: st.wrongLaneReroutes,
      reroutes: st.reroutes,
      rerouteChanges: st.rerouteChanges,
      rerouteKeeps: st.rerouteKeeps,
      pendingReroutes: this.rerouter.pending,
      unroutable: st.unroutable,
      nearestExitReroutes: this.rerouter.nearestExitReroutes,
      lostVehicles: st.lostVehicles,
      laneEndRuns: st.laneEndRuns,
      droppedTrips: st.queues.dropped,
      editRemovedVehicles: st.editRemovedVehicles,
      editDroppedTrips: st.editDroppedTrips,
      gateways: st.gateways.count,
      demandDisabledReason: st.demand.disabledReason,
      stepMs: this.lastStepMs,
    };
  }
}

/** 默认的人行道行人范围：不裁剪。 */
const EVERYWHERE: PeopleView = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };
