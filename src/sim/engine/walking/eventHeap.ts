// 最小堆：步行出行的人走到边末端的时刻（walking.ts），也用作自行车寻路的待扩展队列（biking/bikeRoutes.ts，键是估计代价）。
// 时刻相同时按入堆先后出堆（项里带入堆序号），出堆顺序只取决于入堆序列，结果可复现。

export class EventHeap {
  size = 0;
  private time = new Float64Array(64);
  private order = new Float64Array(64);
  private id = new Int32Array(64);
  private pushed = 0;

  push(time: number, id: number): void {
    if (this.size === this.time.length) this.grow();
    let i = this.size++;
    const order = this.pushed++;
    // 上滤
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.before(time, order, p)) break;
      this.move(p, i);
      i = p;
    }
    this.time[i] = time;
    this.order[i] = order;
    this.id[i] = id;
  }

  /** 堆顶的时刻；空堆为 Infinity。 */
  peekTime(): number {
    return this.size > 0 ? this.time[0]! : Infinity;
  }

  /** 取出堆顶的编号；调用前要保证 size > 0。 */
  pop(): number {
    const top = this.id[0]!;
    const n = --this.size;
    if (n > 0) {
      const time = this.time[n]!;
      const order = this.order[n]!;
      const id = this.id[n]!;
      let i = 0;
      // 下滤
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && this.before(this.time[r]!, this.order[r]!, l) ? r : l;
        if (!this.before(this.time[c]!, this.order[c]!, -1, time, order)) break;
        this.move(c, i);
        i = c;
      }
      this.time[i] = time;
      this.order[i] = order;
      this.id[i] = id;
    }
    return top;
  }

  clear(): void {
    this.size = 0;
  }

  /** (time, order) 是否排在第 k 项（k < 0 时是 (t2, o2)）之前。 */
  private before(time: number, order: number, k: number, t2 = 0, o2 = 0): boolean {
    const tk = k >= 0 ? this.time[k]! : t2;
    const ok = k >= 0 ? this.order[k]! : o2;
    return time < tk || (time === tk && order < ok);
  }

  private move(from: number, to: number): void {
    this.time[to] = this.time[from]!;
    this.order[to] = this.order[from]!;
    this.id[to] = this.id[from]!;
  }

  private grow(): void {
    const n = this.time.length * 2;
    const time = new Float64Array(n);
    time.set(this.time);
    this.time = time;
    const order = new Float64Array(n);
    order.set(this.order);
    this.order = order;
    const id = new Int32Array(n);
    id.set(this.id);
    this.id = id;
  }
}
