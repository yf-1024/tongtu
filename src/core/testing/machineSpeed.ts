// 性能测试阈值按机器速度换算（.agents/notes/implemented/testing/2026-10-30-性能阈值按机器速度换算.md）。
// 阈值是在 MacBook Pro M4 上定的；在别的机器上先跑一段固定的、只用 CPU 的单线程工作量，
// 与 M4 上的参考耗时相比得到换算系数，阈值乘以它。
// 本文件不 import 任何模块：工作量只用语言内置功能，项目代码变快变慢都不影响系数。

/**
 * MacBook Pro M4（4 个性能核 + 6 个能效核）上的参考 benchmarkMs（毫秒）：在 `npm run test:perf` 里实测
 * （各性能测试会打印），典型值 26.7–27.3。直接用 node 运行同一份代码约 28.5，所以要在性能测试里测。
 */
export const M4_REFERENCE_MS = 27;

/** 正式计时的次数，取最小值：其他进程抢 CPU、被调度到能效核都只会让耗时变长。之前另跑一次预热（即时编译）。 */
const RUNS = 5;

export interface MachineSpeed {
  /** 工作量在本机的耗时（毫秒），RUNS 次里的最小值。 */
  readonly benchmarkMs: number;
  /** 性能测试阈值的换算系数：benchmarkMs / M4_REFERENCE_MS，不小于 1。 */
  readonly factor: number;
}

/** 防止工作量的结果没人用、被即时编译器整段删掉。 */
let sink = 0;

/**
 * 一份固定的工作量，组成与性能测试里的代码同类：
 * 定长数组上的浮点运算（车道图编译的路径求交）、小对象的创建与排序、按数字键和字符串键的 Map 查找（路网、几何缓存、模拟）。
 */
function benchmarkOnce(): number {
  // mulberry32：带种子，每次的工作量完全相同
  let seed = 20261030;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let check = 0;

  // 折线两两求交
  const lines = 300;
  const points = 16;
  const xs = new Float64Array(lines * points);
  const ys = new Float64Array(lines * points);
  for (let i = 0; i < lines; i++) {
    let x = rnd() * 100;
    let y = rnd() * 100;
    for (let k = 0; k < points; k++) {
      x += rnd() * 6 - 3;
      y += rnd() * 6 - 3;
      xs[i * points + k] = x;
      ys[i * points + k] = y;
    }
  }
  for (let i = 0; i < lines; i++) {
    for (let j = i + 1; j < lines; j += 5) {
      for (let a = i * points; a < (i + 1) * points - 1; a++) {
        const ax = xs[a]!;
        const ay = ys[a]!;
        const dx = xs[a + 1]! - ax;
        const dy = ys[a + 1]! - ay;
        for (let b = j * points; b < (j + 1) * points - 1; b++) {
          const ex = xs[b + 1]! - xs[b]!;
          const ey = ys[b + 1]! - ys[b]!;
          const den = dx * ey - dy * ex;
          if (den === 0) continue;
          const fx = xs[b]! - ax;
          const fy = ys[b]! - ay;
          const t = (fx * ey - fy * ex) / den;
          const u = (fx * dy - fy * dx) / den;
          if (t >= 0 && t <= 1 && u >= 0 && u <= 1) check += Math.hypot(dx * t, dy * t);
        }
      }
    }
  }

  // 小对象：创建、排序、按数字键查找
  const objects: { id: number; key: number; at: { x: number; y: number } }[] = [];
  for (let i = 0; i < 40000; i++) objects.push({ id: i, key: Math.floor(rnd() * 1e6), at: { x: rnd(), y: rnd() } });
  objects.sort((p, q) => p.key - q.key || p.id - q.id);
  const byKey = new Map<number, (typeof objects)[number]>();
  for (const o of objects) byKey.set(o.key, o);
  for (let i = 0; i < 80000; i++) {
    const o = byKey.get(Math.floor(rnd() * 1e6));
    if (o) check += o.at.x - o.at.y;
  }

  // 字符串键
  const byName = new Map<string, number>();
  for (let i = 0; i < 20000; i++) byName.set(`${i % 997}>${i}`, i);
  for (let i = 0; i < 40000; i++) check += byName.get(`${i % 997}>${i % 20000}`) ?? 0;

  return check;
}

let cached: MachineSpeed | null = null;

/** 本机的速度和换算系数；同一进程里只测一次（约 0.3 s）。 */
export function measureMachineSpeed(): MachineSpeed {
  if (cached) return cached;
  sink += benchmarkOnce();
  let best = Infinity;
  for (let k = 0; k < RUNS; k++) {
    const t0 = performance.now();
    sink += benchmarkOnce();
    best = Math.min(best, performance.now() - t0);
  }
  cached = { benchmarkMs: best, factor: Math.max(1, best / M4_REFERENCE_MS) };
  return cached;
}

/** 在 M4 上定的阈值换算到本机。 */
export function scaledLimit(m4Ms: number): number {
  return m4Ms * measureMachineSpeed().factor;
}

/** 打印用：换算系数和平均负载（load 是 node:os 的 loadavg()，本文件不依赖 Node）。 */
export function machineSpeedReport(load: readonly number[]): string {
  const s = measureMachineSpeed();
  return (
    `机器速度：基准工作量 ${s.benchmarkMs.toFixed(1)} ms（MacBook Pro M4 参考 ${M4_REFERENCE_MS} ms），阈值 × ${s.factor.toFixed(2)}；` +
    `平均负载（1 / 5 / 15 分钟）${load.map((x) => x.toFixed(1)).join(' / ')}`
  );
}
