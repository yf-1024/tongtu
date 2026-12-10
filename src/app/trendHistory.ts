// 信息面板概览页的"和 5 分钟前比"：按模拟时间稀疏采样，取 5 分钟前的那一份。

export interface TrendValues {
  /** 整体车速比；路网上没有车时为 null。 */
  readonly speedRatio: number | null;
  /** 平均车速（km/h）。 */
  readonly speedKmh: number;
  /** 最近完成的出行的平均出行时间（秒）；还没有完成的出行时为 null。 */
  readonly tripTime: number | null;
}

/** 相邻两份采样至少隔这么久（模拟秒）。 */
const SAMPLE_INTERVAL = 10;
/** 对比的时间间隔（模拟秒）。 */
export const TREND_WINDOW = 300;

export class TrendHistory {
  private samples: { time: number; values: TrendValues }[] = [];

  /** 每次拿到新数据时调用；模拟时间倒退（换了地图、重新开始）时清空。 */
  record(time: number, values: TrendValues): void {
    const last = this.samples[this.samples.length - 1];
    if (last && time < last.time) this.samples = [];
    else if (last && time - last.time < SAMPLE_INTERVAL) return;
    this.samples.push({ time, values });
    // 留一份不晚于 time − TREND_WINDOW 的采样做对比基准，更早的丢掉
    while (this.samples.length > 1 && this.samples[1]!.time <= time - TREND_WINDOW) this.samples.shift();
  }

  /** 不晚于 time − 5 分钟的最近一份采样；模拟还没运行满 5 分钟时为 null。 */
  before(time: number): TrendValues | null {
    const first = this.samples[0];
    return first && first.time <= time - TREND_WINDOW ? first.values : null;
  }
}
