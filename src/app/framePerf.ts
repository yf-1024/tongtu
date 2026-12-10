// 主线程每帧的性能采集，常驻开启，数据经 App.perf() / tongtu.perf() 只读给出。指标定义见 docs/performance.md。
// 每帧只做若干次 performance.now() 和数组写入；分位数在读取时才排序，不在帧里算。

import { Ring, type Quantiles } from '../sim/ring';

/** 每帧内按顺序划分的耗时分项，合计等于 frame() 的总耗时。 */
export const FRAME_SLOTS = ['roads', 'sim', 'instances', 'tools', 'render', 'labels', 'ui'] as const;
export type FrameSlot = (typeof FRAME_SLOTS)[number];

/** 统计窗口：最近这么多帧（60 Hz 下约 2 分钟）。 */
export const PERF_WINDOW_FRAMES = 7200;
/** 帧间隔超过这个毫秒数算卡顿帧（低于 30 FPS）。 */
export const LONG_FRAME_MS = 33;

export interface FrameReport {
  /** 窗口内的帧数。 */
  readonly frames: number;
  /** 相邻两帧开始的间隔（毫秒），即玩家感受到的帧时间。 */
  readonly intervalMs: Quantiles;
  /** 帧间隔超过 LONG_FRAME_MS 的帧占比（0～1）。 */
  readonly longFrameRatio: number;
  /** frame() 内各分项的耗时（毫秒）：中位数、P95 和平均值。 */
  readonly slots: Readonly<Record<FrameSlot, { readonly median: number; readonly p95: number; readonly mean: number }>>;
  /** frame() 总耗时（毫秒）。 */
  readonly insideMs: Quantiles;
  /** 主线程每帧在接收模拟快照上花的时间（毫秒，在 frame() 之外的消息回调里）。 */
  readonly receiveMs: Quantiles;
  /** 每帧绘制调用数、三角形数。 */
  readonly drawCalls: Quantiles;
  readonly triangles: Quantiles;
}

/**
 * 用法：每帧 begin()，每个分项结束时 lap(分项)，最后 end(帧间隔)。
 * lap 记的是距上一次 begin/lap 的时间；instances 的耗时由调用方量出后用 move 从 sim 里挪过来。
 */
export class FramePerf {
  private readonly interval = new Ring(PERF_WINDOW_FRAMES);
  private readonly inside = new Ring(PERF_WINDOW_FRAMES);
  private readonly receive = new Ring(PERF_WINDOW_FRAMES);
  private readonly calls = new Ring(PERF_WINDOW_FRAMES);
  private readonly tris = new Ring(PERF_WINDOW_FRAMES);
  private readonly slotRings = FRAME_SLOTS.map(() => new Ring(PERF_WINDOW_FRAMES));
  private readonly current = new Float64Array(FRAME_SLOTS.length);
  private lastMark = 0;
  private frameStart = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  begin(): void {
    this.frameStart = this.lastMark = this.now();
    this.current.fill(0);
  }

  lap(slot: FrameSlot): void {
    const t = this.now();
    this.current[FRAME_SLOTS.indexOf(slot)]! += t - this.lastMark;
    this.lastMark = t;
  }

  /** 把 ms 毫秒从一个分项挪到另一个分项（量出的子耗时不重复计）。 */
  move(from: FrameSlot, to: FrameSlot, ms: number): void {
    this.current[FRAME_SLOTS.indexOf(from)]! -= ms;
    this.current[FRAME_SLOTS.indexOf(to)]! += ms;
  }

  /** rawDt：距上一帧的真实间隔（秒），第一帧为 0 时不计入帧间隔。receiveMs：自上一帧起接收快照花的毫秒数。 */
  end(rawDt: number, receiveMs: number, drawCalls: number, triangles: number): void {
    this.inside.push(this.now() - this.frameStart);
    for (let i = 0; i < this.slotRings.length; i++) this.slotRings[i]!.push(this.current[i]!);
    if (rawDt > 0) this.interval.push(rawDt * 1000);
    this.receive.push(receiveMs);
    this.calls.push(drawCalls);
    this.tris.push(triangles);
  }

  reset(): void {
    for (const r of [this.interval, this.inside, this.receive, this.calls, this.tris, ...this.slotRings]) r.clear();
  }

  report(): FrameReport {
    const slots = {} as Record<FrameSlot, { median: number; p95: number; mean: number }>;
    FRAME_SLOTS.forEach((slot, i) => {
      const ring = this.slotRings[i]!;
      const q = ring.quantiles();
      slots[slot] = { median: q.median, p95: q.p95, mean: ring.mean() };
    });
    return {
      frames: this.inside.length,
      intervalMs: this.interval.quantiles(),
      longFrameRatio: this.interval.ratioAbove(LONG_FRAME_MS),
      slots,
      insideMs: this.inside.quantiles(),
      receiveMs: this.receive.quantiles(),
      drawCalls: this.calls.quantiles(),
      triangles: this.tris.quantiles(),
    };
  }
}
