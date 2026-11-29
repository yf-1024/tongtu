import { EDGE_CONNECTION, type LaneGraph } from '../../graph/types';
import { PathMemo } from './pathMemo';

// 分流：同一条进口车道接出的几条连接边起点重合，开始一段彼此很近。
// 前车驶上另一条连接边后，后车按自己的路线找前车时看不到它，会贴上去，车身在分开之前相交。
// 所以每对这样的连接边算出"各自路径上最后一个离对方路径不到 DIVERGE_NEAR 的位置"，前车车尾还没到这里时，路口里的避让（guard.ts）把它当作前车。
// 不按"相同弧长处两条路径相距多远"算：掉头路径先向右摆再转回，分开之后又会从停在左转连接边上的等待车的车身旁边经过（M5-P25）。

/** 两条路径相距不到这个值（米）算靠近：略大于车宽 1.8 m 加两车斜着时伸出的车角，与 conflicts.ts 的 NEAR_PASS_DISTANCE 同值。 */
export const DIVERGE_NEAR = 2.5;

/** 沿路径取样的间隔（米）。 */
const SAMPLE_STEP = 0.5;

export interface DivergeTable {
  /** 第 e 条连接边的分流对是 start[e] … start[e+1]-1（长度 edgeCount + 1）。 */
  readonly start: Uint32Array;
  /** 另一条连接边。 */
  readonly edge: Int32Array;
  /** 本条连接边上的弧长（米）：这个位置之后，本条路径不再靠近另一条路径（相距不到 DIVERGE_NEAR）。 */
  readonly apart: Float64Array;
  /** 另一条连接边上的弧长（米）：这个位置之后，另一条路径不再靠近本条路径。 */
  readonly apartOther: Float64Array;
}

/** 沿一条边按弧长递增取点（不分配对象），弧长只能递增。 */
class PathWalker {
  x = 0;
  y = 0;
  private k = 0;
  private last = 0;

  constructor(private readonly g: LaneGraph) {}

  reset(e: number): void {
    this.k = this.g.pointStart[e]!;
    this.last = this.g.pointStart[e + 1]! - 1;
  }

  moveTo(s: number): void {
    const { pointS, points } = this.g;
    while (this.k < this.last - 1 && pointS[this.k + 1]! < s) this.k++;
    const k = this.k;
    if (k >= this.last) {
      this.x = points[k * 3]!;
      this.y = points[k * 3 + 1]!;
      return;
    }
    const s0 = pointS[k]!;
    const s1 = pointS[k + 1]!;
    const t = s1 > s0 ? Math.min(1, Math.max(0, (s - s0) / (s1 - s0))) : 0;
    this.x = points[k * 3]! + (points[(k + 1) * 3]! - points[k * 3]!) * t;
    this.y = points[k * 3 + 1]! + (points[(k + 1) * 3 + 1]! - points[k * 3 + 1]!) * t;
  }
}

/** 沿边 e 的取样点（x、y 交替），第 k 个点在弧长 k × SAMPLE_STEP 处。 */
function samplePath(g: LaneGraph, w: PathWalker, e: number): Float64Array {
  const n = Math.ceil(g.edgeLength[e]! / SAMPLE_STEP) + 1;
  const out = new Float64Array(n * 2);
  w.reset(e);
  for (let k = 0; k < n; k++) {
    w.moveTo(k * SAMPLE_STEP);
    out[k * 2] = w.x;
    out[k * 2 + 1] = w.y;
  }
  return out;
}

/** 路径 a 上最后一个离路径 b（取样点）不到 near 的位置的弧长；一直没靠近过为 0。 */
function lastNear(a: Float64Array, b: Float64Array, near: number): number {
  const lim = near * near;
  for (let i = a.length / 2 - 1; i >= 0; i--) {
    for (let j = 0; j < b.length; j += 2) {
      const dx = a[i * 2]! - b[j]!;
      const dy = a[i * 2 + 1]! - b[j + 1]!;
      if (dx * dx + dy * dy < lim) return i * SAMPLE_STEP;
    }
  }
  return 0;
}

/** memo：换图时沿用路径没变的连接边对的结果（pathMemo.ts）。 */
export function divergeTable(g: LaneGraph, near: number, memo = new PathMemo()): DivergeTable {
  memo.begin(g);
  const byLane = new Map<number, number[]>();
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
    const lane = g.edgeInLane[e]!;
    const list = byLane.get(lane);
    if (list) list.push(e);
    else byLane.set(lane, [e]);
  }
  const pairs: [number, number, number, number][] = [];
  const walker = new PathWalker(g);
  const samples = new Map<number, Float64Array>();
  const sampled = (e: number): Float64Array => {
    let a = samples.get(e);
    if (!a) samples.set(e, (a = samplePath(g, walker, e)));
    return a;
  };
  for (const list of byLane.values()) {
    for (const a of list) {
      for (const b of list) {
        if (a === b) continue;
        const [apart, apartOther] = memo.get('diverge', a, b, [near], () => [lastNear(sampled(a), sampled(b), near), lastNear(sampled(b), sampled(a), near)]);
        pairs.push([a, b, apart!, apartOther!]);
      }
    }
  }
  pairs.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const start = new Uint32Array(g.edgeCount + 1);
  for (const [a] of pairs) start[a + 1]!++;
  for (let e = 0; e < g.edgeCount; e++) start[e + 1]! += start[e]!;
  return {
    start,
    edge: Int32Array.from(pairs, (p) => p[1]),
    apart: Float64Array.from(pairs, (p) => p[2]),
    apartOther: Float64Array.from(pairs, (p) => p[3]),
  };
}
