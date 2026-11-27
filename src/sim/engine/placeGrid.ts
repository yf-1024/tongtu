import { ROAD_CLASS_RANK } from '../graph/types';
import type { Random } from './random';

// 步行和自行车出行的起终点（walking/walkPlaces.ts、biking/bikePlaces.ts）共用的抽样：
// 路边切成小段，每段有权重和中点；先按权重抽起点所在的小段，终点只在离起点直线距离合适的小段里按权重抽。
// 小段按中点放进 CELL 米的方格，找终点只查与距离圆环相交的格子。

/** 查找终点的方格边长（米）。 */
const CELL = 200;

/** 道路等级系数：主干路 3、次干路 2、支路 1（与对外出入口的 BORDER_CLASS_WEIGHT 同一组相对大小）。 */
export function classWeight(rank: number): number {
  if (rank === ROAD_CLASS_RANK.arterial) return 3;
  if (rank === ROAD_CLASS_RANK.collector) return 2;
  return 1;
}

export class PlaceGrid {
  readonly count: number;
  private readonly cum: Float64Array;
  /** 方格 → 落在里面的小段（编号升序）。 */
  private readonly cells = new Map<number, number[]>();
  private readonly candidates: number[] = [];
  private readonly candidateCum: number[] = [];

  /** weight、mx、my：每个小段的权重和中点。 */
  constructor(
    private readonly weight: Float64Array,
    private readonly mx: Float64Array,
    private readonly my: Float64Array,
  ) {
    this.count = weight.length;
    this.cum = new Float64Array(this.count);
    let total = 0;
    for (let i = 0; i < this.count; i++) {
      total += weight[i]!;
      this.cum[i] = total;
      const key = cellKey(Math.floor(mx[i]! / CELL), Math.floor(my[i]! / CELL));
      let list = this.cells.get(key);
      if (!list) this.cells.set(key, (list = []));
      list.push(i);
    }
  }

  /** 按权重抽一个小段（取 1 个随机数）；调用前要保证 count > 0。 */
  pickPiece(rng: Random): number {
    return upperBound(this.cum, rng.next() * this.cum[this.count - 1]!);
  }

  /** 在中点离 (x, y) 的直线距离在 [lo, hi] 里的小段中按权重抽一个（取 1 个随机数）；没有时返回 -1，不取随机数。 */
  pickNear(x: number, y: number, lo: number, hi: number, rng: Random): number {
    const list = this.candidates;
    const cum = this.candidateCum;
    list.length = 0;
    cum.length = 0;
    let total = 0;
    const cx0 = Math.floor((x - hi) / CELL);
    const cx1 = Math.floor((x + hi) / CELL);
    const cy0 = Math.floor((y - hi) / CELL);
    const cy1 = Math.floor((y + hi) / CELL);
    const lo2 = lo * lo;
    const hi2 = hi * hi;
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        // 整个格子在圆环外（最近点比 hi 远，或最远点比 lo 近）时跳过
        const nx = Math.max(cx * CELL - x, 0, x - (cx + 1) * CELL);
        const ny = Math.max(cy * CELL - y, 0, y - (cy + 1) * CELL);
        if (nx * nx + ny * ny > hi2) continue;
        const fx = Math.max(Math.abs(cx * CELL - x), Math.abs((cx + 1) * CELL - x));
        const fy = Math.max(Math.abs(cy * CELL - y), Math.abs((cy + 1) * CELL - y));
        if (fx * fx + fy * fy < lo2) continue;
        const pieces = this.cells.get(cellKey(cx, cy));
        if (!pieces) continue;
        for (const i of pieces) {
          const dx = this.mx[i]! - x;
          const dy = this.my[i]! - y;
          const d2 = dx * dx + dy * dy;
          if (d2 < lo2 || d2 > hi2) continue;
          total += this.weight[i]!;
          list.push(i);
          cum.push(total);
        }
      }
    }
    if (list.length === 0) return -1;
    const r = rng.next() * total;
    let k = 0;
    while (k < cum.length - 1 && cum[k]! <= r) k++;
    return list[k]!;
  }
}

/** 出行直线距离（米）：中位数 median、对数标准差 sigma 的对数正态分布，截断在 [min, max]，落在外面的重抽，16 次后夹到区间里。 */
export function sampleDistance(rng: Random, median: number, sigma: number, min: number, max: number): number {
  let d = median;
  for (let i = 0; i < 16; i++) {
    const r = Math.sqrt(-2 * Math.log(1 - rng.next()));
    d = median * Math.exp(sigma * r * Math.cos(2 * Math.PI * rng.next()));
    if (d >= min && d <= max) return d;
  }
  return Math.min(max, Math.max(min, d));
}

function cellKey(cx: number, cy: number): number {
  return (cx + 32768) * 65536 + (cy + 32768);
}

/** 第一个 cum[i] > r 的下标（cum 单调不减）。 */
function upperBound(cum: Float64Array, r: number): number {
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid]! > r) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
