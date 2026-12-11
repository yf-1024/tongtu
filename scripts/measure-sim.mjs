/**
 * 模拟吞吐对比：1 万辆车场景（常数在 src/sim/stressScene.ts，与 src/sim/perf/scenario.ts 相同：40 × 40 网格、160 个出入口，出行率 3000 升到 1 万辆，
 * 降到 1000 稳定 300 步，再测 600 步）每步的 CPU 时间、寻路耗时和次数、车流指标，可以同时比较几份代码。
 * 每份代码先用 Vite 打包（scripts/bundle-src.mjs），每轮在新 Node 子进程里跑，几份代码轮流跑以抵消机器负载的变化。
 *
 * 用法（在仓库根目录运行；<目录> 是一份代码的仓库根目录，默认当前目录）：
 *   node scripts/measure-sim.mjs [目录...] [--rounds 2] [--seed 5] [--config JSON] [--profile 函数个数]
 *     --rounds    每份代码跑几个子进程（默认 2），每项取中位数
 *     --seed      模拟种子（默认 5，与性能测试相同）
 *     --config    覆盖模拟配置（SimConfig 的部分字段，JSON），例如 '{"routeBudget":30}'；几份代码用同一份
 *     --profile N 再跑一次 CPU 采样（只采测量阶段），列出自身耗时最多的 N 个函数（每步平均 ms）
 * 输出：每行一项，列为各份代码的中位数；开始和结束时的平均负载。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { loadavg } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { bundleAll, srcPath } from './bundle-src.mjs';

const options = { rounds: 2, seed: 5, profile: 0, config: '{}' };
const roots = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (!a.startsWith('--')) {
    if (!existsSync(join(resolve(a), 'src/sim'))) {
      console.error(`"${a}" 不是 tongtu 代码目录（没有 src/sim）`);
      process.exit(2);
    }
    roots.push(resolve(a));
  } else if (!(a.slice(2) in options) || i + 1 >= args.length) {
    console.error(`不认识的参数或缺少值：${a}`);
    process.exit(2);
  } else options[a.slice(2)] = a === '--config' ? args[++i] : Number(args[++i]);
}
if (roots.length === 0) roots.push(process.cwd());

/** 子进程入口：参数是 JSON {seed, profile, config}，输出一行 JSON。 */
function entrySource(root) {
  const src = (p) => srcPath(root, p);
  return `
import { Session } from 'node:inspector/promises';
import { Simulation } from ${src('sim/engine/Simulation')};
import { gridWithGateways } from ${src('sim/engine/testing')};

const { seed, profile, config } = JSON.parse(process.argv[2]);
const cpuNow = () => {
  const u = process.threadCpuUsage();
  return (u.user + u.system) / 1000;
};
const { g } = gridWithGateways(40, 100, 100);
const sim = new Simulation(g, { ...config, demandPerMinute: 3000 }, seed);
let warmSteps = 0;
let warmMax = 0;
while (sim.engine.store.count < 10000 && warmSteps < 6000) {
  const c0 = cpuNow();
  sim.step();
  warmMax = Math.max(warmMax, cpuNow() - c0);
  warmSteps++;
}
sim.setDemandRate(1000);
for (let k = 0; k < 300; k++) sim.step();
let session = null;
if (profile) {
  session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.setSamplingInterval', { interval: 200 });
  await session.post('Profiler.start');
}
const s0 = sim.stats();
const o0 = sim.opCounts();
const r0 = sim.routeMs;
const times = [];
let minVehicles = Infinity;
let speedSum = 0;
let waitingSum = 0;
for (let k = 0; k < 600; k++) {
  const c0 = cpuNow();
  sim.step();
  times.push(cpuNow() - c0);
  minVehicles = Math.min(minVehicles, sim.engine.store.count);
  speedSum += sim.stats().averageSpeed;
  waitingSum += sim.routeWaiting;
}
let top = [];
let incTop = [];
if (session) {
  const p = (await session.post('Profiler.stop')).profile;
  const byId = new Map(p.nodes.map((nd) => [nd.id, nd]));
  const acc = new Map();
  for (let i = 0; i < p.samples.length; i++) {
    const f = byId.get(p.samples[i]).callFrame;
    if (f.url.startsWith('node:') || f.functionName === '(idle)' || f.functionName === '(program)') continue;
    const at = f.url.includes('/out/') ? f.url.slice(f.url.indexOf('/out/') + 5) : f.url.split('/').pop();
    const key = (f.functionName || '(匿名)') + '  ' + at + (f.url ? ':' + (f.lineNumber + 1) : '');
    acc.set(key, (acc.get(key) ?? 0) + p.timeDeltas[i] / 1000 / 600);
  }
  top = [...acc].sort((a, b) => b[1] - a[1]).slice(0, profile);
  // 累计耗时（含被调用的函数）：按调用栈上出现过的函数各计一次
  const parent = new Map();
  for (const nd of p.nodes) for (const c of nd.children ?? []) parent.set(c, nd.id);
  const keyOf = (nd) => {
    const f = nd.callFrame;
    const at = f.url.includes('/out/') ? f.url.slice(f.url.indexOf('/out/') + 5) : f.url.split('/').pop();
    return (f.functionName || '(匿名)') + '  ' + at + (f.url ? ':' + (f.lineNumber + 1) : '');
  };
  const inc = new Map();
  for (let i = 0; i < p.samples.length; i++) {
    const seen = new Set();
    for (let id = p.samples[i]; id !== undefined; id = parent.get(id)) {
      const nd = byId.get(id);
      if (nd.callFrame.url.startsWith('node:') || !nd.callFrame.url) continue;
      const k = keyOf(nd);
      if (seen.has(k)) continue;
      seen.add(k);
      inc.set(k, (inc.get(k) ?? 0) + p.timeDeltas[i] / 1000 / 600);
    }
  }
  incTop = [...inc].sort((a, b) => b[1] - a[1]).slice(0, profile * 2);
}
const snapBytes = sim.snapshotBytes();
const snapBuf = new ArrayBuffer(snapBytes);
const w0 = cpuNow();
for (let k = 0; k < 50; k++) sim.writeSnapshot(snapBuf);
const snapMs = (cpuNow() - w0) / 50;
const s1 = sim.stats();
const o1 = sim.opCounts();
const sorted = [...times].sort((a, b) => a - b);
const rows = {
  '每步 CPU 中位数 ms': sorted[300],
  '每步 CPU p95 ms': sorted[570],
  '每步 CPU 最大 ms': sorted[599],
  '每步寻路 ms（墙钟）': (sim.routeMs - r0) / 600,
  '升温步数': warmSteps,
  '升温单步最大 ms': warmMax,
  '测量期最少车数': minVehicles,
  '每步寻路次数': (o1.searches - o0.searches) / 600,
  '每步算下界表次数': ((o1.boundBuilds ?? 0) - (o0.boundBuilds ?? 0)) / 600,
  '每次寻路弹出顶点': (o1.expanded - o0.expanded) / Math.max(1, o1.searches - o0.searches),
  '平均等寻路车数': waitingSum / 600,
  '测量期完成出行': s1.completedTrips - s0.completedTrips,
  '测量期平均车速 m/s': speedSum / 600,
  '测量期重新寻路': s1.reroutes - s0.reroutes,
  '测量期走错车道': s1.wrongLaneReroutes - s0.wrongLaneReroutes,
  '测量期不可达': s1.unroutable - s0.unroutable,
  '测量期防死锁': s1.deadlockBreaks - s0.deadlockBreaks,
  '累计防重叠': s1.antiOverlap,
  '快照字节': snapBytes,
  '写一份快照 ms': snapMs,
};
process.stdout.write(JSON.stringify({ rows, top, incTop }));
`;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const names = roots.map((r) => basename(r));
const { files, cleanup } = await bundleAll(roots, entrySource, 'sim');

function run(file, profile) {
  const r = spawnSync(process.execPath, ['--max-old-space-size=8192', file, JSON.stringify({ seed: options.seed, profile, config: JSON.parse(options.config) })], {
    encoding: 'utf8',
    maxBuffer: 1 << 30,
  });
  if (r.status !== 0) throw new Error(`子进程失败：${r.stderr}`);
  return JSON.parse(r.stdout);
}

const fmt = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(2));
try {
  console.log(`平均负载（开始时）：${loadavg().map((x) => x.toFixed(1)).join(' / ')}`);
  const results = roots.map(() => []);
  for (let r = 0; r < options.rounds; r++) {
    for (let k = 0; k < roots.length; k++) {
      const i = (k + r) % roots.length;
      results[i].push(run(files[i], 0));
    }
  }
  console.log(['项', ...names].join('\t'));
  for (const key of Object.keys(results[0][0].rows)) {
    console.log([key, ...results.map((rs) => fmt(median(rs.map((x) => x.rows[key]))))].join('\t'));
  }
  console.log(['每步 CPU 中位数 ms（各轮最小，负载高时比中位数稳）', ...results.map((rs) => fmt(Math.min(...rs.map((x) => x.rows['每步 CPU 中位数 ms']))))].join('\t'));
  if (options.profile > 0) {
    for (const [i, f] of files.entries()) {
      const res = run(f, options.profile);
      console.log(`\n${names[i]} 的 CPU 采样（测量阶段每步自身耗时，ms）`);
      for (const [k, ms] of res.top) console.log(`  ${ms.toFixed(2)}\t${k}`);
      console.log(`\n${names[i]} 的累计耗时（含被调用的函数，每步 ms）`);
      for (const [k, ms] of res.incTop) console.log(`  ${ms.toFixed(2)}\t${k}`);
    }
  }
  console.log(`平均负载（结束时）：${loadavg().map((x) => x.toFixed(1)).join(' / ')}`);
} finally {
  cleanup();
}
