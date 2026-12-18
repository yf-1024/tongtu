import { type ClockState, DEFAULT_CLOCK } from '../core/dayClock';
import type { SimConfig } from './engine/config';
import type { SplitRecord } from './engine/segmentSplits';
import type { VehicleInfo } from './engine/vehicleInfo';
import type { DoorOp, DoorResult } from './engine/doors/doors';
import type { CrosswalkReading } from './engine/pedestrians/pedestrians';
import type { WalkTripStats } from './engine/walking/walking';
import type { BikeTripStats } from './engine/biking/biking';
import type { EdgeTraffic } from './engine/edgeStats';
import type { JunctionStats, TrafficOverview } from './engine/junctionStats';
import type { LaneLoad } from './engine/laneLoad';
import type { RoadUse } from './engine/roadUse';
import type { ParcelStatsResult } from './engine/trips/parcelStats';
import { transferList } from './graph/query';
import type { LaneGraph } from './graph/types';
import { LoadMeter, type SimLoad } from './loadMeter';
import type { BorderTraffic, ParcelTripStats } from './engine/Simulation';
import type { TripParcel } from '../core/trips/tripParcels';
import { type PeopleView, SnapshotView, snapshotBytes } from './snapshot';
import type { WalkerInfo } from './engine/walking/walkerSnapshot';
import type { FromWorker, SimPort } from './worker/protocol';
import { Ring } from './ring';

// 主线程上的模拟客户端（docs/modules/sim-engine.md"SimClient 与 Worker"）。主线程每帧调用 tick：上一次推进的结果回来之前不发新请求，
// 期间的时间累计到下一次请求里；每次最多推进 MAX_STEPS_PER_REQUEST 步，模拟跟不上时变慢而不是积压。
// 快照缓冲区共三块，在两个线程之间来回转移：一块在 Worker 里写，主线程留着最近两份（渲染层在两者之间插值）。
// 车辆变多、缓冲区放不下时由 Worker 换一块更大的，旧的不再使用；此外不再分配。

export type SimSpeed = 0 | 1 | 2 | 4 | 6;

export const MAX_STEPS_PER_REQUEST = 40;

/** 初始缓冲区默认按这么多辆车分配。 */
const INITIAL_VEHICLES = 1024;
const BUFFER_COUNT = 3;
const REQUEST_SAMPLES = 600;
/** 发给 Worker 的人行道行人范围比镜头看到的地面矩形四边各多这么多米：镜头小幅移动时不用请求新快照。 */
const VIEW_MARGIN = 30;

export class SimClient {
  private readonly free: ArrayBuffer[] = [];
  private latestView: SnapshotView | null = null;
  private previousView: SnapshotView | null = null;
  private initialized = false;
  private inFlight = false;
  /** 还没有发出的模拟时间（秒）。 */
  private pendingSeconds = 0;
  /** 路网修改后即使暂停也要取一次快照，否则画面上还留着已移除的车。 */
  private refresh = false;
  private currentSpeed: SimSpeed = 1;
  /** 已发出、还没收到结果的查询的回调。Worker 按收到的顺序处理消息，结果也按这个顺序回来。 */
  private readonly inspectCallbacks: ((info: VehicleInfo | null) => void)[] = [];
  private readonly crosswalkCallbacks: ((readings: readonly CrosswalkReading[] | null) => void)[] = [];
  private readonly levelCallbacks: ((levels: Uint8Array | null) => void)[] = [];
  private readonly trafficCallbacks: ((traffic: EdgeTraffic | null) => void)[] = [];
  private readonly laneLoadCallbacks: ((load: LaneLoad | null) => void)[] = [];
  private readonly roadUseCallbacks: ((use: RoadUse | null) => void)[] = [];
  private readonly parcelStatsCallbacks: ((stats: ParcelStatsResult | null) => void)[] = [];
  private readonly junctionCallbacks: ((stats: JunctionStats | null) => void)[] = [];
  private readonly overviewCallbacks: ((overview: TrafficOverview | null) => void)[] = [];
  private readonly walkerCallbacks: ((info: WalkerInfo | null) => void)[] = [];
  private readonly doorCallbacks: ((result: DoorResult | Error) => void)[] = [];
  /** 镜头看到的地面矩形（setPeopleView）；null 时不要人行道行人。 */
  private wantedView: PeopleView | null = null;
  /** 最近一次推进请求发出的范围。 */
  private sentView: PeopleView | null = null;
  /** 已发出的推进请求数。 */
  requests = 0;
  /** 最近一份快照是第几个推进请求的结果（同时只有一个请求在途）。 */
  private answered = 0;
  /** 最近一次改的时钟状态，和改的时候已发出的推进请求数：之后发出的请求的快照才带上它。 */
  private clockAsked: { readonly state: ClockState; readonly after: number } | null = null;
  private readonly loadMeter = new LoadMeter(performance.now());
  /** 最近一份快照时因寻路额度用完还在等寻路的车数（Simulation.routeWaiting）。 */
  routeWaiting = 0;
  /** 最近一份快照时各对外出入口累计的进出车数（Simulation.borderTraffic）。 */
  borderTraffic: readonly BorderTraffic[] = [];
  /** 最近一份快照时步行出行的统计（Simulation.walkStats）；不考虑行人时为 null。 */
  walk: WalkTripStats | null = null;
  /** 最近一份快照时自行车出行的统计（Simulation.bikeStats）；还没有快照时为 null。 */
  bike: BikeTripStats | null = null;
  /** 最近一份快照时地块出行的统计（Simulation.tripStats）；还没有快照时为 null。 */
  trips: ParcelTripStats | null = null;
  /** Worker 报告的最近一个错误；没有为 null。 */
  lastError: string | null = null;
  /** 最近一次推进请求发出的时刻（performance.now）。 */
  private sentAt = 0;
  /** 自上次 takeReceiveMs 起，主线程在 receive 里花的毫秒数。 */
  private receiveMsSum = 0;
  /** 最近一份快照的字节数。 */
  snapshotBytesLast = 0;
  /** 最近 REQUEST_SAMPLES 次推进请求从发出到收到结果的耗时（毫秒），含 Worker 计算、排队和线程间传递。 */
  readonly roundTripMs = new Ring(REQUEST_SAMPLES);
  /** 其中扣掉 Worker 里推进耗时（advanceMs）后的部分：传递和排队，含主线程忙时回调被推迟的时间。 */
  readonly transferMs = new Ring(REQUEST_SAMPLES);

  constructor(
    private readonly port: SimPort,
    initialVehicles = INITIAL_VEHICLES,
  ) {
    for (let i = 0; i < BUFFER_COUNT; i++) this.free.push(new ArrayBuffer(snapshotBytes(initialVehicles)));
    port.onmessage = (event) => this.receive(event.data);
  }

  get speed(): SimSpeed {
    return this.currentSpeed;
  }

  /** 创建模拟。车道图的数组转移给 Worker，调用后主线程上的这份车道图不能再用。 */
  init(graph: LaneGraph, config: Partial<SimConfig> = {}, seed = 1, clock: ClockState = { time: DEFAULT_CLOCK, locked: false }): void {
    this.port.postMessage({ type: 'init', graph, config, seed, clock }, transferList(graph));
    this.clockAsked = { state: clock, after: this.requests };
    this.initialized = true;
    this.pendingSeconds = 0;
    this.refresh = true;
  }

  /**
   * 路网修改后发送重新编译的车道图（同样转移，调用后不能再用）。
   * splits：上次发图以来按顺序发生的路段切分与合并，模拟据此把这些路段上的车辆和路线搬到新路段。
   */
  updateGraph(graph: LaneGraph, splits: readonly SplitRecord[] = []): void {
    this.port.postMessage({ type: 'updateGraph', graph, splits }, transferList(graph));
    this.refresh = true;
  }

  setSpeed(speed: SimSpeed): void {
    if (speed !== this.currentSpeed) this.loadMeter.reset(performance.now());
    this.currentSpeed = speed;
    if (speed === 0) this.pendingSeconds = 0;
  }

  setDemandRate(perMinute: number): void {
    this.port.postMessage({ type: 'setDemandRate', perMinute }, []);
  }

  /**
   * 当前时刻和锁定状态：改过之后、带上改动的快照回来之前是改后的值，否则是最近一份快照的；init 之前为 null。
   * 改动之前已发出的推进请求回来的快照还是旧值，不能用。
   */
  get clock(): ClockState | null {
    const asked = this.clockAsked;
    return asked && this.answered <= asked.after ? asked.state : (this.latestView?.clock ?? null);
  }

  /** 把时刻改成 time 秒；暂停时也取一次快照。init 之后才能调用。 */
  setClockTime(time: number): void {
    this.askClock({ ...this.clock!, time });
    this.port.postMessage({ type: 'setClockTime', time }, []);
  }

  /** 锁定或放开时钟；暂停时也取一次快照。init 之后才能调用。 */
  setClockLocked(locked: boolean): void {
    this.askClock({ ...this.clock!, locked });
    this.port.postMessage({ type: 'setClockLocked', locked }, []);
  }

  private askClock(state: ClockState): void {
    this.clockAsked = { state, after: this.requests };
    this.refresh = true;
  }

  setVehicleMix(mix: readonly number[]): void {
    this.port.postMessage({ type: 'setVehicleMix', mix }, []);
  }

  setWalkMultiplier(multiplier: number): void {
    this.port.postMessage({ type: 'setWalkMultiplier', multiplier }, []);
  }

  setBikeMultiplier(multiplier: number): void {
    this.port.postMessage({ type: 'setBikeMultiplier', multiplier }, []);
  }

  /** 出行倍数（Simulation.setTripMultiplier）。 */
  setTripMultiplier(multiplier: number): void {
    this.port.postMessage({ type: 'setTripMultiplier', multiplier }, []);
  }

  /** 同步地块出行计划（Simulation.syncTripParcels）；要在同步车行门之后发。 */
  syncTripParcels(parcels: readonly TripParcel[]): void {
    this.port.postMessage({ type: 'tripParcels', parcels }, []);
  }

  /** 查询节点 node 上横道的行人统计；回调按请求的顺序调用，不考虑行人或出错时收到 null。 */
  inspectCrosswalks(node: number, callback: (readings: readonly CrosswalkReading[] | null) => void): void {
    this.crosswalkCallbacks.push(callback);
    this.port.postMessage({ type: 'inspectCrosswalks', node }, []);
  }

  /** 查询每条步行网络边的人行道服务水平（Simulation.walkLevels）；回调按请求的顺序调用，没有步行出行或出错时收到 null。 */
  inspectWalkLevels(callback: (levels: Uint8Array | null) => void): void {
    this.levelCallbacks.push(callback);
    this.port.postMessage({ type: 'inspectWalkLevels' }, []);
  }

  /** 查询机动车边的车速比和流量（Simulation.edgeTraffic）；回调按请求的顺序调用，出错时收到 null。 */
  inspectEdgeTraffic(callback: (traffic: EdgeTraffic | null) => void): void {
    this.trafficCallbacks.push(callback);
    this.port.postMessage({ type: 'inspectEdgeTraffic' }, []);
  }

  /** 查询每条机动车边的车速、流量、车数和排队数（Simulation.laneLoad）；回调按请求的顺序调用，出错时收到 null。 */
  inspectLaneLoad(callback: (load: LaneLoad | null) => void): void {
    this.laneLoadCallbacks.push(callback);
    this.port.postMessage({ type: 'inspectLaneLoad' }, []);
  }

  /** 查询经过路段 segment 的车（Simulation.roadUse）；回调按请求的顺序调用，出错时收到 null。 */
  inspectRoadUse(segment: number, callback: (use: RoadUse | null) => void): void {
    this.roadUseCallbacks.push(callback);
    this.port.postMessage({ type: 'inspectRoadUse', segment }, []);
  }

  /** 查询地块的经营数据（Simulation.parcelStats）；marker 给定时只要那个地块。回调按请求的顺序调用，出错时收到 null。 */
  inspectParcelStats(callback: (stats: ParcelStatsResult | null) => void, marker: number | null = null): void {
    this.parcelStatsCallbacks.push(callback);
    this.port.postMessage({ type: 'inspectParcelStats', marker }, []);
  }

  /** 查询路口 node 各进口的统计（Simulation.junctionStats）；回调按请求的顺序调用，出错时收到 null。 */
  inspectJunction(node: number, callback: (stats: JunctionStats | null) => void): void {
    this.junctionCallbacks.push(callback);
    this.port.postMessage({ type: 'inspectJunction', node }, []);
  }

  /** 查询全城概况（Simulation.overview），limit 为 null 时全部路口；回调按请求的顺序调用，出错时收到 null。 */
  inspectOverview(limit: number | null, callback: (overview: TrafficOverview | null) => void): void {
    this.overviewCallbacks.push(callback);
    this.port.postMessage({ type: 'inspectOverview', limit }, []);
  }

  /** 门的测试操作（Simulation.doorOp）；回调按请求的顺序调用，出错时收到带原因的 Error。 */
  doors(op: DoorOp, callback: (result: DoorResult | Error) => void): void {
    this.doorCallbacks.push(callback);
    this.port.postMessage({ type: 'doors', op }, []);
  }

  /** 查询编号为 id 的车辆；回调按请求的顺序调用，车辆不存在或出错时收到 null。 */
  inspect(id: number, callback: (info: VehicleInfo | null) => void): void {
    this.inspectCallbacks.push(callback);
    this.port.postMessage({ type: 'inspect', id }, []);
  }

  /** 查询编号为 id 的步行出行的人；回调按请求的顺序调用，人不在路网上或出错时收到 null。 */
  inspectWalker(id: number, callback: (info: WalkerInfo | null) => void): void {
    this.walkerCallbacks.push(callback);
    this.port.postMessage({ type: 'inspectWalker', id }, []);
  }

  /**
   * 镜头看到的地面矩形（core 坐标），null 表示不画人行道上的人。随推进请求发给 Worker，四边各放宽 VIEW_MARGIN；
   * 超出上一次发出的范围时（例如暂停时平移镜头）即使暂停也取一次快照。
   */
  setPeopleView(view: PeopleView | null): void {
    this.wantedView = view;
    const sent = this.sentView;
    const inside = view === null ? sent === null : sent !== null && view.minX >= sent.minX && view.minY >= sent.minY && view.maxX <= sent.maxX && view.maxY <= sent.maxY;
    if (!inside) this.refresh = true;
  }

  /** 主线程每帧调用，realDt 是距上一帧的真实时间（秒）。 */
  tick(realDt: number): void {
    this.pendingSeconds += realDt * this.currentSpeed;
    if (!this.initialized || this.inFlight) return;
    if (this.pendingSeconds <= 0 && !this.refresh) return;
    const buffer = this.free.pop();
    if (!buffer) throw new Error('没有空闲的快照缓冲区');
    const w = this.wantedView;
    const view = w && { minX: w.minX - VIEW_MARGIN, minY: w.minY - VIEW_MARGIN, maxX: w.maxX + VIEW_MARGIN, maxY: w.maxY + VIEW_MARGIN };
    this.sentView = view;
    this.port.postMessage({ type: 'advance', seconds: this.pendingSeconds, maxSteps: MAX_STEPS_PER_REQUEST, buffer, view }, [buffer]);
    this.requests++;
    this.sentAt = performance.now();
    this.inFlight = true;
    this.pendingSeconds = 0;
    this.refresh = false;
  }

  /** 最近约 1 秒的每步耗时和实际倍速；统计时间还不够时为 null。倍速变化时重新统计。 */
  load(): SimLoad | null {
    return this.loadMeter.read(performance.now());
  }

  /** 最近一份快照；还没有时为 null。 */
  latest(): SnapshotView | null {
    return this.latestView;
  }

  /** 模拟时间早于 latest() 的最近一份快照，渲染层在它和 latest() 之间插值；没有时为 null。 */
  previous(): SnapshotView | null {
    return this.previousView;
  }

  /** 取走并清零自上次调用起接收快照花的毫秒数。 */
  takeReceiveMs(): number {
    const ms = this.receiveMsSum;
    this.receiveMsSum = 0;
    return ms;
  }

  private receive(msg: FromWorker): void {
    if (msg.type === 'error') {
      this.lastError = msg.message;
      if (msg.request === 'inspect') this.inspectCallbacks.shift()?.(null);
      if (msg.request === 'inspectCrosswalks') this.crosswalkCallbacks.shift()?.(null);
      if (msg.request === 'inspectWalkLevels') this.levelCallbacks.shift()?.(null);
      if (msg.request === 'inspectEdgeTraffic') this.trafficCallbacks.shift()?.(null);
      if (msg.request === 'inspectLaneLoad') this.laneLoadCallbacks.shift()?.(null);
      if (msg.request === 'inspectRoadUse') this.roadUseCallbacks.shift()?.(null);
      if (msg.request === 'inspectJunction') this.junctionCallbacks.shift()?.(null);
      if (msg.request === 'inspectParcelStats') this.parcelStatsCallbacks.shift()?.(null);
      if (msg.request === 'inspectOverview') this.overviewCallbacks.shift()?.(null);
      if (msg.request === 'inspectWalker') this.walkerCallbacks.shift()?.(null);
      if (msg.request === 'doors') this.doorCallbacks.shift()?.(new Error(msg.message));
      if (msg.request === 'advance') {
        this.free.push(msg.buffer ?? new ArrayBuffer(snapshotBytes(INITIAL_VEHICLES)));
        this.inFlight = false;
      }
      return;
    }
    if (msg.type === 'crosswalkStats') {
      this.crosswalkCallbacks.shift()?.(msg.readings);
      return;
    }
    if (msg.type === 'walkLevels') {
      this.levelCallbacks.shift()?.(msg.levels);
      return;
    }
    if (msg.type === 'edgeTraffic') {
      this.trafficCallbacks.shift()?.(msg.traffic);
      return;
    }
    if (msg.type === 'laneLoad') {
      this.laneLoadCallbacks.shift()?.(msg.load);
      return;
    }
    if (msg.type === 'roadUse') {
      this.roadUseCallbacks.shift()?.(msg.use);
      return;
    }
    if (msg.type === 'parcelStats') {
      this.parcelStatsCallbacks.shift()?.(msg.stats);
      return;
    }
    if (msg.type === 'junctionStats') {
      this.junctionCallbacks.shift()?.(msg.stats);
      return;
    }
    if (msg.type === 'overview') {
      this.overviewCallbacks.shift()?.(msg.overview);
      return;
    }
    if (msg.type === 'walkerInfo') {
      this.walkerCallbacks.shift()?.(msg.info);
      return;
    }
    if (msg.type === 'doors') {
      this.doorCallbacks.shift()?.(msg.result);
      return;
    }
    if (msg.type === 'vehicleInfo') {
      this.inspectCallbacks.shift()?.(msg.info);
      return;
    }
    const t0 = performance.now();
    this.inFlight = false;
    this.roundTripMs.push(t0 - this.sentAt);
    this.transferMs.push(t0 - this.sentAt - msg.advanceMs);
    this.snapshotBytesLast = msg.buffer.byteLength;
    this.loadMeter.record(performance.now(), msg.steps, msg.advanceMs, msg.routeMs);
    this.routeWaiting = msg.routeWaiting;
    this.borderTraffic = msg.borderTraffic;
    this.walk = msg.walk;
    this.bike = msg.bike;
    this.trips = msg.trips;
    this.answered = this.requests;
    const view = new SnapshotView(msg.buffer);
    // 1× 时每帧只请求约 0.017 s，多数请求不足一步，回来的快照与 latest 同一时刻。
    // 这时只替换 latest（车辆可能变了，例如暂停时修改路网），previous 保留更早的一份，渲染层才能在两者之间插值。
    if (this.latestView && this.latestView.time === view.time) {
      this.free.push(this.latestView.buffer);
    } else {
      if (this.previousView) this.free.push(this.previousView.buffer);
      this.previousView = this.latestView;
    }
    this.latestView = view;
    this.receiveMsSum += performance.now() - t0;
  }
}
