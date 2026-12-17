import { EventHeap } from '../walking/eventHeap';

// 一对多最短用时（Dijkstra），可分批：run(maxPops) 每次最多处理 maxPops 个顶点，下次接着算。
// 图是 CSR：顶点 u 的出边是 start[u] … start[u+1]-1，终点 to[k]，用时 weight[k]（秒，不小于 0）。
// 路网用时表（networkTimes.ts）用它算开车、步行、骑车三张图；每个起点算一次，算完读 get。

export class TimeSearch {
  private readonly dist: Float64Array;
  private readonly seen: Uint32Array;
  private readonly closed: Uint32Array;
  private stamp = 0;
  private readonly heap = new EventHeap();
  private horizon = Infinity;

  constructor(
    readonly vertexCount: number,
    private readonly start: ArrayLike<number>,
    private readonly to: ArrayLike<number>,
    private readonly weight: ArrayLike<number>,
  ) {
    this.dist = new Float64Array(vertexCount);
    this.seen = new Uint32Array(vertexCount);
    this.closed = new Uint32Array(vertexCount);
  }

  /** 开始一次新的搜索：清空上一次的结果。用时超过 horizon（秒）的顶点不再扩展，读出来是 Infinity。 */
  begin(horizon = Infinity): void {
    this.stamp++;
    this.horizon = horizon;
    this.heap.clear();
  }

  /** 起点：顶点 v 在 cost 秒时到达。 */
  seed(v: number, cost: number): void {
    this.relax(v, cost);
  }

  /** 起点在顶点 u 的末端，已用 base 秒：直接把 u 的出边放进队列，u 自己不算到达（绕一圈回来才算）。 */
  seedArcs(u: number, base: number): void {
    for (let k = this.start[u]!; k < this.start[u + 1]!; k++) this.relax(this.to[k]!, base + this.weight[k]!);
  }

  /** 最近一次 run 处理的顶点数。 */
  popped = 0;

  /** 最多处理 maxPops 个顶点（实际数见 popped）；返回 true 表示这次搜索已经算完。 */
  run(maxPops: number): boolean {
    const { heap, stamp, closed, dist, start, to, weight } = this;
    let pops = 0;
    this.popped = 0;
    while (heap.size > 0) {
      if (heap.peekTime() > this.horizon) {
        heap.clear();
        break;
      }
      if (pops >= maxPops) return false;
      pops++;
      this.popped = pops;
      const u = heap.pop();
      if (closed[u] === stamp) continue;
      closed[u] = stamp;
      const du = dist[u]!;
      for (let k = start[u]!; k < start[u + 1]!; k++) {
        const v = to[k]!;
        if (closed[v] === stamp) continue;
        this.relax(v, du + weight[k]!);
      }
    }
    return true;
  }

  /** 到顶点 v 的最短用时（秒）；没到过、或超出 horizon 没算完为 Infinity。 */
  get(v: number): number {
    return this.closed[v] === this.stamp ? this.dist[v]! : Infinity;
  }

  private relax(v: number, cost: number): void {
    if (this.seen[v] === this.stamp && this.dist[v]! <= cost) return;
    this.seen[v] = this.stamp;
    this.dist[v] = cost;
    this.heap.push(cost, v);
  }
}
