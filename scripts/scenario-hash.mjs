/**
 * 全部测试场景的几何、车道图、模拟状态哈希，可以同时比较几份代码（例如主目录和执行者的 worktree）。
 * 用来确认"没有接缝的场景结果逐位不变"一类的验收条件，执行者不用各自重写比较脚本。
 *
 * 先用 Vite 把各份代码的 src/ 打包（保留模块划分），再在新的 Node 子进程里运行（scripts/bundle-src.mjs），
 * 所以比较的是同样打包方式的代码，两份代码的模块缓存互不干扰。
 * 每份代码打包一次，任务（一个场景的几何、车道图和全部模拟；示例城市 demo 的每次模拟单独成任务）
 * 放进一个任务池，由多个子进程并行运行；结果按任务原来的顺序拼接，输出与串行运行逐位一致。
 *
 * 用法（在仓库根目录运行；<目录> 是一份代码的仓库根目录，默认当前目录）：
 *   node scripts/scenario-hash.mjs [目录...] [选项]
 *     --scenes a,b,c   只算这些场景（默认 scenarios.ts 里的全部场景）
 *     --demand 60,300  每分钟出行次数（默认 60 和 300）
 *     --seeds 1        随机种子（默认 1；示例城市 demo 默认 1,2,3）
 *     --minutes 10     模拟时长（默认 10 分钟）
 *     --signals both   on / off / both（默认 both：自动装灯和关掉各跑一次）
 *     --pedestrians off  不考虑行人（同 URL 参数 ?pedestrians=off）；不写时考虑。没有这个开关的代码忽略它
 *     --bikes off      不考虑自行车（同 URL 参数 ?bikes=off，车道图不编进自行车边）；不写时考虑。没有这个开关的代码忽略它
 *     --display        模拟哈希也算只用于显示的状态（横向偏移），默认不算
 *     --no-sim         只算几何和车道图
 *     --jobs N         同时运行的子进程数（默认 CPU 核数减 2，至少 1）；不影响结果，也不进缓存键
 *     --timing         在标准错误输出里打印每个任务的耗时
 * 输出：每个场景一行几何哈希、一行车道图哈希，每种模拟设置一行状态哈希和几项统计；
 * 给了两份以上代码时，每行标"相同 / 不同"，最后汇总不同的行。
 *
 * 缓存：某份代码在 git 里没有未提交改动（含未跟踪文件）时，结果按"HEAD 提交 + 选项 + 本脚本内容"
 * 存进系统临时目录，之后同一提交、同样选项直接读缓存（输出里标"来自缓存"）。有未提交改动的不用缓存。
 *   --no-cache  不读缓存，也不写缓存
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { bundleAll, srcPath } from './bundle-src.mjs';

const args = process.argv.slice(2);
const options = { scenes: '', demand: '60,300', seeds: '', minutes: 10, signals: 'both', pedestrians: 'on', bikes: 'on', display: false, sim: true };
// 不影响结果的选项：不进缓存键
let useCache = true;
let jobs = Math.max(1, availableParallelism() - 2);
let timing = false;
const roots = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--display') options.display = true;
  else if (a === '--no-sim') options.sim = false;
  else if (a === '--no-cache') useCache = false;
  else if (a === '--timing') timing = true;
  else if (a === '--jobs') jobs = Math.max(1, Number(args[++i]));
  else if (a.startsWith('--')) options[a.slice(2)] = args[++i];
  else roots.push(resolve(a));
}
if (roots.length === 0) roots.push(process.cwd());

/** 子进程里运行的代码。imports 用绝对路径指向那份代码的 src/。 */
function entrySource(root) {
  const src = (p) => srcPath(root, p);
  // 比较的另一份代码可能是没有 syncNetworkParcels 的旧版本
  const hasSync = existsSync(join(root, 'src/sim/parcelDoorSync.ts')) && readFileSync(join(root, 'src/sim/parcelDoorSync.ts'), 'utf8').includes('syncNetworkParcels');
  return `
import { createHash } from 'node:crypto';
import { GeometryCache } from ${src('core/geometry/GeometryCache')};
import * as geometryConstants from ${src('core/geometry/constants')};
import { SCENARIOS, buildScenario } from ${src('core/testing/scenarios')};
import { compileLaneGraph } from ${src('sim/graph/compile')};
import { Simulation } from ${src('sim/engine/Simulation')};
${hasSync ? `import { syncNetworkParcels } from ${src('sim/parcelDoorSync')};` : '// 这份代码还没有地块出行同步，按出入口随机出车'}

const opt = JSON.parse(process.argv[2]);
// 用命名空间导入：比较的另一份代码可能还没有这个开关
if (opt.pedestrians === 'off' && geometryConstants.pedestrianSetting) geometryConstants.pedestrianSetting.enabled = false;
// 值为 null 的字段不算：几何类型新加一个默认为 null 的字段时，没用到它的场景哈希不变
const replacer = (_, v) => (v === null ? undefined : Object.is(v, -0) ? '-0' : typeof v === 'number' && !Number.isFinite(v) ? String(v) : v);
const short = (h) => h.digest('hex').slice(0, 16);

function hashGeometry(net, cache) {
  const h = createHash('sha256');
  for (const id of [...net.segmentIds()].sort((a, b) => a - b)) h.update(JSON.stringify(cache.getSegment(id) ?? null, replacer));
  for (const id of [...net.nodeIds()].sort((a, b) => a - b)) h.update(JSON.stringify(cache.getJunction(id) ?? null, replacer));
  return short(h);
}

function hashGraph(g) {
  const h = createHash('sha256');
  for (const k of Object.keys(g).sort()) {
    const x = g[k];
    h.update(k + ':');
    if (ArrayBuffer.isView(x)) h.update(new Uint8Array(x.buffer, x.byteOffset, x.byteLength));
    else h.update(JSON.stringify(x, replacer) ?? 'undefined');
  }
  return short(h);
}

/** 存活车辆按槽位的状态和几项统计。横向偏移只用于显示，默认不算（改画面的任务不应让它算作模拟结果变了）。 */
function hashSim(sim) {
  const h = createHash('sha256');
  const st = sim.engine.store;
  const fields = ['id', 'edge', 's', 'v', 'dest', 'origin', 'flags', 'routeStart', 'routeLength', 'cursor'];
  if (opt.display) fields.push('lateralOffset');
  const buf = new Float64Array(fields.length + 1);
  for (let i = 0; i < st.highWater; i++) {
    if (!st.alive[i]) continue;
    buf[0] = i;
    fields.forEach((f, k) => (buf[k + 1] = st[f] ? st[f][i] : NaN));
    h.update(new Uint8Array(buf.buffer));
  }
  const s = sim.stats();
  h.update(JSON.stringify([s.completedTrips, s.reroutes, s.unroutable, s.laneChanges, s.queued, s.wrongLaneReroutes], replacer));
  return { hash: short(h), stats: s };
}

// argv[3] 是一个任务：{ kind: 'list' } 列出全部场景名；{ name, items } 对场景 name 依次算 items，同一任务内共用场景和车道图。
// item：{ kind: 'static' } 算几何和车道图；{ kind: 'sim', demand, seed, autoSignals } 算一次模拟
const job = JSON.parse(process.argv[3]);
const out = [];
if (job.kind === 'list') {
  out.push(...Object.keys(SCENARIOS));
} else {
  const net = buildScenario(job.name);
  const cache = new GeometryCache(net);
  let graph = null;
  // 没有编译选项的代码忽略第三个参数
  const getGraph = () => (graph ??= compileLaneGraph(net, cache, { bikes: opt.bikes !== 'off' }));
  for (const item of job.items) {
    if (item.kind === 'static') {
      out.push({ key: job.name + ' 几何', value: hashGeometry(net, cache), info: '' });
      out.push({ key: job.name + ' 车道图', value: hashGraph(getGraph()), info: '' });
    } else {
      const { demand, seed, autoSignals } = item;
      const sim = new Simulation(getGraph(), { demandPerMinute: demand, autoSignals, pedestrians: opt.pedestrians !== 'off' }, seed);
      ${hasSync ? 'syncNetworkParcels(sim, net, cache);' : ''}
      const steps = Math.round(opt.minutes * 600);
      for (let k = 0; k < steps; k++) sim.step();
      const { hash, stats: s } = hashSim(sim);
      out.push({
        key: job.name + ' 模拟 ' + demand + '/分 种子' + seed + (autoSignals ? ' 装灯' : ' 无灯'),
        value: hash,
        info: '完成 ' + s.completedTrips + '，走错车道 ' + s.wrongLaneReroutes + '，不可达 ' + s.unroutable + '，防重叠 ' + s.antiOverlap,
      });
    }
  }
}
process.stdout.write(JSON.stringify(out));
`;
}

const git = (root, ...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8' });
const scriptText = readFileSync(new URL(import.meta.url), 'utf8');
const cacheDir = join(tmpdir(), 'tongtu-scenario-hash-cache');

/** 没有未提交改动时返回缓存文件路径，否则 null。 */
function cacheFileFor(root) {
  if (!useCache) return null;
  const head = git(root, 'rev-parse', 'HEAD');
  const status = git(root, 'status', '--porcelain');
  if (head.status !== 0 || status.status !== 0 || status.stdout.trim() !== '') return null;
  const key = createHash('sha256').update(head.stdout.trim() + '\n' + JSON.stringify(options) + '\n' + scriptText).digest('hex').slice(0, 24);
  return join(cacheDir, key + '.json');
}

/** 在子进程里跑一个任务，返回它的输出（JSON）和耗时（毫秒）。 */
function runJob(file, job) {
  return new Promise((resolveJob, reject) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [file, JSON.stringify(options), JSON.stringify(job)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolveJob({ rows: JSON.parse(stdout), ms: Date.now() - t0 }) : reject(new Error(`任务 ${JSON.stringify(job)} 运行失败：${stderr}`))));
  });
}

/**
 * 一份代码要算的任务，按输出顺序排列。每个场景先几何和车道图，再按出行量、种子、信号设置的顺序排模拟。
 * 每个任务是一个子进程，启动和编译车道图有固定开销，所以一个场景的全部项放进一个任务；
 * 只有最慢的场景 demo 把每次模拟拆成单独的任务。
 */
function jobsFor(sceneNames) {
  const list = [];
  for (const name of sceneNames) {
    const items = [{ kind: 'static' }];
    if (options.sim) {
      const seeds = options.seeds ? options.seeds.split(',').map(Number) : name === 'demo' ? [1, 2, 3] : [1];
      const signalSets = options.signals === 'both' ? [true, false] : [options.signals === 'on'];
      for (const demand of options.demand.split(',').map(Number)) {
        for (const seed of seeds) for (const autoSignals of signalSets) items.push({ kind: 'sim', demand, seed, autoSignals });
      }
    }
    if (name === 'demo') for (const item of items) list.push({ name, items: [item], weight: item.demand ?? 0 });
    else list.push({ name, items, weight: items.length });
  }
  return list;
}

/** 各份代码的输出（JSON 数组字符串，行顺序与单进程串行时一致）。所有份的任务放进同一个池子，最多同时跑 jobs 个子进程。 */
async function computeAll(codeRoots) {
  const { files, cleanup } = await bundleAll(codeRoots, entrySource, 'hash');
  try {
    const sceneNames = options.scenes ? options.scenes.split(',') : (await runJob(files[0], { kind: 'list' })).rows;
    const tasks = [];
    codeRoots.forEach((_, r) => jobsFor(sceneNames).forEach((job, order) => tasks.push({ r, order, job })));
    const done = codeRoots.map(() => []);
    // 慢的先开始：demo 出行量大的模拟和包含模拟项多的场景在前，总耗时由最慢的单个任务决定
    const queue = [...tasks].sort((x, y) => y.job.weight - x.job.weight);
    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const t = queue[next++];
        const res = await runJob(files[t.r], t.job);
        done[t.r][t.order] = res.rows;
        if (timing) console.error(`耗时 ${String(res.ms).padStart(6)} ms  ${basename(codeRoots[t.r])}  ${t.job.items.length === 1 && t.job.name === 'demo' ? res.rows[res.rows.length - 1].key : t.job.name + `（${t.job.items.length} 项）`}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, worker));
    return done.map((rowsByJob) => JSON.stringify(rowsByJob.flat()));
  } finally {
    cleanup();
  }
}

const cacheFiles = roots.map(cacheFileFor);
const outputs = roots.map((_, i) => (cacheFiles[i] && existsSync(cacheFiles[i]) ? readFileSync(cacheFiles[i], 'utf8') : null));
const fromCache = outputs.map((o) => o !== null);
const missing = roots.map((_, i) => i).filter((i) => !fromCache[i]);
if (missing.length) {
  const fresh = await computeAll(missing.map((i) => roots[i]));
  missing.forEach((i, k) => {
    outputs[i] = fresh[k];
    if (cacheFiles[i]) {
      mkdirSync(cacheDir, { recursive: true });
      // 先写临时文件再改名：多个脚本同时写同一个缓存时，读到的永远是完整内容
      const tmp = `${cacheFiles[i]}.${process.pid}.tmp`;
      writeFileSync(tmp, fresh[k]);
      renameSync(tmp, cacheFiles[i]);
    }
  });
}
roots.forEach((r, i) => console.error(`${basename(r)}：${fromCache[i] ? '来自缓存' : cacheFiles[i] ? '重新计算，已写入缓存' : '重新计算（有未提交改动或 --no-cache，不用缓存）'}`));
const results = outputs.map((o) => new Map(JSON.parse(o).map((x) => [x.key, x])));
const names = roots.map((r) => basename(r));
const keys = [...new Set(results.flatMap((m) => [...m.keys()]))];
const differ = [];
for (const key of keys) {
  const rows = results.map((m) => m.get(key));
  const vals = rows.map((x) => x?.value ?? '（没有）');
  const same = vals.every((v) => v === vals[0]);
  if (!same) differ.push(key);
  const tag = roots.length > 1 ? (same ? '相同  ' : '不同  ') : '';
  const info = rows.map((x, i) => (x?.info ? (roots.length > 1 ? `${names[i]}：` : '') + x.info : '')).filter(Boolean).join('  |  ');
  console.log(`${tag}${key}  ${vals.join('  |  ')}${info ? '  ' + info : ''}`);
}
if (roots.length > 1) console.log(`\n不同的行 ${differ.length} 条${differ.length ? '：\n  ' + differ.join('\n  ') : ''}`);
