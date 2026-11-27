import { ROAD_CLASS_RANK, type LaneGraph } from '../../graph/types';
import { WALK_SIDEWALK, type WalkGraph } from '../../graph/walkTypes';
import { PlaceGrid, classWeight } from '../placeGrid';
import type { Random } from '../random';

// 步行出行的起终点（docs/modules/walk-trips.md"起终点"）：人行道上的随机位置。
// 每条路段人行道切成不超过 PIECE_LENGTH 的小段，权重 = 长度 × 道路等级系数（M6 之前代替沿街用地强度的临时值）；
// 先按权重抽一小段，再在段上均匀抽弧长。终点只在离起点直线距离合适的小段里抽（placeGrid.ts）。

/** 小段的最大长度（米）：终点按小段中点判断距离，误差不超过它的一半。 */
const PIECE_LENGTH = 25;

export class WalkPlaces {
  /** 小段个数；为 0 时没有人行道，不生成步行出行。 */
  readonly count: number;
  /** 每个小段：所在的步行网络边、弧长区间。 */
  readonly edge: Int32Array;
  readonly s0: Float64Array;
  readonly s1: Float64Array;
  private readonly grid: PlaceGrid;

  constructor(g: LaneGraph, walk: WalkGraph) {
    const rank = new Map<number, number>();
    for (let e = 0; e < g.laneEdgeCount; e++) rank.set(g.edgeSegment[e]!, g.edgeClassRank[e]!);
    const edge: number[] = [];
    const s0: number[] = [];
    const s1: number[] = [];
    const weight: number[] = [];
    for (let e = 0; e < walk.edgeCount; e++) {
      if (walk.edgeKind[e] !== WALK_SIDEWALK) continue;
      const len = walk.edgeLength[e]!;
      if (len <= 0) continue;
      const n = Math.ceil(len / PIECE_LENGTH);
      const w = classWeight(rank.get(walk.edgeSegment[e]!) ?? ROAD_CLASS_RANK.local);
      for (let k = 0; k < n; k++) {
        edge.push(e);
        s0.push((len * k) / n);
        s1.push((len * (k + 1)) / n);
        weight.push((len / n) * w);
      }
    }
    this.count = edge.length;
    this.edge = Int32Array.from(edge);
    this.s0 = Float64Array.from(s0);
    this.s1 = Float64Array.from(s1);
    const mx = new Float64Array(this.count);
    const my = new Float64Array(this.count);
    const p = { x: 0, y: 0 };
    for (let i = 0; i < this.count; i++) {
      walkPointAt(walk, this.edge[i]!, (this.s0[i]! + this.s1[i]!) / 2, p);
      mx[i] = p.x;
      my[i] = p.y;
    }
    this.grid = new PlaceGrid(Float64Array.from(weight), mx, my);
  }

  /** 按权重抽一个小段（取 1 个随机数）；调用前要保证 count > 0。 */
  pickPiece(rng: Random): number {
    return this.grid.pickPiece(rng);
  }

  /** 在中点离 (x, y) 的直线距离在 [lo, hi] 里的小段中按权重抽一个（取 1 个随机数）；没有时返回 -1，不取随机数。 */
  pickNear(x: number, y: number, lo: number, hi: number, rng: Random): number {
    return this.grid.pickNear(x, y, lo, hi, rng);
  }
}

/** 步行网络第 e 条边上弧长 s 处的水平位置，写进 out（s 夹在 [0, 边长]）。 */
export function walkPointAt(walk: WalkGraph, e: number, s: number, out: { x: number; y: number }): void {
  const p0 = walk.pointStart[e]!;
  const p1 = walk.pointStart[e + 1]! - 1;
  const pts = walk.points;
  if (p1 <= p0) {
    out.x = pts[p0 * 3]!;
    out.y = pts[p0 * 3 + 1]!;
    return;
  }
  let k = p0;
  while (k < p1 - 1 && walk.pointS[k + 1]! < s) k++;
  const a = walk.pointS[k]!;
  const b = walk.pointS[k + 1]!;
  const t = b > a ? Math.min(1, Math.max(0, (s - a) / (b - a))) : 0;
  out.x = pts[k * 3]! + (pts[(k + 1) * 3]! - pts[k * 3]!) * t;
  out.y = pts[k * 3 + 1]! + (pts[(k + 1) * 3 + 1]! - pts[k * 3 + 1]!) * t;
}

/** walkLocate 的输出：位置（core 坐标）和沿边方向（from → to）的水平单位切线。 */
export interface WalkPose {
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
}

/** 步行网络第 e 条边上弧长 s 处的三维位置和切线，写进 out（s 夹在 [0, 边长]）。点区间用二分查找。 */
export function walkLocate(walk: WalkGraph, e: number, s: number, out: WalkPose): void {
  const p0 = walk.pointStart[e]!;
  const last = walk.pointStart[e + 1]! - 1;
  const pts = walk.points;
  const ps = walk.pointS;
  if (last <= p0) {
    out.x = pts[p0 * 3]!;
    out.y = pts[p0 * 3 + 1]!;
    out.z = pts[p0 * 3 + 2]!;
    out.tx = 1;
    out.ty = 0;
    return;
  }
  // 最后一个 pointS ≤ s 的点 lo（lo < last）
  let lo = p0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ps[mid]! <= s) lo = mid;
    else hi = mid;
  }
  const a = ps[lo]!;
  const b = ps[lo + 1]!;
  const t = b > a ? Math.min(1, Math.max(0, (s - a) / (b - a))) : 0;
  const dx = pts[lo * 3 + 3]! - pts[lo * 3]!;
  const dy = pts[lo * 3 + 4]! - pts[lo * 3 + 1]!;
  out.x = pts[lo * 3]! + dx * t;
  out.y = pts[lo * 3 + 1]! + dy * t;
  out.z = pts[lo * 3 + 2]! + (pts[lo * 3 + 5]! - pts[lo * 3 + 2]!) * t;
  const d = Math.hypot(dx, dy);
  if (d > 1e-9) {
    out.tx = dx / d;
    out.ty = dy / d;
    return;
  }
  // 所在一段两点重合：切线取整条边首尾的方向，都重合时取 +x
  const cx = pts[last * 3]! - pts[p0 * 3]!;
  const cy = pts[last * 3 + 1]! - pts[p0 * 3 + 1]!;
  const c = Math.hypot(cx, cy);
  out.tx = c > 1e-9 ? cx / c : 1;
  out.ty = c > 1e-9 ? cy / c : 0;
}

/** 步行网络第 e 条边上离 (x, y) 最近的点：弧长和水平距离写进 out。 */
export function walkNearest(walk: WalkGraph, e: number, x: number, y: number, out: { s: number; d: number }): void {
  const p0 = walk.pointStart[e]!;
  const p1 = walk.pointStart[e + 1]! - 1;
  const pts = walk.points;
  out.s = 0;
  out.d = Math.hypot(pts[p0 * 3]! - x, pts[p0 * 3 + 1]! - y);
  for (let k = p0; k < p1; k++) {
    const ax = pts[k * 3]!;
    const ay = pts[k * 3 + 1]!;
    const dx = pts[(k + 1) * 3]! - ax;
    const dy = pts[(k + 1) * 3 + 1]! - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    const d = Math.hypot(ax + dx * t - x, ay + dy * t - y);
    if (d < out.d) {
      out.d = d;
      out.s = walk.pointS[k]! + (walk.pointS[k + 1]! - walk.pointS[k]!) * t;
    }
  }
}
