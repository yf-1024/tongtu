import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import { J_COMMIT, approachesFrom } from '../junction/rules';
import { EDGE_LANE } from '../../graph/types';
import { gatewayOfDs } from './viaRoute';
import type { EngineState } from '../state';
import { FLAG_QUEUED_PERIODIC, FLAG_QUEUED_URGENT, FLAG_ROUTE_INVALID, type VehicleStore } from '../vehicles';

// 重新寻路（docs/modules/routing.md"重新寻路"）：请求先排队，每步在寻路额度内处理；没轮到的车暂时沿原路线行驶。
// 两个队列：走错车道、等待过久的请求先处理，定期重新寻路的请求在新车出发之后再用剩余额度。

class SlotQueue {
  private slot = new Int32Array(64);
  private id = new Int32Array(64);
  private head = 0;
  length = 0;
  /** 最近一次 shift() 取出的车辆编号。 */
  lastId = 0;

  push(slot: number, id: number): void {
    if (this.length === this.slot.length) this.grow();
    const i = (this.head + this.length) % this.slot.length;
    this.slot[i] = slot;
    this.id[i] = id;
    this.length++;
  }

  /** 取出队首，返回槽位；车辆编号写在 lastId。 */
  shift(): number {
    const s = this.slot[this.head]!;
    this.lastId = this.id[this.head]!;
    this.head = (this.head + 1) % this.slot.length;
    this.length--;
    return s;
  }

  /** 队列里仍有效的请求数：车辆还在（槽位没被复用）、带着 flag，且不带 skip。 */
  countValid(store: VehicleStore, flag: number, skip: number): number {
    let count = 0;
    for (let k = 0; k < this.length; k++) {
      const i = (this.head + k) % this.slot.length;
      const s = this.slot[i]!;
      if (store.alive[s] === 1 && store.id[s] === this.id[i] && (store.flags[s]! & flag) !== 0 && (store.flags[s]! & skip) === 0) count++;
    }
    return count;
  }

  private grow(): void {
    const n = this.slot.length * 2;
    const slot = new Int32Array(n);
    const id = new Int32Array(n);
    for (let k = 0; k < this.length; k++) {
      const i = (this.head + k) % this.slot.length;
      slot[k] = this.slot[i]!;
      id[k] = this.id[i]!;
    }
    this.slot = slot;
    this.id = id;
    this.head = 0;
  }
}

export class Rerouter {
  private readonly urgent = new SlotQueue();
  private readonly periodic = new SlotQueue();
  /** 换终点后仍不可达、改去代价最小的能到的出入口的次数（nearestReachable）。随 rebind 保留，与 EngineState 的其他计数一样跨路网修改累计。 */
  nearestExitReroutes = 0;

  constructor(private st: EngineState) {}

  /** 路网修改后换成新车道图上的状态。排队的请求按槽位和车辆编号记录，车辆数组沿用，所以请求继续有效。 */
  rebind(st: EngineState): void {
    this.st = st;
  }

  get pending(): number {
    return this.urgent.length + this.periodic.length;
  }

  /**
   * 排队等寻路的车数。pending 数的是条目：已离开的车留下的条目、同时在两个队列里的车（紧急请求不排除已有的定期请求）都会多算，
   * 所以逐条核对；同时在两个队列里的车只按紧急算。只在额度用完、队列有剩余时调用，不在每步的热路径上。
   */
  waitingVehicles(): number {
    if (this.pending === 0) return 0;
    const store = this.st.store;
    return this.urgent.countValid(store, FLAG_QUEUED_URGENT, 0) + this.periodic.countValid(store, FLAG_QUEUED_PERIODIC, FLAG_QUEUED_URGENT);
  }

  requestUrgent(slot: number): void {
    const store = this.st.store;
    if (store.flags[slot]! & FLAG_QUEUED_URGENT) return;
    store.flags[slot]! |= FLAG_QUEUED_URGENT;
    this.urgent.push(slot, store.id[slot]!);
  }

  requestPeriodic(slot: number): void {
    const store = this.st.store;
    if (store.flags[slot]! & (FLAG_QUEUED_PERIODIC | FLAG_QUEUED_URGENT)) return;
    store.flags[slot]! |= FLAG_QUEUED_PERIODIC;
    this.periodic.push(slot, store.id[slot]!);
  }

  processUrgent(): void {
    this.drain(this.urgent, FLAG_QUEUED_URGENT);
  }

  processPeriodic(): void {
    this.drain(this.periodic, FLAG_QUEUED_PERIODIC);
  }

  private drain(q: SlotQueue, flag: number): void {
    const st = this.st;
    const store = st.store;
    while (q.length > 0 && st.routeBudget > 0) {
      const slot = q.shift();
      // 排队期间车辆可能已经离开，槽位被别的车复用
      if (store.alive[slot] !== 1 || store.id[slot] !== q.lastId) continue;
      store.flags[slot]! &= ~flag;
      this.routeVehicle(slot);
    }
  }

  /**
   * 从车辆当前位置重新寻路。车头已在实线区里时不能再变道，第一个转向只能走所在车道的后继；
   * 其他位置不限制，接不上的由强制变道解决。终点不可达时换一个终点；仍不可达就改去代价最小的能到的出入口，
   * 一个都到不了才移除车辆。自行车按自己的路线图寻路（Biking.reroute）。返回车辆是否还在。
   */
  routeVehicle(slot: number): boolean {
    const st = this.st;
    const { g, rg, store, search } = st;
    if (store.type[slot] === VEHICLE_BIKE) {
      st.routeBudget--;
      return st.biking.reroute(slot);
    }
    const e = store.edge[slot]!;
    const onLane = g.edgeKind[e] === EDGE_LANE;
    const src = rg.edgeDs[onLane ? e : g.edgeOutLane[e]!]!;
    const lane = onLane && store.s[slot]! >= g.edgeSolidStart[e]! ? e : -1;
    const seed = store.routeSeed[slot]!;
    const type = store.type[slot]!;
    // 已承诺通过某条连接边的车不再换连接；从这条连接边之后到不了终点时才按原来的办法从所在车道寻路
    let kept = this.keptConnection(slot);
    let ok = false;
    // 掉头出行还没掉头：保持途经点（从已承诺的连接边之后、或所在位置）；到不了时放弃掉头，按普通路线走
    let viaPath: Int32Array | null = null;
    if (store.viaTo[slot]! >= 0) {
      const a = store.viaFrom[slot]!;
      const b = store.viaTo[slot]!;
      const from = kept >= 0 ? rg.edgeDs[g.edgeOutLane[kept]!]! : src;
      const via = st.viaRoute;
      // 已承诺的连接边就是掉头本身（出口车道在 b）时不再绕回 a：途经点作废
      if (from !== b && src !== b && via.planFixed(st, from, kept >= 0 ? -1 : lane, a, b, store.dest[slot]!, seed, type)) {
        ok = true;
        store.dest[slot] = via.dest;
        if (kept >= 0) {
          viaPath = new Int32Array(via.length + 1);
          viaPath[0] = src;
          viaPath.set(via.path.subarray(0, via.length), 1);
        } else viaPath = via.path.subarray(0, via.length);
      } else {
        store.viaFrom[slot] = -1;
        store.viaTo[slot] = -1;
      }
    }
    if (ok) {
      this.countChange(slot, viaPath!, viaPath!.length);
      st.pool.assign(store, slot, viaPath!, viaPath!.length);
      store.flags[slot]! &= ~FLAG_ROUTE_INVALID;
      st.reroutes++;
      return true;
    }
    // 终点是门时到门所在的有向路段（doors/doors.ts）；门找不到位置时 goal 为 -1，按终点不可达换一个出入口
    const goal = st.goalDs(slot);
    if (kept >= 0) {
      st.routeBudget--;
      ok = goal >= 0 && search.search(rg.edgeDs[g.edgeOutLane[kept]!]!, goal, st.edgeStats, seed, -1, type);
      if (!ok) kept = -1;
    }
    if (!ok) {
      st.routeBudget--;
      ok = goal >= 0 && search.search(src, goal, st.edgeStats, seed, lane, type);
    }
    if (!ok) store.destDoor[slot] = -1;
    // 终点没换时才看换路阈值；换了终点原路线就作废了
    const sameDest = ok;
    if (!ok) {
      // 所在路段直通一个出入口（例如走错车道驶进了断头路）时，那里是唯一能到的终点；否则随机换一个
      const here = st.gateways.byNode.get(rg.dsToNode[src]!);
      const dest = here !== undefined && st.gateways.inDs[here] === src ? here : st.demand.pickDest(store.origin[slot]!, store.dest[slot]!, st.rng);
      if (dest >= 0) {
        st.routeBudget--;
        ok = search.search(src, st.gateways.inDs[dest]!, st.edgeStats, seed, lane, type);
        if (ok) store.dest[slot] = dest;
      }
      if (!ok && lane >= 0) ok = this.anyReachable(slot, src, lane, dest);
      if (!ok) ok = this.nearestReachable(slot, src, lane);
    }
    if (!ok) {
      st.unroutable++;
      st.removeVehicle(slot);
      return false;
    }
    let path = search.path;
    let length = search.pathLength;
    if (kept >= 0) {
      path = new Int32Array(search.pathLength + 1);
      path[0] = src;
      path.set(search.path.subarray(0, search.pathLength), 1);
      length = path.length;
    }
    st.reroutes++;
    if (sameDest && this.keepsRoute(slot, path, length, lane, kept >= 0)) {
      st.rerouteKeeps++;
      return true;
    }
    this.countChange(slot, path, length);
    st.pool.assign(store, slot, path, length);
    store.flags[slot]! &= ~FLAG_ROUTE_INVALID;
    return true;
  }

  /**
   * 换路阈值（config.rerouteMinGain）：新路线 path 比原路线从 path[0] 起剩下的部分省得不够时返回 true，车沿原路线走。
   * 原路线已作废、找不到所在的有向路段、从所在车道接不上（代价为 Infinity）、不经过已承诺的连接边（committed）时返回 false。
   */
  private keepsRoute(slot: number, path: Int32Array, length: number, lane: number, committed: boolean): boolean {
    const { store, pool, search, edgeStats, config: c } = this.st;
    if ((store.flags[slot]! & FLAG_ROUTE_INVALID) !== 0) return false;
    const n = pool.copyRemaining(store, slot, path[0]!);
    if (n === 0 || (committed && (n < 2 || pool.tail[1] !== path[1]))) return false;
    const seed = store.routeSeed[slot]!;
    const type = store.type[slot]!;
    const old = search.pathCost(pool.tail, n, edgeStats, seed, lane, type);
    if (old === Infinity) return false;
    const now = search.pathCost(path, length, edgeStats, seed, lane, type);
    return old - now < Math.max(c.rerouteMinGainRatio * old, c.rerouteMinGain);
  }

  /** 新路线与原来剩下的路线不同（原路线已作废也算）时计一次。 */
  private countChange(slot: number, path: Int32Array, length: number): void {
    const { store, pool } = this.st;
    if ((store.flags[slot]! & FLAG_ROUTE_INVALID) !== 0 || !pool.sameAsRemaining(store, slot, path, length)) this.st.rerouteChanges++;
  }

  /**
   * 在实线区里只能沿所在车道驶出，所在车道接出的路可能只通向少数出入口（例如走错车道开上匝道），随机换的终点多半也到不了。
   * 等红灯的车在实线区里停得久，定期重新寻路常在这时发生；与其移除车辆，按编号从 tried 之后依次找一个能到的出入口。
   */
  private anyReachable(slot: number, src: number, lane: number, tried: number): boolean {
    const st = this.st;
    const n = st.gateways.count;
    for (let i = 1; i < n; i++) {
      const d = (Math.max(tried, 0) + i) % n;
      if (d === tried || d === st.store.origin[slot] || st.gateways.inDs[d]! < 0) continue;
      st.routeBudget--;
      if (st.search.search(src, st.gateways.inDs[d]!, st.edgeStats, st.store.routeSeed[slot]!, lane, st.store.type[slot]!)) {
        st.store.dest[slot] = d;
        return true;
      }
    }
    return false;
  }

  /**
   * 前面的步骤都失败、要移除车辆之前的最后一步（M5-T14）：从所在位置（同样的车道限制）改去代价最小的、能到的出入口，
   * 出发地只在别处都到不了时才选。典型情况是快速路上错过最后一个出口、前面只剩一个出入口的车：随机换的终点多半在身后。
   * 放在最后而不是取代随机换终点，是为了让原来不移除车辆的运行结果逐位不变。
   */
  private nearestReachable(slot: number, src: number, lane: number): boolean {
    const st = this.st;
    st.routeBudget--;
    const dest = st.search.nearestGoal(src, gatewayOfDs(st.gateways, st.rg.count), st.store.origin[slot]!, st.edgeStats, st.store.routeSeed[slot]!, lane, st.store.type[slot]!);
    if (dest < 0) return false;
    st.store.dest[slot] = dest;
    this.nearestExitReroutes++;
    return true;
  }

  /**
   * 车辆在车道边上、已承诺通过从这条车道接出的连接边时，返回这条连接边；否则 -1：
   * 换到同一车道接出的另一条连接边，在信号路口可能正是红灯，在无信号路口则让登记表与实际驶入的连接边不一致。
   */
  private keptConnection(slot: number): number {
    const { g, store } = this.st;
    const e = store.edge[slot]!;
    const je = store.junctionEdge[slot]!;
    if (g.edgeKind[e] !== EDGE_LANE || je < 0 || store.junctionState[slot] !== J_COMMIT) return -1;
    return approachesFrom(g, e, je) ? je : -1;
  }
}
