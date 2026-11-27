import { mkdtempSync, rmSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';
import { machineSpeedReport, scaledLimit } from '../../core/testing/machineSpeed';
import { skipIfBusy } from '../../core/testing/perfGuard';
import type { PerfResult } from './scenario';

// 性能（docs/modules/sim-engine.md"测试入口"）：40 × 40 网格、1 万辆车，Node 单线程每步 < 10 ms（取中位数，同时打印 p95 和最大值）。
// 升温阶段（0 → 1 万辆车）每一步都 < 50 ms：车辆数组、路线池扩容时不能有一步明显变慢（M2-B0）。
// 浏览器里的模拟 Worker 运行的是 Vite 打包后的代码。Vitest 的模块转换把每次跨模块访问（导入的函数、常量）变成一次属性读取，
// 热循环里每次多花约 6 ns，整步实测比打包后慢约 40%，量的就不是 Worker 里的代码了。所以先用 Vite 把场景打包，
// 再放进 worker_threads 运行。实测耗时受机器负载影响，其他进程占满 CPU 时可能超出。
// 耗时阈值是在 MacBook Pro M4 上定的，按机器速度换算（src/core/testing/machineSpeed.ts）。
// 每步耗时量的是 worker 线程的 CPU 时间（perfGuard.ts 的 cpuNow），不含被别的进程抢占的时间；机器忙（1 分钟平均负载超过核数一半）时跳过，不判失败。

async function runBundled(people: boolean): Promise<PerfResult> {
  const dir = mkdtempSync(join(tmpdir(), 'tongtu-perf-'));
  try {
    await build({
      configFile: false,
      logLevel: 'silent',
      build: { ssr: join(import.meta.dirname, 'scenario.ts'), outDir: dir, emptyOutDir: true, minify: false },
    });
    return await new Promise<PerfResult>((resolve, reject) => {
      const w = new Worker(join(dir, 'scenario.js'), { workerData: { people } });
      w.once('message', (r: PerfResult) => {
        resolve(r);
        void w.terminate();
      });
      w.once('error', reject);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface Report {
  readonly median: number;
  readonly warmMax: number;
}

function report(r: PerfResult): Report {
  const sorted = [...r.times].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
  const max = sorted[sorted.length - 1]!;
  const s = r.stats;
  let warmMax = 0;
  let warmMaxAt = 0;
  r.warmTimes.forEach((t, k) => {
    if (t > warmMax) [warmMax, warmMaxAt] = [t, k + 1];
  });
  console.log(
    [
      `建网格（含几何缓存）+ 编译车道图 ${r.buildMs.toFixed(0)} ms；只编译车道图 ${r.compileMs.toFixed(0)} ms；边 ${r.edges}，出入口 ${s.gateways}`,
      `升到 1 万辆用了 ${r.warmSteps} 步，单步最长 ${warmMax.toFixed(2)} ms（第 ${warmMaxAt} 步）`,
      `测量 ${r.times.length} 步：车辆 ${r.minVehicles}–${r.maxVehicles}，排队 ${s.queued}，结束时行人 ${r.walkers}、自行车 ${r.bikers}；每步 CPU 时间中位数 ${median.toFixed(2)} ms，p95 ${p95.toFixed(2)} ms，最大 ${max.toFixed(2)} ms`,
      `完成 ${s.completedTrips}，重新寻路 ${s.reroutes}，变道 ${s.laneChanges}，走错车道 ${s.wrongLaneReroutes}，防重叠 ${s.antiOverlap}，防死锁 ${s.deadlockBreaks}，不可达 ${s.unroutable}，开进断头 ${s.lostVehicles}`,
      `不变量（每 10 步检查）：${JSON.stringify(r.invariants)}`,
      machineSpeedReport(loadavg()),
    ].join('\n'),
  );
  expect(r.minVehicles).toBeGreaterThanOrEqual(10000);
  expect(s.antiOverlap).toBe(0);
  expect(r.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  return { median, warmMax };
}

describe('模拟性能（40 × 40 网格，Vite 打包后在 worker_threads 里运行）', () => {
  it('1 万辆车每步耗时的中位数 < 10 ms；升温阶段每步 < 50 ms（M4）', async (ctx) => {
    skipIfBusy(ctx);
    const { median, warmMax } = report(await runBundled(false));
    expect(median).toBeLessThan(scaledLimit(10));
    expect(warmMax).toBeLessThan(scaledLimit(50));
  }, 600000);

  // 提案"行人和自行车全路径出行"第 8 节：自行车与机动车同价，行人开销与人数无关；这一项是新基线，不是单个任务的硬门槛。
  it('1 万辆车（含自行车）加默认倍数的行人：每步中位数 < 15 ms；升温阶段每步 < 75 ms（M4）', async (ctx) => {
    skipIfBusy(ctx);
    const { median, warmMax } = report(await runBundled(true));
    expect(median).toBeLessThan(scaledLimit(15));
    expect(warmMax).toBeLessThan(scaledLimit(75));
  }, 600000);
});
