// 最近一段模拟时间内完成的出行（docs/modules/demand.md"平均出行时间"）：平均出行时间只看这段时间，反映当前路况。
// 按模拟时间的整秒分桶，环形存放；窗口外的桶在时间推进时清零。

export class RecentTrips {
  private readonly count: Float64Array;
  private readonly sum: Float64Array;
  /** 最近一次推进到的整秒；-1 表示还没有记录。 */
  private second = -1;

  /** window：窗口长度（秒，取整）。 */
  constructor(window: number) {
    const n = Math.max(1, Math.round(window));
    this.count = new Float64Array(n);
    this.sum = new Float64Array(n);
  }

  /** 在模拟时间 time 记下 n 次完成的出行，出行时间合计 tripTime 秒（n 可以为 0，只推进时间）。 */
  record(time: number, n: number, tripTime: number): void {
    const sec = Math.floor(time);
    this.advance(sec);
    const i = sec % this.count.length;
    this.count[i]! += n;
    this.sum[i]! += tripTime;
  }

  /** 窗口内完成的出行的平均出行时间（秒）；没有时为 0。 */
  average(): number {
    let n = 0;
    let t = 0;
    for (let i = 0; i < this.count.length; i++) {
      n += this.count[i]!;
      t += this.sum[i]!;
    }
    return n > 0 ? t / n : 0;
  }

  private advance(sec: number): void {
    const len = this.count.length;
    if (this.second >= 0) {
      const from = Math.max(this.second + 1, sec - len + 1);
      for (let s = from; s <= sec; s++) {
        this.count[s % len] = 0;
        this.sum[s % len] = 0;
      }
    }
    if (sec > this.second) this.second = sec;
  }
}
