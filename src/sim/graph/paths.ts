import type { Polyline3 } from '../../core/geometry/types';
import type { FlatPaths } from './pathMath';
import { keptIndices } from './simplify';

// 一组边的采样点，布局与车道图的 pointStart / points / pointS 相同，只是编号从 0 开始。
// 打包时整段复制进车道图，所以冲突在这里算出的结果与在整图上算的逐位相同。

export interface PathBlock extends FlatPaths {
  /** 第 i 条边的点是 pointStart[i] … pointStart[i+1]-1。 */
  readonly pointStart: Uint32Array;
}

/** 依次追加路径，最后生成 PathBlock。路径先去掉共线点（simplify.ts），弧长沿用几何层算出的值。 */
export class PathBlockBuilder {
  private readonly starts: number[] = [0];
  private readonly xyz: number[] = [];
  private readonly s: number[] = [];

  /** tol：去掉共线点时的偏差上限，默认 SIMPLIFY_TOLERANCE。 */
  add(p: Polyline3, tol?: number): void {
    const kept = keptIndices(p.points, tol);
    for (const i of kept) {
      const pt = p.points[i]!;
      this.xyz.push(pt.x, pt.y, pt.z);
      this.s.push(p.lengths[i]!);
    }
    this.starts.push(this.s.length);
  }

  build(): PathBlock {
    return {
      pointStart: Uint32Array.from(this.starts),
      points: Float64Array.from(this.xyz),
      pointS: Float64Array.from(this.s),
    };
  }
}

/** 第 i 条边的长度：最后一个点的弧长，没有点时为 0。 */
export function pathLength(b: PathBlock, i: number): number {
  const last = b.pointStart[i + 1]! - 1;
  return last >= b.pointStart[i]! ? b.pointS[last]! : 0;
}
