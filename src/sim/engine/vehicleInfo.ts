import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph } from '../graph/types';
import type { RouteGraph } from './routing/routeGraph';
import type { EngineState } from './state';
import { FLAG_ROUTE_INVALID } from './vehicles';
import { type VehicleWait, vehicleWait } from './waitReason';

// 单辆车的查询（docs/modules/sim-engine.md"对外契约"）。只读引擎状态，不改变模拟。

export interface VehicleInfo {
  readonly id: number;
  /** 车型（core/vehicleTypes.ts 的 VEHICLE_*）。 */
  readonly type: number;
  /** 起点出入口的节点 id；起点出入口已被删掉时、自行车（从路边出发）为 -1。 */
  readonly originNode: number;
  /** 终点出入口的节点 id；自行车（到路边）、终点是门时为 -1。 */
  readonly destNode: number;
  /** 起点、终点门的 id（doors/doors.ts）；那一端不是门时为 -1。 */
  readonly originDoor: number;
  readonly destDoor: number;
  /** 驶入路网的模拟时刻（秒）。 */
  readonly departTime: number;
  /** 车速（m/s）。 */
  readonly speed: number;
  /**
   * 剩余路线：从车辆所在的有向路段（在连接边上时是出口车道所属的有向路段）到终点，按行驶顺序的路段 id 和方向
   * （0 从 start 到 end，1 反向）。路线已作废时为空。
   */
  readonly route: readonly { readonly segment: number; readonly direction: number }[];
  /**
   * 剩余路程（米）：所在边上剩下的长度，加上之后每个路口里一条连接的长度和之后各有向路段的长度。
   * 连接取两条有向路段之间最短的那条，车辆驶进路口时剩余路程才不会跳高。路线已作废时为 null。
   */
  readonly remainingDistance: number | null;
  /** 路线已作废、正在等待重新寻路。 */
  readonly routeInvalid: boolean;
  /**
   * 自行车的剩余路线折线（x, y, z 依次排列）：从当前位置起，沿实际要走的车道边（所在的列）和路口连接边（含二次过街路线）
   * 到终点。主线程直接画它，不按路段中心线平移：非机动车道的列和自行车的路口路线与机动车不同。机动车、路线已作废时为空。
   */
  readonly path: readonly number[];
  /** path 里到下一个路口之后那条车道边末端的点数：主线程按车辆位置裁剪路线时只在这一段里找投影。 */
  readonly nearPoints: number;
  /** 现在为什么停着、在等谁（waitReason.ts）。 */
  readonly wait: VehicleWait;
  /** 所在道路的限速（m/s）和本车在这条路上的期望速度（限速 × 个体系数，不超过车型最高车速）。 */
  readonly speedLimit: number;
  readonly desiredSpeed: number;
  /** 本次出行累计的低速时间（秒）。 */
  readonly stopSeconds: number;
  /** 本次出行比按期望速度畅通行驶多用的时间（秒，不小于 0）。 */
  readonly delaySeconds: number;
}

/** 编号为 id 的车辆所在槽位；不在路网上（还没出发、已到达）时为 -1。 */
export function vehicleSlot(st: EngineState, id: number): number {
  for (let v = 0; v < st.store.highWater; v++) {
    if (st.store.alive[v] === 1 && st.store.id[v] === id) return v;
  }
  return -1;
}

export function vehicleInfo(st: EngineState, id: number): VehicleInfo | null {
  const { store, pool, rg, g, gateways } = st;
  const slot = vehicleSlot(st, id);
  if (slot < 0) return null;

  const e = store.edge[slot]!;
  const routeInvalid = (store.flags[slot]! & FLAG_ROUTE_INVALID) !== 0;
  const route: { segment: number; direction: number }[] = [];
  let remaining: number | null = null;
  const bike = store.type[slot] === VEHICLE_BIKE;
  const path: number[] = [];
  let nearPoints = 0;
  if (!routeInvalid && bike) {
    remaining = bikeRoute(st, slot, route);
    nearPoints = bikePath(st, slot, path);
  }
  else if (!routeInvalid) {
    const start = store.routeStart[slot]!;
    const cursor = store.cursor[slot]!;
    // 在连接边上时，出口车道整条都还没走
    remaining = g.edgeLength[e]! - store.s[slot]!;
    if (g.edgeKind[e] === EDGE_CONNECTION) remaining += g.edgeLength[g.edgeOutLane[e]!]!;
    // 进口车道前一段上、接着要驶入掉头段车道边：掉头段车道边整段都还没走
    else if (g.succStart[e + 1]! > g.succStart[e]!) {
      const z = g.succ[g.succStart[e]!]!;
      if (g.edgeUturnZone[z] === 1 && st.nav.next(slot, e, cursor) === z) remaining += g.edgeLength[z]!;
    }
    let prev = -1;
    for (let i = cursor; i < store.routeLength[slot]!; i++) {
      const d = pool.get(start, i);
      route.push({ segment: rg.dsSegment[d]!, direction: rg.dsDirection[d]! });
      if (i > cursor) remaining += shortestConnection(g, rg, prev, d) + rg.dsLength[d]!;
      prev = d;
    }
    remaining = Math.max(0, remaining);
  }
  const origin = store.origin[slot]!;
  // 在连接边上时按进口车道所在的道路取限速
  const lane = g.edgeKind[e] === EDGE_CONNECTION ? g.edgeInLane[e]! : e;
  const desired = store.desiredSpeedOn(g, slot, e);
  return {
    id,
    type: store.type[slot]!,
    originNode: origin >= 0 ? gateways.node[origin]! : -1,
    destNode: bike || store.dest[slot]! < 0 ? -1 : gateways.node[store.dest[slot]!]!,
    originDoor: store.originDoor[slot]!,
    destDoor: store.destDoor[slot]!,
    departTime: store.departTime[slot]!,
    speed: store.v[slot]!,
    route,
    remainingDistance: remaining,
    routeInvalid,
    path,
    nearPoints,
    wait: vehicleWait(st, slot),
    speedLimit: g.edgeSpeed[lane]!,
    desiredSpeed: desired,
    stopSeconds: store.stopTime[slot]!,
    delaySeconds: Math.max(0, store.delayTime[slot]! + st.time - store.edgeEnterTime[slot]! - store.s[slot]! / desired),
  };
}

/** 有向路段 from 到 to 之间最短的连接边长度；延续节点处车道直接相连，或者两者之间没有连接时为 0。 */
export function shortestConnection(g: LaneGraph, rg: RouteGraph, from: number, to: number): number {
  let best = Infinity;
  const scan = (lane: number): boolean => {
    for (let j = g.succStart[lane]!; j < g.succStart[lane + 1]!; j++) {
      const n = g.succ[j]!;
      if (g.edgeUturnZone[n] === 1) {
        // 掉头段车道边属于同一有向路段，它接出的连接也是这个有向路段的转向
        if (scan(n)) return true;
      } else if (g.edgeKind[n] === EDGE_LANE) {
        if (rg.edgeDs[n] === to) return true;
      } else if (rg.edgeDs[g.edgeOutLane[n]!] === to && g.edgeLength[n]! < best) {
        best = g.edgeLength[n]!;
      }
    }
    return false;
  };
  for (let k = rg.dsLaneStart[from]!; k < rg.dsLaneStart[from + 1]!; k++) if (scan(rg.dsLanes[k]!)) return 0;
  return best === Infinity ? 0 : best;
}

/**
 * 自行车的剩余路线（写进 route，相邻车道边属于同一有向路段时只写一次）和剩余路程：所在边上剩下的长度，
 * 加上之后经过的连接边和车道边的长度，最后一条车道边只算到终点弧长。
 */
function bikeRoute(st: EngineState, slot: number, route: { segment: number; direction: number }[]): number {
  const { g, store, pool } = st;
  const bikes = st.biking.routes;
  const e = store.edge[slot]!;
  const start = store.routeStart[slot]!;
  const last = store.routeLength[slot]! - 1;
  const cursor = store.cursor[slot]!;
  let remaining = g.edgeLength[e]! - store.s[slot]!;
  if (g.edgeKind[e] === EDGE_CONNECTION) remaining += g.edgeLength[g.edgeOutLane[e]!]!;
  let prev = -1;
  for (let i = cursor; i <= last; i++) {
    const lane = pool.get(start, i);
    const item = { segment: g.edgeSegment[lane]!, direction: g.edgeDirection[lane]! };
    const top = route[route.length - 1];
    if (!top || top.segment !== item.segment || top.direction !== item.direction) route.push(item);
    if (i > cursor) {
      const via = bikes.nextToward(prev, lane);
      if (g.edgeKind[via] === EDGE_CONNECTION) remaining += g.edgeLength[via]!;
      remaining += g.edgeLength[lane]!;
    }
    prev = lane;
  }
  remaining -= g.edgeLength[pool.get(start, last)]! - store.goalS[slot]!;
  return Math.max(0, remaining);
}

/**
 * 自行车剩余路线的折线写进 path，返回到下一个路口之后那条车道边末端的点数。路线里的车道边按第 0 列记，
 * 实际走的列、连接边按 nextToward 从所在的边一路推下去（换列不改路线，之后一直在当前列的对应列上）。
 */
function bikePath(st: EngineState, slot: number, path: number[]): number {
  const { g, store, pool } = st;
  const bikes = st.biking.routes;
  const start = store.routeStart[slot]!;
  const last = store.routeLength[slot]! - 1;
  const cursor = store.cursor[slot]!;
  let lane = store.edge[slot]!;
  let from = store.s[slot]!;
  let near = -1;
  // 在连接边上时，路线游标指向出口车道
  if (g.edgeKind[lane] === EDGE_CONNECTION) {
    addEdge(g, path, lane, from, g.edgeLength[lane]!);
    lane = g.edgeOutLane[lane]!;
    from = 0;
    near = 0;
  }
  for (let i = cursor + 1; i <= last; i++) {
    const via = bikes.nextToward(lane, pool.get(start, i));
    if (via === -1) break;
    addEdge(g, path, lane, from, g.edgeLength[lane]!);
    if (near === 0) near = path.length / 3;
    from = 0;
    if (g.edgeKind[via] === EDGE_CONNECTION) {
      addEdge(g, path, via, 0, g.edgeLength[via]!);
      lane = g.edgeOutLane[via]!;
      if (near === -1) near = 0;
    } else {
      lane = via;
    }
  }
  addEdge(g, path, lane, from, Math.max(from, Math.min(store.goalS[slot]!, g.edgeLength[lane]!)));
  return near > 0 ? near : path.length / 3;
}

/** 边 e 上弧长 a 到 b 的一段折线追加到 path（两端按弧长插值，与上一段末点重合的点不重复）。 */
function addEdge(g: LaneGraph, path: number[], e: number, a: number, b: number): void {
  const p0 = g.pointStart[e]!;
  const p1 = g.pointStart[e + 1]!;
  const push = (x: number, y: number, z: number) => {
    const n = path.length;
    if (n >= 3 && Math.abs(path[n - 3]! - x) < 1e-6 && Math.abs(path[n - 2]! - y) < 1e-6) return;
    path.push(x, y, z);
  };
  const at = (s: number) => {
    let k = p0;
    while (k < p1 - 2 && g.pointS[k + 1]! < s) k++;
    const s0 = g.pointS[k]!;
    const s1 = g.pointS[k + 1]!;
    const t = s1 > s0 ? Math.min(1, Math.max(0, (s - s0) / (s1 - s0))) : 0;
    push(
      g.points[k * 3]! + (g.points[(k + 1) * 3]! - g.points[k * 3]!) * t,
      g.points[k * 3 + 1]! + (g.points[(k + 1) * 3 + 1]! - g.points[k * 3 + 1]!) * t,
      g.points[k * 3 + 2]! + (g.points[(k + 1) * 3 + 2]! - g.points[k * 3 + 2]!) * t,
    );
  };
  at(a);
  for (let k = p0; k < p1; k++) if (g.pointS[k]! > a && g.pointS[k]! < b) push(g.points[k * 3]!, g.points[k * 3 + 1]!, g.points[k * 3 + 2]!);
  at(b);
}
