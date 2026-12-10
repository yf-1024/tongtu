import type { VehicleStore } from '../vehicles';

// 所有车辆的路线放在共享的路线池里，每辆车记偏移和长度（VehicleStore.routeStart / routeLength）。
// 路线池由固定大小的块组成，一条路线只放在一块里，偏移 = 块号 × 块大小 + 块内位置。
// 新路线不比旧路线长时原地覆盖，否则追加到当前块的末尾；当前块放不下时，在用最少的块如果不到一半在用，
// 就把它压紧后接着用，否则新增一块。每次只分配一块（默认 64K 个数，256 KB），不会像整体翻倍那样
// 一次分配几 MB 的数组；总容量不超过在用量的约两倍加一块。

/** 默认的块大小（个数）：2^16。 */
const DEFAULT_CHUNK_BITS = 16;

export class RoutePool {
  /** 块大小 = 2^bits；一条路线最长 size 个有向路段。 */
  readonly size: number;
  private readonly bits: number;
  private readonly mask: number;
  private readonly chunks: Int32Array[] = [];
  /** 每块已用到的位置（追加处）和其中在用的个数。 */
  private readonly used: number[] = [];
  private readonly live: number[] = [];
  /** 当前追加的块。 */
  private current = 0;
  /** 压紧时的目标缓冲区，压紧后与原块交换。 */
  private spare: Int32Array;
  /** copyRemaining 的结果。 */
  tail = new Int32Array(64);

  constructor(chunkBits = DEFAULT_CHUNK_BITS) {
    this.bits = chunkBits;
    this.size = 1 << chunkBits;
    this.mask = this.size - 1;
    this.spare = new Int32Array(this.size);
    this.addChunk();
  }

  /** 总容量（个数），即所有块的大小之和。 */
  get capacity(): number {
    return this.chunks.length * this.size;
  }

  /** 偏移 start 处的路线的第 i 个数。 */
  get(start: number, i: number): number {
    const p = start + i;
    return this.chunks[p >>> this.bits]![p & this.mask]!;
  }

  set(start: number, i: number, value: number): void {
    const p = start + i;
    this.chunks[p >>> this.bits]![p & this.mask] = value;
  }

  /** 把 route[0 … length-1] 设为车辆 slot 的路线，游标归零。 */
  assign(store: VehicleStore, slot: number, route: Int32Array, length: number): void {
    if (length > this.size) throw new Error(`路线有 ${length} 个有向路段，超过路线池一块的大小 ${this.size}`);
    const oldLen = store.routeLength[slot]!;
    const oldStart = store.routeStart[slot]!;
    if (length <= oldLen && oldLen > 0) {
      const c = oldStart >>> this.bits;
      this.chunks[c]!.set(route.subarray(0, length), oldStart & this.mask);
      this.live[c]! -= oldLen - length;
    } else {
      if (oldLen > 0) this.live[oldStart >>> this.bits]! -= oldLen;
      // 先作废旧路线，压紧时不再搬它
      store.routeLength[slot] = 0;
      if (this.used[this.current]! + length > this.size) this.switchChunk(store, length);
      const c = this.current;
      const at = this.used[c]!;
      this.chunks[c]!.set(route.subarray(0, length), at);
      store.routeStart[slot] = c * this.size + at;
      this.used[c] = at + length;
      this.live[c]! += length;
    }
    store.routeLength[slot] = length;
    store.routeVersion[slot]!++;
    store.cursor[slot] = 0;
  }

  /**
   * route[0 … length-1] 是否就是车辆 slot 现在路线从游标起剩下的部分。route[0] 是车所在的有向路段，
   * 车在连接边上时游标还没前进，所以从游标起找到 route[0] 再逐个比较。
   */
  sameAsRemaining(store: VehicleStore, slot: number, route: Int32Array, length: number): boolean {
    const start = store.routeStart[slot]!;
    const len = store.routeLength[slot]!;
    let i = store.cursor[slot]!;
    while (i < len && this.get(start, i) !== route[0]) i++;
    if (len - i !== length) return false;
    for (let j = 1; j < length; j++) if (this.get(start, i + j) !== route[j]) return false;
    return true;
  }

  /**
   * 把车辆 slot 现在路线从游标起第一次出现 first 处开始剩下的部分复制进 tail，返回个数；找不到 first 返回 0。
   * 换路阈值算原路线剩余代价用（rerouter.ts）。
   */
  copyRemaining(store: VehicleStore, slot: number, first: number): number {
    const start = store.routeStart[slot]!;
    const len = store.routeLength[slot]!;
    let i = store.cursor[slot]!;
    while (i < len && this.get(start, i) !== first) i++;
    const n = len - i;
    if (n > this.tail.length) this.tail = new Int32Array(Math.max(n, this.tail.length * 2));
    for (let j = 0; j < n; j++) this.tail[j] = this.get(start, i + j);
    return n;
  }

  release(store: VehicleStore, slot: number): void {
    const len = store.routeLength[slot]!;
    if (len > 0) this.live[store.routeStart[slot]! >>> this.bits]! -= len;
    store.routeLength[slot] = 0;
  }

  /** 换一块追加：在用最少的块不到一半在用、压紧后放得下 extra 个数时压紧它，否则新增一块。 */
  private switchChunk(store: VehicleStore, extra: number): void {
    let best = 0;
    for (let c = 1; c < this.chunks.length; c++) if (this.live[c]! < this.live[best]!) best = c;
    const bestLive = this.live[best]!;
    if (bestLive * 2 <= this.size && bestLive + extra <= this.size) {
      if (bestLive === 0) this.used[best] = 0;
      else this.compact(store, best);
      this.current = best;
    } else {
      this.addChunk();
      this.current = this.chunks.length - 1;
    }
  }

  private addChunk(): void {
    this.chunks.push(new Int32Array(this.size));
    this.used.push(0);
    this.live.push(0);
  }

  /** 把块 c 里在用的路线紧凑地搬到块的开头（经由 spare）。 */
  private compact(store: VehicleStore, c: number): void {
    const src = this.chunks[c]!;
    const dst = this.spare;
    const base = c * this.size;
    let end = 0;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const len = store.routeLength[v]!;
      const start = store.routeStart[v]!;
      if (len === 0 || start >>> this.bits !== c) continue;
      const at = start & this.mask;
      dst.set(src.subarray(at, at + len), end);
      store.routeStart[v] = base + end;
      end += len;
    }
    this.chunks[c] = dst;
    this.spare = src;
    this.used[c] = end;
    this.live[c] = end;
  }
}
