import { EDGE_LANE, type LaneGraph, TURN_LEFT, TURN_NONE, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from '../../graph/types';
import { BucketQueue } from './bucketQueue';
import { type CostClock, GoalBounds } from './goalBounds';
import { type LaneFit, NO_TARGET_PENALTY } from './laneFit';
import type { RouteGraph } from './routeGraph';

// A* 寻路（docs/modules/routing.md"代价与 A*"）。缓冲区在构造时按顶点数分配，每次查找只用查找编号区分新旧数据，不清零、不分配。
// 代价：进入有向路段 w 的代价 = w 的通行时间 × 车辆对 w 的代价系数 + 转向惩罚 + 路口等待（信号灯、停车让行）
// + 短进口道惩罚；起点路段的代价不计。
//
// 短进口道惩罚（docs/modules/routing.md"车道适配与短进口道"）：从 p 经短进口道 u（变道窗口短于跨 1 条车道的强制变道起点）驶入 w 时，在 p 上选最好的车道、
// 驶入 u 后仍来不及换完的车道数（laneFit.ts 的 shortfall）× shortLane 秒。例如右转进来落在最右车道、二三十米后就要左转。
// p 也是短进口道时（两段短进口道相连），车在 p 上停在哪条车道由从 p 的父顶点驶入时落在哪条决定，另按 p 的父顶点算一次
// （laneFit.ts 的 chainShortfall），取两者中大的。
// 它取决于 u 的父顶点，不是只看顶点的代价，所以严格说结果不再是最短路线：u 只按代价最小的父顶点展开，经别的父顶点到 u
// 再驶入 w 更便宜的情况找不到。惩罚只出现在少数短进口道上，换来的是绕开几乎一定走错车道的组合，可以接受；
// 改成按"有向路段对"展开的搜索要把顶点数乘上平均后继数，每次寻路的开销成倍增加。

/**
 * 车辆对一条有向路段的寻路代价系数，在 [min, max) 内，由车辆的种子和有向路段的身份 key（directedSegmentKey）确定。
 * 按路段各自随机，代价接近的几条路线才会被不同的车选中；整条路线乘同一个系数不改变哪条最短。
 * 不随时间变化，定期重新寻路时同一辆车不会在几条路线之间来回换。
 * 每辆车对每条路段各存一个系数要占"车辆数 × 有向路段数"的内存，所以用到时现算：splitmix32 的混合步骤，只有几次整数乘法和移位。
 */
export function routeCostFactor(seed: number, key: number, min: number, max: number): number {
  let z = (seed + Math.imul(key + 1, 0x9e3779b9)) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  z = (z ^ (z >>> 16)) >>> 0;
  return min + (max - min) * (z / 4294967296);
}

/**
 * 有向路段 d 在路网里的身份：路段 id × 2 + 方向。路网修改后有向路段重新编号，身份不变（路段 id 永不复用），
 * 车辆对没改动的路段的代价系数也不变，换图后重新寻路不会无故换路线。
 */
export function directedSegmentKey(rg: RouteGraph, d: number): number {
  return rg.dsSegment[d]! * 2 + rg.dsDirection[d]!;
}

/** RouteSearch.nodes 里每个顶点的字段。查找编号用 Float64 存，2^53 次查找内不会重复，不需要清零。 */
const NODE_FIELDS = 5;
const SEEN = 0;
const CLOSED = 1;
const COST = 2;
/** 父顶点的记法：到达这个顶点的那条边在 rg.succ 里的下标（succFrom 给出边的起点）；起点为 -1。 */
const PARENT = 3;
/** 到达这个顶点的路线能在它的哪几组车道上（LaneFit.groupTrans 的位掩码），只在路网有被分隔带分成几组的有向路段时用。 */
const GROUPS = 4;

const EMPTY_CACHE = new Int8Array(0);
const EMPTY_GROUPS = new Uint8Array(0);

/** 路线经转向 ke（rg.succ 的下标）从上游的 groups 组车道驶入下游，能落在下游的哪几组（位掩码）。 */
function groupNext(trans: Uint8Array, ke: number, groups: number): number {
  let m = 0;
  const base = ke * 8;
  for (let i = 0; groups >> i !== 0; i++) if ((groups >> i) & 1) m |= trans[base + i]!;
  return m;
}

/**
 * 寻路用的通行时间（EdgeStats）。进入有向路段 w 的代价里有 dsTime[w]，经转向 k（rg.succ 的下标）离开 u 时再加 turnExtra[k]。
 * turnExtra 不小于 0，下界表和直线距离启发值只按 dsTime 算，仍不高估。
 */
export interface RouteTimes {
  readonly dsTime: Float64Array;
  readonly turnExtra: Float64Array;
}

export interface RouteCosts {
  /** 转向惩罚（秒）。 */
  readonly left: number;
  readonly straight: number;
  readonly right: number;
  readonly uturn: number;
  /** 车辆对每条有向路段的代价系数的范围。 */
  readonly factorMin: number;
  readonly factorMax: number;
  /** 每条连接边多算的路口等待（秒）；没有时都是 0。同一对有向路段之间有几条连接边时取最小的。 */
  readonly edgeDelay?: Float64Array;
  /** 短进口道惩罚：每条来不及换完的车道（秒）；0 或没有 fit 时不算。 */
  readonly shortLane?: number;
  readonly fit?: LaneFit;
  /**
   * 按终点的下界表（goalBounds.ts）：goals 是建表的终点有向路段，表沿用 maxAge 次通行时间更新（clock.version）。
   * 没有时都用直线距离启发值。
   */
  readonly bounds?: { readonly goals: Int32Array; readonly maxAge: number; readonly clock: CostClock };
}

export class RouteSearch {
  /** 最近一次查找的结果：有向路段序列，从起点到终点。 */
  path: Int32Array;
  pathLength = 0;
  /** 最近一次查找弹出的顶点数（调试和性能统计用）。 */
  expanded = 0;
  /**
   * 累计操作次数，性能回归测试用（sim/perf/opCounts.test.ts）：寻路次数（search 和 nearestGoal，src === goal 的不计）、
   * 弹出的顶点数、入堆次数。每次查找结束时累加，不放进扩展循环里。
   */
  searches = 0;
  expandedTotal = 0;
  pushedTotal = 0;
  /** search 和 nearestGoal 累计用的毫秒数，状态栏的寻路耗时用（simHost 取 advance 前后的差）。只在入口计时，不进扩展循环。 */
  elapsedMs = 0;

  /**
   * 每个顶点 4 个数放在一起：进入堆时的查找编号、出堆时的查找编号、到起点的代价、父顶点。
   * 一次扩展要读写同一顶点的这几项，放在一起只占一条缓存行；分成四个数组时扩展一个顶点要访问四处内存。
   */
  private readonly nodes: Float64Array;
  /** 每个有向路段终点的 x、y（启发函数用），两个数放在一起。 */
  private readonly endXY: Float64Array;
  private stamp = 0;
  private readonly queue: BucketQueue;
  /** 转向位掩码 → 惩罚（取掩码里最小的）。 */
  private readonly penaltyByMask = new Float64Array(1 << (TURN_UTURN + 1));
  private readonly firstDs = new Int32Array(64);
  private readonly firstMask = new Uint8Array(64);
  /** 受限第一步每个后继能走的车型掩码（各连接边 edgeVehicleTypes 的并）。 */
  private readonly firstTypes = new Uint8Array(64);
  private readonly firstDelay = new Float64Array(64);
  /** 寻路图每个后继（succ 的下标）的路口等待（秒）。 */
  readonly succDelay: Float64Array;
  private readonly edgeDelay: Float64Array | null;
  /**
   * 启发函数的系数：直线距离每米至少要花的代价（秒）。取寻路图所有转向 u → w 中
   * "（w 的长度 / 限速 × 代价系数下限 + 这个转向的惩罚）/ w 两端节点的直线距离"的最小值。
   * 通行时间不低于"长度 / 限速"（EdgeStats 把车速夹在限速以内），代价系数不低于下限，转向惩罚不乘系数，
   * 所以启发函数不高估、且满足三角不等式（每一步的代价不小于它带来的启发值之差）。
   * 只用"直线距离 / 全网最高限速"时不计转向惩罚，网格上每过一个路口至少 2 s 的惩罚都没算进去，搜索的顶点多得多。
   */
  private readonly costPerMeter: number;
  private readonly factorMin: number;
  private readonly factorMax: number;
  /** 每个有向路段的 directedSegmentKey。 */
  private readonly dsKey: Int32Array;
  private readonly fit: LaneFit | null;
  private readonly shortLane: number;
  /** rg.succ 每一项（边）的起点有向路段。 */
  private readonly succFrom: Int32Array;
  /** 受限第一步 firstDs[k] 对应的 rg.succ 下标。 */
  private readonly firstEdge = new Int32Array(64);
  /** 按终点的下界表；没有配置时为 null。 */
  readonly bounds: GoalBounds | null;

  constructor(
    private readonly g: LaneGraph,
    private readonly rg: RouteGraph,
    costs: RouteCosts,
  ) {
    this.factorMin = costs.factorMin;
    this.factorMax = costs.factorMax;
    this.shortLane = costs.shortLane ?? 0;
    // 没给 mandatory 的 LaneFit 不启用短进口道判断（惩罚恒为 0），也没有 shortfall 缓存
    this.fit = this.shortLane > 0 && costs.fit && costs.fit.shortfallBase.length === rg.succ.length ? costs.fit : null;
    this.succFrom = new Int32Array(rg.succ.length);
    for (let u = 0; u < rg.count; u++) this.succFrom.fill(u, rg.succStart[u], rg.succStart[u + 1]);
    this.dsKey = Int32Array.from({ length: rg.count }, (_, d) => directedSegmentKey(rg, d));
    const n = rg.count;
    this.nodes = new Float64Array(n * NODE_FIELDS);
    this.endXY = new Float64Array(n * 2);
    for (let d = 0; d < n; d++) {
      this.endXY[d * 2] = rg.dsEndX[d]!;
      this.endXY[d * 2 + 1] = rg.dsEndY[d]!;
    }
    this.queue = new BucketQueue(n);
    this.path = new Int32Array(64);
    const byTurn = [0, costs.left, costs.straight, costs.right, costs.uturn];
    for (let mask = 1; mask < this.penaltyByMask.length; mask++) {
      let best = Infinity;
      for (const t of [TURN_NONE, TURN_LEFT, TURN_STRAIGHT, TURN_RIGHT, TURN_UTURN]) if (mask & (1 << t)) best = Math.min(best, byTurn[t]!);
      this.penaltyByMask[mask] = best;
    }
    this.costPerMeter = this.lowerCostPerMeter();
    this.edgeDelay = costs.edgeDelay ?? null;
    this.succDelay = this.buildSuccDelay();
    if (costs.bounds) {
      const fixed = new Float64Array(rg.succ.length);
      for (let k = 0; k < fixed.length; k++) fixed[k] = this.penaltyByMask[rg.succTurns[k]!]! + this.succDelay[k]!;
      const b = costs.bounds;
      this.bounds = new GoalBounds(rg, b.goals, fixed, this.succFrom, this.factorMin, b.maxAge, b.clock);
    } else this.bounds = null;
  }

  /** 路口等待不小于 0，加上之后启发函数仍不高估。 */
  private buildSuccDelay(): Float64Array {
    const { g, rg } = this;
    const out = new Float64Array(rg.succ.length);
    const delay = this.edgeDelay;
    if (!delay) return out;
    out.fill(Infinity);
    for (let e = 0; e < g.laneEdgeCount; e++) {
      const u = rg.edgeDs[e]!;
      for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
        const n = g.succ[k]!;
        // 掉头段车道边与前一段同属一个有向路段，它接的连接在 e 取到它时算
        if (g.edgeUturnZone[n] === 1) continue;
        const isLane = g.edgeKind[n] === EDGE_LANE;
        const w = rg.edgeDs[isLane ? n : g.edgeOutLane[n]!]!;
        let j = rg.succStart[u]!;
        while (rg.succ[j] !== w) j++;
        out[j] = Math.min(out[j]!, isLane ? 0 : delay[n]!);
      }
    }
    for (let j = 0; j < out.length; j++) if (out[j] === Infinity) out[j] = 0;
    return out;
  }

  private lowerCostPerMeter(): number {
    const rg = this.rg;
    let ratio = Infinity;
    for (let u = 0; u < rg.count; u++) {
      for (let k = rg.succStart[u]!; k < rg.succStart[u + 1]!; k++) {
        const w = rg.succ[k]!;
        // u 的终点就是 w 的起点，两者终点之间的直线距离就是 w 两端节点的距离
        const dist = Math.hypot(rg.dsEndX[w]! - rg.dsEndX[u]!, rg.dsEndY[w]! - rg.dsEndY[u]!);
        if (dist < 1e-6) continue;
        const cost = (rg.dsLength[w]! / rg.dsSpeedLimit[w]!) * this.factorMin + this.penaltyByMask[rg.succTurns[k]!]!;
        ratio = Math.min(ratio, cost / dist);
      }
    }
    return ratio === Infinity ? 0 : ratio;
  }

  /**
   * 从有向路段 src 到 goal 的最短路线，写入 path；找不到返回 false。
   * times.dsTime[d] 是有向路段 d 的通行时间（秒），times.turnExtra[k] 是转向 k 的额外代价（受限的第一步不加：车道已经定了）；seed 是车辆的寻路种子，决定它对每条有向路段的代价系数。
   * firstLane ≥ 0 时，第一个转向只能走这条车道边的后继：车辆在实线区里不能再变道，只能从所在车道驶出。
   * vehicleType 是车型编号：跳过这种车不能走的转向（半径不够的掉头，RouteGraph.succVehicleTypes）。
   */
  search(src: number, goal: number, times: RouteTimes, seed: number, firstLane: number, vehicleType = 0): boolean {
    const t0 = performance.now();
    const ok = this.findPath(src, goal, times, seed, firstLane, vehicleType);
    this.elapsedMs += performance.now() - t0;
    return ok;
  }

  private findPath(src: number, goal: number, times: RouteTimes, seed: number, firstLane: number, vehicleType: number): boolean {
    const rg = this.rg;
    this.expanded = 0;
    if (src === goal) {
      this.path[0] = src;
      this.pathLength = 1;
      return true;
    }
    const nodes = this.nodes;
    const endXY = this.endXY;
    const stamp = ++this.stamp;
    const hScale = this.costPerMeter;
    const fMin = this.factorMin;
    const fMax = this.factorMax;
    const dsKey = this.dsKey;
    const gx = endXY[goal * 2]!;
    const gy = endXY[goal * 2 + 1]!;
    // 有下界表时用它作启发值；表里为 Infinity 的有向路段到不了终点（表不计车型限制，只会少算不会多算）
    const bound = this.bounds !== null ? this.bounds.table(goal, times.dsTime) : null;
    this.queue.clear();
    if (bound !== null && bound[src] === Infinity) {
      this.pathLength = 0;
      this.countSearch();
      return false;
    }
    let goalKey = Infinity;
    nodes[src * NODE_FIELDS + SEEN] = stamp;
    nodes[src * NODE_FIELDS + COST] = 0;
    nodes[src * NODE_FIELDS + PARENT] = -1;
    const fit = this.fit;
    const groupTrans = fit !== null ? fit.groupTrans : EMPTY_GROUPS;
    const grouped = groupTrans.length > 0;
    const shortLane = this.shortLane;
    // 起点所在的组：车辆已定车道时是那条车道的组，否则哪一组都可能
    if (grouped) nodes[src * NODE_FIELDS + GROUPS] = this.startGroups(src, firstLane);
    this.queue.push(src, 0);
    const firstCount = firstLane >= 0 ? this.collectFirstHop(src, firstLane) : -1;
    const succStart = rg.succStart;
    const succ = rg.succ;
    const succTurns = rg.succTurns;
    const succTypes = rg.succVehicleTypes;
    const typeBit = 1 << vehicleType;
    const penalty = this.penaltyByMask;
    const succDelay = this.succDelay;
    const fitCache = fit !== null ? fit.shortfallCache : EMPTY_CACHE;
    const chainCache = fit !== null ? fit.chainCache : EMPTY_CACHE;
    const travelTime = times.dsTime;
    const turnExtra = times.turnExtra;

    while (this.queue.size > 0) {
      const u = this.queue.pop();
      const ub = u * NODE_FIELDS;
      if (nodes[ub + CLOSED] === stamp) continue;
      nodes[ub + CLOSED] = stamp;
      this.expanded++;
      if (u === goal) {
        this.writePath(goal);
        this.countSearch();
        return true;
      }
      const gu = nodes[ub + COST]!;
      const pe = nodes[ub + PARENT]!;
      const rowBase = pe >= 0 && fit !== null ? fit.shortfallBase[pe]! : -1;
      // u 是短进口道、u 的父顶点 p 也是短进口道时，再看 p 的父顶点（LaneFit.chainShortfall）
      const p = pe >= 0 ? this.succFrom[pe]! : -1;
      const pe2 = rowBase !== -1 && fit!.isShort(p) ? nodes[p * NODE_FIELDS + PARENT]! : -1;
      // p、u 都是短进口道时 chainBase 一定有这一行
      const chainRow = pe2 >= 0 ? fit!.chainBase[fit!.shortfallBase[pe2]! + pe - succStart[p]!]! : -1;
      const restricted = u === src && firstCount >= 0;
      const k0 = restricted ? 0 : succStart[u]!;
      const k1 = restricted ? firstCount : succStart[u + 1]!;
      for (let k = k0; k < k1; k++) {
        const w = restricted ? this.firstDs[k]! : succ[k]!;
        const wb = w * NODE_FIELDS;
        if (nodes[wb + CLOSED] === stamp) continue;
        if (((restricted ? this.firstTypes[k]! : succTypes[k]!) & typeBit) === 0) continue;
        const mask = restricted ? this.firstMask[k]! : succTurns[k]!;
        const wait = restricted ? this.firstDelay[k]! : succDelay[k]!;
        let cost = gu + travelTime[w]! * routeCostFactor(seed, dsKey[w]!, fMin, fMax) + penalty[mask]! + wait + (restricted ? 0 : turnExtra[k]!);
        if (rowBase !== -1) {
          // 缓存命中的路径写在这里：寻路里最热的一行，不依赖编译器内联
          let s = fitCache[rowBase + k - succStart[u]!]!;
          if (s < 0) s = this.shortfallMiss(pe, rowBase, u, w, k - succStart[u]!);
          if (chainRow >= 0) {
            let s2 = chainCache[chainRow + k - succStart[u]!]!;
            if (s2 < 0) s2 = fit!.chainShortfall(pe2, k, this.succFrom[pe2]!, p, u, w);
            if (s2 > s) s = s2;
          }
          cost += shortLane * s;
        }
        let wGroups = 0;
        if (grouped) {
          wGroups = groupNext(groupTrans, restricted ? this.firstEdge[k]! : k, nodes[ub + GROUPS]!);
          // 上游驶入的那几组车道都接不上 w（辅路车道不能换到主路去直行）：这条路线走不通，按走错车道算，之后哪一组都可能
          if (wGroups === 0) {
            cost += NO_TARGET_PENALTY * shortLane;
            wGroups = groupNext(groupTrans, restricted ? this.firstEdge[k]! : k, (1 << fit!.groupCount[u]!) - 1) || (1 << fit!.groupCount[w]!) - 1;
          }
        }
        if (nodes[wb + SEEN] === stamp && cost >= nodes[wb + COST]!) continue;
        let est: number;
        if (bound !== null) {
          est = bound[w]!;
          if (est === Infinity) continue;
        } else {
          // 不用 Math.hypot：它要处理溢出，比直接开方慢得多，这里的坐标不会溢出
          const dx = endXY[w * 2]! - gx;
          const dy = endXY[w * 2 + 1]! - gy;
          est = Math.sqrt(dx * dx + dy * dy) * hScale;
        }
        const key = cost + est;
        // 键比已知的终点代价大的顶点，在终点出堆之前不会出堆，不必入堆
        if (key > goalKey) continue;
        if (w === goal) goalKey = key;
        nodes[wb + SEEN] = stamp;
        nodes[wb + COST] = cost;
        nodes[wb + PARENT] = restricted ? this.firstEdge[k]! : k;
        if (grouped) nodes[wb + GROUPS] = wGroups;
        this.queue.push(w, key);
      }
    }
    this.pathLength = 0;
    this.countSearch();
    return false;
  }

  /**
   * 从 src 出发、按代价从小到大扩展（不用启发函数）的单源搜索，找代价最小的终点：goalOf[d] ≥ 0 的有向路段 d 是终点 goalOf[d]。
   * 代价、firstLane 的含义与 search 相同。终点 avoid 只在别的终点都到不了时才选。
   * 找到时路线写入 path，返回终点编号；一个都到不了返回 -1。
   * 只在 search 找不到路线、车辆要被移除之前用，不在热路径上，所以与 search 分开写，不给 A* 的循环加分支。
   */
  nearestGoal(src: number, goalOf: Int32Array, avoid: number, times: RouteTimes, seed: number, firstLane: number, vehicleType = 0): number {
    const t0 = performance.now();
    const goal = this.findNearest(src, goalOf, avoid, times, seed, firstLane, vehicleType);
    this.elapsedMs += performance.now() - t0;
    return goal;
  }

  private findNearest(src: number, goalOf: Int32Array, avoid: number, times: RouteTimes, seed: number, firstLane: number, vehicleType: number): number {
    const rg = this.rg;
    this.expanded = 0;
    const nodes = this.nodes;
    const stamp = ++this.stamp;
    const fMin = this.factorMin;
    const fMax = this.factorMax;
    const dsKey = this.dsKey;
    this.queue.clear();
    nodes[src * NODE_FIELDS + SEEN] = stamp;
    nodes[src * NODE_FIELDS + COST] = 0;
    nodes[src * NODE_FIELDS + PARENT] = -1;
    this.queue.push(src, 0);
    const firstCount = firstLane >= 0 ? this.collectFirstHop(src, firstLane) : -1;
    const succStart = rg.succStart;
    const succ = rg.succ;
    const succTurns = rg.succTurns;
    const succTypes = rg.succVehicleTypes;
    const typeBit = 1 << vehicleType;
    const penalty = this.penaltyByMask;
    const succDelay = this.succDelay;
    const fit = this.fit;
    const fitCache = fit !== null ? fit.shortfallCache : EMPTY_CACHE;
    const chainCache = fit !== null ? fit.chainCache : EMPTY_CACHE;
    const shortLane = this.shortLane;
    const travelTime = times.dsTime;
    const turnExtra = times.turnExtra;
    let fallback = -1;

    while (this.queue.size > 0) {
      const u = this.queue.pop();
      const ub = u * NODE_FIELDS;
      if (nodes[ub + CLOSED] === stamp) continue;
      nodes[ub + CLOSED] = stamp;
      this.expanded++;
      const goal = goalOf[u]!;
      if (goal >= 0) {
        if (goal !== avoid) {
          this.writePath(u);
          this.countSearch();
          return goal;
        }
        // 出队后父顶点不再改变，最后仍可按它写出路线
        if (fallback < 0) fallback = u;
      }
      const gu = nodes[ub + COST]!;
      const pe = nodes[ub + PARENT]!;
      const rowBase = pe >= 0 && fit !== null ? fit.shortfallBase[pe]! : -1;
      // u 是短进口道、u 的父顶点 p 也是短进口道时，再看 p 的父顶点（LaneFit.chainShortfall）
      const p = pe >= 0 ? this.succFrom[pe]! : -1;
      const pe2 = rowBase !== -1 && fit!.isShort(p) ? nodes[p * NODE_FIELDS + PARENT]! : -1;
      // p、u 都是短进口道时 chainBase 一定有这一行
      const chainRow = pe2 >= 0 ? fit!.chainBase[fit!.shortfallBase[pe2]! + pe - succStart[p]!]! : -1;
      const restricted = u === src && firstCount >= 0;
      const k0 = restricted ? 0 : succStart[u]!;
      const k1 = restricted ? firstCount : succStart[u + 1]!;
      for (let k = k0; k < k1; k++) {
        const w = restricted ? this.firstDs[k]! : succ[k]!;
        const wb = w * NODE_FIELDS;
        if (nodes[wb + CLOSED] === stamp) continue;
        if (((restricted ? this.firstTypes[k]! : succTypes[k]!) & typeBit) === 0) continue;
        const mask = restricted ? this.firstMask[k]! : succTurns[k]!;
        const wait = restricted ? this.firstDelay[k]! : succDelay[k]!;
        let cost = gu + travelTime[w]! * routeCostFactor(seed, dsKey[w]!, fMin, fMax) + penalty[mask]! + wait + (restricted ? 0 : turnExtra[k]!);
        if (rowBase !== -1) {
          // 缓存命中的路径写在这里：寻路里最热的一行，不依赖编译器内联
          let s = fitCache[rowBase + k - succStart[u]!]!;
          if (s < 0) s = this.shortfallMiss(pe, rowBase, u, w, k - succStart[u]!);
          if (chainRow >= 0) {
            let s2 = chainCache[chainRow + k - succStart[u]!]!;
            if (s2 < 0) s2 = fit!.chainShortfall(pe2, k, this.succFrom[pe2]!, p, u, w);
            if (s2 > s) s = s2;
          }
          cost += shortLane * s;
        }
        if (nodes[wb + SEEN] === stamp && cost >= nodes[wb + COST]!) continue;
        nodes[wb + SEEN] = stamp;
        nodes[wb + COST] = cost;
        nodes[wb + PARENT] = restricted ? this.firstEdge[k]! : k;
        this.queue.push(w, cost);
      }
    }
    this.countSearch();
    if (fallback >= 0) {
      this.writePath(fallback);
      return goalOf[fallback]!;
    }
    this.pathLength = 0;
    return -1;
  }

  /**
   * 沿给定路线 path[0 … length-1] 累加代价，算法与 findPath 相同（第一跳受 firstLane 限制时用所在车道的后继、不加 turnExtra；
   * 短进口道惩罚按前两跳）。换路阈值比较新旧路线用（rerouter.ts）。相邻两段接不上、车型不能走时返回 Infinity。不计入 searches。
   */
  pathCost(path: Int32Array, length: number, times: RouteTimes, seed: number, firstLane: number, vehicleType: number): number {
    const rg = this.rg;
    const { succStart, succ } = rg;
    const typeBit = 1 << vehicleType;
    const firstCount = firstLane >= 0 ? this.collectFirstHop(path[0]!, firstLane) : -1;
    let cost = 0;
    // 驶入 u 的边、驶入 u 的父顶点的边（rg.succ 的下标），与 findPath 里的 PARENT 一致
    let pe = -1;
    let pe2 = -1;
    const fit = this.fit;
    const groupTrans = fit !== null ? fit.groupTrans : EMPTY_GROUPS;
    let groups = groupTrans.length > 0 ? this.startGroups(path[0]!, firstLane) : 0;
    for (let i = 0; i + 1 < length; i++) {
      const u = path[i]!;
      const w = path[i + 1]!;
      let k = succStart[u]!;
      while (k < succStart[u + 1]! && succ[k] !== w) k++;
      if (k === succStart[u + 1]) return Infinity;
      let mask = rg.succTurns[k]!;
      let types = rg.succVehicleTypes[k]!;
      let wait = this.succDelay[k]!;
      let extra = times.turnExtra[k]!;
      if (i === 0 && firstCount >= 0) {
        let j = 0;
        while (j < firstCount && this.firstDs[j] !== w) j++;
        if (j === firstCount) return Infinity;
        mask = this.firstMask[j]!;
        types = this.firstTypes[j]!;
        wait = this.firstDelay[j]!;
        extra = 0;
      }
      if ((types & typeBit) === 0) return Infinity;
      cost += times.dsTime[w]! * routeCostFactor(seed, this.dsKey[w]!, this.factorMin, this.factorMax) + this.penaltyByMask[mask]! + wait + extra;
      if (pe >= 0 && this.fit !== null) cost += this.shortLane * this.shortfallAlong(pe2, pe, u, w, k);
      if (groupTrans.length > 0) {
        const ke = i === 0 && firstCount >= 0 ? this.firstEdge[this.firstIndex(w)]! : k;
        groups = groupNext(groupTrans, ke, groups);
        if (groups === 0) {
          cost += NO_TARGET_PENALTY * this.shortLane;
          groups = groupNext(groupTrans, ke, (1 << fit!.groupCount[u]!) - 1) || (1 << fit!.groupCount[w]!) - 1;
        }
      }
      pe2 = pe;
      pe = k;
    }
    return cost;
  }

  /** 起点 src 所在的组：车已在某条车道边上时是那条车道的组（掉头段车道边没有记组，按全部组），否则全部组。 */
  private startGroups(src: number, firstLane: number): number {
    const fit = this.fit!;
    if (firstLane >= 0 && this.g.edgeUturnZone[firstLane] !== 1) return 1 << fit.groupOf[firstLane]!;
    return (1 << fit.groupCount[src]!) - 1;
  }

  /** pathCost 用：受限第一步里去有向路段 w 的是第几项。 */
  private firstIndex(w: number): number {
    let j = 0;
    while (this.firstDs[j] !== w) j++;
    return j;
  }

  /** pathCost 用：经边 pe2、pe 到达 u 再驶入 w（经 rg.succ 的第 k 条）时的 shortfall，与 findPath 里的算法相同。 */
  private shortfallAlong(pe2: number, pe: number, u: number, w: number, k: number): number {
    const fit = this.fit!;
    const rowBase = fit.shortfallBase[pe]!;
    if (rowBase === -1) return 0;
    const j = k - this.rg.succStart[u]!;
    let s = fit.shortfallCache[rowBase + j]!;
    if (s < 0) s = this.shortfallMiss(pe, rowBase, u, w, j);
    const p = this.succFrom[pe]!;
    if (pe2 < 0 || !fit.isShort(p)) return s;
    const chainRow = fit.chainBase[fit.shortfallBase[pe2]! + pe - this.rg.succStart[p]!]!;
    if (chainRow < 0) return s;
    let s2 = fit.chainCache[chainRow + j]!;
    if (s2 < 0) s2 = fit.chainShortfall(pe2, k, this.succFrom[pe2]!, p, u, w);
    return Math.max(s, s2);
  }

  private countSearch(): void {
    this.searches++;
    this.expandedTotal += this.expanded;
    this.pushedTotal += this.queue.pushed;
  }

  /** 经边 pe（rg.succ 的下标）到达 u、再驶入 u 的第 j 个后继 w 的 shortfall 缓存没有命中时，算出来写入缓存。 */
  private shortfallMiss(pe: number, rowBase: number, u: number, w: number, j: number): number {
    const fit = this.fit!;
    const s = fit.shortfall(this.succFrom[pe]!, u, w);
    fit.shortfallCache[rowBase + j] = s;
    return s;
  }

  /** 车道边 lane 的后继能到达的有向路段及转向，写入 firstDs / firstMask，返回个数。进口车道前一段还要算上掉头段车道边接的连接。 */
  private collectFirstHop(src: number, lane: number): number {
    const g = this.g;
    let n = 0;
    const first = g.succStart[lane + 1]! > g.succStart[lane]! ? g.succ[g.succStart[lane]!]! : -1;
    const zone = first >= 0 && g.edgeUturnZone[first] === 1 ? first : -1;
    // 车道在路段中间就到了尽头（渐变并入相邻车道，辅路新增车道）：本车道没有后继，按并线方向取相邻车道的后继。
    // 并线方向与 LaneChanger 相同：左侧优先，没有左侧往右。
    const merge =
      zone < 0 && g.succStart[lane + 1]! === g.succStart[lane]! && g.edgeLaneEnd[lane]! < Infinity
        ? g.edgeLeft[lane] !== -1
          ? g.edgeLeft[lane]!
          : g.edgeRight[lane]!
        : -1;
    for (let pass = 0; pass < (zone >= 0 || merge >= 0 ? 2 : 1); pass++) {
      const from = pass === 0 ? lane : zone >= 0 ? zone : merge;
      for (let k = g.succStart[from]!; k < g.succStart[from + 1]!; k++) {
        const e = g.succ[k]!;
        if (g.edgeUturnZone[e] === 1) continue;
        const isLane = g.edgeKind[e] === EDGE_LANE;
        const w = this.rg.edgeDs[isLane ? e : g.edgeOutLane[e]!]!;
        const bit = 1 << (isLane ? TURN_NONE : g.edgeTurn[e]!);
        const wait = isLane || !this.edgeDelay ? 0 : this.edgeDelay[e]!;
        let i = 0;
        while (i < n && this.firstDs[i] !== w) i++;
        if (i === n) {
          if (n >= this.firstDs.length) break;
          this.firstDs[n] = w;
          this.firstMask[n] = 0;
          this.firstTypes[n] = 0;
          this.firstDelay[n] = wait;
          n++;
        }
        this.firstMask[i]! |= bit;
        this.firstTypes[i]! |= g.edgeVehicleTypes[e]!;
        if (wait < this.firstDelay[i]!) this.firstDelay[i] = wait;
      }
    }
    const { succStart, succ } = this.rg;
    for (let i = 0; i < n; i++) {
      let kk = succStart[src]!;
      while (succ[kk] !== this.firstDs[i]) {
        if (++kk >= succStart[src + 1]!) throw new Error(`寻路起点 ${src} 的后继里没有受限第一步的有向路段 ${this.firstDs[i]}`);
      }
      this.firstEdge[i] = kk;
    }
    return n;
  }

  private writePath(goal: number): void {
    let len = 0;
    const nodes = this.nodes;
    for (let d = goal; d !== -1; d = this.parentOf(nodes[d * NODE_FIELDS + PARENT]!)) len++;
    if (len > this.path.length) this.path = new Int32Array(Math.max(len, this.path.length * 2));
    let i = len - 1;
    for (let d = goal; d !== -1; d = this.parentOf(nodes[d * NODE_FIELDS + PARENT]!)) this.path[i--] = d;
    this.pathLength = len;
  }

  private parentOf(edge: number): number {
    return edge < 0 ? -1 : this.succFrom[edge]!;
  }
}
