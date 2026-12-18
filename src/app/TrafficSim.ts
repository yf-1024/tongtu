import type { Group } from 'three';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import { PedestrianRenderer } from '../render/pedestrians/PedestrianRenderer';
import { VehicleRenderer } from '../render/vehicles/VehicleRenderer';
import { interpolationAlpha, nextDisplayTime } from '../render/vehicles/interpolate';
import type { NodeId, RoadClass, SegmentId } from '../core/network/types';
import type { CrosswalkReading } from '../sim/engine/pedestrians/pedestrians';
import { GraphSync } from '../sim/graphSync';
import { DebugCurveOverlay } from '../render/DebugCurveOverlay';
import { bikeOverlayCurves } from './bikeOverlay';
import type { EdgeTraffic } from '../sim/engine/edgeStats';
import { type LayerLanes, type TrafficLayerBy, type TrafficLayerKind, laneCurves, layerColors, layerLanes } from './trafficLayer';
import { TrafficLayerOverlay } from '../render/TrafficLayerOverlay';
import { type LaneGraph, ROAD_CLASS_RANK } from '../sim/graph/types';
import type { WalkGraph } from '../sim/graph/walkTypes';
import { WalkNetworkOverlay } from '../render/WalkNetworkOverlay';
import { type LaneData, buildLaneTable, type LaneTable } from '../api';
import { SimClient, type SimSpeed } from '../sim/SimClient';
import { borderTrafficRows } from './borderTraffic';
import { FastForward } from './fastForward';
import { markLoad } from './loadMarks';
import type { PeopleView, SnapshotView } from '../sim/snapshot';
import type { SimConfig } from '../sim/engine/config';
import type { JunctionStats, TrafficOverview } from '../sim/engine/junctionStats';
import type { RoadUse } from '../sim/engine/roadUse';
import type { ParcelStatsResult } from '../sim/engine/trips/parcelStats';
import type { VehicleInfo } from '../sim/engine/vehicleInfo';
import type { DoorOp, DoorResult, KeyedDoor } from '../sim/engine/doors/doors';
import type { TripParcel } from '../core/trips/tripParcels';
import type { WalkerInfo } from '../sim/engine/walking/walkerSnapshot';
import type { SimPort } from '../sim/worker/protocol';
import { type BikeTrafficInfo, isMultiplier, type NoticeTone, type SimLoadInfo, type TrafficInfo, type WalkTrafficInfo } from '../ui/store';
import type { WalkTripStats } from '../sim/engine/walking/walking';
import type { BikeTripStats } from '../sim/engine/biking/biking';
import { type ClockState, parseClockText } from '../core/dayClock';

// 模拟接线（docs/modules/sim-engine.md"主线程接线"）：Worker 的创建和重建、路网修改后重新编译车道图、每帧推进和画车。

const MPS_TO_KMH = 3.6;
/** 下标是 ROAD_CLASS_RANK 的道路等级。 */
const CLASS_BY_RANK: readonly RoadClass[] = (Object.keys(ROAD_CLASS_RANK) as RoadClass[]).sort(
  (a, b) => ROAD_CLASS_RANK[a] - ROAD_CLASS_RANK[b],
);
/** 车辆渲染耗时取最近这么多帧的中位数。 */
const RENDER_SAMPLES = 61;
/** 掉头出行占小客车出行的比例（SimConfig.uturnShare）；?uturn=0 关闭。 */
export const DEFAULT_UTURN_SHARE = 0.06;

export interface TrafficSimOptions {
  readonly layer: Group;
  /** 调试叠加层（步行网络）放在这里。 */
  readonly overlayLayer: Group;
  readonly notify: (text: string, tone: NoticeTone) => void;
  readonly seed: number;
  readonly demandPerMinute: number;
  /** 交通组成（四种车型的比例）。 */
  readonly vehicleMix: readonly number[];
  /** 步行倍数（SimConfig.walkMultiplier）。 */
  readonly walkMultiplier: number;
  /** 自行车倍数（SimConfig.bikeMultiplier）。 */
  readonly bikeMultiplier: number;
  /** App 已解析的 URL 交通参数，与 App 用同一份。 */
  readonly params: ReturnType<typeof readTrafficParams>;
  /** 镜头看到的地面矩形（core 坐标），每帧随推进请求发给 Worker，只写这里面的人行道行人；null 时不写（镜头太高）。 */
  readonly peopleView: () => PeopleView | null;
  /** 当前地面高度；分析图层的色带不低于它，隧道里的车流画在地面上。 */
  readonly groundHeight: (x: number, y: number) => number;
  /** 开局的时刻和锁定状态（URL 参数、存档或默认）。 */
  readonly clock: ClockState;
  /** 地块的车行门和出行计划（按当前路网和标记点算），路网或标记点改过后发给模拟同步。 */
  readonly parcelPlan: () => { readonly doors: readonly KeyedDoor[]; readonly parcels: readonly TripParcel[] };
  /** 出行倍数（SimConfig.tripMultiplier）。 */
  readonly tripMultiplier: number;
}

/** 人行道服务水平叠加层的查询间隔（真实时间，秒）。 */
const LEVEL_QUERY_INTERVAL = 1;
/** 分析图层（拥堵、流量）的查询间隔（真实时间，秒）；EdgeStats 每 1 s 模拟时间更新一次。 */
const LAYER_QUERY_INTERVAL = 1;

export class TrafficSim {
  private worker: Worker | null = null;
  private client: SimClient | null = null;
  readonly vehicles: VehicleRenderer;
  /** 横道上过街的人和人行道上走的人。 */
  readonly walkers: PedestrianRenderer;
  /** 每发出一次车道图（换地图或路网修改后）加 1：选中车辆据此在换图后立即重新查询。 */
  graphRevision = 0;
  /** 当前地图的车道图编译器（增量编译）和切分记录；换地图时新建。 */
  private sync: GraphSync | null = null;
  private dirty = false;
  /** 地块的门要重新同步；lastDoors 是上次发出的列表（JSON），相同时不再发。 */
  private doorsDirty = false;
  private lastDoors = '';
  private lastParcels = '';
  /** Worker 里的模拟是否已经创建（init 发出过）。 */
  private started = false;
  private speed: SimSpeed = 4;
  /** 暂停前的档位，继续时回到它。 */
  private resumeSpeed: Exclude<SimSpeed, 0> = 4;
  /** 新建模拟时发给 Worker 的时刻；换地图前取最近一份快照的时刻，新地图接着走。 */
  private startClock: ClockState;
  private demand: number;
  private mix: readonly number[];
  private walkMultiplier: number;
  private bikeMultiplier: number;
  private tripMultiplier: number;
  private displayTime = 0;
  private lastErrorShown: string | null = null;
  /** 已经提示过行人满了（每张地图一次）。 */
  private overflowShown = false;
  private compileMs: number | null = null;
  private readonly renderSamples = new Float64Array(RENDER_SAMPLES);
  private renderSampleCount = 0;
  private renderSampleNext = 0;
  /** 达到这么多辆车后把出行率改为 thenDemand（压力场景用，只触发一次）。 */
  private demandSwitch: { vehicles: number; thenDemand: number } | null = null;
  private readonly checkInvariants: boolean;
  private readonly junctionRule: SimConfig['junctionRule'] | null;
  private readonly autoSignals: boolean;
  private readonly pedestrians: boolean;
  /** 是否考虑自行车（?bikes=off 时为假）。 */
  private readonly bikes: boolean;
  /** ?overlay=bikes 时画车道图里自行车能走的边。 */
  private readonly bikeOverlay: DebugCurveOverlay | null;
  private readonly uturnShare: number;
  /** 进行中的快进；快进期间每帧不按真实时间推进，见 fastForward。 */
  private fastForwarding: { readonly run: FastForward; readonly done: (time: number) => void } | null = null;

  /** 最近一次编译出的步行网络；不考虑行人或还没有编译时为 null。车道图发给 Worker 时它被复制，不被转移，主线程这份仍可用。 */
  private walk: WalkGraph | null = null;
  private readonly walkOverlay: WalkNetworkOverlay;
  private walkOverlayOn = false;
  /** 人行道服务水平叠加层：打开时每 LEVEL_QUERY_INTERVAL 秒（真实时间）向 Worker 查一次。 */
  private readonly levelOverlay: WalkNetworkOverlay;
  private levelOverlayOn = false;
  private levelTimer = 0;
  /** 分析图层：打开时每 LAYER_QUERY_INTERVAL 秒（真实时间）向 Worker 查一次车速比和流量。 */
  private readonly layerOverlay: TrafficLayerOverlay;
  private layer: TrafficLayerKind | null = null;
  private layerBy: TrafficLayerBy = 'road';
  private layerTimer = 0;
  /** 最近一次发出的车道图里图层要画的车道；车道图转移给 Worker 之前抽出，图层随时打开都能建几何。 */
  private lanes: LayerLanes | null = null;
  /** 车道图机动车道边和路网车道的对应（接口的车道查询用）；车道图转移给 Worker 之前抽出。 */
  private laneTable: LaneTable | null = null;
  /** 上一次查询还没回来：Worker 一次推进超过查询间隔时不堆积请求。 */
  private layerQueryPending = false;
  /** 最近一次查询结果和它所属的车道图版本；切换图层时直接用它上色，不必等下一次查询。 */
  private lastTraffic: { readonly revision: number; readonly traffic: EdgeTraffic } | null = null;

  /** 当前地图的路网：交通面板按节点位置给对外出入口命名。reset 之前为 null。 */
  private network: RoadNetwork | null = null;
  /** 当前地图的几何缓存：画人时取横道几何。reset 之前为 null。 */
  private geometry: GeometryCache | null = null;

  constructor(private readonly opts: TrafficSimOptions) {
    this.vehicles = new VehicleRenderer(opts.layer);
    this.walkers = new PedestrianRenderer(opts.layer, () => this.geometry);
    this.walkOverlay = new WalkNetworkOverlay(opts.overlayLayer);
    this.levelOverlay = new WalkNetworkOverlay(opts.overlayLayer);
    this.layerOverlay = new TrafficLayerOverlay(opts.overlayLayer);
    this.startClock = opts.clock;
    this.demand = opts.demandPerMinute;
    this.mix = opts.vehicleMix;
    this.walkMultiplier = opts.walkMultiplier;
    this.bikeMultiplier = opts.bikeMultiplier;
    this.tripMultiplier = opts.tripMultiplier;
    const params = opts.params;
    this.checkInvariants = params.checkInvariants;
    this.junctionRule = params.junctionRule;
    this.autoSignals = params.autoSignals;
    this.pedestrians = params.pedestrians;
    this.bikes = params.bikes;
    this.bikeOverlay = params.overlay === 'bikes' ? new DebugCurveOverlay(opts.layer) : null;
    this.uturnShare = params.uturnShare;
  }

  get simSpeed(): SimSpeed {
    return this.speed;
  }

  get demandPerMinute(): number {
    return this.demand;
  }

  get vehicleMix(): readonly number[] {
    return this.mix;
  }

  /**
   * 不按真实时间限速，把模拟快进 seconds 秒（每帧推进最多 4 s，约 240 倍速），到时间后恢复原来的倍速，返回快进后的模拟时间。
   * 靠帧循环驱动，页面在后台（不出帧）时不推进；换地图会提前结束；同时只能有一个快进。
   */
  fastForward(seconds: number): Promise<number> {
    if (!this.client) return Promise.reject(new Error('还没有模拟'));
    if (this.fastForwarding) return Promise.reject(new Error('已经在快进'));
    if (!(seconds > 0)) return Promise.resolve(this.latestTime() ?? 0);
    return new Promise((resolve) => {
      this.fastForwarding = { run: new FastForward(this.client!, seconds), done: resolve };
    });
  }

  private endFastForward(): void {
    const ff = this.fastForwarding;
    if (!ff) return;
    this.fastForwarding = null;
    this.client?.setSpeed(this.speed);
    ff.done(this.latestTime() ?? 0);
  }

  /** 换地图：终止旧 Worker，新建 Worker 和客户端，旧地图的快照不会混进来。 */
  reset(network: RoadNetwork, geometry: GeometryCache): void {
    this.endFastForward();
    this.startClock = this.clock();
    this.stopWorker();
    this.sync?.dispose();
    this.sync = new GraphSync(network, geometry, { bikes: this.bikes });
    this.network = network;
    this.geometry = geometry;
    this.dirty = false;
    this.doorsDirty = true;
    this.lastDoors = '';
    this.lastParcels = '';
    this.displayTime = 0;
    this.lastErrorShown = null;
    this.overflowShown = false;
    this.vehicles.update(null, null, 1);
    this.walkers.update(null, 0);
    this.walk = null;
    this.walkOverlay.clear();
    this.levelOverlay.clear();
    this.lanes = null;
    this.laneTable = null;
    this.lastTraffic = null;
    this.layerQueryPending = false;
    this.layerOverlay.clear();
    const worker = new Worker(new URL('../sim/worker/simWorker.ts', import.meta.url), { type: 'module' });
    worker.onerror = (e) => this.opts.notify(`模拟出错：${e.message}`, 'error');
    // Worker 的 onmessage 签名是 DOM 的 MessageEvent，结构上满足 SimPort，只是类型写法不同
    const client = new SimClient(worker as unknown as SimPort);
    client.setSpeed(this.speed);
    this.worker = worker;
    this.client = client;
    this.started = false;
    this.sendGraph();
    markLoad('车道图发出');
  }

  /** 查询一辆车（SimClient.inspect）；还没有模拟时立即回调 null。 */
  inspect(id: number, callback: (info: VehicleInfo | null) => void): void {
    if (this.client && this.started) this.client.inspect(id, callback);
    else callback(null);
  }

  /** 查询一个步行出行的人（SimClient.inspectWalker）；还没有模拟时立即回调 null。 */
  inspectWalker(id: number, callback: (info: WalkerInfo | null) => void): void {
    if (this.client && this.started) this.client.inspectWalker(id, callback);
    else callback(null);
  }

  /** 门的测试操作（SimClient.doors）。先把还没发出的路网修改发给 Worker，门按最新的路网放；还没有模拟时回调 Error。 */
  doors(op: DoorOp, callback: (result: DoorResult | Error) => void): void {
    if (!this.client || !this.started) {
      callback(new Error('模拟还没有开始'));
      return;
    }
    this.flush();
    this.client.doors(op, callback);
  }

  /** 查询经过路段的车（SimClient.inspectRoadUse）；还没有模拟时立即回调 null。 */
  inspectRoadUse(segment: SegmentId, callback: (use: RoadUse | null) => void): void {
    if (this.client && this.started) this.client.inspectRoadUse(segment, callback);
    else callback(null);
  }

  /** 查询地块的经营数据（SimClient.inspectParcelStats）；marker 给定时只要那个地块。还没有模拟时立即回调 null。 */
  inspectParcelStats(callback: (stats: ParcelStatsResult | null) => void, marker?: number | null): void {
    if (this.client && this.started) this.client.inspectParcelStats(callback, marker ?? null);
    else callback(null);
  }

  /** 查询路口各进口的统计（SimClient.inspectJunction）；还没有模拟时立即回调 null。 */
  inspectJunction(node: NodeId, callback: (stats: JunctionStats | null) => void): void {
    if (this.client && this.started) this.client.inspectJunction(node, callback);
    else callback(null);
  }

  /** 查询每条机动车边的负载（SimClient.inspectLaneLoad），连同发出请求时的车道表；还没有模拟时立即回调 null。 */
  inspectLaneLoad(callback: (data: LaneData | null) => void): void {
    const table = this.laneTable;
    if (this.client && this.started && table) this.client.inspectLaneLoad((load) => callback(load ? { table, load } : null));
    else callback(null);
  }

  /** 查询全城概况（SimClient.inspectOverview），limit 为 null 时全部路口；还没有模拟时立即回调 null。 */
  inspectOverview(limit: number | null, callback: (overview: TrafficOverview | null) => void): void {
    if (this.client && this.started) this.client.inspectOverview(limit, callback);
    else callback(null);
  }

  /** 查询节点上横道的行人统计（SimClient.inspectCrosswalks）；还没有模拟时立即回调 null。 */
  inspectCrosswalks(node: NodeId, callback: (readings: readonly CrosswalkReading[] | null) => void): void {
    if (this.client && this.started) this.client.inspectCrosswalks(node, callback);
    else callback(null);
  }

  /** 最近一份快照的模拟时间；还没有快照时为 null。 */
  latestTime(): number | null {
    return this.client?.latest()?.time ?? null;
  }

  /** 最近一份快照；还没有快照时为 null。信号灯的显示从这里读每个信号路口的相位和阶段。 */
  latestSnapshot(): SnapshotView | null {
    return this.client?.latest() ?? null;
  }

  /** 模拟客户端；还没有模拟时为 null。性能采集读快照大小、传输耗时、接收耗时。 */
  get simClient(): SimClient | null {
    return this.client;
  }

  /** 只有标记点改过（门可能变了）：下一帧重新算地块的门，有变化时发给模拟。 */
  markDoorsDirty(): void {
    this.doorsDirty = true;
  }

  /** 发出还没发的路网修改，再同步地块的门。 */
  private flush(): void {
    if (this.dirty) {
      this.dirty = false;
      this.sendGraph();
    }
    if (!this.doorsDirty || !this.client || !this.started) return;
    this.doorsDirty = false;
    const { doors, parcels } = this.opts.parcelPlan();
    const text = JSON.stringify(doors);
    const parcelText = JSON.stringify(parcels);
    if (text !== this.lastDoors) {
      this.lastDoors = text;
      this.client.doors({ kind: 'sync', doors }, (r) => {
        if (!(r instanceof Error)) return;
        // 下次路网或标记点修改后重发
        this.lastDoors = '';
        this.opts.notify(`地块的门同步失败：${r.message}`, 'error');
      });
    }
    // 出行计划要在车行门之后同步；门没变而地块面积、性质变了时也要发
    if (parcelText !== this.lastParcels) {
      this.lastParcels = parcelText;
      this.client.syncTripParcels(parcels);
    }
  }

  /** 路网修改后调用：只做标记，下一帧统一重新编译，同一帧内的多次修改只编译一次。 */
  markDirty(): void {
    this.dirty = true;
    this.doorsDirty = true;
    // 暂停时快照和显示时间都不变，路网改了也要按新的横道几何重新摆人
    this.walkers.invalidate();
  }

  setSpeed(speed: SimSpeed): void {
    this.speed = speed;
    if (speed !== 0) this.resumeSpeed = speed;
    this.client?.setSpeed(speed);
  }

  /** 当前时刻和锁定状态（SimClient.clock）；模拟还没创建时是要发给新模拟的。 */
  clock(): ClockState {
    return (this.started ? this.client?.clock : null) ?? this.startClock;
  }

  /** 跳到时刻 time（秒）；路上的车不变。 */
  setClockTime(time: number): void {
    if (this.started) this.client!.setClockTime(time);
    else this.startClock = { ...this.startClock, time };
  }

  /** 锁定或放开时钟。 */
  setClockLocked(locked: boolean): void {
    if (this.started) this.client!.setClockLocked(locked);
    else this.startClock = { ...this.startClock, locked };
  }

  togglePause(): void {
    this.setSpeed(this.speed === 0 ? this.resumeSpeed : 0);
  }

  setDemandRate(perMinute: number): void {
    this.demand = perMinute;
    this.demandSwitch = null;
    this.client?.setDemandRate(perMinute);
  }

  /** 交通组成；只影响之后生成的出行。 */
  setVehicleMix(mix: readonly number[]): void {
    this.mix = mix;
    this.client?.setVehicleMix(mix);
  }

  /** 步行倍数：步行出行率 = 倍数 × 出行率。 */
  setWalkMultiplier(multiplier: number): void {
    this.walkMultiplier = multiplier;
    this.client?.setWalkMultiplier(multiplier);
  }

  /** 自行车倍数：自行车出行率 = 倍数 × 出行率。 */
  setBikeMultiplier(multiplier: number): void {
    this.bikeMultiplier = multiplier;
    this.client?.setBikeMultiplier(multiplier);
  }

  /** 出行倍数：乘在全部地块出行、货运和过境车流上。 */
  setTripMultiplier(multiplier: number): void {
    this.tripMultiplier = multiplier;
    this.client?.setTripMultiplier(multiplier);
  }

  /** 车辆数达到 vehicles 后自动把出行率改为 thenDemand。 */
  switchDemandAt(vehicles: number, thenDemand: number): void {
    this.demandSwitch = { vehicles, thenDemand };
  }

  /** 每帧调用，在道路网格更新之后；dt 是截断过的帧间隔。 */
  frame(frameDt: number): void {
    // 时间倒退时按 0 算，否则会从模拟待推进的时间里扣掉
    const dt = Math.max(0, frameDt);
    const client = this.client;
    if (!client) return;
    this.flush();
    client.setPeopleView(this.opts.peopleView());
    if (this.fastForwarding) {
      if (this.fastForwarding.run.step()) this.endFastForward();
    } else {
      client.tick(dt);
    }
    if (client.lastError !== null && client.lastError !== this.lastErrorShown) {
      this.lastErrorShown = client.lastError;
      this.opts.notify(`模拟出错：${client.lastError}`, 'error');
    }

    if (!this.overflowShown && client.walk && client.walk.overflow > 0) {
      this.overflowShown = true;
      this.opts.notify('行人过多，已暂停生成步行出行；调低出行率可恢复', 'warn');
    }

    this.queryLevels(client, dt);
    this.queryLayer(client, dt);

    const latest = client.latest();
    const previous = client.previous();
    const t0 = performance.now();
    if (latest) {
      markLoad('首份快照');
      const prevTime = previous ? previous.time : null;
      this.displayTime = nextDisplayTime(this.displayTime, dt, this.speed, prevTime, latest.time);
      this.vehicles.update(previous, latest, interpolationAlpha(this.displayTime, prevTime, latest.time));
      this.walkers.update(latest, this.displayTime);
      const sw = this.demandSwitch;
      if (sw && latest.count >= sw.vehicles) {
        this.demandSwitch = null;
        this.demand = sw.thenDemand;
        client.setDemandRate(sw.thenDemand);
      }
    }
    this.renderSamples[this.renderSampleNext] = performance.now() - t0;
    this.renderSampleNext = (this.renderSampleNext + 1) % RENDER_SAMPLES;
    this.renderSampleCount = Math.min(this.renderSampleCount + 1, RENDER_SAMPLES);
  }

  /** 状态栏的模拟耗时、寻路耗时、等寻路车数和实际倍速；还没有模拟或统计时间不够时为 null。快进期间 fastForward 为真，界面不和设定倍速比较。 */
  loadInfo(): SimLoadInfo | null {
    const client = this.client;
    const load = client?.load();
    if (!client || !load) return null;
    return {
      stepMs: load.stepMs,
      routeMs: load.routeMs,
      routeWaiting: client.routeWaiting,
      actualSpeed: load.actualSpeed,
      fastForward: this.fastForwarding !== null,
    };
  }

  /** 给界面的统计（按界面的节流频率调用）；还没有快照时为 null。 */
  info(): TrafficInfo | null {
    const client = this.client;
    const latest = client?.latest();
    if (!client || !latest) return null;
    const s = latest.stats();
    return {
      vehicles: s.vehicles,
      averageSpeedKmh: s.averageSpeed * MPS_TO_KMH,
      gateways: s.gateways,
      queued: s.queued,
      completedTrips: s.completedTrips,
      averageTripTime: s.averageTripTime,
      simTime: s.time,
      clock: client.clock!,
      demandDisabledReason: s.demandDisabledReason,
      borders: borderTrafficRows(client.borderTraffic, this.network!),
      walk: client.walk && (client.walk.multiplier > 0 || client.trips?.active) ? walkInfo(client.walk) : null,
      bike: client.bike && (client.bike.multiplier > 0 || client.trips?.active) ? bikeInfo(client.bike) : null,
      trips: client.trips?.active ? client.trips : null,
      dev: {
        stepMs: s.stepMs,
        compileMs: this.compileMs,
        renderMs: this.renderMedian(),
        junctionDelay: CLASS_BY_RANK.filter((_, r) => (s.junctionPasses[r] ?? 0) > 0).map((roadClass) => ({
          roadClass,
          seconds: s.junctionDelay[ROAD_CLASS_RANK[roadClass]] ?? 0,
          passes: s.junctionPasses[ROAD_CLASS_RANK[roadClass]] ?? 0,
        })),
        antiOverlap: s.antiOverlap,
        deadlockBreaks: s.deadlockBreaks,
        invariantViolations: this.checkInvariants ? s.invariantViolations : null,
        laneChanges: s.laneChanges,
        mandatoryLaneChanges: s.mandatoryLaneChanges,
        wrongLaneReroutes: s.wrongLaneReroutes,
        reroutes: s.reroutes,
        pendingReroutes: s.pendingReroutes,
        unroutable: s.unroutable,
        lostVehicles: s.lostVehicles,
        droppedTrips: s.droppedTrips,
        editRemovedVehicles: s.editRemovedVehicles,
        editDroppedTrips: s.editDroppedTrips,
      },
    };
  }

  dispose(): void {
    this.endFastForward();
    this.stopWorker();
    this.sync?.dispose();
    this.sync = null;
    this.vehicles.dispose();
    this.walkers.dispose();
    this.bikeOverlay?.dispose();
    this.walkOverlay.dispose();
    this.levelOverlay.dispose();
    this.layerOverlay.dispose();
  }

  /** 打开分析图层（同时只开一个）或关掉（null）；之后每次换图随之重建。 */
  setTrafficLayer(kind: TrafficLayerKind | null): void {
    const wasOn = this.layer !== null;
    this.layer = kind;
    this.layerTimer = 0;
    // 两个图层之间切换几何不变，只换颜色
    if (!wasOn || !kind) this.refreshLayerGeometry();
    const last = this.lastTraffic;
    if (kind && last && last.revision === this.graphRevision) this.colorLayer(kind, last.traffic);
  }

  /** 分析图层按道路还是按车道着色；两种模式的色带宽度不同，重建几何后用最近一次数据重新着色。 */
  setTrafficLayerBy(by: TrafficLayerBy): void {
    if (by === this.layerBy) return;
    this.layerBy = by;
    this.refreshLayerGeometry();
    const last = this.lastTraffic;
    if (this.layer && last && last.revision === this.graphRevision) this.colorLayer(this.layer, last.traffic);
  }

  private colorLayer(kind: TrafficLayerKind, traffic: EdgeTraffic): void {
    const colors = layerColors(kind, this.lanes!, traffic, this.layerBy);
    if (colors) this.layerOverlay.setColors(colors);
    else {
      console.error('图层更新失败：图层数据与车道图不一致');
      this.opts.notify('图层更新失败', 'error');
    }
  }

  private refreshLayerGeometry(): void {
    if (this.layer && this.lanes) this.layerOverlay.show(laneCurves(this.lanes, this.layerBy), this.opts.groundHeight);
    else this.layerOverlay.clear();
  }

  /**
   * 图层打开时定时查询。查询时记下车道图版本，回来时已换图的结果属于旧图，丢弃；
   * 同一张图上长度对不上是 Worker 消息出错（入口校验），提示出错。
   */
  private queryLayer(client: SimClient, realDt: number): void {
    if (!this.layer || !this.started) return;
    this.layerTimer -= realDt;
    if (this.layerTimer > 0 || this.layerQueryPending) return;
    this.layerTimer = LAYER_QUERY_INTERVAL;
    this.layerQueryPending = true;
    const revision = this.graphRevision;
    client.inspectEdgeTraffic((traffic) => {
      // 换地图后旧客户端的回调不再到达（Worker 已终止），所以这里总是本图的请求
      this.layerQueryPending = false;
      if (!traffic || revision !== this.graphRevision) return;
      this.lastTraffic = { revision, traffic };
      if (this.layer && this.lanes) this.colorLayer(this.layer, traffic);
    });
  }

  /** 显示或隐藏步行网络叠加层；之后每次换图随之更新。 */
  setWalkOverlay(on: boolean): void {
    this.walkOverlayOn = on;
    this.refreshWalkOverlay();
  }

  /** 显示或隐藏人行道服务水平叠加层。 */
  setWalkLevelOverlay(on: boolean): void {
    this.levelOverlayOn = on;
    this.levelTimer = 0;
    if (!on) this.levelOverlay.clear();
  }

  /** 服务水平叠加层打开时定时查询；结果回来时步行网络已换（边数对不上）的丢弃，没有步行出行时清掉。 */
  private queryLevels(client: SimClient, realDt: number): void {
    if (!this.levelOverlayOn || !this.started) return;
    this.levelTimer -= realDt;
    if (this.levelTimer > 0) return;
    this.levelTimer = LEVEL_QUERY_INTERVAL;
    client.inspectWalkLevels((levels) => {
      if (!this.levelOverlayOn) return;
      const walk = this.walk;
      if (!levels || !walk) this.levelOverlay.clear();
      else if (levels.length === walk.edgeCount) this.levelOverlay.showLevels(walk, levels);
    });
  }

  private refreshWalkOverlay(): void {
    if (this.walkOverlayOn && this.walk) this.walkOverlay.show(this.walk);
    else this.walkOverlay.clear();
  }

  /** 编译车道图发给 Worker：还没有创建模拟时（换地图时编译失败）创建，否则替换。 */
  private sendGraph(): void {
    const graph = this.compile();
    if (!graph || !this.client) return;
    // 车道图随后整体转移给 Worker，转移后主线程读不到，先画
    this.bikeOverlay?.show(bikeOverlayCurves(graph));
    this.graphRevision++;
    this.lanes = layerLanes(graph, this.geometry!);
    this.laneTable = buildLaneTable(graph);
    this.refreshLayerGeometry();
    this.layerTimer = 0;
    this.walk = graph.walk ?? null;
    this.refreshWalkOverlay();
    if (this.started) {
      this.client.updateGraph(graph, this.sync!.takeSplits());
    } else {
      const config: Partial<SimConfig> = {
        demandPerMinute: this.demand,
        vehicleMix: this.mix,
        uturnShare: this.uturnShare,
        walkMultiplier: this.walkMultiplier,
        bikeMultiplier: this.bikeMultiplier,
        tripMultiplier: this.tripMultiplier,
        debugInvariants: this.checkInvariants,
        autoSignals: this.autoSignals,
        pedestrians: this.pedestrians,
      };
      this.client.init(graph, this.junctionRule ? { ...config, junctionRule: this.junctionRule } : config, this.opts.seed, this.startClock);
      this.started = true;
    }
    this.sync?.takeSplits();
  }

  /** 编译当前路网的车道图；出错时提示并返回 null（Worker 继续用原来的车道图）。 */
  private compile(): LaneGraph | null {
    if (!this.sync) return null;
    try {
      const t0 = performance.now();
      const graph = this.sync.compile();
      this.compileMs = performance.now() - t0;
      return graph;
    } catch (err) {
      console.error('车道图编译失败', err);
      this.opts.notify('路网更新失败，车流仍按修改前的路网运行', 'error');
      return null;
    }
  }

  private stopWorker(): void {
    this.worker?.terminate();
    this.worker = null;
    this.client = null;
  }

  /** 最近一帧车辆、行人实例更新的耗时（毫秒）。 */
  get instanceMs(): number {
    const n = this.renderSampleCount;
    return n === 0 ? 0 : this.renderSamples[(this.renderSampleNext + RENDER_SAMPLES - 1) % RENDER_SAMPLES]!;
  }

  private renderMedian(): number {
    const n = this.renderSampleCount;
    if (n === 0) return 0;
    const sorted = Array.from(this.renderSamples.subarray(0, n)).sort((a, b) => a - b);
    return sorted[n >> 1]!;
  }
}

function readMultiplier(raw: string | null): number | null {
  const v = raw ? Number(raw) : NaN;
  return isMultiplier(v) ? v : null;
}

function bikeInfo(b: BikeTripStats): BikeTrafficInfo {
  return {
    riders: b.riders,
    departed: b.departed,
    completed: b.completed,
    averageTripTime: b.averageTripTime,
    mixedShare: b.mixedShare,
    unreachable: b.unreachable,
    noDestination: b.noDestination,
    editRemoved: b.editRemoved,
  };
}

function walkInfo(w: WalkTripStats): WalkTrafficInfo {
  return {
    sidewalkLevels: w.sidewalkLevels,
    crowdSlowed: w.crowdSlowed,
    crosswalkMaxQueue: w.crosswalkMaxQueue,
    crosswalkLeftovers: w.crosswalkLeftovers,
    walkers: w.walkers,
    completed: w.completed,
    averageDetour: w.averageDetour,
    detourOver2Share: w.detourOver2Share,
    averageTripTime: w.averageTripTime,
    unreachable: w.unreachable,
    overflow: w.overflow,
  };
}

/**
 * URL 参数 ?seed=N（随机种子，默认 1）、?demand=N（本次的初始出行率，不写入本地存储）、&walk=倍数（本次的初始步行倍数，0～5，不写入本地存储）、&bike=倍数（本次的初始自行车倍数，0～5，不写入本地存储）、
 * ?checkInvariants=1（每步检查不变量，默认关闭）、?junction=priority（无信号路口主干路优先，用于和默认的先到先走对比）、
 * ?signals=off（自动装的信号灯不生效，见 autoSignals）、?pedestrians=off（不考虑行人，见 pedestrians）、?bikes=off（不考虑自行车，见 bikes）、
 * ?overlay=bikes（调试叠加层画自行车能走的边）、?clock=7:30（开局时刻）。
 */
export function readTrafficParams(search: string): {
  seed: number;
  demand: number | null;
  walk: number | null;
  bike: number | null;
  checkInvariants: boolean;
  junctionRule: SimConfig['junctionRule'] | null;
  /**
   * 自动装的信号灯（JunctionGeometry.control 的 auto 为真且是信号灯）是否生效，?signals=off 时为假。
   * 模拟配置的 autoSignals 和画面、信号模式（App.autoSignals）都取这个值，两边才一致。
   */
  autoSignals: boolean;
  /** ?uturn=比例（0～1）：掉头出行的比例，默认 DEFAULT_UTURN_SHARE。 */
  uturnShare: number;
  /**
   * 是否考虑行人，?pedestrians=off 时为假：core 的 pedestrianSetting（自动配时的行人最短绿灯）
   * 和 SimConfig.pedestrians（过街的人、转弯车让行）都取这个值。
   */
  pedestrians: boolean;
  /** 是否考虑自行车，?bikes=off 时为假：编译车道图时不生成自行车边（sim/graph/segmentPart.ts 的 CompileOptions）。 */
  bikes: boolean;
  /** ?overlay=bikes：调试叠加层画出自行车能走的边（app/bikeOverlay.ts）；没有时为 null。 */
  overlay: 'bikes' | null;
  /** ?clock=7:30：开局时刻（秒）；没有或格式不对时为 null。 */
  clock: number | null;
} {
  const params = new URLSearchParams(search);
  const seed = Number(params.get('seed'));
  const demand = params.get('demand');
  const d = demand === null ? NaN : Number(demand);
  const uturn = Number(params.get('uturn'));
  return {
    seed: params.has('seed') && Number.isInteger(seed) ? seed : 1,
    demand: Number.isFinite(d) && d >= 0 ? d : null,
    walk: readMultiplier(params.get('walk')),
    bike: readMultiplier(params.get('bike')),
    checkInvariants: params.get('checkInvariants') === '1',
    junctionRule: params.get('junction') === 'priority' ? 'priority' : null,
    autoSignals: params.get('signals') !== 'off',
    pedestrians: params.get('pedestrians') !== 'off',
    bikes: params.get('bikes') !== 'off',
    overlay: params.get('overlay') === 'bikes' ? 'bikes' : null,
    clock: parseClockText(params.get('clock') ?? ''),
    uturnShare: params.has('uturn') && Number.isFinite(uturn) && uturn >= 0 && uturn <= 1 ? uturn : DEFAULT_UTURN_SHARE,
  };
}
