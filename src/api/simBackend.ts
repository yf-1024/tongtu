import type { SimStats } from '../sim/engine/Simulation';
import type { JunctionStats, TrafficOverview } from '../sim/engine/junctionStats';
import type { LaneLoad } from '../sim/engine/laneLoad';
import type { RoadUse } from '../sim/engine/roadUse';
import type { ParcelStatsResult } from '../sim/engine/trips/parcelStats';
import type { VehicleInfo } from '../sim/engine/vehicleInfo';
import type { DoorOp, DoorResult } from '../sim/engine/doors/doors';
import type { LaneTable } from './laneTable';
import type { ApiWorld } from './types';

// 模拟后端：运行数据查询从这里取数。浏览器实现在 src/app/browserSimBackend.ts（包装 TrafficSim 和 SimClient），
// Node 实现是 #536。结果为 null：模拟没有运行，或查询出错。

/** 快照里一辆车的位置。 */
export interface VehiclePoint {
  readonly id: number;
  /** 车型编号（core/vehicleTypes.ts）。 */
  readonly type: number;
  /** 车身中心，core 坐标（米）。 */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 车速（m/s）。 */
  readonly speed: number;
}

/** 信号路口当前的相位状态（快照里的记录）。 */
export interface SignalNow {
  /** plan.phases 的序号。 */
  readonly phase: number;
  readonly stage: 'green' | 'yellow' | 'allRed';
  /** 当前相位绿灯开始以来的秒数（含已过去的黄灯、全红）。 */
  readonly elapsed: number;
}

/** 车道负载和对应的车道表：发出请求时的车道表，路网修改后车道图重编，旧结果仍按旧表解读。 */
export interface LaneData {
  readonly table: LaneTable;
  readonly load: LaneLoad;
}

export interface SimBackend {
  /** 最近一份快照的模拟时间（秒）；还没有快照时为 null。所有结果的 time 取它。 */
  time(): number | null;
  /** 最近一份快照头部的统计。 */
  stats(): SimStats | null;
  /** 信号路口 node 在最近一份快照里的状态；不是信号路口或还没有快照时为 null。 */
  signal(node: number): SignalNow | null;
  /** 最近一份快照里的全部车辆（含自行车）。 */
  vehicles(): readonly VehiclePoint[];
  overview(limit: number | null): Promise<TrafficOverview | null>;
  junction(node: number): Promise<JunctionStats | null>;
  /** 地块的经营数据；marker 给定时只要那个地块。模拟里没有地块出行计划时 parcels 为空。 */
  parcelStats(marker?: number): Promise<ParcelStatsResult | null>;
  roadUse(segment: number): Promise<RoadUse | null>;
  lanes(): Promise<LaneData | null>;
  /** 车辆不在路网上（还没出发、已到达）时为 null。 */
  vehicle(id: number): Promise<VehicleInfo | null>;
  /** 门的测试操作（Simulation.doorOp），按最新的路网执行；出错时 reject，错误信息给调用方。 */
  doors(op: DoorOp): Promise<DoorResult>;
}

/** 运行数据查询的入口：没有后端或还没有快照时抛错，错误信息直接给调用方。 */
export function requireSim(world: ApiWorld): { readonly sim: SimBackend; readonly time: number } {
  const sim = world.sim;
  if (!sim) throw new Error('没有模拟：这个会话没有接模拟后端');
  const time = sim.time();
  if (time === null) throw new Error('模拟还没有开始推进，没有快照');
  return { sim, time };
}

/** 后端查询结果为 null 时抛错。 */
export function got<T>(value: T | null, what: string): T {
  if (value === null) throw new Error(`${what}查询没有结果（模拟没有运行或查询出错）`);
  return value;
}
