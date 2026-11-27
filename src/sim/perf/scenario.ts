import { parentPort, workerData } from 'node:worker_threads';
import { cpuNow } from '../../core/testing/perfGuard';
import { compileLaneGraph } from '../graph/compile';
import { Simulation } from '../engine/Simulation';
import { STRESS_KEEP_DEMAND, STRESS_SIZE, STRESS_SPACING, STRESS_STUB, STRESS_TARGET_VEHICLES, STRESS_WARM_DEMAND } from '../stressScene';
import { checkInvariants, gridWithGateways, newReport } from '../engine/testing';

// 性能场景（docs/modules/sim-engine.md"测试入口"），由 perf.test.ts 用 Vite 打包后放在 worker_threads 里运行，结果发回测试线程。
// 40 × 40 网格：先用大出行率把车辆数升到 1 万，再把出行率降到与完成速度大致相当，稳定 30 s 后测 60 s。
// 不变量每 10 步在 step() 之外检查一次，不计入每步耗时。
// 路网和几何缓存只在 build() 里用：浏览器的模拟 Worker 里只有车道图，几何（约 400 MB）一直留在堆里时，
// 每次整堆垃圾回收要多标记这些对象，单步会多出几百毫秒，量的就不是 Worker 里的情况了。

export interface PerfResult {
  /** 墙钟时间，只用于打印。 */
  readonly buildMs: number;
  readonly compileMs: number;
  readonly edges: number;
  readonly warmSteps: number;
  /** 升温阶段（0 → 1 万辆车）每步的 CPU 时间（毫秒，worker 线程），按步的顺序。 */
  readonly warmTimes: number[];
  readonly minVehicles: number;
  readonly maxVehicles: number;
  /** 测量阶段每步的 CPU 时间（毫秒，worker 线程），按步的顺序。 */
  readonly times: number[];
  readonly stats: Record<string, unknown>;
  /** 测量结束时路网上的行人数、自行车数（不模拟时为 0）。 */
  readonly walkers: number;
  readonly bikers: number;
  readonly invariants: Record<string, number>;
}

function build() {
  const t0 = performance.now();
  const { net, cache, g } = gridWithGateways(STRESS_SIZE, STRESS_SPACING, STRESS_STUB);
  const buildMs = performance.now() - t0;
  const t1 = performance.now();
  compileLaneGraph(net, cache);
  const compileMs = performance.now() - t1;
  return { g, buildMs, compileMs };
}

/** 行人、自行车的倍数取游戏默认值（提案"行人和自行车全路径出行"第 3 节：步行 2、自行车 0.5），按机动车出行率换算。 */
const PEOPLE_CONFIG = { walkMultiplier: 2, bikeMultiplier: 0.5 };

/** people 为 true 时在同一网格上同时模拟默认倍数的步行出行和自行车。 */
function run(people: boolean): PerfResult {
  const { g, buildMs, compileMs } = build();
  const sim = new Simulation(g, { demandPerMinute: STRESS_WARM_DEMAND, ...(people ? PEOPLE_CONFIG : {}) }, 5);
  const report = newReport();
  const warmTimes: number[] = [];
  while (sim.engine.store.count < STRESS_TARGET_VEHICLES && warmTimes.length < 6000) {
    const c0 = cpuNow();
    sim.step();
    warmTimes.push(cpuNow() - c0);
    if (warmTimes.length % 10 === 0) checkInvariants(sim, report);
  }
  sim.setDemandRate(STRESS_KEEP_DEMAND);
  for (let k = 0; k < 300; k++) {
    sim.step();
    if (k % 10 === 0) checkInvariants(sim, report);
  }
  const times: number[] = [];
  let minVehicles = Infinity;
  let maxVehicles = 0;
  for (let k = 0; k < 600; k++) {
    const c0 = cpuNow();
    sim.step();
    times.push(cpuNow() - c0);
    const n = sim.engine.store.count;
    minVehicles = Math.min(minVehicles, n);
    maxVehicles = Math.max(maxVehicles, n);
    if (k % 10 === 0) checkInvariants(sim, report);
  }
  return {
    buildMs,
    compileMs,
    edges: g.edgeCount,
    warmSteps: warmTimes.length,
    warmTimes,
    minVehicles,
    maxVehicles,
    times,
    stats: { ...sim.stats() },
    walkers: sim.walkStats()?.walkers ?? 0,
    bikers: sim.bikeStats().riders,
    invariants: { ...report },
  };
}

parentPort?.postMessage(run((workerData as { people?: boolean } | null)?.people === true));
