import { availableParallelism, loadavg } from 'node:os';

// 性能测试的计时和机器忙判断（M5-P55）。只给 *.perf.test.ts 和 sim/perf/scenario.ts 用，依赖 Node。
// 墙钟时间会把被别的进程抢占的时间算进来；这里量当前线程的 CPU 时间（用户态 + 内核态，不含 GC 辅助线程），抢占不计。
// 但抢占后缓存变冷、超线程争用仍会让 CPU 时间变长，所以负载高时不给通过/失败的结论（busyReason）。

/** 1 分钟平均负载超过核数的这个比例，就认为机器忙。 */
export const BUSY_LOAD_RATIO = 0.5;

/** 当前线程已用的 CPU 时间（毫秒）。worker_threads 里量的是 worker 线程，不含主线程。 */
export function cpuNow(): number {
  const u = process.threadCpuUsage();
  return (u.user + u.system) / 1000;
}

/** 机器忙时返回原因，否则 null。 */
export function busyReason(): string | null {
  const cores = availableParallelism();
  const load = loadavg()[0]!;
  if (load <= cores * BUSY_LOAD_RATIO) return null;
  return `机器忙，结果不可信：1 分钟平均负载 ${load.toFixed(1)} > 核数 ${cores} 的 ${BUSY_LOAD_RATIO * 100}%（${(cores * BUSY_LOAD_RATIO).toFixed(1)}）`;
}

/** vitest 测试上下文里用于跳过的那部分。 */
interface Skippable {
  skip: (note?: string) => never;
}

/** 机器忙就跳过当前测试（不判失败），打印原因；放在计时测试的第一行。 */
export function skipIfBusy(ctx: Skippable): void {
  const reason = busyReason();
  if (reason === null) return;
  console.log(`跳过：${reason}`);
  ctx.skip(reason);
}
