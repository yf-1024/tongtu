/**
 * 车道图全量编译的计时、CPU 采样和结果哈希，可以同时比较几份代码（例如用 git worktree 检出的旧提交）。
 *
 * Vitest 的测试跑在 worker 线程里，node --cpu-prof 采不到编译代码，所以这里先用 Vite 把各份代码的
 * src/ 打包（保留模块划分，采样结果能对应到源文件），每次测量都在一个新的 Node 子进程里运行，
 * 多份代码轮流测，抵消机器负载随时间的变化。网格和计时方法与 src/sim/graph/perf.test.ts 相同：
 * 40 × 40 网格，第一次编译作预热，之后每次计时前先做完整的垃圾回收。
 *
 * 用法（在仓库根目录运行；<目录> 是一份代码的仓库根目录，默认当前目录）：
 *   node scripts/profile-compile.mjs time [目录...] [--rounds 6] [--runs 5] [--n 40]
 *       每轮依次在每份代码上跑一个子进程，各编译 runs 次；打印每轮中位数、平均负载和总中位数，
 *       再把路段、节点、打包三步分开计时
 *   node scripts/profile-compile.mjs profile [目录...] [--runs 10] [--top 40] [--n 40]
 *       CPU 采样 runs 次编译（不含预热），按函数汇总自身耗时，多份代码时并排列出差值
 *   node scripts/profile-compile.mjs hash [目录...] [--n 40]
 *       网格和所有测试场景（M4 起再加让行标志变体）的编译结果逐字段哈希，
 *       用来确认改动没有改变编译结果
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const mode = args[0];
if (!['time', 'profile', 'hash'].includes(mode)) {
  console.error('用法：node scripts/profile-compile.mjs time|profile|hash [目录...] [--rounds N] [--runs N] [--top N] [--n N] [--out 目录]');
  process.exit(1);
}
const options = { rounds: 6, runs: mode === 'profile' ? 10 : 5, top: 40, n: 40, out: '' };
const roots = [];
for (let i = 1; i < args.length; i++) {
  const a = args[i];
  if (a === '--out') options.out = resolve(args[++i]);
  else if (a.startsWith('--')) options[a.slice(2)] = Number(args[++i]);
  else roots.push(resolve(a));
}
if (roots.length === 0) roots.push(process.cwd());

/** 子进程里运行的代码。imports 用绝对路径指向那份代码的 src/。 */
function entrySource(root) {
  const src = (p) => JSON.stringify(join(root, 'src', p));
  // 路口控制（M4 起）的修改操作：有的话，hash 模式再给每个场景加上让行标志变体
  const controlOps = existsSync(join(root, 'src/core/network/controlOperations.ts'));
  return `
import { createHash } from 'node:crypto';
import { Session } from 'node:inspector/promises';
import { loadavg } from 'node:os';
import { GeometryCache } from ${src('core/geometry/GeometryCache')};
import { RoadNetwork } from ${src('core/network/RoadNetwork')};
import { SCENARIOS, buildGrid, buildScenario } from ${src('core/testing/scenarios')};
import { compileLaneGraph } from ${src('sim/graph/compile')};
import { buildNodePart } from ${src('sim/graph/nodePart')};
import { packLaneGraph } from ${src('sim/graph/pack')};
import { findBorderNodes } from ${src('sim/graph/border')};
import { buildSegmentPart } from ${src('sim/graph/segmentPart')};
${controlOps ? `import { planSetApproachSign } from ${src('core/network/controlOperations')};` : ''}

const [mode, runs, n] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4])];
const gc = globalThis.gc;
if (typeof gc !== 'function') throw new Error('要用 --expose-gc 运行');

function grid() {
  const net = new RoadNetwork();
  buildGrid(net, n, 100);
  return { net, cache: new GeometryCache(net) };
}

function hashGraph(g) {
  const h = createHash('sha256');
  for (const k of Object.keys(g).sort()) {
    const x = g[k];
    h.update(k + ':');
    if (ArrayBuffer.isView(x)) h.update(x.constructor.name).update(new Uint8Array(x.buffer, x.byteOffset, x.byteLength));
    else h.update(JSON.stringify(x, (_, v) => (Object.is(v, -0) ? '-0' : typeof v === 'number' && !Number.isFinite(v) ? String(v) : v)));
  }
  return h.digest('hex').slice(0, 16);
}

/** 每个 ≥ 3 臂的路口：前两个进口设停车让行、减速让行（信号路口拒绝，跳过）。 */
function variants(hashes) {
  for (const name of Object.keys(SCENARIOS)) {
    const signed = buildScenario(name);
    let signs = 0;
    const geo = new GeometryCache(signed);
    for (const nid of geo.nodeIds()) {
      const arms = geo.getJunction(nid).arms;
      if (arms.length < 3) continue;
      arms.slice(0, 2).forEach((arm, i) => {
        const r = planSetApproachSign(signed, nid, arm.segmentId, i === 0 ? 'stop' : 'yield');
        if (r.ok) (signed.applyChangeset(r.changeset, 'forward'), signs++);
      });
    }
    geo.dispose();
    if (signs > 0) hashes[name + '（让行标志 ' + signs + ' 个）'] = hashGraph(compileLaneGraph(signed, new GeometryCache(signed)));
  }
}

const out = { loadavg: loadavg() };
if (mode === 'hash') {
  const { net, cache } = grid();
  const g = compileLaneGraph(net, cache);
  out.hashes = { grid: hashGraph(g) + ' 边 ' + g.edgeCount + ' 冲突 ' + g.conflictCount };
  for (const name of Object.keys(SCENARIOS)) {
    const s = buildScenario(name);
    out.hashes[name] = hashGraph(compileLaneGraph(s, new GeometryCache(s)));
  }
  ${controlOps ? 'variants(out.hashes);' : ''}
} else {
  const { net, cache } = grid();
  gc();
  out.heapMB = process.memoryUsage().heapUsed / 2 ** 20;
  let t = performance.now();
  compileLaneGraph(net, cache);
  out.coldMs = performance.now() - t;
  const session = mode === 'profile' ? new Session() : null;
  if (session) {
    session.connect();
    await session.post('Profiler.enable');
    await session.post('Profiler.setSamplingInterval', { interval: 100 });
  }
  out.times = [];
  for (let k = 0; k < runs; k++) {
    gc();
    if (session) await session.post('Profiler.start');
    t = performance.now();
    compileLaneGraph(net, cache);
    out.times.push(performance.now() - t);
    // 只采编译本身：gc() 和计时之外的部分不进采样
    if (session) {
      const { profile } = await session.post('Profiler.stop');
      out.profiles ??= [];
      out.profiles.push(profile);
    }
  }
  if (mode === 'time') {
    // 按 compileLaneGraph 的三步分开计时：路段、节点、打包。单独跑，不影响上面与性能测试同口径的整体计时
    out.phases = { segments: [], nodes: [], pack: [] };
    for (let k = 0; k < runs; k++) {
      gc();
      const segmentParts = new Map();
      const nodeParts = new Map();
      const segmentIds = net.segmentIds();
      const nodeIds = net.nodeIds();
      const t0 = performance.now();
      for (const sid of segmentIds) segmentParts.set(sid, buildSegmentPart(net, cache, sid));
      const t1 = performance.now();
      for (const nid of nodeIds) nodeParts.set(nid, buildNodePart(cache, nid, (sid) => segmentParts.get(sid)));
      const t2 = performance.now();
      packLaneGraph(segmentIds, segmentParts, nodeIds, nodeParts, findBorderNodes(net, nodeIds));
      const t3 = performance.now();
      out.phases.segments.push(t1 - t0);
      out.phases.nodes.push(t2 - t1);
      out.phases.pack.push(t3 - t2);
    }
  }
}
process.stdout.write(JSON.stringify(out));
`;
}

/** 打包一份代码，返回子进程入口文件。 */
async function bundle(root, dir) {
  const { build } = await import(join(root, 'node_modules/vite/dist/node/index.js'));
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, 'entry.ts');
  writeFileSync(entry, entrySource(root));
  const outDir = join(dir, 'out');
  const result = await build({
    configFile: false,
    root,
    logLevel: 'silent',
    build: {
      ssr: entry,
      outDir,
      emptyOutDir: true,
      minify: false,
      rollupOptions: { output: { format: 'es', preserveModules: true, preserveModulesRoot: root, entryFileNames: '[name].mjs' } },
    },
  });
  const chunk = [result].flat()[0].output.find((c) => c.type === 'chunk' && c.isEntry);
  return join(outDir, chunk.fileName);
}

function runChild(file, runs) {
  const r = spawnSync(process.execPath, ['--expose-gc', file, mode, String(runs), String(options.n)], {
    encoding: 'utf8',
    maxBuffer: 1 << 30,
  });
  if (r.status !== 0) throw new Error(`子进程失败：${r.stderr}`);
  return JSON.parse(r.stdout);
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const fmt = (xs, d = 0) => xs.map((x) => x.toFixed(d)).join(' / ');
const label = (root) => basename(root);

/** 把一份采样按函数（模块路径 + 函数名）汇总自身耗时，单位毫秒。 */
function selfTimes(profile, acc) {
  const byId = new Map(profile.nodes.map((nd) => [nd.id, nd]));
  for (let i = 0; i < profile.samples.length; i++) {
    const nd = byId.get(profile.samples[i]);
    const f = nd.callFrame;
    // 采样器自己的调用和空闲不算编译
    if (f.url.startsWith('node:') || f.functionName === '(idle)' || f.functionName === '(program)') continue;
    const at = f.url.includes('/out/') ? f.url.slice(f.url.indexOf('/out/') + 5) : f.url ? basename(f.url) : '';
    const key = `${f.functionName || '(匿名)'}  ${at}${f.url ? `:${f.lineNumber + 1}:${f.columnNumber + 1}` : ''}`;
    acc.set(key, (acc.get(key) ?? 0) + profile.timeDeltas[i] / 1000);
  }
}

// --out 给出目录时打包结果留在那里，可以对照采样结果里的行号看打包后的代码
const work = options.out || mkdtempSync(join(tmpdir(), 'tongtu-compile-'));
try {
  const files = [];
  for (const [i, root] of roots.entries()) {
    const dir = join(work, String(i));
    files.push(await bundle(root, dir));
  }
  const names = roots.map(label);

  if (mode === 'hash') {
    const results = files.map((f) => runChild(f, 0).hashes);
    for (const key of new Set(results.flatMap((r) => Object.keys(r)))) {
      const vals = results.map((r) => r[key] ?? '（没有）');
      const same = vals.every((v) => v === vals[0]);
      console.log(`${same ? '相同' : '不同'}  ${key}: ${vals.join('  |  ')}`);
    }
  } else if (mode === 'time') {
    const all = roots.map(() => []);
    const phases = roots.map(() => ({ segments: [], nodes: [], pack: [] }));
    for (let r = 0; r < options.rounds; r++) {
      // 每轮换一个起始顺序，避免总是同一份代码先测
      const order = roots.map((_, i) => (i + r) % roots.length);
      for (const i of order) {
        const res = runChild(files[i], options.runs);
        all[i].push(...res.times);
        for (const k of Object.keys(phases[i])) phases[i][k].push(...res.phases[k]);
        console.log(
          `第 ${r + 1} 轮 ${names[i]}：负载 ${fmt(res.loadavg, 1)}；编译前的堆 ${res.heapMB.toFixed(0)} MB；第一次 ${res.coldMs.toFixed(0)} ms；之后 ${fmt(res.times)} ms，中位数 ${median(res.times).toFixed(0)} ms`,
        );
      }
    }
    console.log(`\n平均负载（结束时）：${fmt(loadavg(), 1)}`);
    for (const [i, xs] of all.entries()) {
      const p = phases[i];
      console.log(
        `${names[i]}：${xs.length} 次，中位数 ${median(xs).toFixed(1)} ms，最小 ${Math.min(...xs).toFixed(1)} ms；` +
          `分步中位数：路段 ${median(p.segments).toFixed(1)}，节点 ${median(p.nodes).toFixed(1)}，打包 ${median(p.pack).toFixed(1)} ms`,
      );
    }
  } else {
    const tables = [];
    for (const [i, f] of files.entries()) {
      const res = runChild(f, options.runs);
      const acc = new Map();
      for (const p of res.profiles) selfTimes(p, acc);
      for (const [k, v] of acc) acc.set(k, v / res.profiles.length);
      tables.push(acc);
      console.log(`${names[i]}：负载 ${fmt(res.loadavg, 1)}；编译 ${fmt(res.times)} ms，中位数 ${median(res.times).toFixed(0)} ms`);
    }
    // 有名字的函数按函数名和模块文件对齐（行号在两份代码之间会变）；匿名函数只能按位置区分，不对齐
    const strip = (k) => (k.startsWith('(匿名)') ? k : k.replace(/:\d+:\d+$/, ''));
    const merged = new Map();
    tables.forEach((t, i) => {
      for (const [k, v] of t) {
        const row = merged.get(strip(k)) ?? { key: k, ms: roots.map(() => 0) };
        row.ms[i] += v;
        merged.set(strip(k), row);
      }
    });
    const rows = [...merged.values()];
    const last = roots.length - 1;
    const score = (r) => (roots.length > 1 ? Math.abs(r.ms[last] - r.ms[0]) : r.ms[0]);
    rows.sort((a, b) => score(b) - score(a));
    console.log(`\n每次编译的自身耗时（ms，${options.runs} 次平均）${roots.length > 1 ? '，按最后一份与第一份之差排序' : ''}`);
    console.log([...names, roots.length > 1 ? '差' : '', '函数'].join('\t'));
    for (const r of rows.slice(0, options.top)) {
      const cols = r.ms.map((x) => x.toFixed(2));
      if (roots.length > 1) cols.push((r.ms[last] - r.ms[0]).toFixed(2));
      console.log([...cols, r.key].join('\t'));
    }
    const totals = roots.map((_, i) => rows.reduce((s, r) => s + r.ms[i], 0));
    console.log(`合计\t${totals.map((x) => x.toFixed(1)).join('\t')}`);
  }
} finally {
  if (!options.out) rmSync(work, { recursive: true, force: true });
}
