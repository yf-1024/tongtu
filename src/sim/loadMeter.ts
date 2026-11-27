import { STEP_SECONDS } from './engine/config';

// 模拟负载的滑动窗口：最近 WINDOW_MS 真实时间内每步 CPU 耗时的平均值，和模拟时间前进的实际倍速。
// 数据来自 Worker 给每次推进计的时（simHost），在主线程收到结果时记录。

const WINDOW_MS = 1000;
/** 窗口里不足这么久的数据不报告，避免刚开始时被零头放大。 */
const MIN_ELAPSED_MS = 500;

export interface SimLoad {
  /** 每步平均耗时（毫秒）；窗口内一步也没推进时为 null。 */
  readonly stepMs: number | null;
  /** 每步平均寻路耗时（毫秒，含在 stepMs 里）；窗口内一步也没推进时为 null。 */
  readonly routeMs: number | null;
  /** 模拟时间前进的秒数 ÷ 真实秒数。 */
  readonly actualSpeed: number;
}

interface Entry {
  readonly time: number;
  readonly steps: number;
  readonly ms: number;
  readonly routeMs: number;
}

export class LoadMeter {
  private entries: Entry[] = [];
  private startedAt: number;

  constructor(now: number) {
    this.startedAt = now;
  }

  /** 倍速变化、暂停后继续等情况：丢掉旧数据，从 now 重新统计。 */
  reset(now: number): void {
    this.entries = [];
    this.startedAt = now;
  }

  /** 一次推进的结果：steps 步，Worker 里 advance 共用了 ms 毫秒，其中寻路 routeMs 毫秒。 */
  record(now: number, steps: number, ms: number, routeMs: number): void {
    this.entries.push({ time: now, steps, ms, routeMs });
    this.trim(now);
  }

  /** 统计时间不足 MIN_ELAPSED_MS 时为 null。 */
  read(now: number): SimLoad | null {
    this.trim(now);
    const elapsed = now - Math.max(now - WINDOW_MS, this.startedAt);
    if (elapsed < MIN_ELAPSED_MS) return null;
    let steps = 0;
    let ms = 0;
    let routeMs = 0;
    for (const e of this.entries) {
      steps += e.steps;
      ms += e.ms;
      routeMs += e.routeMs;
    }
    return { stepMs: steps > 0 ? ms / steps : null, routeMs: steps > 0 ? routeMs / steps : null, actualSpeed: (steps * STEP_SECONDS) / (elapsed / 1000) };
  }

  private trim(now: number): void {
    const from = now - WINDOW_MS;
    let i = 0;
    while (i < this.entries.length && this.entries[i]!.time < from) i++;
    if (i > 0) this.entries.splice(0, i);
  }
}
