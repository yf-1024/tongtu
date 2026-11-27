import { WALK_CROSSWALK, type WalkGraph } from '../../graph/walkTypes';
import { WALK_SPEED } from '../pedestrians/pedestrians';
import { BucketQueue } from '../routing/bucketQueue';
import { walkPointAt } from './walkPlaces';

// 步行网络上的 A*（docs/modules/walk-trips.md"寻路"）。起点、终点是边上的位置（边、弧长），不是顶点。
// 代价（秒）：人行道、转角 = 长度 ÷ 本人速度 × 个体系数；横道 = 长度 ÷ WALK_SPEED × 个体系数 + 预计等待（crossCost）。
// 个体系数按 (种子, 边) 散列到 [1 − SPREAD, 1 + SPREAD]，同一对起终点的人不全走同一条路。
// 启发值 = 到终点的直线距离 ÷ 本人速度 × (1 − SPREAD)：横道速度不高于本人速度，路径不短于直线，启发值一致。

/** 个体系数的幅度：与机动车 routeFactorSpread 的默认值相同。 */
const SPREAD = 0.1;

/** 路线的一项：边编号 × 2 + 方向（0 从 from 走到 to，1 相反）。 */
export function routeItem(edge: number, rev: number): number {
  return edge * 2 + rev;
}

export class WalkSearch {
  /** 最近一次成功寻路的路线（routeItem）：第一项是起点所在的边，最后一项是终点所在的边。 */
  route: number[] = [];
  /** 累计寻路次数和弹出的顶点数（性能统计）。 */
  searches = 0;
  expanded = 0;
  private readonly cost: Float64Array;
  /** 到达顶点的边（routeItem）；起点所在的边上直接走到的顶点为 -2 - routeItem。 */
  private readonly parent: Int32Array;
  private readonly seen: Uint32Array;
  private readonly closed: Uint32Array;
  private stamp = 0;
  private readonly queue: BucketQueue;
  private readonly goal: number;
  private readonly at = { x: 0, y: 0 };

  /** crossCost：每条边额外的代价（秒），横道是预计等待，不能走的横道为 Infinity，其余为 0。 */
  constructor(
    private readonly walk: WalkGraph,
    private readonly crossCost: Float64Array,
  ) {
    const n = walk.vertexCount + 1;
    this.goal = walk.vertexCount;
    this.cost = new Float64Array(n);
    this.parent = new Int32Array(n);
    this.seen = new Uint32Array(n);
    this.closed = new Uint32Array(n);
    this.queue = new BucketQueue(n);
  }

  /** 边 e 对这个人的代价（秒），走 part 米。 */
  edgeCost(e: number, part: number, speed: number, seed: number): number {
    const w = this.walk;
    const f = factor(seed, e);
    if (w.edgeKind[e] === WALK_CROSSWALK) return (part / WALK_SPEED) * f + this.crossCost[e]!;
    return (part / speed) * f;
  }

  /** 从边 e0 弧长 s0 到边 e1 弧长 s1 的最小代价路线，写进 route；不可达时返回 false。 */
  search(e0: number, s0: number, e1: number, s1: number, speed: number, seed: number): boolean {
    const w = this.walk;
    this.searches++;
    const stamp = ++this.stamp;
    const { cost, parent, seen, closed, queue, goal } = this;
    queue.clear();
    walkPointAt(w, e1, s1, this.at);
    const gx = this.at.x;
    const gy = this.at.y;
    const hScale = (1 - SPREAD) / speed;
    const pts = w.vertexPoints;
    const h = (v: number) => Math.hypot(pts[v * 3]! - gx, pts[v * 3 + 1]! - gy) * hScale;
    const relax = (v: number, c: number, p: number, key: number) => {
      if (seen[v] === stamp && cost[v]! <= c) return;
      seen[v] = stamp;
      cost[v] = c;
      parent[v] = p;
      queue.push(v, key);
    };
    const len0 = w.edgeLength[e0]!;
    const len1 = w.edgeLength[e1]!;
    // 起点所在的边：往两端走
    const a = w.edgeFrom[e0]!;
    const b = w.edgeTo[e0]!;
    const ca = this.edgeCost(e0, s0, speed, seed);
    const cb = this.edgeCost(e0, len0 - s0, speed, seed);
    relax(a, ca, -2 - routeItem(e0, 1), ca + h(a));
    relax(b, cb, -2 - routeItem(e0, 0), cb + h(b));
    // 起终点在同一条边上：直接沿边走
    if (e0 === e1) {
      const c = this.edgeCost(e0, Math.abs(s1 - s0), speed, seed);
      relax(goal, c, -2 - routeItem(e0, s1 >= s0 ? 0 : 1), c);
    }
    const from1 = w.edgeFrom[e1]!;
    const to1 = w.edgeTo[e1]!;
    while (queue.size > 0) {
      const u = queue.pop();
      if (closed[u] === stamp) continue;
      closed[u] = stamp;
      if (u === goal) {
        this.build(goal);
        return true;
      }
      this.expanded++;
      const cu = cost[u]!;
      // 终点所在的边：从它的一端走到终点
      if (u === from1) {
        const c = cu + this.edgeCost(e1, s1, speed, seed);
        relax(goal, c, routeItem(e1, 0), c);
      }
      if (u === to1) {
        const c = cu + this.edgeCost(e1, len1 - s1, speed, seed);
        relax(goal, c, routeItem(e1, 1), c);
      }
      for (let k = w.vertexEdgeStart[u]!; k < w.vertexEdgeStart[u + 1]!; k++) {
        const e = w.vertexEdges[k]!;
        const extra = this.crossCost[e]!;
        if (extra === Infinity) continue;
        const forward = w.edgeFrom[e] === u;
        const v = forward ? w.edgeTo[e]! : w.edgeFrom[e]!;
        if (closed[v] === stamp) continue;
        const c = cu + this.edgeCost(e, w.edgeLength[e]!, speed, seed);
        relax(v, c, routeItem(e, forward ? 0 : 1), c + h(v));
      }
    }
    return false;
  }

  private build(goal: number): void {
    const w = this.walk;
    const out = this.route;
    out.length = 0;
    let v = goal;
    for (;;) {
      const p = this.parent[v]!;
      if (p <= -2) {
        out.push(-2 - p);
        break;
      }
      out.push(p);
      const e = p >> 1;
      // 沿 p 的方向走到 v，上一个顶点是这条边的另一端
      v = (p & 1) === 0 ? w.edgeFrom[e]! : w.edgeTo[e]!;
    }
    out.reverse();
  }
}

/** 个体系数：(种子, 边) 的散列映射到 [1 − SPREAD, 1 + SPREAD]。 */
function factor(seed: number, e: number): number {
  let h = Math.imul(seed ^ Math.imul(e + 1, 0x9e3779b1), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h = (h ^ (h >>> 16)) >>> 0;
  return 1 - SPREAD + (2 * SPREAD * h) / 4294967296;
}
