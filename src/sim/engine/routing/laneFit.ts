import { EDGE_LANE, type LaneGraph, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT } from '../../graph/types';
import type { RouteGraph } from './routeGraph';

// 车道与路线的配合（docs/modules/routing.md"车道适配与短进口道"）：从哪条车道能进入路线的下一条有向路段、要跨几条车道，以及"短进口道"——
// 变道窗口（到实线区起点）短于跨 1 条车道的强制变道起点的有向路段——前后的两级判断。变道（navigator.ts 的 targetNeed）
// 和寻路（astar.ts 的短进口道惩罚）共用，结果只取决于车道图。
//
// 示例城市里离十字路口约 100 m 的丁字路口两侧、200 m 街区的 3 车道进口，窗口只有二三十米到一百二十米：驶入时落在哪条车道，
// 基本决定了能不能在下一个路口转对。实测走错车道的 97% 是这一类（测量见决策记录 .agents/notes/implemented/architecture/2026-10-29-车辆模拟架构.md"变道"）。

/** lanesToTarget 的结果：沿相邻车道（不跨分隔带）到不了任何目标车道。 */
export const NO_TARGET = 0x7fff;
/** shortfall 里"从任何车道都接不上下一条有向路段"的惩罚（按车道数计，乘上 shortLane 秒）。 */
export const NO_TARGET_PENALTY = 20;

/** 车道边 e 上变道窗口的终点：实线区起点和车道尽头的较小者（加速车道的实线区起点在车道尽头之后）。 */
export function windowEnd(g: LaneGraph, e: number): number {
  return Math.min(g.edgeSolidStart[e]!, g.edgeLaneEnd[e]!);
}

export interface MandatoryStart {
  readonly mandatoryDistance: number;
  readonly mandatoryPerLane: number;
}

/** 键对在哈希表里的起始位置；键超过 2^32 时只用低 32 位，不影响正确性。 */
function memoSlot(a: number, b: number, mask: number): number {
  const h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b);
  return (h ^ (h >>> 15)) & mask;
}

export class LaneFit {
  /** 按车道边：末端直接接路口（连接边）时变道窗口的长度（米），否则 Infinity。 */
  private readonly laneWindow: Float64Array;
  /** 按有向路段：其车道边 laneWindow 的最小值。 */
  private readonly dsWindow: Float64Array;
  /** 窗口短于此值（跨 1 条车道的强制变道起点，米）的有向路段是短进口道；不给 mandatory 时为 0，不启用两级判断。 */
  private readonly shortWindow: number;
  private readonly mandatoryDistance: number;
  private readonly mandatoryPerLane: number;
  /**
   * targetNeed 的结果：键为 (车道边 × 有向路段数 + ds1, (ds2 × (有向路段数 + 1) + ds3 + 1) × 2 + 是否深一层)。
   * 开放寻址的哈希表：每辆车每步都要查，嵌套两层 Map 要查两次大整数键。
   */
  private memoKeyA = new Float64Array(1 << 12).fill(-1);
  private memoKeyB = new Float64Array(1 << 12);
  private memoValue = new Int16Array(1 << 12);
  private memoSize = 0;
  /**
   * shortfall 的缓存：路线图里从 p 到 u 的边（rg.succ 的下标 kpu）对应 u 的各后继 w 的 shortfall，从 shortfallBase[kpu] 起按
   * u 的后继顺序存放，-1 表示还没算。不短、未经进出口的 u 也可能要算（接不上 w 时给惩罚），所以每条边都有一行；
   * 不给 mandatory 时整块为空。
   * 寻路对每个扩展的顶点按边取一次起点，之后按下标读写：1 万辆车的性能测试里一次寻路扩展几千个顶点，查 Map 是大头。
   */
  readonly shortfallBase: Int32Array;
  readonly shortfallCache: Int8Array;
  /**
   * chainShortfall 的缓存，与 shortfallCache 同样按边平铺：pp → p → u 两条边组成的边对在 shortfallCache 里的下标
   * （shortfallBase[pp 到 p 的边] + p 到 u 的边在 p 的后继里的序号）作为 chainBase 的下标，从 chainBase[边对] 起
   * 按 u 的后继顺序存放，-1 表示还没算；p、u 不都是短进口道的边对，chainBase 为 -1。寻路每次松弛都可能查一次，用 Map 时这是寻路的大头。
   */
  readonly chainBase: Int32Array;
  readonly chainCache: Int8Array;
  /**
   * 按有向路段：经主辅路进出口驶入（进口车道既有直行、又有横移连接驶入这条有向路段）时为 1。组合路段的主路和辅路同属一个有向路段，
   * 分隔带两侧不能变道，只看"能不能进入这条有向路段"选不出该走直行还是横移，所以按再下一个转向选车道（同短进口道的两级判断）。
   */
  readonly openingDs: Uint8Array;
  /**
   * 按有向路段：全部车道被分隔带分成互不相邻的几组（主辅路的辅路车道和主路车道）时为 1。组与组之间不能变道，
   * 选了哪一组就只能走那一组接得上的转向，所以要在上游相邻车道还能换的地方，按再下一个转向选好组（targetNeed 里与 openingDs 同样处理）。
   */
  readonly splitDs: Uint8Array;
  /** 有向路段被分成了几组（至多 8，多出的并入最后一组）；没有被分隔带分开的为 1。 */
  readonly groupCount: Uint8Array;
  /** 按车道边：所在的组，只对车道边（不含掉头段车道边）有意义。 */
  readonly groupOf: Uint8Array;
  /**
   * 路线图每个后继 k（u → w）的组转移：groupTrans[k * 8 + gu] 是 u 的第 gu 组的车道经本转向能驶入的 w 的组（位掩码）。
   * 路线从上游有向路段经哪几组驶入，决定了在分成几组的有向路段里能走哪几组，寻路按它给走不通的路线加惩罚（astar.ts）。没有被分开的有向路段时为空。
   */
  readonly groupTrans: Uint8Array;
  /** shortfall 的调用次数（缓存未命中才会调用），性能回归测试用。 */
  shortfallCalls = 0;
  /** chainShortfall 缓存未命中的计算次数，性能回归测试用。 */
  chainCalls = 0;
  /** landing 的附带结果：最好的那条连接驶入的车道边的 laneWindow。 */
  private landWindow = Infinity;

  constructor(
    private readonly g: LaneGraph,
    private readonly rg: RouteGraph,
    mandatory?: MandatoryStart,
  ) {
    this.mandatoryDistance = mandatory?.mandatoryDistance ?? 0;
    this.mandatoryPerLane = mandatory?.mandatoryPerLane ?? 0;
    this.shortWindow = mandatory ? mandatory.mandatoryDistance + mandatory.mandatoryPerLane : 0;
    // 不启用两级判断时不用窗口（只测选连接的单元测试手工搭的图没有实线区等字段）
    this.laneWindow = new Float64Array(mandatory ? g.laneEdgeCount : 0).fill(Infinity);
    this.dsWindow = new Float64Array(mandatory ? rg.count : 0).fill(Infinity);
    for (let e = 0; e < this.laneWindow.length; e++) {
      const k = g.succStart[e]!;
      // 有掉头段的进口车道：窗口在前一段上（掉头段车道边全程是实线），按前一段算
      if (g.edgeUturnZone[e] === 1) continue;
      if (k === g.succStart[e + 1]! || (g.edgeKind[g.succ[k]!] === EDGE_LANE && g.edgeUturnZone[g.succ[k]!] !== 1)) continue;
      const w = windowEnd(g, e);
      this.laneWindow[e] = w;
      const d = rg.edgeDs[e]!;
      if (w < this.dsWindow[d]!) this.dsWindow[d] = w;
    }
    this.openingDs = new Uint8Array(rg.count);
    // 按"上游有向路段 → 驶入的有向路段"汇总直行、横移两种连接。带变速车道时直行走主路车道、横移从变速车道出发，
    // 两种连接不在同一条车道边上，RouteGraph 已按有向路段把同一条 lane 边的转向位掩码合起来，所以一条边就能判断。
    const straight = 1 << TURN_STRAIGHT;
    const side = (1 << TURN_LEFT) | (1 << TURN_RIGHT);
    for (let u = 0; u < rg.count; u++) {
      for (let k = rg.succStart[u]!; k < rg.succStart[u + 1]!; k++) {
        const mask = rg.succTurns[k]!;
        if (mask & straight && mask & side) this.openingDs[rg.succ[k]!] = 1;
      }
    }
    this.splitDs = new Uint8Array(mandatory ? rg.count : 0);
    this.groupCount = new Uint8Array(rg.count).fill(1);
    this.groupOf = new Uint8Array(g.laneEdgeCount);
    let anySplit = false;
    for (let d = 0; d < rg.count; d++) {
      const first = rg.dsLaneStart[d]!;
      const end = rg.dsLaneStart[d + 1]!;
      if (end - first < 2) continue;
      // 沿相邻车道把车道边分组
      const mark = new Map<number, number>();
      let groups = 0;
      for (let k = first; k < end; k++) {
        const e = rg.dsLanes[k]!;
        if (mark.has(e)) continue;
        const id = Math.min(groups++, 7);
        const stack = [e];
        while (stack.length > 0) {
          const x = stack.pop()!;
          if (x === -1 || mark.has(x)) continue;
          mark.set(x, id);
          stack.push(g.edgeLeft[x]!, g.edgeRight[x]!);
        }
      }
      for (const [e, id] of mark) this.groupOf[e] = id;
      if (groups > 1) {
        this.groupCount[d] = Math.min(groups, 8);
        if (mandatory) this.splitDs[d] = 1;
        anySplit = true;
      }
    }
    this.groupTrans = new Uint8Array(anySplit ? rg.succ.length * 8 : 0);
    if (anySplit) this.buildGroupTrans();
    this.shortfallBase = new Int32Array(mandatory ? rg.succ.length : 0).fill(-1);
    let total = 0;
    for (let kpu = 0; kpu < this.shortfallBase.length; kpu++) {
      const u = rg.succ[kpu]!;
      this.shortfallBase[kpu] = total;
      total += rg.succStart[u + 1]! - rg.succStart[u]!;
    }
    this.shortfallCache = new Int8Array(total).fill(-1);
    this.chainBase = new Int32Array(total).fill(-1);
    let chainTotal = 0;
    for (let epp = 0; epp < this.shortfallBase.length; epp++) {
      const base = this.shortfallBase[epp]!;
      if (base < 0) continue;
      const p = rg.succ[epp]!;
      for (let k = rg.succStart[p]!; k < rg.succStart[p + 1]!; k++) {
        const u = rg.succ[k]!;
        if (!this.isShort(u)) continue;
        this.chainBase[base + k - rg.succStart[p]!] = chainTotal;
        chainTotal += rg.succStart[u + 1]! - rg.succStart[u]!;
      }
    }
    this.chainCache = new Int8Array(chainTotal).fill(-1);
  }

  /** 有向路段 ds 是不是短进口道。 */
  isShort(ds: number): boolean {
    return this.dsWindow[ds]! < this.shortWindow;
  }

  /** 填 groupTrans：沿每条车道边的后继（掉头段车道边接的连接算在前一段车道的这一组上）记下组到组的转移。 */
  private buildGroupTrans(): void {
    const { g, rg } = this;
    const visit = (from: number, gu: number, u: number): void => {
      for (let k = g.succStart[from]!; k < g.succStart[from + 1]!; k++) {
        const n = g.succ[k]!;
        if (g.edgeUturnZone[n] === 1) {
          visit(n, gu, u);
          continue;
        }
        const to = g.edgeKind[n] === EDGE_LANE ? n : g.edgeOutLane[n]!;
        const w = rg.edgeDs[to]!;
        let j = rg.succStart[u]!;
        while (j < rg.succStart[u + 1]! && rg.succ[j] !== w) j++;
        if (j === rg.succStart[u + 1]) continue;
        this.groupTrans[j * 8 + gu]! |= 1 << this.groupOf[to]!;
      }
    };
    for (let u = 0; u < rg.count; u++) {
      for (let i = rg.dsLaneStart[u]!; i < rg.dsLaneStart[u + 1]!; i++) {
        const e = rg.dsLanes[i]!;
        visit(e, this.groupOf[e]!, u);
      }
    }
  }

  /** 车道边 lane 的某个后继能否进入有向路段 ds。 */
  laneReaches(lane: number, ds: number): boolean {
    const g = this.g;
    for (let k = g.succStart[lane]!; k < g.succStart[lane + 1]!; k++) {
      const n = g.succ[k]!;
      // 掉头段车道边与前一段在同一个有向路段上：看它接的连接
      if (g.edgeUturnZone[n] === 1) {
        if (this.laneReaches(n, ds)) return true;
        continue;
      }
      const to = g.edgeKind[n] === EDGE_LANE ? n : g.edgeOutLane[n]!;
      if (this.rg.edgeDs[to] === ds) return true;
    }
    return false;
  }

  /**
   * 从车道边 lane 到最近的目标车道（能进入有向路段 ds 的车道）要跨越几条车道：负数向左、正数向右，0 表示已在目标车道。
   * 只沿可以变道的相邻车道走；到不了时返回 NO_TARGET。左右一样近时取右侧。
   */
  lanesToTarget(lane: number, ds: number): number {
    const g = this.g;
    if (this.laneReaches(lane, ds)) return 0;
    let right = NO_TARGET;
    let k = 1;
    for (let l = g.edgeRight[lane]!; l !== -1; l = g.edgeRight[l]!, k++) {
      if (this.laneReaches(l, ds)) {
        right = k;
        break;
      }
    }
    k = 1;
    for (let l = g.edgeLeft[lane]!; l !== -1 && k < right; l = g.edgeLeft[l]!, k++) {
      if (this.laneReaches(l, ds)) return -k;
    }
    return right;
  }

  /**
   * 车辆在车道边 lane 上、路线接下来依次是有向路段 ds1、ds2、ds3（没有为 -1）时要跨越几条车道，含义同 lanesToTarget。
   * ds1 是短进口道时，目标车道不是"能进入 ds1 的车道"，而是其中驶入 ds1 后还要跨的车道最少（landing）的那些，
   * 或者驶入后要跨的车道在那条车道的窗口里来得及换完的：只看下一条有向路段时，直行驶入的车多半落在最右车道，
   * 下一个路口要左转就要在二三十米里连跨两条。驶入后要跨几条也按同样的规则算（ds2 也是短进口道时看 ds3），
   * 两段短进口道相连（丁字路口夹在两个路口中间）时在再上游就选好车道。经主辅路进出口驶入的 ds1（openingDs）同样两级判断，分隔带这一侧
   * 都接不上 ds2 时为 NO_TARGET。ds1 不短也不经进出口、ds2 未知或沿相邻车道到不了时与 lanesToTarget 相同。
   * 开口旁有辅路侧新增车道时，开口下游还会被车道的另一端切成两段，转向在再下一条有向路段上；所以经进出口驶入的判断要再深一层
   * （deep：沿驶入 ds1 后落到的车道看能不能接上 ds3），否则车会以为沿主路直行也能走到，错过只能经开口横移过去的转向。
   */
  targetNeed(lane: number, ds1: number, ds2: number, ds3 = -1, deep = false): number {
    const base = this.lanesToTarget(lane, ds1);
    const opening = this.openingDs[ds1] === 1 || this.splitDs[ds1] === 1;
    if (ds2 < 0 || base === NO_TARGET || !(deep || this.dsWindow[ds1]! < this.shortWindow || opening)) return base;
    const count = this.rg.count;
    const k1 = lane * count + ds1;
    // 深一层判断（deep）与普通判断结果不同，键里带上它
    const k2 = (ds2 * (count + 1) + ds3 + 1) * 2 + (deep ? 1 : 0);
    let mask = this.memoKeyA.length - 1;
    let i = memoSlot(k1, k2, mask);
    for (; this.memoKeyA[i] !== -1; i = (i + 1) & mask) {
      if (this.memoKeyA[i] === k1 && this.memoKeyB[i] === k2) return this.memoValue[i]!;
    }
    const r = this.fitNeed(lane, ds1, ds2, ds3, base, deep || opening);
    // fitNeed 递归调用 targetNeed 会写表、可能扩容，所以插入位置要重新找
    if (2 * (this.memoSize + 1) > this.memoKeyA.length) this.growMemo();
    mask = this.memoKeyA.length - 1;
    i = memoSlot(k1, k2, mask);
    while (this.memoKeyA[i] !== -1) i = (i + 1) & mask;
    this.memoKeyA[i] = k1;
    this.memoKeyB[i] = k2;
    this.memoValue[i] = r;
    this.memoSize++;
    return r;
  }

  private growMemo(): void {
    const { memoKeyA: a, memoKeyB: b, memoValue: v } = this;
    const size = a.length * 2;
    const mask = size - 1;
    this.memoKeyA = new Float64Array(size).fill(-1);
    this.memoKeyB = new Float64Array(size);
    this.memoValue = new Int16Array(size);
    for (let j = 0; j < a.length; j++) {
      if (a[j] === -1) continue;
      let i = memoSlot(a[j]!, b[j]!, mask);
      while (this.memoKeyA[i] !== -1) i = (i + 1) & mask;
      this.memoKeyA[i] = a[j]!;
      this.memoKeyB[i] = b[j]!;
      this.memoValue[i] = v[j]!;
    }
  }

  /**
   * 寻路的短进口道惩罚：路线从有向路段 p 经短进口道 u 驶入 w 时，在 p 上选最好的车道、驶入 u 后仍要跨、而且 u 的窗口里来不及
   * 换完的车道数（来得及或 u 不短时为 0）。例如右转驶入、落在最右车道，二三十米后就要左转。
   * 从 p 上任何一条车道驶入 u 都接不上 w 时（分隔带隔开，车怎么变道都走不通），不管 u 短不短都返回 NO_TARGET_PENALTY。
   */
  shortfall(p: number, u: number, w: number): number {
    this.shortfallCalls++;
    const rg = this.rg;
    let cmin = NO_TARGET;
    let win = Infinity;
    for (let k = rg.dsLaneStart[p]!; k < rg.dsLaneStart[p + 1]!; k++) {
      const c = this.landing(rg.dsLanes[k]!, u, w, -1, true);
      if (c < cmin) {
        cmin = c;
        win = this.landWindow;
      }
    }
    // 从 p 上任何一条车道驶入 u 都接不上 w（被主辅分隔带隔开，例如辅幅的车进不了主幅）：
    // 这条路线走不通，给一个大惩罚，让它按能走的幅重新选路
    if (cmin >= NO_TARGET && this.openingDs[u] !== 1) return NO_TARGET_PENALTY;
    if (!(this.dsWindow[u]! < this.shortWindow)) return 0;
    return cmin < NO_TARGET && cmin > 0 && win < this.mandatoryDistance + this.mandatoryPerLane * cmin ? cmin : 0;
  }

  /**
   * 两段短进口道相连时的短进口道惩罚：路线从 pp 经短进口道 p、短进口道 u 驶入 w。shortfall(p, u, w) 假设车在 p 上能停在任意车道，
   * 但 p 的窗口跨不了一条车道，车停在哪条车道由从 pp 驶入时落在哪条决定。这里在 pp 上选最好的车道，驶入 p 后要到达"驶入 u 后
   * 来得及接上 w"的车道（targetNeed(·, u, w)）仍要跨的车道数；p 的窗口里来得及换完时为 0。
   * 例如示例城市 y = −200 一线路口相距约 100 m：右转驶入窗口 11 m 的进口，落在最右车道，下一个路口直行、再下一个路口左转。
   * 结果存在 chainCache（下标规则见 chainBase）；只在 p、u 都短时调用。示例城市里这样的组合很少；网格（街区 100 m）里几乎处处都是，
   * 每个组合每次模拟只算一次（12 × 12 网格约 2 万次），之后寻路直接读 chainCache。
   * 驶入 p 只看默认落点；驶入 p 之后的 targetNeed(·, u, w) 含额外落点也不影响结果：额外落点只给"驶入 u 的唯一一条左转"，
   * p 上只有那一条车道能驶入 u，目标车道总是它。
   */
  chainShortfall(epp: number, euw: number, pp: number, p: number, u: number, w: number): number {
    const rg = this.rg;
    let kpu = rg.succStart[p]!;
    while (rg.succ[kpu] !== u) kpu++;
    const at = this.chainBase[this.shortfallBase[epp]! + kpu - rg.succStart[p]!]! + euw - rg.succStart[u]!;
    const hit = this.chainCache[at]!;
    if (hit >= 0) return hit;
    this.chainCalls++;
    let cmin = NO_TARGET;
    let win = Infinity;
    for (let k = rg.dsLaneStart[pp]!; k < rg.dsLaneStart[pp + 1]!; k++) {
      const c = this.landing(rg.dsLanes[k]!, p, u, w, true);
      if (c < cmin) {
        cmin = c;
        win = this.landWindow;
      }
    }
    const s = cmin < NO_TARGET && cmin > 0 && win < this.mandatoryDistance + this.mandatoryPerLane * cmin ? cmin : 0;
    this.chainCache[at] = s;
    return s;
  }

  private fitNeed(lane: number, ds1: number, ds2: number, ds3: number, base: number, deep: boolean): number {
    const g = this.g;
    // 本有向路段上沿相邻车道能到的车道里，驶入后要跨的最少车道数
    let cmin = this.landing(lane, ds1, ds2, ds3, false, deep);
    for (let l = g.edgeRight[lane]!; l !== -1; l = g.edgeRight[l]!) cmin = Math.min(cmin, this.landing(l, ds1, ds2, ds3, false, deep));
    for (let l = g.edgeLeft[lane]!; l !== -1; l = g.edgeLeft[l]!) cmin = Math.min(cmin, this.landing(l, ds1, ds2, ds3, false, deep));
    // 经进出口驶入时，分隔带这一侧的车道都接不上 ds2：要先横移的车不在这一侧
    if (cmin >= NO_TARGET) return deep || this.openingDs[ds1] === 1 ? NO_TARGET : base;
    const good = (l: number) => {
      const c = this.landing(l, ds1, ds2, ds3, false, deep);
      return c === cmin || (c < NO_TARGET && this.landWindow >= this.mandatoryDistance + this.mandatoryPerLane * c);
    };
    if (good(lane)) return 0;
    // 最近的一条，左右一样近时取右侧（同 lanesToTarget）
    let r = g.edgeRight[lane]!;
    let l = g.edgeLeft[lane]!;
    for (let k = 1; r !== -1 || l !== -1; k++) {
      if (r !== -1 && good(r)) return k;
      if (l !== -1 && good(l)) return -k;
      if (r !== -1) r = g.edgeRight[r]!;
      if (l !== -1) l = g.edgeLeft[l]!;
    }
    return base;
  }

  /**
   * 从车道边 lane 驶入有向路段 ds1 的后继里，驶入后到 ds2 的目标车道（targetNeed，再往后是 ds3）最少要跨几条；
   * 驶入不了 ds1 时为 NO_TARGET。那条后继驶入的车道边的 laneWindow 写在 landWindow。
   * ds3 为 -1 时与 navigator.ts 选连接的取法（按 lanesToTarget）相同。
   * defaultOnly 为真时不看驶入 ds1 的左转额外落点（LaneGraph.edgeAlternate），寻路的短进口道惩罚用：额外落点让单条左转车道驶入
   * 短进口道后不用再跨车道，寻路如果按它免掉惩罚，出行会大量改走两相位下许可左转、通行能力低的单条左转车道，排队回溢到出入口
   * （决策记录"转弯连接的额外落点"）。驶入 ds1 之后的车道选择（targetNeed）仍按车辆实际的取法。
   */
  private landing(lane: number, ds1: number, ds2: number, ds3: number, defaultOnly = false, deep = false): number {
    const g = this.g;
    let best = NO_TARGET;
    let win = Infinity;
    const first = g.succStart[lane + 1]! > g.succStart[lane]! ? g.succ[g.succStart[lane]!]! : -1;
    // 掉头段车道边与前一段在同一个有向路段上：前一段的后继加上掉头段车道边的后继（后继按边编号升序，车道边在前）
    const zone = first >= 0 && g.edgeUturnZone[first] === 1 ? first : -1;
    for (let pass = 0; pass < (zone >= 0 ? 2 : 1); pass++) {
      const from = pass === 0 ? lane : zone;
      for (let k = g.succStart[from]!; k < g.succStart[from + 1]!; k++) {
        const n = g.succ[k]!;
        if (g.edgeUturnZone[n] === 1 || (defaultOnly && g.edgeAlternate[n] === 1)) continue;
        const to = g.edgeKind[n] === EDGE_LANE ? n : g.edgeOutLane[n]!;
        if (this.rg.edgeDs[to] !== ds1) continue;
        // 递归的 targetNeed 也会写 landWindow，所以先记在局部变量里
        const c = Math.abs(ds3 < 0 ? this.lanesToTarget(to, ds2) : this.targetNeed(to, ds2, ds3, -1, deep));
        if (c < best) {
          best = c;
          win = this.laneWindow[to]!;
        }
      }
    }
    this.landWindow = win;
    return best;
  }
}
