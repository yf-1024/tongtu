import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import { BIKE_RIDE_SPEED, isBikeRide } from '../../graph/bikeRide';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph, TURN_LEFT, TURN_NONE, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from '../../graph/types';
import { EventHeap } from '../walking/eventHeap';

// 自行车的路线图和寻路（docs/modules/bikes.md"自行车出行"）。
// 每个有向路段最多一条自行车能骑的车道（非机动车道，没有时最右侧的混行车道）；非机动车道切成多列（graph/bikeColumns.ts），
// 自行车在列之间变道，所以路线是第 0 列车道边（edgeFirstColumn）的序列：顶点是自行车能骑的车道的第 0 列，
// 弧是它们之间的连接边（或零长度直连）。各列的连接一样，寻路只走第 0 列；骑行时按所在列的后继找接上路线的连接。
// 机动车道边的后继表里没有"混行车道 → 自行车连接边"（graph/pack.ts），这里按连接边的进口、出口车道另建后继表。
// 代价（秒）= 长度 ÷ 期望速度 + 转向惩罚 + 路口等待 + 混行惩罚（混行车道长度 × MIXED_PENALTY ÷ 期望速度）；
// 启发值是到终点的直线距离 ÷ 期望速度。

/** 混行惩罚系数：在混行车道上骑 1 米按 1 + MIXED_PENALTY 米算。 */
export const MIXED_PENALTY = 0.5;

/** 沿横道掉头在行人灯等待之外多算的秒数：要和行人共用横道、让行，同等条件下选不掉头的路线。 */
const RIDE_PENALTY = 5;

/** 无路可走时的默认转向顺序（与机动车相同，不含掉头）。 */
const FALLBACK_ORDER = [TURN_NONE, TURN_STRAIGHT, TURN_RIGHT, TURN_LEFT] as const;

export interface BikeTurnPenalties {
  readonly left: number;
  readonly straight: number;
  readonly right: number;
}

export class BikeRoutes {
  /** 每条边：1 = 自行车能骑的车道边。 */
  readonly lane: Uint8Array;
  /** 每条边：1 = 混行车道（机动车道边）。 */
  readonly mixed: Uint8Array;
  /** 车道边 e 的后继是 succVia / succTo[succStart[e] … succStart[e+1]-1]：经过的连接边（零长度直连为 -1）和驶入的车道边。 */
  readonly succStart: Int32Array;
  readonly succVia: Int32Array;
  readonly succTo: Int32Array;
  /** 每条边按米计的代价（混行车道已乘 1 + MIXED_PENALTY）和固定的秒数（连接边的转向惩罚和路口等待）。 */
  private readonly meters: Float64Array;
  private readonly seconds: Float64Array;
  /** 主自行车路网的车道边掩码（第 0 列），第一次用到时算。 */
  private main: Uint8Array | null = null;

  // ---- 寻路 ----
  /** 最近一次 search 成功时的路线（车道边序列）和长度。 */
  path = new Int32Array(64);
  pathLength = 0;
  private readonly heap = new EventHeap();
  private readonly cost: Float64Array;
  /** 上一个车道边；-2 表示从起点直接驶入。 */
  private readonly parent: Int32Array;
  private readonly seen: Int32Array;
  private readonly done: Int32Array;
  private stamp = 0;

  /** delays：每条连接边的路口等待（秒，SignalController.routeDelays）；二次过街的左转含两次等灯。 */
  constructor(
    private readonly g: LaneGraph,
    turn: BikeTurnPenalties,
    delays: Float64Array,
  ) {
    const n = g.edgeCount;
    const bit = 1 << VEHICLE_BIKE;
    this.lane = new Uint8Array(n);
    this.mixed = new Uint8Array(n);
    for (let e = 0; e < n; e++) {
      if (g.edgeKind[e] !== EDGE_LANE || (g.edgeVehicleTypes[e]! & bit) === 0) continue;
      this.lane[e] = 1;
      if (e < g.laneEdgeCount) this.mixed[e] = 1;
    }
    this.meters = new Float64Array(n);
    this.seconds = new Float64Array(n);
    const owners: number[] = [];
    const vias: number[] = [];
    const tos: number[] = [];
    for (let e = 0; e < n; e++) {
      if (this.lane[e] === 1) {
        this.meters[e] = g.edgeLength[e]! * (this.mixed[e] === 1 ? 1 + MIXED_PENALTY : 1);
        // 零长度直连（延续节点、变宽点）
        for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
          const x = g.succ[k]!;
          if (this.lane[x] === 1) {
            owners.push(e);
            vias.push(-1);
            tos.push(x);
          }
        }
        continue;
      }
      if (g.edgeKind[e] !== EDGE_CONNECTION || (g.edgeVehicleTypes[e]! & bit) === 0) continue;
      const ride = isBikeRide(g, e);
      if (g.edgeTurn[e] === TURN_UTURN && !ride) continue;
      if (ride && !Number.isFinite(delays[e]!)) continue;
      const a = g.edgeInLane[e]!;
      const b = g.edgeOutLane[e]!;
      if (this.lane[a] !== 1 || this.lane[b] !== 1) continue;
      // 沿横道掉头按固定的骑行速度算时间，不随个体速度变，路程不计
      this.meters[e] = ride ? 0 : g.edgeLength[e]!;
      const t = g.edgeTurn[e]!;
      const penalty = t === TURN_LEFT ? turn.left : t === TURN_RIGHT ? turn.right : t === TURN_STRAIGHT ? turn.straight : 0;
      this.seconds[e] = penalty + delays[e]! + (ride ? g.edgeLength[e]! / BIKE_RIDE_SPEED + RIDE_PENALTY : 0);
      owners.push(a);
      vias.push(e);
      tos.push(b);
    }
    // 按进口车道排序（同一进口车道内保持边编号顺序），建 CSR
    this.succStart = new Int32Array(n + 1);
    for (const a of owners) this.succStart[a + 1]!++;
    for (let e = 0; e < n; e++) this.succStart[e + 1]! += this.succStart[e]!;
    const fill = this.succStart.slice(0, n);
    this.succVia = new Int32Array(owners.length);
    this.succTo = new Int32Array(owners.length);
    for (let i = 0; i < owners.length; i++) {
      const k = fill[owners[i]!]!++;
      this.succVia[k] = vias[i]!;
      this.succTo[k] = tos[i]!;
    }
    this.cost = new Float64Array(n);
    this.parent = new Int32Array(n);
    this.seen = new Int32Array(n);
    this.done = new Int32Array(n);
  }

  /** 车道边 e（任一列）之后要驶入路线上的下一条车道 to（第 0 列）时走的边（连接边或驶入的那一列）；接不上时为 -1。 */
  nextToward(e: number, to: number): number {
    const first = this.g.edgeFirstColumn;
    for (let k = this.succStart[e]!; k < this.succStart[e + 1]!; k++) {
      const x = this.succTo[k]!;
      if (first[x] === to) return this.succVia[k] === -1 ? x : this.succVia[k]!;
    }
    return -1;
  }

  /** 走错车道或路线已作废时车道边 e 之后的去向：按"直连、直行、右转、左转"取第一条；没有后继时为 -1。 */
  fallback(e: number): number {
    const g = this.g;
    for (const t of FALLBACK_ORDER) {
      for (let k = this.succStart[e]!; k < this.succStart[e + 1]!; k++) {
        const via = this.succVia[k]!;
        if (via === -1 ? t === TURN_NONE : g.edgeTurn[via] === t) return via === -1 ? this.succTo[k]! : via;
      }
    }
    return -1;
  }

  /**
   * 从车道边 start 的弧长 s 处骑到车道边 goal 的弧长 goalS 处、期望速度 speed（m/s）的最短路线。start、goal 可以是任一列，
   * 按第 0 列算。找到时路线写进 path（以 start、goal 的第 0 列开头和结尾的车道边序列），返回 true。同一条车道上终点在前方时路线只有这一条边。
   */
  search(startEdge: number, s: number, goalEdge: number, goalS: number, speed: number): boolean {
    const first = this.g.edgeFirstColumn;
    const start = first[startEdge]!;
    const goal = first[goalEdge]!;
    if (start === goal && s <= goalS) {
      this.path[0] = start;
      this.pathLength = 1;
      return true;
    }
    const g = this.g;
    const stamp = ++this.stamp;
    const heap = this.heap;
    heap.clear();
    const goalX = pointX(g, goal, goalS);
    const goalY = pointY(g, goal, goalS);
    const goalCost = (goalS * this.meters[goal]!) / Math.max(g.edgeLength[goal]!, 1e-9) / speed;
    const h = (e: number) => Math.hypot(g.points[g.pointStart[e]! * 3]! - goalX, g.points[g.pointStart[e]! * 3 + 1]! - goalY) / speed;
    // 起点所在边剩下的一段
    const rest = ((g.edgeLength[start]! - s) * this.meters[start]!) / Math.max(g.edgeLength[start]!, 1e-9) / speed;
    let best = Infinity;
    const relax = (from: number, k: number, base: number) => {
      const via = this.succVia[k]!;
      const to = first[this.succTo[k]!]!;
      const c = base + (via === -1 ? 0 : this.meters[via]! / speed + this.seconds[via]!);
      if (this.done[to] === stamp) return;
      if (this.seen[to] === stamp && this.cost[to]! <= c) return;
      this.seen[to] = stamp;
      this.cost[to] = c;
      this.parent[to] = from;
      if (to === goal) best = Math.min(best, c + goalCost);
      heap.push(c + h(to), to);
    };
    for (let k = this.succStart[start]!; k < this.succStart[start + 1]!; k++) relax(-2, k, rest);
    while (heap.size > 0) {
      if (heap.peekTime() >= best) break;
      const e = heap.pop();
      if (this.done[e] === stamp) continue;
      this.done[e] = stamp;
      if (e === goal) break;
      const base = this.cost[e]! + this.meters[e]! / speed;
      for (let k = this.succStart[e]!; k < this.succStart[e + 1]!; k++) relax(e, k, base);
    }
    if (best === Infinity) return false;
    let n = 1;
    for (let e = goal; this.parent[e] !== -2; e = this.parent[e]!) n++;
    n++;
    if (this.path.length < n) this.path = new Int32Array(Math.max(n, this.path.length * 2));
    let i = n - 1;
    for (let e = goal; ; e = this.parent[e]!) {
      this.path[i--] = e;
      if (this.parent[e] === -2) break;
    }
    this.path[0] = start;
    this.pathLength = n;
    return true;
  }

  /**
   * 用时图（路网用时表，sim/engine/trips/networkTimes.ts）：期望速度 speed（m/s）时，顶点是车道边（只有第 0 列有出边被走到），
   * 弧 e → 第 0 列的后继 x 的用时 = 连接边的用时 + 骑完 x 的用时，所以到顶点的用时是到它末端的用时。
   * edgeTime[e] 是骑完车道边 e 全长的用时（不能骑的边为 0）。
   */
  timeGraph(speed: number): { start: Int32Array; to: Int32Array; weight: Float64Array; edgeTime: Float64Array } {
    const first = this.g.edgeFirstColumn;
    const edgeTime = new Float64Array(this.meters.length);
    for (let e = 0; e < edgeTime.length; e++) edgeTime[e] = this.lane[e] === 1 ? this.meters[e]! / speed : 0;
    const to = new Int32Array(this.succTo.length);
    const weight = new Float64Array(this.succTo.length);
    for (let k = 0; k < to.length; k++) {
      const x = first[this.succTo[k]!]!;
      const via = this.succVia[k]!;
      to[k] = x;
      weight[k] = (via === -1 ? 0 : this.meters[via]! / speed + this.seconds[via]!) + edgeTime[x]!;
    }
    return { start: this.succStart, to, weight, edgeTime };
  }

  /** 主自行车路网的车道边（第 0 列）掩码：最大的强连通分量里的边为 1。断头路末端等只能进不能出（或只能出不能进）的车道不在里面。 */
  mainNetwork(): Uint8Array {
    return (this.main ??= mainNetwork(this.g, this.lane, this.succStart, this.succTo));
  }

  /** 车道边 e 上弧长 s 处的水平位置。 */
  pointX(e: number, s: number): number {
    return pointX(this.g, e, s);
  }

  pointY(e: number, s: number): number {
    return pointY(this.g, e, s);
  }
}

/** 列 0 自行车车道边图的最大强连通分量：Kosaraju（正向、反向各遍历一次），顶点是第 0 列车道边。 */
function mainNetwork(g: LaneGraph, lane: Uint8Array, succStart: Int32Array, succTo: Int32Array): Uint8Array {
  const n = g.edgeCount;
  const first = g.edgeFirstColumn;
  const succ = (e: number): number[] => {
    const out: number[] = [];
    for (let k = succStart[e]!; k < succStart[e + 1]!; k++) {
      const to = first[succTo[k]!]!;
      if (lane[to] === 1) out.push(to);
    }
    return out;
  };
  const out = new Uint8Array(n);
  const nodes: number[] = [];
  for (let e = 0; e < n; e++) if (lane[e] === 1 && first[e] === e) nodes.push(e);
  if (nodes.length === 0) return out;
  // 正向第一次遍历的完成顺序
  const seen = new Uint8Array(n);
  const order: number[] = [];
  const stack: number[] = [];
  const next: number[] = [];
  for (const s of nodes) {
    if (seen[s]) continue;
    seen[s] = 1;
    stack.push(s);
    next.push(0);
    while (stack.length > 0) {
      const v = stack[stack.length - 1]!;
      const adj = succ(v);
      let i = next[next.length - 1]!;
      while (i < adj.length && seen[adj[i]!]!) i++;
      if (i < adj.length) {
        next[next.length - 1] = i + 1;
        const to = adj[i]!;
        seen[to] = 1;
        stack.push(to);
        next.push(0);
      } else {
        order.push(v);
        stack.pop();
        next.pop();
      }
    }
  }
  // 反向图
  const rev = new Map<number, number[]>();
  for (const e of nodes) {
    for (const to of succ(e)) {
      const list = rev.get(to);
      if (list) list.push(e);
      else rev.set(to, [e]);
    }
  }
  // 按完成顺序的逆序在反向图上找连通分量
  const comp = new Int32Array(n).fill(-1);
  let bestSize = 0;
  let bestComp = -1;
  let cid = 0;
  for (let oi = order.length - 1; oi >= 0; oi--) {
    const s = order[oi]!;
    if (comp[s] !== -1) continue;
    comp[s] = cid;
    const list = [s];
    for (let i = 0; i < list.length; i++) {
      for (const to of rev.get(list[i]!) ?? []) {
        if (comp[to] !== -1) continue;
        comp[to] = cid;
        list.push(to);
      }
    }
    if (list.length > bestSize) {
      bestSize = list.length;
      bestComp = cid;
    }
    cid++;
  }
  for (const e of nodes) if (comp[e] === bestComp) out[e] = 1;
  return out;
}

function pointX(g: LaneGraph, e: number, s: number): number {
  return pointCoord(g, e, s, 0);
}

function pointY(g: LaneGraph, e: number, s: number): number {
  return pointCoord(g, e, s, 1);
}

/** 第 e 条边弧长 s 处的第 i 个坐标（query.ts 的 pointAt，不分配对象）。 */
function pointCoord(g: LaneGraph, e: number, s: number, i: number): number {
  const p0 = g.pointStart[e]!;
  const p1 = g.pointStart[e + 1]! - 1;
  if (p1 <= p0) return g.points[p0 * 3 + i]!;
  let k = p0;
  while (k < p1 - 1 && g.pointS[k + 1]! < s) k++;
  const s0 = g.pointS[k]!;
  const s1 = g.pointS[k + 1]!;
  const t = s1 > s0 ? Math.min(1, Math.max(0, (s - s0) / (s1 - s0))) : 0;
  return g.points[k * 3 + i]! + (g.points[(k + 1) * 3 + i]! - g.points[k * 3 + i]!) * t;
}
