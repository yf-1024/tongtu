import type { ClockState } from '../../core/dayClock';
import type { SimConfig } from '../engine/config';
import type { BorderTraffic } from '../engine/Simulation';
import type { EdgeTraffic } from '../engine/edgeStats';
import type { JunctionStats, TrafficOverview } from '../engine/junctionStats';
import type { LaneLoad } from '../engine/laneLoad';
import type { RoadUse } from '../engine/roadUse';
import type { ParcelStatsResult } from '../engine/trips/parcelStats';
import type { CrosswalkReading } from '../engine/pedestrians/pedestrians';
import type { WalkTripStats } from '../engine/walking/walking';
import type { BikeTripStats } from '../engine/biking/biking';
import type { SplitRecord } from '../engine/segmentSplits';
import type { VehicleInfo } from '../engine/vehicleInfo';
import type { DoorOp, DoorResult } from '../engine/doors/doors';
import type { ParcelTripStats } from '../engine/Simulation';
import type { TripParcel } from '../../core/trips/tripParcels';
import type { LaneGraph } from '../graph/types';
import type { PeopleView } from '../snapshot';
import type { WalkerInfo } from '../engine/walking/walkerSnapshot';

// 主线程与模拟 Worker 之间的消息（docs/modules/sim-engine.md"SimClient 与 Worker"）。车道图和快照缓冲区都按转移（transfer）传递，不复制。

export type ToWorker =
  /** 创建模拟，时钟从 clock 开始。车道图转移给 Worker，主线程上的那份不能再用。 */
  | { readonly type: 'init'; readonly graph: LaneGraph; readonly config: Partial<SimConfig>; readonly seed: number; readonly clock: ClockState }
  /** 路网修改后换成重新编译的车道图（Simulation.setGraph）；splits 是上次发图以来按顺序发生的路段切分与合并。 */
  | { readonly type: 'updateGraph'; readonly graph: LaneGraph; readonly splits: readonly SplitRecord[] }
  /**
   * 推进 seconds 秒模拟时间（最多 maxSteps 步），把快照写进 buffer 后连同 buffer 一起送回。
   * view 是这份快照写人行道行人的地面范围（Simulation.setPeopleView），null 时不写。
   */
  | { readonly type: 'advance'; readonly seconds: number; readonly maxSteps: number; readonly buffer: ArrayBuffer; readonly view: PeopleView | null }
  | { readonly type: 'setDemandRate'; readonly perMinute: number }
  /** 把时刻改成 time 秒（Simulation.setClockTime）。 */
  | { readonly type: 'setClockTime'; readonly time: number }
  /** 锁定或放开时钟（Simulation.setClockLocked）。 */
  | { readonly type: 'setClockLocked'; readonly locked: boolean }
  /** 交通组成（Simulation.setVehicleMix）。 */
  | { readonly type: 'setVehicleMix'; readonly mix: readonly number[] }
  /** 步行倍数（Simulation.setWalkMultiplier）。 */
  | { readonly type: 'setWalkMultiplier'; readonly multiplier: number }
  /** 自行车倍数（Simulation.setBikeMultiplier）。 */
  | { readonly type: 'setBikeMultiplier'; readonly multiplier: number }
  /** 查询编号为 id 的车辆（Simulation.vehicleInfo）。 */
  | { readonly type: 'inspect'; readonly id: number }
  /** 查询编号为 id 的步行出行的人（Simulation.walkerInfo）。 */
  | { readonly type: 'inspectWalker'; readonly id: number }
  /** 查询节点 node 上横道的行人统计（Simulation.crosswalkStats）。 */
  | { readonly type: 'inspectCrosswalks'; readonly node: number }
  /** 查询每条步行网络边的人行道服务水平（Simulation.walkLevels）。 */
  | { readonly type: 'inspectWalkLevels' }
  /** 查询机动车边的车速比和流量（Simulation.edgeTraffic），分析图层用。 */
  | { readonly type: 'inspectEdgeTraffic' }
  /** 查询每条机动车边的车速、流量、车数和排队数（Simulation.laneLoad），车道查询用。 */
  | { readonly type: 'inspectLaneLoad' }
  /** 查询经过路段 segment 的车（Simulation.roadUse）。 */
  | { readonly type: 'inspectRoadUse'; readonly segment: number }
  /** 查询路口 node 各进口的排队、延误和转向流量（Simulation.junctionStats）。 */
  | { readonly type: 'inspectJunction'; readonly node: number }
  /**
   * 查询全城概况：整体车速比和平均延误最大的 limit 个路口（Simulation.overview）。
   * 信息面板概览页给前 3 个；limit 为 null 时给全部有观测的路口，交通管理清单用。
   */
  | { readonly type: 'inspectOverview'; readonly limit: number | null }
  /** 查询地块的经营数据（Simulation.parcelStats）；marker 为 null 时全部地块，否则只算、只返回那个地块。 */
  | { readonly type: 'inspectParcelStats'; readonly marker: number | null }
  /** 门的测试操作（Simulation.doorOp）。 */
  | { readonly type: 'doors'; readonly op: DoorOp }
  /** 同步地块出行计划（Simulation.syncTripParcels），车行门要先同步。 */
  | { readonly type: 'tripParcels'; readonly parcels: readonly TripParcel[] }
  /** 出行倍数（Simulation.setTripMultiplier）。 */
  | { readonly type: 'setTripMultiplier'; readonly multiplier: number };

export type FromWorker =
  /**
   * 推进的结果。buffer 可能是一块更大的新缓冲区（原来的放不下全部车辆时）。steps 是本次推进的步数，advanceMs 是 Simulation.advance 在 Worker 里用的毫秒数（不含写快照），
   * routeMs 是其中寻路用的毫秒数，routeWaiting 是最后一步结束时因寻路额度用完还在等寻路的车数（Simulation.routeWaiting），
   * borderTraffic 是各对外出入口累计的进出车数（Simulation.borderTraffic），walk 是步行出行的统计（Simulation.walkStats），bike 是自行车出行的统计（Simulation.bikeStats）。
   */
  | {
      readonly type: 'snapshot';
      readonly buffer: ArrayBuffer;
      readonly steps: number;
      readonly advanceMs: number;
      readonly routeMs: number;
      readonly routeWaiting: number;
      readonly borderTraffic: readonly BorderTraffic[];
      readonly walk: WalkTripStats | null;
      readonly bike: BikeTripStats;
      /** 地块出行的统计（Simulation.tripStats）。 */
      readonly trips: ParcelTripStats;
    }
  /** 查询的结果；车辆不存在或已到达时 info 为 null。 */
  | { readonly type: 'vehicleInfo'; readonly id: number; readonly info: VehicleInfo | null }
  /** 行人查询的结果；人不在路网上或不考虑行人时 info 为 null。 */
  | { readonly type: 'walkerInfo'; readonly id: number; readonly info: WalkerInfo | null }
  /** 横道统计查询的结果；不考虑行人时 readings 为 null。 */
  | { readonly type: 'crosswalkStats'; readonly node: number; readonly readings: readonly CrosswalkReading[] | null }
  /** 服务水平查询的结果；没有步行出行时 levels 为 null。 */
  | { readonly type: 'walkLevels'; readonly levels: Uint8Array | null }
  /** 车速比和流量查询的结果，两个数组的缓冲区转移过来。 */
  | { readonly type: 'edgeTraffic'; readonly traffic: EdgeTraffic }
  /** 车道负载查询的结果，数组的缓冲区转移过来。 */
  | { readonly type: 'laneLoad'; readonly load: LaneLoad }
  /** 路段用车查询的结果。 */
  | { readonly type: 'roadUse'; readonly use: RoadUse }
  /** 路口统计查询的结果。 */
  | { readonly type: 'junctionStats'; readonly stats: JunctionStats }
  /** 全城概况查询的结果。 */
  | { readonly type: 'overview'; readonly overview: TrafficOverview }
  /** 地块经营数据查询的结果。 */
  | { readonly type: 'parcelStats'; readonly stats: ParcelStatsResult }
  /** 门操作的结果。 */
  | { readonly type: 'doors'; readonly result: DoorResult }
  /** 处理消息时出错。推进请求出错时把收到的缓冲区原样送回，主线程可以继续发请求。 */
  | { readonly type: 'error'; readonly request: ToWorker['type']; readonly message: string; readonly buffer: ArrayBuffer | null };

/** 有 postMessage 和 onmessage 的对象：浏览器里是 Worker，测试里是在同一进程里运行模拟的替身。 */
export interface SimPort {
  postMessage(message: ToWorker, transfer: Transferable[]): void;
  onmessage: ((event: { readonly data: FromWorker }) => void) | null;
}
