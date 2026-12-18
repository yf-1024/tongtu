import type { LaneGraph } from '../graph/types';
import { PathMemo } from './junction/pathMemo';
import { type SimConfig } from './config';
import { DemandGenerator, TripQueues } from './demand/demand';
import { Doors } from './doors/doors';
import { type Gateways, findGateways } from './demand/gateways';
import { EdgeLists } from './edgeLists';
import { EdgeStats } from './edgeStats';
import { JunctionControl } from './junction/control';
import { JunctionGuard } from './junction/guard';
import { LaneChanger } from './laneChange/laneChanger';
import { LeaderFinder } from './leader';
import { Pedestrians } from './pedestrians/pedestrians';
import { Walking } from './walking/walking';
import { Biking } from './biking/biking';
import { BikeRoutes } from './biking/bikeRoutes';
import { SignalController } from './signals/controller';
import { Navigator } from './navigator';
import type { Random } from './random';
import { RouteSearch } from './routing/astar';
import { LaneFit } from './routing/laneFit';
import { type RouteGraph, buildRouteGraph } from './routing/routeGraph';
import { RoutePool } from './routing/routePool';
import { ViaRoute } from './routing/viaRoute';
import { BlockedSpawns } from './spawning';
import { VehicleStore } from './vehicles';

// 模拟引擎内部各部分的集合。Simulation 对外提供接口，movement / spawning / rerouting 在这份状态上工作。

export class EngineState {
  readonly rg: RouteGraph;
  readonly lists: EdgeLists;
  readonly nav: Navigator;
  readonly leader: LeaderFinder;
  readonly edgeStats: EdgeStats;
  readonly search: RouteSearch;
  readonly viaRoute: ViaRoute;
  readonly gateways: Gateways;
  readonly queues: TripQueues;
  readonly demand: DemandGenerator;
  /** 门（doors/doors.ts）：路网修改后由 graphChange.ts 交给新状态（Doors.inherit）。 */
  readonly doors: Doors;
  readonly signals: SignalController;
  /** 人行横道上过街的人；config.pedestrians 为假时为 null。 */
  readonly pedestrians: Pedestrians | null;
  /** 步行出行；不模拟行人（车道图没有步行网络）时为 null。步行倍数为 0 时也建，只是不生成出行。 */
  readonly walking: Walking | null;
  /** 自行车出行；车道图没有自行车能骑的车道时也建，只是不生成出行。 */
  readonly biking: Biking;
  readonly junctions: JunctionControl;
  readonly guard: JunctionGuard;
  readonly laneChanger: LaneChanger;
  readonly blockedSpawns: BlockedSpawns;
  /** 每个出入口累计驶出（放车成功）、驶入（到达终点）的车数；换图时只在新旧都是对外出入口时按对应关系累加。 */
  readonly gatewayDeparted: Float64Array;
  readonly gatewayArrived: Float64Array;
  /** 边上的静止障碍：车尾在这个弧长处；没有为 Infinity。 */
  readonly edgeStop: Float64Array;

  /** 模拟时间（秒）。 */
  time = 0;
  steps = 0;
  /** 本步还能计算的路线数。 */
  routeBudget = 0;

  // ---- 累计计数 ----
  completedTrips = 0;
  /** 从地块出发、已经到达的车数，按起点地块的标记点 id（经营数据的完成数）；换图后沿用同一份。 */
  carCompletedByOrigin = new Map<number, number>();
  /** 按掉头出行放出的车数、驶入掉头连接边的次数（测量用，不进快照）。 */
  uturnTrips = 0;
  uturnPasses = 0;
  tripTimeSum = 0;
  antiOverlap = 0;
  /** antiOverlap 里自行车的次数（自行车少量重叠可接受，测试只守机动车）；测量用，不进快照。 */
  antiOverlapBikes = 0;
  wrongLaneReroutes = 0;
  reroutes = 0;
  /** 重新寻路后路线与原来剩下的路线不同的次数（含换终点、原路线已作废）；测量用，不进快照。 */
  rerouteChanges = 0;
  /** 重新寻路算出的新路线省得不够（换路阈值，config.rerouteMinGain）、沿原路线走的次数；测量用，不进快照。 */
  rerouteKeeps = 0;
  /** 终点不可达、换终点后仍不可达而移除的车辆，以及因此丢弃的出行。 */
  unroutable = 0;
  /** 路线作废后开到没有后继的车道末端而移除的车辆。 */
  lostVehicles = 0;
  /** 不变量（应为 0）：驶过加速车道的车道尽头、走到车道末端而移除的车辆（movement.ts 的 crossEdges）。 */
  laneEndRuns = 0;
  /** 路网修改后所在边已不存在而移除的车辆。 */
  editRemovedVehicles = 0;
  /** 路网修改后起点出入口已不存在、或没有可选终点而丢弃的排队出行。 */
  editDroppedTrips = 0;

  /**
   * demandRng 是出行序列（见 DemandGenerator），rng 是车辆序列（个体参数、重新寻路抖动、换终点）。
   * 车辆数组、路线池和随机数不属于某一张车道图：路网修改后（Simulation.setGraph）由新状态接着使用，
   * 车辆的槽位、编号和随机数序列都不中断。pedestrianRng 是行人的序列；oldPedestrians 是换图前的行人，新状态接着用。
   * walkRng 是步行出行的序列，oldWalking 是换图前的步行出行，segMap 是这次换图的路段切分、合并对应（segmentSplits.ts）。
   * bikeRng 是自行车出行的序列；换图时旧的自行车出行由 graphChange.ts 交给新状态（Biking.inherit）。
   */
  constructor(
    readonly g: LaneGraph,
    readonly config: SimConfig,
    readonly rng: Random,
    demandRng: Random,
    readonly store = new VehicleStore(),
    readonly pool = new RoutePool(),
    /** 行人的随机数序列；不模拟行人时也传，换图后接着用。 */
    readonly pedestrianRng: Random,
    oldPedestrians: Pedestrians | null = null,
    readonly walkRng: Random = pedestrianRng,
    oldWalking: Walking | null = null,
    segMap: ReadonlyMap<number, readonly number[]> = new Map(),
    bikeRng: Random = walkRng,
    /** 路口里按路径算的量的缓存（junction/pathMemo.ts），换图时沿用。 */
    readonly pathMemo = new PathMemo(),
  ) {
    this.rg = buildRouteGraph(g);
    this.lists = new EdgeLists(g.edgeCount);
    this.edgeStop = new Float64Array(g.edgeCount).fill(Infinity);
    const fit = new LaneFit(g, this.rg, config);
    this.nav = new Navigator(g, this.rg, this.store, this.pool, fit);
    this.leader = new LeaderFinder(g, this.store, this.lists, this.nav, this.edgeStop, config.idmMinGap);
    this.edgeStats = new EdgeStats(g, this.rg, config);
    this.signals = new SignalController(g, config.autoSignals, this, config.pedestrians);
    this.gateways = findGateways(g, this.rg);
    const delays = this.signals.routeDelays(config.stopSignRouteDelay);
    const bikeRoutes = new BikeRoutes(g, { left: config.turnPenaltyLeft, straight: config.turnPenaltyStraight, right: config.turnPenaltyRight }, delays);
    this.nav.bikes = bikeRoutes;
    this.biking = new Biking(this, bikeRoutes, bikeRng);
    this.search = new RouteSearch(g, this.rg, {
      left: config.turnPenaltyLeft,
      straight: config.turnPenaltyStraight,
      right: config.turnPenaltyRight,
      uturn: config.turnPenaltyUturn,
      factorMin: 1 - config.routeFactorSpread,
      factorMax: 1 + config.routeFactorSpread,
      edgeDelay: delays,
      shortLane: config.turnPenaltyShortLane,
      fit,
      bounds: { goals: this.gateways.inDs, maxAge: Math.max(1, Math.round(config.routeBoundRefresh / config.edgeStatsInterval)), clock: this.edgeStats },
    });
    this.viaRoute = new ViaRoute(this.rg, config.uturnMaxLegSegments);
    this.queues = new TripQueues(this.gateways.count, config.gatewayQueueLimit);
    this.demand = new DemandGenerator(this.gateways, demandRng);
    this.doors = new Doors(this);
    this.signals.update(this.time);
    const walkOn = config.pedestrians && g.walk !== undefined && (oldWalking ? oldWalking.walkMultiplier : config.walkMultiplier) > 0;
    this.pedestrians = config.pedestrians ? new Pedestrians(g, this.signals, pedestrianRng, oldPedestrians, !walkOn) : null;
    this.walking =
      this.pedestrians && g.walk ? new Walking(g, g.walk, this.signals, this.pedestrians, walkRng, oldWalking, segMap) : null;
    this.junctions = new JunctionControl(this);
    this.guard = new JunctionGuard(this, this.junctions.claims);
    this.laneChanger = new LaneChanger(this);
    this.blockedSpawns = new BlockedSpawns(this.gateways.count);
    this.gatewayDeparted = new Float64Array(this.gateways.count);
    this.gatewayArrived = new Float64Array(this.gateways.count);
  }

  /** 车辆 slot 完成一次出行：累计完成数，从地块出发的再按起点地块记一次。 */
  recordCompletedTrip(slot: number): void {
    this.completedTrips++;
    const origin = this.store.originParcel[slot]!;
    if (origin >= 0) this.carCompletedByOrigin.set(origin, (this.carCompletedByOrigin.get(origin) ?? 0) + 1);
  }

  /** 车辆 slot 的查找距离：max(最小查找距离, v × 查找时间)。 */
  leaderRange(slot: number): number {
    return Math.max(this.config.leaderRangeMin, this.store.v[slot]! * this.config.leaderRangeTime);
  }

  /** 车辆 slot 路线的终点有向路段：终点是门时是门所在的，否则是终点出入口的驶入路段；没有（门找不到位置、没有终点）为 -1。 */
  goalDs(slot: number): number {
    const door = this.store.destDoor[slot]!;
    if (door >= 0) return this.doors.ds(door);
    const dest = this.store.dest[slot]!;
    return dest >= 0 ? this.gateways.inDs[dest]! : -1;
  }

  /** 把车辆从路网里移除，释放路线和槽位。 */
  removeVehicle(slot: number): void {
    this.lists.remove(this.store, slot);
    this.pool.release(this.store, slot);
    this.store.remove(slot);
  }
}
