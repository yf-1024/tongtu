// 定长环形缓冲和分位数，给主线程的性能采集用（src/app/framePerf.ts、SimClient）。

export interface Quantiles {
  readonly median: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
}

const EMPTY: Quantiles = { median: 0, p95: 0, p99: 0, max: 0 };

/** 定长环形缓冲，满了覆盖最旧的。 */
export class Ring {
  private readonly data: Float32Array;
  private next = 0;
  private size = 0;

  constructor(capacity: number) {
    this.data = new Float32Array(capacity);
  }

  get length(): number {
    return this.size;
  }

  push(v: number): void {
    this.data[this.next] = v;
    this.next = (this.next + 1) % this.data.length;
    if (this.size < this.data.length) this.size++;
  }

  clear(): void {
    this.next = 0;
    this.size = 0;
  }

  /** 超过 limit 的个数占比；没有数据为 0。 */
  ratioAbove(limit: number): number {
    if (this.size === 0) return 0;
    let n = 0;
    for (let i = 0; i < this.size; i++) if (this.data[i]! > limit) n++;
    return n / this.size;
  }

  mean(): number {
    if (this.size === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.size; i++) sum += this.data[i]!;
    return sum / this.size;
  }

  /** 中位数、P95、P99、最大值（最近邻分位）；没有数据时全 0。 */
  quantiles(): Quantiles {
    const n = this.size;
    if (n === 0) return EMPTY;
    const sorted = this.data.slice(0, n).sort();
    const at = (q: number): number => sorted[Math.min(n - 1, Math.floor(q * n))]!;
    return { median: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted[n - 1]! };
  }
}
