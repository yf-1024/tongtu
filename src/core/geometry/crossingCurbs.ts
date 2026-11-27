import type { CrossingBand } from './crossings';

// 横道带两端的路缘随深度的位置（docs/modules/pedestrians.md"画面"、walk-network.md"横道"）。
// 横道多在转角圆弧范围内，路缘往路口里张开，离端口越远路缘越靠外，比车行道在路段上的半宽多出可达 2 m。
// 步行网络的横道端点和画面上过街、排队的人都按这里取的路缘，两者对齐。

/** 两端路缘：深度 edgeDepth[k] 处，x = 0 一端（面向路口里的右端）路缘离车行道中线的横向距离 edgeStart[k]、另一端 edgeEnd[k]；深度升序。 */
export interface BandCurbs {
  readonly edgeDepth: readonly number[];
  readonly edgeStart: readonly number[];
  readonly edgeEnd: readonly number[];
}

/** 由横道带轮廓取两端路缘；某一侧轮廓没有点时取 half。 */
export function bandCurbs(band: CrossingBand, half: number): BandCurbs {
  const leftX = -band.inward.y;
  const leftY = band.inward.x;
  const start: { d: number; l: number }[] = [];
  const end: { d: number; l: number }[] = [];
  for (const p of band.outline) {
    const dx = p.x - band.origin.x;
    const dy = p.y - band.origin.y;
    const d = dx * band.inward.x + dy * band.inward.y;
    const l = dx * leftX + dy * leftY;
    (l < 0 ? start : end).push({ d, l: Math.abs(l) });
  }
  // 两侧按深度取同一组采样点（两侧轮廓各自的顶点合在一起）
  const depths = [...new Set([...start, ...end].map((p) => p.d))].sort((a, b) => a - b);
  return {
    edgeDepth: depths,
    edgeStart: depths.map((d) => interpolate(start, d, half)),
    edgeEnd: depths.map((d) => interpolate(end, d, half)),
  };
}

/** 折线 pts（深度、横向距离）在深度 d 处的横向距离，按深度线性插值，两头外推取端点；没有点时为 fallback。 */
function interpolate(pts: readonly { d: number; l: number }[], d: number, fallback: number): number {
  if (pts.length === 0) return fallback;
  const sorted = [...pts].sort((a, b) => a.d - b.d);
  if (d <= sorted[0]!.d) return sorted[0]!.l;
  for (let k = 1; k < sorted.length; k++) {
    const a = sorted[k - 1]!;
    const b = sorted[k]!;
    if (d <= b.d) return b.d - a.d < 1e-9 ? b.l : a.l + ((b.l - a.l) * (d - a.d)) / (b.d - a.d);
  }
  return sorted[sorted.length - 1]!.l;
}

/** 深度 d 处两端路缘离中线的横向距离（x = 0 一端、另一端），写进 out。 */
export function curbsAt(f: BandCurbs, d: number, out: [number, number]): void {
  const ds = f.edgeDepth;
  let k = 1;
  while (k < ds.length - 1 && ds[k]! < d) k++;
  const a = k - 1;
  const t = ds.length < 2 || ds[k]! - ds[a]! < 1e-9 ? 0 : Math.min(1, Math.max(0, (d - ds[a]!) / (ds[k]! - ds[a]!)));
  out[0] = f.edgeStart[a]! + (f.edgeStart[Math.min(k, ds.length - 1)]! - f.edgeStart[a]!) * t;
  out[1] = f.edgeEnd[a]! + (f.edgeEnd[Math.min(k, ds.length - 1)]! - f.edgeEnd[a]!) * t;
}
