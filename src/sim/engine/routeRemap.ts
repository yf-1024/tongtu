import { DIR_FORWARD } from '../graph/types';
import type { RouteGraph } from './routing/routeGraph';
import type { EngineState } from './state';

// 换图时把车辆的路线改写成新图的有向路段（graphChange.ts 调用）。有向路段按"路段 id + 方向"对应；
// 被切分的路段换成接替它的几段（按行驶方向的先后），合并的几段换成合成的一段，路线不作废（docs/modules/graph-change.md"路线"）。

/** 旧有向路段 → 新图里接替它的有向路段（按行驶方向排列）；对应不上的位置是 -1。 */
export class RouteRemap {
  /** 改写后的路线，供 RoutePool.assign 使用；不够长时加倍。 */
  private buf = new Int32Array(64);
  private readonly dsByKey = new Map<number, number>();
  private readonly cache = new Map<number, readonly number[]>();

  constructor(
    private readonly oldRg: RouteGraph,
    rg: RouteGraph,
    private readonly segMap: ReadonlyMap<number, readonly number[]>,
  ) {
    for (let d = 0; d < rg.count; d++) this.dsByKey.set(rg.dsSegment[d]! * 2 + rg.dsDirection[d]!, d);
  }

  /** 新图里同一路段、同一方向的有向路段；没有为 -1。 */
  sameDs(od: number): number {
    return this.dsByKey.get(this.oldRg.dsSegment[od]! * 2 + this.oldRg.dsDirection[od]!) ?? -1;
  }

  private successors(od: number): readonly number[] {
    let out = this.cache.get(od);
    if (out) return out;
    const d = this.sameDs(od);
    const dir = this.oldRg.dsDirection[od]!;
    const list = d >= 0 ? null : this.segMap.get(this.oldRg.dsSegment[od]!);
    if (d >= 0) out = [d];
    else if (!list) out = [-1];
    else {
      // 接替的路段按旧路段 start → end 排列；反向行驶时倒过来
      const ordered = dir === DIR_FORWARD ? list : [...list].reverse();
      out = ordered.map((s) => this.dsByKey.get(s * 2 + dir) ?? -1);
    }
    this.cache.set(od, out);
    return out;
  }

  /**
   * 改写车辆 v 的路线，extension 接在末尾（终点出入口被延长时）。laneDs 是车辆所在车道（在连接边上时是出口车道）的新有向路段。
   * 返回路线是否仍然可用：从游标起每段都对应得上、相邻两段之间有转向、所在车道属于游标指向的路段、这种车能走、最后一段是终点的驶入路段。
   */
  apply(st: EngineState, v: number, laneDs: number, extension: readonly number[] | null, valid: boolean): boolean {
    const { store, pool, rg } = st;
    const start = store.routeStart[v]!;
    const len = store.routeLength[v]!;
    const oldCursor = store.cursor[v]!;
    let n = 0;
    let cursor = -1;
    const push = (d: number) => {
      // 相邻的几段合成了同一段时只留一个
      if (n > 0 && d >= 0 && this.buf[n - 1] === d) return;
      if (n === this.buf.length) {
        const grown = new Int32Array(n * 2);
        grown.set(this.buf);
        this.buf = grown;
      }
      this.buf[n++] = d;
    };
    for (let i = 0; i < len; i++) {
      const od = pool.get(start, i);
      const from = Math.max(0, n - 1);
      for (const d of od >= 0 ? this.successors(od) : [-1]) push(d);
      if (i !== oldCursor) continue;
      for (let k = from; k < n; k++) {
        if (this.buf[k] === laneDs) {
          cursor = k;
          break;
        }
      }
    }
    if (extension) for (const d of extension) push(d);
    let ok = valid && cursor >= 0;
    const typeBit = 1 << store.type[v]!;
    for (let k = Math.max(cursor, 0); ok && k < n; k++) {
      const d = this.buf[k]!;
      if (d < 0 || (k > cursor && !connects(rg, this.buf[k - 1]!, d, typeBit))) ok = false;
    }
    if (n === 0 || this.buf[n - 1] !== st.gateways.inDs[store.dest[v]!]) ok = false;
    pool.assign(store, v, this.buf, n);
    store.cursor[v] = Math.max(cursor, 0);
    return ok;
  }
}

/** from 到 to 有这种车能走的转向：新图上被限行或掉头半径不够的转向让路线作废，车重新寻路绕开。 */
function connects(rg: RouteGraph, from: number, to: number, typeBit: number): boolean {
  for (let k = rg.succStart[from]!; k < rg.succStart[from + 1]!; k++) if (rg.succ[k] === to) return (rg.succVehicleTypes[k]! & typeBit) !== 0;
  return false;
}
