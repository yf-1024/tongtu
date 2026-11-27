import { BucketQueue } from './bucketQueue';
import type { RouteGraph } from './routeGraph';

// 按终点的代价下界表（docs/modules/routing.md"代价与 A*"），用作 A* 的启发值。
// 表里是每个有向路段到终点的最小代价：从终点反向做一次 Dijkstra，进入有向路段 w 的代价取
// "w 的通行时间 × 代价系数下限 + 转向惩罚 + 路口等待"，不计短进口道惩罚（不小于 0）和车型限制（只会让路线更贵）。
// 用当时的通行时间算时不高估，搜索结果与直线距离启发值相同；拥堵时直线距离启发值只有真实代价的约 1/3，
// 搜索接近 Dijkstra，这张表让 A* 基本只沿最短路线附近展开。
// 每张表算一次约等于一次全图 Dijkstra，所以不随通行时间每次更新都重算：沿用 maxAge 次更新，过期后用到时再算。
// 期间通行时间变短的路段会被高估，可能错过更短的路线；理由和取舍见决策记录"寻路启发值用按终点的下界表"。

export interface CostClock {
  /** 通行时间每更新一次加一（EdgeStats.version）。 */
  readonly version: number;
}

export class GoalBounds {
  /** 累计算表次数（性能统计用）。 */
  builds = 0;
  /** 每个有向路段在 tables 里的序号；不是终点为 -1。 */
  private readonly slotOf: Int32Array;
  private readonly tables: (Float32Array | null)[];
  private readonly builtAt: Float64Array;
  /** 反向邻接：进入有向路段 w 的边（rg.succ 的下标）是 predEdge[predStart[w]] …。 */
  private readonly predStart: Uint32Array;
  private readonly predEdge: Int32Array;
  /** 每条边（rg.succ 的下标）不随时间变化的代价：转向惩罚 + 路口等待。 */
  private readonly fixedCost: Float64Array;
  private readonly succFrom: Int32Array;
  private readonly closed: Uint8Array;
  /** 计算时的累计代价用 Float64，表里存 Float32：比较只在一次计算内，不受存表时的舍入影响。 */
  private readonly dist: Float64Array;
  private readonly queue: BucketQueue;

  /**
   * goals：要建表的终点有向路段（出入口的驶入路段）；别的终点用直线距离启发值。
   * edgeCost[k]：rg.succ 第 k 条边不随时间变化的代价下界。
   */
  constructor(
    private readonly rg: RouteGraph,
    goals: Int32Array,
    edgeCost: Float64Array,
    succFrom: Int32Array,
    private readonly factorMin: number,
    private readonly maxAge: number,
    private readonly clock: CostClock,
  ) {
    const n = rg.count;
    this.slotOf = new Int32Array(n).fill(-1);
    let slots = 0;
    for (const d of goals) if (d >= 0 && this.slotOf[d] === -1) this.slotOf[d] = slots++;
    this.tables = new Array<Float32Array | null>(slots).fill(null);
    this.builtAt = new Float64Array(slots);
    this.fixedCost = edgeCost;
    this.succFrom = succFrom;
    const count = new Uint32Array(n + 1);
    for (let k = 0; k < rg.succ.length; k++) count[rg.succ[k]! + 1]!++;
    for (let d = 0; d < n; d++) count[d + 1]! += count[d]!;
    this.predStart = count;
    this.predEdge = new Int32Array(rg.succ.length);
    const fill = count.slice(0, n);
    for (let k = 0; k < rg.succ.length; k++) this.predEdge[fill[rg.succ[k]!]!++] = k;
    this.closed = new Uint8Array(n);
    this.dist = new Float64Array(n);
    this.queue = new BucketQueue(n);
  }

  /** 终点 goal 的下界表；goal 不是建表的终点时返回 null。表过期时按 travelTime 重算。 */
  table(goal: number, travelTime: Float64Array): Float32Array | null {
    const slot = this.slotOf[goal]!;
    if (slot < 0) return null;
    let h = this.tables[slot]!;
    if (h !== null && this.clock.version - this.builtAt[slot]! < this.maxAge) return h;
    if (h === null) {
      h = new Float32Array(this.rg.count);
      this.tables[slot] = h;
    }
    this.build(goal, h, travelTime);
    this.builtAt[slot] = this.clock.version;
    return h;
  }

  /** 从 goal 反向 Dijkstra；到不了 goal 的有向路段为 Infinity。 */
  private build(goal: number, h: Float32Array, travelTime: Float64Array): void {
    this.builds++;
    const { predStart, predEdge, fixedCost, succFrom, closed, dist, queue, factorMin } = this;
    dist.fill(Infinity);
    closed.fill(0);
    queue.clear();
    dist[goal] = 0;
    queue.push(goal, 0);
    while (queue.size > 0) {
      const w = queue.pop();
      if (closed[w] === 1) continue;
      closed[w] = 1;
      const enter = dist[w]! + travelTime[w]! * factorMin;
      for (let j = predStart[w]!; j < predStart[w + 1]!; j++) {
        const k = predEdge[j]!;
        const p = succFrom[k]!;
        if (closed[p] === 1) continue;
        const c = enter + fixedCost[k]!;
        if (c < dist[p]!) {
          dist[p] = c;
          queue.push(p, c);
        }
      }
    }
    // Float32 舍入可能比真实下界略大（相对误差约 6e-8），乘一个略小于 1 的数保证不高估
    for (let d = 0; d < h.length; d++) h[d] = dist[d]! * 0.9999999;
  }
}
