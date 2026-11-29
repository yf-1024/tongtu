import { ROAD_CLASS_COUNT, SIGN_STOP } from '../../graph/types';
import { isBikeRide } from '../../graph/bikeRide';
import { VEHICLE_BIKE, VEHICLE_SPECS } from '../../../core/vehicleTypes';
import type { EngineState } from '../state';
import { FLAG_JUNCTION_FORCED, FLAG_SIGNAL_CLEARED, FLAG_SIGN_STOPPED, FLAG_ZONE } from '../vehicles';
import { feedsJunction } from './rules';
import { isRed } from './signalRules';

// 路口的统计和不变量计数。JunctionControl（control.ts）继承它，每步累计延误、驶入连接边时计数。

export class JunctionStats {
  /** 每条车道边是否接着连接边（进口车道）。 */
  protected readonly feeds: Uint8Array;

  /** conflictsClear 的调用次数，性能回归测试用。 */
  conflictChecks = 0;
  /** 防死锁兜底触发的次数，等于下面三类之和。 */
  deadlockBreaks = 0;
  /** 兜底触发时，被放行的车要过的横道上有人在走或在等：含行人。 */
  deadlockBreaksPedestrians = 0;
  /** 不含行人、被放行的车是自行车，或等待链、冲突方里有自行车：含自行车。 */
  deadlockBreaksBikes = 0;
  /** 其余：等待关系里只有机动车。 */
  deadlockBreaksVehicles = 0;
  /** 兜底按路口类型的拆分，两项之和等于 deadlockBreaks：被放行的车所在连接边在启用的信号路口里 / 在无信号路口里。与上面三类是两个独立的分法。 */
  deadlockBreaksAtSignal = 0;
  deadlockBreaksNoSignal = 0;
  /** 在停止线前等出口太久、被兜底移出路网的车辆数，含自行车（gridlock.ts；自行车另计 BikeTripStats.gridlockRemoved）。 */
  gridlockRemovals = 0;
  /** 不变量：红灯时驶入连接边、且不是黄灯前已来不及停下（承诺时不是红灯）的次数，应为 0。 */
  redLightEntries = 0;
  /** 不变量：停车让行的进口没在停止线前停住就驶入连接边的次数，应为 0。 */
  stopSignSkips = 0;
  /**
   * 按进口道路等级（ROAD_CLASS_RANK）累计的延误（秒）：车辆在进口车道上每一步损失的时间 dt × (1 − v / 期望速度)。
   * 每步累计而不是驶入路口时一次结算，还在排队的车也计入，长期等不到空档的进口不会因为通过的车少而显得延误小。
   */
  readonly delaySum = new Float64Array(ROAD_CLASS_COUNT);
  /** 按进口道路等级的路口通过次数。 */
  readonly passes = new Float64Array(ROAD_CLASS_COUNT);
  /** 车辆在停止线前开始等横道上的人（J_WAIT_PED）的次数。 */
  pedestrianWaits = 0;
  /** 车辆在连接边上因横道上有人停着（车速低于 waitSpeed）的累计时间（车·秒）：越小说明越少有车停在路口里等人。 */
  pedestrianJunctionStops = 0;
  /** 机动车车身驶过横道时，横道上它经过的位置（车身两侧各加该车型的半个车宽）正好有人的次数，每辆车每条横道最多计一次；应接近 0。 */
  crosswalkOverlaps = 0;
  /** 同上，自行车（半个车宽 0.3 m）。 */
  crosswalkOverlapsBikes = 0;
  /** 沿横道掉头的自行车骑过横道时，它经过的位置正好有行人的次数（每次骑行最多计一次）：它和行人共用横道，不计入 crosswalkOverlapsBikes。 */
  rideEncounters = 0;
  /** 已计过 crosswalkOverlaps / crosswalkOverlapsBikes 的（车辆编号, 连接边穿过横道的序号），车辆槽位为键。 */
  private readonly overlapCounted = new Map<number, number>();

  constructor(protected readonly st: EngineState) {
    this.feeds = feedsJunction(st.g);
  }

  /** 车辆从进口车道 lane 驶入连接边 conn：计一次通过（自行车不计），检查信号灯和停车让行，清除等待计时和兜底标记。 */
  onEnterConnection(slot: number, lane: number, conn: number): void {
    const { g, store } = this.st;
    if (store.type[slot] !== VEHICLE_BIKE) this.passes[g.edgeClassRank[lane]!]!++;
    store.junctionWait[slot] = 0;
    store.conflictWait[slot] = 0;
    const f = store.flags[slot]!;
    // 驶入待转区的车是左转红灯时获准的（holds.ts），不算闯红灯
    if ((f & (FLAG_SIGNAL_CLEARED | FLAG_ZONE)) === 0 && isRed(this.st, conn)) this.redLightEntries++;
    if ((f & FLAG_SIGN_STOPPED) === 0 && g.edgeSign[conn] === SIGN_STOP) this.stopSignSkips++;
    store.flags[slot]! &= ~(FLAG_JUNCTION_FORCED | FLAG_SIGN_STOPPED | FLAG_SIGNAL_CLEARED);
  }

  /** 每步移动之后：数车身正在驶过、而横道上对应位置有人的车（crosswalkOverlaps、crosswalkOverlapsBikes）。 */
  countCrosswalkOverlaps(): void {
    const { g, store, pedestrians } = this.st;
    if (!pedestrians) return;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      // 车头已驶出连接边、车尾还在上面的车（tailEdge）按车尾所在的连接边算，车头位置从它的起点量（同 control.ts 登记车尾）
      const tail = store.tailEdge[v]!;
      const e = tail === -1 ? store.edge[v]! : tail;
      const s = tail === -1 ? store.s[v]! : g.edgeLength[tail]! + store.s[v]! - g.edgeEntryS[tail]!;
      for (let i = g.edgeCrossingStart[e]!; i < g.edgeCrossingStart[e + 1]!; i++) {
        if (s < g.crossingSIn[i]! || s - store.length[v]! > g.crossingSOut[i]!) continue;
        if (!pedestrians.occupied(i, this.st.time, this.st.time, VEHICLE_SPECS[store.type[v]!]!.width / 2, Infinity)) continue;
        // 骑行边按连接边去重，一次骑行只计一次
        const key = store.id[v]! * 1e6 + (isBikeRide(g, e) ? e : i);
        if (this.overlapCounted.get(v) === key) continue;
        this.overlapCounted.set(v, key);
        if (isBikeRide(g, e)) this.rideEncounters++;
        else if (store.type[v] === VEHICLE_BIKE) this.crosswalkOverlapsBikes++;
        else this.crosswalkOverlaps++;
      }
    }
  }

  /** 按进口道路等级的平均延误（秒）：累计延误 /（已通过的车 + 还在进口车道上的车），只算机动车。 */
  averageDelay(): number[] {
    const { g, store } = this.st;
    const n = Array.from(this.passes);
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.type[v] === VEHICLE_BIKE) continue;
      const e = store.edge[v]!;
      if (this.feeds[e] === 1) n[g.edgeClassRank[e]!]!++;
    }
    return n.map((count, r) => (count > 0 ? this.delaySum[r]! / count : 0));
  }
}
