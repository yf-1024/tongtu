import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import type { BikeRoutes } from './biking/bikeRoutes';
import { DIR_FORWARD, EDGE_CONNECTION, EDGE_LANE, type LaneGraph, TURN_LEFT, TURN_NONE, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from '../graph/types';
import { LaneFit, NO_TARGET, windowEnd } from './routing/laneFit';
import type { RouteGraph } from './routing/routeGraph';
import type { RoutePool } from './routing/routePool';
import { FLAG_ROUTE_INVALID, type VehicleStore } from './vehicles';

// 沿车辆自己的路线决定"这条边之后走哪条边"。找前车的向前查找和真正驶入下一条边用的是同一个函数，
// 所以车辆看到的前方和它实际走的路线一致。结果只取决于车道图和路线，不看实时车流。
//
// 车辆该在哪条车道上由变道保证（laneChange/）：所在车道接不上路线的下一条有向路段时强制变道，下一条是短进口道时按再下一个转向
// 选车道（routing/laneFit.ts）。这里只决定路口里走哪条连接：
// - 在能进入路线下一条有向路段、本车车型能走（edgeVehicleTypes：半径不够的掉头不让大车走）的后继里，
//   取出口车道离"再下一个转向的目标车道"最近的（要跨越的车道最少），相同时取边编号最小的。
//   再下一条有向路段经主辅路进出口驶入时，"目标车道"按再下一个转向两级判断（routing/laneFit.ts 的 openingDs）。
// - 没有后继能进入下一条有向路段（走错车道），或路线已作废时，沿本车道按"直行（含延续）、右转、左转、掉头"的顺序取第一条，
//   不看车型：车必须有去处。
//
// 多段前瞻（lookahead，docs/modules/ramp-driving.md"驶出"）：减速车道所在路段往往只有一个渐变段长，只看路线的下一条有向路段时，
// 车到这一段上才开始向减速车道变道，来不及。所以沿车道零长度直连的节点（延续节点、合流节点和分流节点的主线直通）往前看，
// 找到分流节点时按到那里总共要跨越的车道数决定强制变道的起点。只在找到的是分流节点时启用，没有匝道的路网结果不变。
//
// 路口前跨接缝前瞻（lookaheadJunction，docs/modules/lane-change.md"路口前跨接缝前瞻"）：一条看起来连续的路常被看不见的节点（接缝、延续节点、变宽点）
// 切成几段，只看路线的下一条有向路段时，车越过最后一个接缝才知道要换到哪条车道。所以同样沿零长度直连往前看，到达末端接路口
// （连接边）的车道时按那里的去向和变道窗口决定强制变道。至少要越过一个节点才启用：没有接缝的路网结果不变。
//
// 自行车（VEHICLE_BIKE）的路线是车道边的序列（biking/bikeRoutes.ts），按自行车的后继表找接上路线下一条车道边的连接，
// 接不上或路线已作废时按自行车的默认转向顺序走；不做前瞻。
//
// 两种前瞻都穿过 2 条臂的折角节点（只连着两条路段的路口）：那里用连接边而不是零长度直连，但车只能沿本车道唯一的非掉头连接
// 继续，不需要选车道，下游的分流、路口要提前看到（M5-P24）。

/** 默认选择的转向顺序。 */
const DEFAULT_TURN_ORDER = [TURN_NONE, TURN_STRAIGHT, TURN_RIGHT, TURN_LEFT, TURN_UTURN] as const;

export { NO_TARGET, windowEnd };

/**
 * 多段前瞻最多看到第几条后续路段（不含所在路段）、车头最远看多少米（到分流节点或路口所在车道边的起点）。
 * 距离从车头算，不从所在车道边的起点算：出口前一条路段长于这个距离时，路段起点附近的车也要在离出口这么远时开始准备。
 */
const LOOKAHEAD_SEGMENTS = 3;
const LOOKAHEAD_DISTANCE = 2400;

export class Navigator {
  /** 最近一次 next() 的结果：驶入下一条边后的路线游标。 */
  nextCursor = 0;
  /** 最近一次 next() 是否偏离了路线（走错车道或路线已作废）。 */
  offRoute = false;

  /** 最近一次 lookahead() 返回 true 时：要跨越的车道数（负数向左）、车头到最晚完成变道处的距离（米）。 */
  aheadNeed = 0;
  aheadDeadline = 0;
  /**
   * 同上：分流节点所在有向路段上，本车道的车道边（aheadLane）、目标车道边（aheadTarget）、目标车道左侧（向右变道时）
   * 或右侧（向左变道时）紧挨着的那条车道边（aheadBeside，要跨越 1 条车道时就是 aheadLane），车头到 aheadLane 起点的距离（米）。
   */
  aheadLane = -1;
  aheadTarget = -1;
  aheadBeside = -1;
  aheadToStart = 0;

  /** 每条车道边沿本车道的默认去向（defaultNext），构造时算好。 */
  private readonly fallback: Int32Array;
  /** 前瞻穿过折角节点（构造时算好）：车道边的终点是 2 条臂的折角节点时，本车道唯一的非掉头连接边；其余为 -1。 */
  private readonly cornerNext: Int32Array;
  /**
   * 多段前瞻（构造时算好）：从车道边 e 沿零长度直连的唯一后继往前走，到达的、末端是分流节点的车道边（e 本身也算）；
   * 没有、或从 e 的终点算起已超出范围时为 -1。aheadSteps 是走过的路段数，aheadStart 是 e 的起点到那条车道边起点的距离。
   */
  private readonly divergeLane: Int32Array;
  private readonly aheadSteps: Int32Array;
  private readonly aheadStart: Float64Array;
  /**
   * 路口前跨接缝前瞻（构造时算好）：从车道边 e 沿零长度直连的唯一后继至少走过一个节点，到达的、末端接路口（连接边）的车道边；
   * 中途遇到分流节点、车道尽头或从 e 的终点算起超出范围时为 -1。junctionSteps 是走过的路段数，junctionStart 是 e 的起点到那条车道边起点的距离，
   * junctionWindow 是 e 的起点到途中第一处变道窗口终点的距离（途中的车道边都到头才结束时为 Infinity）。
   */
  private readonly junctionLane: Int32Array;
  private readonly junctionSteps: Int32Array;
  private readonly junctionStart: Float64Array;
  private readonly junctionWindow: Float64Array;
  /**
   * 每辆车两条记录：车辆所在边一条，其他边（向前查找、变道判定的目标车道）一条。
   * next() 的结果只取决于边、路线上的下三个有向路段和车型，五者相同时直接用记下的结果；与是哪辆车无关，所以槽位复用后也不会出错。
   */
  private memoEdge = new Int32Array(0);
  private memoTarget = new Int32Array(0);
  private memoAfter = new Int32Array(0);
  private memoThird = new Int32Array(0);
  private memoBest = new Int32Array(0);
  private memoType = new Int32Array(0);
  private memoCursor = new Int32Array(0);
  private memoVersion = new Int32Array(0);
  /** 车道与路线的配合（routing/laneFit.ts），寻路也用同一份。 */
  readonly fit: LaneFit;
  /** 自行车的路线图（EngineState 建好后设置）；只有自行车用。 */
  bikes: BikeRoutes | null = null;

  /** fit 不给时（只测选连接的单元测试）不按短进口道的两级目标选车道。 */
  constructor(
    private readonly g: LaneGraph,
    private readonly rg: RouteGraph,
    private readonly store: VehicleStore,
    private readonly pool: RoutePool,
    fit?: LaneFit,
  ) {
    this.fit = fit ?? new LaneFit(g, rg);
    this.fallback = new Int32Array(g.laneEdgeCount);
    for (let e = 0; e < g.laneEdgeCount; e++) this.fallback[e] = this.defaultNext(e);
    this.cornerNext = cornerConnections(g);
    this.divergeLane = new Int32Array(g.laneEdgeCount).fill(-1);
    this.aheadSteps = new Int32Array(g.laneEdgeCount);
    this.aheadStart = new Float64Array(g.laneEdgeCount);
    this.junctionLane = new Int32Array(g.laneEdgeCount).fill(-1);
    this.junctionSteps = new Int32Array(g.laneEdgeCount);
    this.junctionStart = new Float64Array(g.laneEdgeCount);
    this.junctionWindow = new Float64Array(g.laneEdgeCount);
    const diverge = this.findDiverges();
    this.findJunctions(diverge);
  }

  /**
   * 分流节点：同一条有向路段的车道边在这个节点上零长度直连到两条以上不同的有向路段（主线直通和匝道）。
   * 车道图里没有节点种类，按这个条件认；延续节点、合流节点、分幅点上一条有向路段的车道只接一条有向路段，路口用的是连接边。
   * 返回按有向路段的分流标记。
   */
  private findDiverges(): Uint8Array {
    const { g, rg } = this;
    let dsCount = 0;
    for (let e = 0; e < g.laneEdgeCount; e++) dsCount = Math.max(dsCount, rg.edgeDs[e]! + 1);
    const firstNext = new Int32Array(dsCount).fill(-1);
    const diverge = new Uint8Array(dsCount);
    let any = false;
    for (let e = 0; e < g.laneEdgeCount; e++) {
      const d = rg.edgeDs[e]!;
      for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
        const n = g.succ[k]!;
        // 掉头段车道边与前一段同属一个有向路段，不是分流
        if (g.edgeKind[n] !== EDGE_LANE || g.edgeUturnZone[n] === 1) continue;
        const nd = rg.edgeDs[n]!;
        if (firstNext[d] === -1) firstNext[d] = nd;
        else if (firstNext[d] !== nd) {
          diverge[d] = 1;
          any = true;
        }
      }
    }
    if (!any) return diverge;
    for (let e = 0; e < g.laneEdgeCount; e++) {
      let cur = e;
      let dist = 0;
      // 车头在 e 上任何位置到 cur 起点的距离都不小于 dist - e 的长度；车头位置的距离在 lookahead 里再比
      for (let steps = 0; steps <= LOOKAHEAD_SEGMENTS && dist - g.edgeLength[e]! <= LOOKAHEAD_DISTANCE; steps++) {
        if (diverge[rg.edgeDs[cur]!]) {
          this.divergeLane[e] = cur;
          this.aheadSteps[e] = steps;
          this.aheadStart[e] = dist;
          break;
        }
        // 只沿唯一的零长度直连后继或折角节点的连接边往前走：路口（连接边）、车道尽头都停下
        const n = this.aheadNext(cur);
        if (n === -1) break;
        dist += g.edgeLength[cur]!;
        if (this.cornerNext[cur] !== -1) dist += g.edgeLength[this.cornerNext[cur]!]!;
        cur = n;
      }
    }
    return diverge;
  }

  /**
   * 路口前跨接缝前瞻的静态部分：与 findDiverges 同样沿唯一的零长度直连后继或折角节点的连接边往前走（同样的段数、距离上限），
   * 遇到分流节点就停（分流前由 lookahead 管），到达末端接连接边的车道边、且至少走过一个节点时记下。
   */
  private findJunctions(diverge: Uint8Array): void {
    const { g, rg } = this;
    for (let e = 0; e < g.laneEdgeCount; e++) {
      let cur = e;
      let dist = 0;
      let window = Infinity;
      for (let steps = 0; steps <= LOOKAHEAD_SEGMENTS && dist - g.edgeLength[e]! <= LOOKAHEAD_DISTANCE; steps++) {
        if (diverge[rg.edgeDs[cur]!]) break;
        const k = g.succStart[cur]!;
        const n = g.succStart[cur + 1]! - k;
        if (n === 0) break;
        const corner = this.cornerNext[cur]!;
        // 进口车道前一段（接着掉头段车道边）与掉头段车道边在同一个有向路段上，到这里就是路口前的车道
        if (corner === -1 && (g.edgeKind[g.succ[k]!] !== EDGE_LANE || g.edgeUturnZone[g.succ[k]!] === 1)) {
          if (steps > 0) {
            this.junctionLane[e] = cur;
            this.junctionSteps[e] = steps;
            this.junctionStart[e] = dist;
            this.junctionWindow[e] = window;
          }
          break;
        }
        if (corner === -1 && n !== 1) break;
        // 途中的车道边一般到头都能变道；有实线区伸到上游路段上时，从它的起点起就不能再变道
        const w = windowEnd(g, cur);
        if (window === Infinity && w < g.edgeLength[cur]!) window = dist + w;
        dist += g.edgeLength[cur]!;
        if (corner !== -1) dist += g.edgeLength[corner]!;
        cur = this.aheadNext(cur);
      }
    }
  }

  /** 前瞻从车道边 cur 往前走到的下一条车道边：唯一的零长度直连后继，或折角节点的连接边驶入的车道；都不是时为 -1。 */
  private aheadNext(cur: number): number {
    const g = this.g;
    const corner = this.cornerNext[cur]!;
    if (corner !== -1) return g.edgeOutLane[corner]!;
    const k = g.succStart[cur]!;
    if (g.succStart[cur + 1]! - k !== 1 || g.edgeKind[g.succ[k]!] !== EDGE_LANE) return -1;
    return g.succ[k]!;
  }

  /** 车道边 e 往前在路口前跨接缝前瞻的范围内有没有路口。 */
  hasJunctionAhead(e: number): boolean {
    return this.junctionLane[e] !== -1;
  }

  /**
   * 路口前跨接缝前瞻：车辆 slot（车头在车道边 e 的弧长 s 处、路线游标为 cursor）前方越过接缝后的路口处，按路线要换到哪条车道。
   * 路线经过那个路口时返回 true（不用变道时 aheadNeed 为 0），aheadDeadline 是车头到最晚完成变道处的距离：本车道和目标车道
   * 在路口前那条车道边上变道窗口终点的较小者，途中更早结束变道窗口时取途中的。前方没有路口、车头离它超过 LOOKAHEAD_DISTANCE、
   * 路线不经过它、路线在那里结束或沿相邻车道到不了时返回 false。
   */
  lookaheadJunction(slot: number, e: number, s: number, cursor: number): boolean {
    if (this.junctionStart[e]! - s > LOOKAHEAD_DISTANCE) return false;
    const need = this.junctionNeed(slot, e, cursor);
    if (need === NO_TARGET) return false;
    const { g } = this;
    const a = this.junctionLane[e]!;
    let t = a;
    let beside = a;
    for (let i = 0; i < Math.abs(need); i++) {
      beside = t;
      t = need < 0 ? g.edgeLeft[t]! : g.edgeRight[t]!;
    }
    const end = Math.min(windowEnd(g, a), (windowEnd(g, t) * g.edgeLength[a]!) / g.edgeLength[t]!);
    this.aheadNeed = need;
    this.aheadToStart = this.junctionStart[e]! - s;
    this.aheadDeadline = Math.min(this.junctionWindow[e]! - s, this.aheadToStart + end);
    this.aheadLane = a;
    this.aheadTarget = t;
    this.aheadBeside = beside;
    return true;
  }

  /**
   * 路口前跨接缝前瞻：车辆 slot（路线游标为 cursor）在车道边 e 上时，到前方路口那条车道边上要跨越几条车道才能接上路线；
   * 前方没有路口、路线不经过它、在那里结束或沿相邻车道到不了时返回 NO_TARGET。
   */
  junctionNeed(slot: number, e: number, cursor: number): number {
    const a = this.junctionLane[e]!;
    if (a === -1) return NO_TARGET;
    const steps = this.junctionSteps[e]!;
    if (this.routeDs(slot, cursor + steps) !== this.rg.edgeDs[a]) return NO_TARGET;
    const target = this.routeDs(slot, cursor + steps + 1);
    if (target === -1) return NO_TARGET;
    return this.targetNeed(a, target, this.routeDs(slot, cursor + steps + 2), this.routeDs(slot, cursor + steps + 3));
  }

  /** 车道边 e 往前（含本边）在多段前瞻的范围内有没有分流节点。 */
  hasDivergeAhead(e: number): boolean {
    return this.divergeLane[e] !== -1;
  }

  /**
   * 多段前瞻：车辆 slot（车头在车道边 e 的弧长 s 处、路线游标为 cursor）前方第一个分流节点处，按路线要换到哪条车道。
   * 要变道时返回 true，结果写在 aheadNeed（要跨越的车道数，负数向左）和 aheadDeadline（车头到最晚完成变道处的距离：
   * 出发车道和目标车道在那条有向路段上变道窗口终点的较小者，可以为负）。前方没有分流节点、车头离它超过 LOOKAHEAD_DISTANCE、
   * 路线不经过它、不用变道或沿相邻车道到不了时返回 false。
   */
  lookahead(slot: number, e: number, s: number, cursor: number): boolean {
    const a = this.divergeLane[e]!;
    if (a === -1 || this.aheadStart[e]! - s > LOOKAHEAD_DISTANCE) return false;
    const { g, rg } = this;
    const steps = this.aheadSteps[e]!;
    if (this.routeDs(slot, cursor + steps) !== rg.edgeDs[a]) return false;
    const target = this.routeDs(slot, cursor + steps + 1);
    if (target === -1) return false;
    const need = this.lanesToTarget(a, target);
    if (need === 0 || need === NO_TARGET) return false;
    let t = a;
    let beside = a;
    for (let i = 0; i < Math.abs(need); i++) {
      beside = t;
      t = need < 0 ? g.edgeLeft[t]! : g.edgeRight[t]!;
    }
    const end = Math.min(windowEnd(g, a), (windowEnd(g, t) * g.edgeLength[a]!) / g.edgeLength[t]!);
    this.aheadNeed = need;
    this.aheadToStart = this.aheadStart[e]! - s;
    this.aheadDeadline = this.aheadToStart + end;
    this.aheadLane = a;
    this.aheadTarget = t;
    this.aheadBeside = beside;
    return true;
  }

  /** 车辆 slot 在边 e（路线游标为 cursor）之后驶入的边；路线走完或没有后继时返回 -1。 */
  next(slot: number, e: number, cursor: number): number {
    const g = this.g;
    this.offRoute = false;
    this.nextCursor = cursor;
    if (g.edgeKind[e] !== EDGE_LANE) return g.edgeOutLane[e]!;
    if (this.store.type[slot] === VEHICLE_BIKE) return this.bikeNext(slot, e, cursor);
    if (!(this.store.flags[slot]! & FLAG_ROUTE_INVALID)) {
      const i = 2 * slot + (e === this.store.edge[slot] ? 0 : 1);
      if (i >= this.memoEdge.length) this.growMemo(i + 1);
      const version = this.store.routeVersion[slot]!;
      let best: number;
      // 路线没改写、边和游标相同：不用再读路线
      if (this.memoEdge[i] === e && this.memoCursor[i] === cursor && this.memoVersion[i] === version) {
        best = this.memoBest[i]!;
      } else {
        const target = this.routeDs(slot, cursor + 1);
        if (target === -1) {
          // 终点是门、路线已走到门所在的路段：没到门的车（错过门）从车道边末端起沿本车道继续走，路口前的减速、让行、前车判断都按这条去向；
          // 路线随后作废并重新寻路（movement.ts 的 crossEdges）
          if (this.store.destDoor[slot]! >= 0 && g.edgeLaneEnd[e] === Infinity) {
            this.offRoute = true;
            return this.fallback[e]!;
          }
          return -1;
        }
        const after = this.routeDs(slot, cursor + 2);
        const third = after === -1 ? -1 : this.routeDs(slot, cursor + 3);
        const type = this.store.type[slot]!;
        if (this.memoEdge[i] === e && this.memoTarget[i] === target && this.memoAfter[i] === after && this.memoThird[i] === third && this.memoType[i] === type) {
          best = this.memoBest[i]!;
        } else {
          best = this.bestToward(e, target, after, third, 1 << type);
          this.memoEdge[i] = e;
          this.memoTarget[i] = target;
          this.memoAfter[i] = after;
          this.memoThird[i] = third;
          this.memoType[i] = type;
          this.memoBest[i] = best;
        }
        this.memoCursor[i] = cursor;
        this.memoVersion[i] = version;
      }
      if (best !== -1) {
        // 驶入掉头段车道边还在同一个有向路段上
        this.nextCursor = g.edgeUturnZone[best] === 1 ? cursor : cursor + 1;
        return best;
      }
    }
    this.offRoute = true;
    return this.fallback[e]!;
  }

  /** 自行车在车道边 e 之后驶入的边：见文件开头。 */
  private bikeNext(slot: number, e: number, cursor: number): number {
    const { store, pool } = this;
    const bikes = this.bikes!;
    if (!(store.flags[slot]! & FLAG_ROUTE_INVALID)) {
      if (cursor + 1 >= store.routeLength[slot]!) return -1;
      const via = bikes.nextToward(e, pool.get(store.routeStart[slot]!, cursor + 1));
      if (via !== -1) {
        this.nextCursor = cursor + 1;
        return via;
      }
    }
    this.offRoute = true;
    return bikes.fallback(e);
  }

  private growMemo(min: number): void {
    const n = Math.max(min, this.memoEdge.length * 2, 512);
    const grow = (a: Int32Array, fill: number) => {
      const b = new Int32Array(n).fill(fill);
      b.set(a);
      return b;
    };
    this.memoEdge = grow(this.memoEdge, -1);
    this.memoTarget = grow(this.memoTarget, -1);
    this.memoAfter = grow(this.memoAfter, -1);
    this.memoThird = grow(this.memoThird, -1);
    this.memoBest = grow(this.memoBest, -1);
    this.memoType = grow(this.memoType, -1);
    this.memoCursor = grow(this.memoCursor, -1);
    this.memoVersion = grow(this.memoVersion, -1);
  }

  /** 车辆路线上第 i 个有向路段；超出路线或路线已作废时返回 -1。 */
  routeDs(slot: number, i: number): number {
    const st = this.store;
    if (st.flags[slot]! & FLAG_ROUTE_INVALID || i >= st.routeLength[slot]!) return -1;
    return this.pool.get(st.routeStart[slot]!, i);
  }

  /** 车道边 lane 的某个后继能否进入有向路段 ds。 */
  laneReaches(lane: number, ds: number): boolean {
    return this.fit.laneReaches(lane, ds);
  }

  /** 从车道边 lane 到最近的能进入有向路段 ds 的车道要跨越几条车道（routing/laneFit.ts 的 lanesToTarget）。 */
  lanesToTarget(lane: number, ds: number): number {
    return this.fit.lanesToTarget(lane, ds);
  }

  /**
   * 路线接下来是有向路段 ds1、再是 ds2 时从车道边 lane 要跨越几条车道：ds1 是短进口道时按驶入后能不能来得及接上 ds2 选目标车道
   * （routing/laneFit.ts 的 targetNeed），否则同 lanesToTarget。
   */
  targetNeed(lane: number, ds1: number, ds2: number, ds3 = -1): number {
    return this.fit.targetNeed(lane, ds1, ds2, ds3);
  }

  /**
   * 从臂进环时想进哪条环道车道（环道车道按行驶方向从左到右编号，最内侧在最左）：还要绕 1–2 段环道（右转、直行）走最外侧，
   * 还要绕 3 段以上（左转）走最内侧（GB 50647 环形交叉口：外侧车道供右转和直行、内侧车道供左转和掉头；
   * 两条车道分开走车流，进环的车和环上继续走的车各占一条，通行量才随车道数增加）。
   * 返回 1 走最外侧、-1 走最内侧、0 不限制（当前边不在环道上、路线不走环道、或环道只有一条车道）。
   */
  private ringWant(e: number, target: number, after: number, third: number): number {
    const g = this.g;
    const rg = this.rg;
    if (g.edgeRing[e] !== 0 || rg.dsRing[target] !== 1 || after < 0) return 0;
    return rg.dsRing[after] !== 1 || third < 0 || rg.dsRing[third] !== 1 ? 1 : -1;
  }

  private bestToward(e: number, target: number, after: number, third: number, typeBit: number): number {
    const g = this.g;
    let best = -1;
    let bestCost = Infinity;
    let bestSide = 1;
    const want = this.ringWant(e, target, after, third);
    for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
      const n = g.succ[k]!;
      // 进口车道前一段：经掉头段车道边能进入 target 时驶入掉头段（掉头段里的掉头接在前一段上，去向不同）
      if (g.edgeUturnZone[n] === 1) {
        if (this.bestToward(n, target, after, third, typeBit) !== -1) return n;
        continue;
      }
      if ((g.edgeVehicleTypes[n]! & typeBit) === 0) continue;
      const to = g.edgeKind[n] === EDGE_LANE ? n : g.edgeOutLane[n]!;
      if (this.rg.edgeDs[to] !== target) continue;
      if (after < 0) return n;
      // after 经主辅路进出口驶入时，驶入 target 的哪条车道还要看再下一个转向（laneFit.ts 的 openingDs）
      const cost = Math.abs(third !== -1 && (this.fit.openingDs[after] === 1 || this.fit.splitDs[after] === 1) ? this.targetNeed(to, after, third) : this.lanesToTarget(to, after));
      const side = want === 0 || g.edgeRing[to] !== 3 ? 0 : (want > 0) === (g.edgeRight[to] === -1) ? 0 : 1;
      if (cost === 0 && side === 0) return n;
      if (cost < bestCost || (cost === bestCost && side < bestSide)) {
        bestCost = cost;
        bestSide = side;
        best = n;
      }
    }
    return best;
  }

  private defaultNext(e: number): number {
    const g = this.g;
    for (let i = 0; i < DEFAULT_TURN_ORDER.length; i++) {
      const turn = DEFAULT_TURN_ORDER[i];
      for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
        const n = g.succ[k]!;
        const t = g.edgeKind[n] === EDGE_LANE ? TURN_NONE : g.edgeTurn[n]!;
        if (t === turn) return n;
      }
    }
    return -1;
  }
}

/**
 * 每条车道边：终点是 2 条臂的折角节点、本车道恰好有一条非掉头连接时，那条连接边；其余为 -1。折角处的连接按折角大小可能是
 * 左转、右转或直行，都算。臂数按路段的端头数（首尾同点的环形路段算两条臂）。前瞻在下游车道上算要换几条车道、在上游车道上执行，
 * 所以只认折角前后车道一一对应、左右顺序不变的：相邻车道也都要有折角连接，驶入的车道也左右相邻。
 */
function cornerConnections(g: LaneGraph): Int32Array {
  const arms = new Map<number, Set<number>>();
  const touch = (node: number, end: number) => {
    let set = arms.get(node);
    if (set === undefined) arms.set(node, (set = new Set()));
    set.add(end);
  };
  for (let e = 0; e < g.laneEdgeCount; e++) {
    // 端头编号：路段 × 2 + (是不是路段起点)
    const forward = g.edgeDirection[e] === DIR_FORWARD ? 1 : 0;
    touch(g.edgeFromNode[e]!, g.edgeSegment[e]! * 2 + forward);
    touch(g.edgeToNode[e]!, g.edgeSegment[e]! * 2 + 1 - forward);
  }
  const out = new Int32Array(g.laneEdgeCount).fill(-1);
  for (let e = 0; e < g.laneEdgeCount; e++) {
    if (arms.get(g.edgeToNode[e]!)!.size !== 2) continue;
    let only = -1;
    let count = 0;
    for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
      const n = g.succ[k]!;
      if (g.edgeKind[n] !== EDGE_CONNECTION) {
        count = 2;
        break;
      }
      if (g.edgeTurn[n] === TURN_UTURN) continue;
      only = n;
      count++;
    }
    if (count === 1) out[e] = only;
  }
  // 车道一一对应：去掉一条后相邻车道可能也不再成立，直到不再变化
  for (let changed = true; changed; ) {
    changed = false;
    for (let e = 0; e < g.laneEdgeCount; e++) {
      const c = out[e]!;
      if (c === -1) continue;
      const to = g.edgeOutLane[c]!;
      const l = g.edgeLeft[e]!;
      const r = g.edgeRight[e]!;
      const okLeft = l === -1 ? g.edgeLeft[to] === -1 : out[l] !== -1 && g.edgeOutLane[out[l]!] === g.edgeLeft[to];
      const okRight = r === -1 ? g.edgeRight[to] === -1 : out[r] !== -1 && g.edgeOutLane[out[r]!] === g.edgeRight[to];
      if (!okLeft || !okRight) {
        out[e] = -1;
        changed = true;
      }
    }
  }
  return out;
}
