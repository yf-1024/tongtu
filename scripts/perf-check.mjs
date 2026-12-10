// 一条命令重新量画面性能，和 scripts/perf-baseline.json 的基线比较，超门槛以退出码 1 结束。只在本机跑，不进 CI。
// 指标、量法、基线数值见 docs/performance.md。
//
// 用法：
//   node scripts/perf-check.mjs                      # 量 demo 全景和近景（约 6 分钟）
//   node scripts/perf-check.mjs --scene demo,grid    # demo、grid、traffic、all；压力场景每个要多等 1～2 分钟加载
//   node scripts/perf-check.mjs --runs 2 --record    # 每个场景量 2 次，把结果写成新基线
//   node scripts/perf-check.mjs --port 5196          # 默认自己挑空闲端口起开发服务器；这里改用已经开好的（TONGTU_NO_HMR=1）开发服务器，不自己起
//   --quick 每步只量 5 秒、不快进，只验证流程能跑通，结果不比较；
//   --force 机器忙也量（结果里记录负载）；--out <目录> 保留每次的原始 JSON
//
// 门槛：基线每个指标有两次测量的值 a、b，门槛 = max(a, b) + max(|a - b|, max(a, b) × 20%, 下限)，
// 即两次的差距和 20% 取大的那个再加在较大值上；数量类指标（绘制调用、三角形、几何体、贴图）两次一致，门槛 = 较大值 × 1.02。
// 指标越小越好，低于基线不算失败。--runs 大于 1 时每个指标取各次里最好（最小）的值再比，降低偶发噪声。
// 退出码：0 全部通过；1 有指标超门槛；3 机器忙（perf-run.mjs 拒绝开始）；其它是脚本或测量出错。
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(root, 'scripts/perf-baseline.json');

// 指标：label 是输出用名；get 从 PerfMeasure.report 取值（取不到返回 null，不比较）；
// count 为 true 的是数量类，门槛 ×1.02；floor 是门槛加量的下限，避免基线为 0 时门槛为 0
const METRICS = {
  drawCalls: { label: '绘制调用', count: true, get: (r) => r.frame.drawCalls.median },
  triangles: { label: '三角形', count: true, get: (r) => r.frame.triangles.median },
  geometries: { label: '几何体', count: true, get: (r) => r.render.geometries },
  textures: { label: '贴图', count: true, get: (r) => r.render.textures },
  longFramePercent: { label: '卡顿帧占比 %', floor: 2, get: (r) => r.frame.longFrameRatio * 100 },
  insideMs: { label: '帧内总耗时中位数 ms', floor: 0.5, get: (r) => r.frame.insideMs.median },
  intervalP95: { label: '帧间隔 P95 ms', floor: 1, get: (r) => r.frame.intervalMs.p95 },
  stepMs: { label: '模拟每步耗时 ms', floor: 0.5, get: (r) => r.sim.load?.stepMs ?? null },
  heapMB: { label: 'JS 堆 MB', floor: 20, get: (r) => r.heapMB },
};
const LOAD_STAGES = { 首帧: '首帧', 首份快照: '首份快照' };

function limitOf(runs, metric) {
  const hi = Math.max(...runs);
  if (metric.count) return hi * 1.02;
  return hi + Math.max(Math.max(...runs) - Math.min(...runs), hi * 0.2, metric.floor ?? 0);
}

const opts = { scene: 'demo', runs: '1', port: '', out: '' };
let force = false;
let record = false;
let quick = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const key = argv[i].replace(/^--/, '');
  if (key === 'force') force = true;
  else if (key === 'record') record = true;
  else if (key === 'quick') quick = true;
  else if (key in opts && i + 1 < argv.length) opts[key] = argv[++i];
  else throw new Error(`不认识的参数或缺少值：${argv[i]}`);
}
const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
const sceneNames = opts.scene === 'all' ? Object.keys(baseline.场景) : opts.scene.split(',');
for (const name of sceneNames) if (!baseline.场景[name]) throw new Error(`没有场景 ${name}，可选：${Object.keys(baseline.场景).join('、')}、all`);
const runCount = Number(opts.runs);
if (!Number.isInteger(runCount) || runCount < 1) throw new Error('--runs 要是正整数');
if (quick && record) throw new Error('--quick 不能和 --record 一起用');
if (record && runCount !== 2) throw new Error('--record 要配 --runs 2：基线每个指标记两次测量');

const tmp = mkdtempSync(join(tmpdir(), 'tongtu-perf-check-'));
const outDir = opts.out ? resolve(opts.out) : null;
if (outDir) mkdirSync(outDir, { recursive: true });
let vite = null;
const cleanup = () => {
  vite?.kill();
  rmSync(tmp, { recursive: true, force: true });
};
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));

// 自己起服务器时挑空闲端口，不会连上别人的（可能开着热更新的）开发服务器
const freePort = () => new Promise((done) => {
  const s = createServer();
  s.listen(0, () => {
    const { port: p } = s.address();
    s.close(() => done(String(p)));
  });
});
const port = opts.port || (await freePort());
if (!opts.port) {
  vite = spawn(join(root, 'node_modules/.bin/vite'), ['--port', port, '--strictPort'], { cwd: root, env: { ...process.env, TONGTU_NO_HMR: '1' }, stdio: 'ignore' });
  vite.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.error(`开发服务器退出（${code}），端口 ${port} 可能被占用；换 --port 或先关掉占用的进程`);
      process.exit(2);
    }
  });
}
for (let i = 0; ; i++) {
  if (await fetch(`http://localhost:${port}/`).then((r) => r.ok, () => false)) break;
  if (i > 100) throw new Error(`开发服务器 ${port} 端口 50 秒没起来`);
  await new Promise((r) => setTimeout(r, 500));
}

function runOnce(scene, name, runIndex) {
  const file = join(tmp, `${name}-${runIndex}.json`);
  const steps = quick ? scene.steps.map((s) => ({ ...s, warmupSeconds: 0, seconds: 5, sampleSeconds: 5 })) : scene.steps;
  const args = [join(root, 'scripts/perf-run.mjs'), '--port', port, '--query', scene.query, '--steps', JSON.stringify(steps), '--out', file];
  if (force) args.push('--force');
  return new Promise((done) => {
    const p = spawn(process.execPath, args, { stdio: 'inherit' });
    p.on('close', (code) => {
      if (code !== 0) {
        console.error(`perf-run.mjs 退出码 ${code}`);
        process.exit(code === 3 ? 3 : 2);
      }
      const result = JSON.parse(readFileSync(file, 'utf8'));
      if (outDir) writeFileSync(join(outDir, `${name}-${runIndex}.json`), JSON.stringify(result));
      done(result);
    });
  });
}

// 每个场景的每次测量 → { 步骤名: { 指标: 值 }, 加载: { 阶段: 值 } }
function extract(result) {
  const out = { 步骤: {}, 加载: {}, 环境: { chrome: result.chrome, width: result.environment.width, height: result.environment.height, dpr: result.environment.devicePixelRatio, loadStart: result.loadStart, loadEnd: result.loadEnd } };
  for (const step of result.steps) {
    out.步骤[step.name] = {};
    for (const [key, metric] of Object.entries(METRICS)) out.步骤[step.name][key] = metric.get(step.measure.report);
  }
  for (const stage of Object.keys(LOAD_STAGES)) out.加载[stage] = result.loadMs[LOAD_STAGES[stage]] ?? null;
  return out;
}

const best = (values) => Math.min(...values.filter((v) => v !== null));
const fmt = (v) => (Number.isInteger(v) ? String(v) : v >= 1000 ? v.toFixed(0) : v >= 100 ? v.toFixed(1) : v.toFixed(2));
const lines = [];
let failed = 0;
const recorded = {};

for (const name of sceneNames) {
  const scene = baseline.场景[name];
  const measures = [];
  for (let i = 0; i < runCount; i++) {
    console.log(`量 ${name}（第 ${i + 1}/${runCount} 次）`);
    measures.push(extract(await runOnce(scene, name, i + 1)));
  }
  const env = measures[0].环境;
  if (!baseline.机器.includes(env.chrome.replace('Google Chrome ', ''))) lines.push(`注意：${name} 的浏览器 ${env.chrome} 与基线不同（${baseline.机器}），差异可能来自版本`);
  if (!record && `${env.width}x${env.height}` !== '1280x713') lines.push(`注意：${name} 窗口内部 ${env.width}x${env.height}，基线是 1280x713`);
  lines.push(`场景 ${name}：负载 ${env.loadStart.toFixed(1)} → ${env.loadEnd.toFixed(1)}，${runCount} 次取最好`);
  recorded[name] = { 步骤: {}, 加载: {} };
  for (const step of scene.steps) {
    recorded[name].步骤[step.name] = {};
    for (const [key, metric] of Object.entries(METRICS)) {
      const values = measures.map((m) => m.步骤[step.name][key]);
      if (record) {
        if (values.every((v) => v !== null)) recorded[name].步骤[step.name][key] = values.map((v) => Number(v.toFixed(2)));
        continue;
      }
      const baseRuns = scene.指标[step.name][key];
      if (!baseRuns || values.every((v) => v === null)) continue;
      const value = best(values);
      const limit = limitOf(baseRuns, metric);
      const over = value > limit;
      if (over) failed++;
      lines.push(`  ${over ? '超门槛' : '通过  '}  ${step.name} ${metric.label.padEnd(16)} 量得 ${fmt(value).padStart(9)}  基线 ${baseRuns.map(fmt).join(' / ').padStart(18)}  门槛 ${fmt(limit).padStart(9)}`);
    }
  }
  if (scene.加载) {
    for (const stage of Object.keys(LOAD_STAGES)) {
      const values = measures.map((m) => m.加载[stage]);
      if (record) {
        recorded[name].加载[stage] = values.map((v) => Math.round(v));
        continue;
      }
      if (values.some((v) => v === null)) continue;
      const value = best(values);
      const limit = limitOf(scene.加载[stage], { floor: 50 });
      const over = value > limit;
      if (over) failed++;
      lines.push(`  ${over ? '超门槛' : '通过  '}  加载 ${stage.padEnd(14)} 量得 ${fmt(value).padStart(9)}  基线 ${scene.加载[stage].map(fmt).join(' / ').padStart(18)}  门槛 ${fmt(limit).padStart(9)}`);
    }
  }
  if (record) {
    const first = measures[0].环境;
    baseline.机器 = `${baseline.机器.split('，Google')[0]}，${first.chrome}，窗口内部 ${first.width}x${first.height}，devicePixelRatio ${first.dpr}；量时 1 分钟平均负载 ${Math.min(...measures.map((m) => m.环境.loadStart)).toFixed(1)}～${Math.max(...measures.map((m) => m.环境.loadEnd)).toFixed(1)}`;
    scene.指标 = recorded[name].步骤;
    if (scene.加载) scene.加载 = recorded[name].加载;
  }
}

console.log(`\n${lines.join('\n')}`);
if (record) {
  writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`\n已写入新基线 ${BASELINE}；记得把数值同步进 docs/performance.md`);
  process.exit(0);
}
if (quick) {
  console.log('\n--quick：只验证流程，不判定');
  process.exit(0);
}
console.log(failed === 0 ? '\n全部在门槛内' : `\n${failed} 项超门槛`);
process.exit(failed === 0 ? 0 : 1);
