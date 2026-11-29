import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import type { LaneGraph } from '../graph/types';
import type { SimConfig } from './config';
import type { EdgeLists } from './edgeLists';
import type { RouteGraph } from './routing/routeGraph';
import type { VehicleStore } from './vehicles';

// 每条边的平均车速和流量（滑动平均，docs/modules/vehicles.md"路段统计"），以及寻路用的有向路段通行时间。

/** 车辆驶出一条边时，它的通行车速在平均车速里的权重。 */
const EXIT_WEIGHT = 0.25;
/** 流量低于它（辆/小时）且边上没有车时，分析图层当作没有观测：平均车速只是回到了限速，不代表畅通。 */
const OBSERVED_FLOW = 1;

/** 分析图层（拥堵、流量）用的机动车边统计，下标是边编号 0 … bikeEdgeStart-1。 */
export interface EdgeTraffic {
  /** 平均车速 ÷ 限速；没有观测的边为 NaN。 */
  readonly speedRatio: Float32Array;
  /** 流量（辆/小时）。 */
  readonly flow: Float32Array;
}

export class EdgeStats {
  /** 平均车速（m/s）：驶出车辆通行车速的指数滑动平均；没有观测时等于限速。 */
  readonly speed: Float64Array;
  /** 流量（辆/小时）的滑动平均。 */
  readonly flow: Float64Array;
  /** 有向路段的通行时间（秒），寻路代价用：路段长度 / 各车道平均车速。 */
  readonly dsTime: Float64Array;
  /**
   * 寻路图每个转向 u → w（rg.succ 的下标）的额外代价（秒）：u 上能接到 w 的车道里最快一条的通行时间超出 dsTime[u] 的部分，不小于 0。
   * 转向专用车道排长队、旁边车道畅通时，平均车速看不出这个转向慢（决策记录"寻路考虑拥堵"）。
   * 取最快一条：车会在上游换到最快的能用车道。
   */
  readonly turnExtra: Float64Array;
  private readonly exits: Int32Array;
  private sinceUpdate = 0;
  /** dsTime 每更新一次加一：版本相同时，同一个寻路种子、同样起终点的寻路结果相同。 */
  version = 0;

  constructor(
    private readonly g: LaneGraph,
    private readonly rg: RouteGraph,
    private readonly config: SimConfig,
  ) {
    this.speed = Float64Array.from(g.edgeSpeed);
    this.flow = new Float64Array(g.edgeCount);
    this.exits = new Int32Array(g.edgeCount);
    this.dsTime = new Float64Array(rg.count);
    this.turnExtra = new Float64Array(rg.succ.length);
    this.updateTravelTimes();
  }

  /**
   * 路网修改后从旧图的统计接着算：fromOld[e] 是新图第 e 条边在旧图里的编号（按稳定键对应），没有为 -1。
   * 没有对应的边保持构造时的初值（限速、流量 0）；平均车速不超过新边的限速上限。
   */
  inherit(old: EdgeStats, fromOld: Int32Array): void {
    const cap = this.config.speedFactorMax;
    for (let e = 0; e < this.g.edgeCount; e++) {
      const o = fromOld[e]!;
      if (o < 0) continue;
      this.speed[e] = Math.min(old.speed[o]!, this.g.edgeSpeed[e]! * cap);
      this.flow[e] = old.flow[o]!;
      this.exits[e] = old.exits[o]!;
    }
    this.sinceUpdate = old.sinceUpdate;
    this.updateTravelTimes();
  }

  /** 机动车边的车速比和流量（每次新建数组，可以转移给主线程）；lists 给出边上当前的车数，排队还没驶出的车也算观测。 */
  traffic(lists: EdgeLists): EdgeTraffic {
    const n = this.g.bikeEdgeStart;
    const speedRatio = new Float32Array(n);
    const flow = new Float32Array(n);
    for (let e = 0; e < n; e++) {
      flow[e] = this.flow[e]!;
      speedRatio[e] = this.flow[e]! < OBSERVED_FLOW && lists.count[e] === 0 ? NaN : this.speed[e]! / this.g.edgeSpeed[e]!;
    }
    return { speedRatio, flow };
  }

  /** 车辆驶出边 e，在边上用了 seconds 秒、走了 distance 米。 */
  recordExit(e: number, distance: number, seconds: number): void {
    this.exits[e]!++;
    if (seconds <= 0) return;
    const v = Math.min(distance / seconds, this.g.edgeSpeed[e]! * this.config.speedFactorMax);
    this.speed[e]! += (v - this.speed[e]!) * EXIT_WEIGHT;
  }

  /** 每步调用；每隔 edgeStatsInterval 秒更新一次流量、空边的车速回升、停滞车辆的修正和通行时间。 */
  tick(dt: number, now: number, store: VehicleStore, lists: EdgeLists): void {
    this.sinceUpdate += dt;
    const interval = this.config.edgeStatsInterval;
    if (this.sinceUpdate + 1e-9 < interval) return;
    const elapsed = this.sinceUpdate;
    this.sinceUpdate = 0;
    const g = this.g;
    const k = 1 - Math.exp(-elapsed / this.config.edgeStatsTau);
    for (let e = 0; e < g.edgeCount; e++) {
      const inst = (this.exits[e]! * 3600) / elapsed;
      this.flow[e]! += (inst - this.flow[e]!) * k;
      this.exits[e] = 0;
      // 没有车的边逐渐回到限速：否则一条曾经拥堵的路没人走，就永远被当作拥堵
      if (lists.count[e] === 0) this.speed[e]! += (g.edgeSpeed[e]! - this.speed[e]!) * k;
    }
    // 停滞的车还没驶出，驶出时的平均反映不了；用"已经在边上待了多久"给平均车速一个上限。自行车不计（biking/biking.ts）
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.type[v] === VEHICLE_BIKE) continue;
      const e = store.edge[v]!;
      const t = now - store.edgeEnterTime[v]!;
      if (t <= 0) continue;
      const bound = g.edgeLength[e]! / t;
      if (bound < this.speed[e]!) this.speed[e] = bound;
    }
    this.updateTravelTimes();
  }

  private updateTravelTimes(): void {
    const rg = this.rg;
    const minSpeed = this.config.routeMinSpeed;
    this.version++;
    for (let d = 0; d < rg.count; d++) {
      let sum = 0;
      const a = rg.dsLaneStart[d]!;
      const b = rg.dsLaneStart[d + 1]!;
      for (let k = a; k < b; k++) sum += this.speed[rg.dsLanes[k]!]!;
      const v = Math.min(rg.dsSpeedLimit[d]!, Math.max(minSpeed, sum / (b - a)));
      this.dsTime[d] = rg.dsLength[d]! / v;
      // 车道车速与上面一样夹在 [routeMinSpeed, 限速] 之间
      const limit = rg.dsSpeedLimit[d]!;
      for (let k = rg.succStart[d]!; k < rg.succStart[d + 1]!; k++) {
        let fastest = 0;
        for (let i = rg.succLaneStart[k]!; i < rg.succLaneStart[k + 1]!; i++) fastest = Math.max(fastest, this.speed[rg.succLanes[i]!]!);
        const t = rg.dsLength[d]! / Math.min(limit, Math.max(minSpeed, fastest));
        this.turnExtra[k] = Math.max(0, t - this.dsTime[d]!);
      }
    }
  }
}
