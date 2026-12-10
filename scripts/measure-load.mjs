/**
 * 载入耗时分步计时：把一张路网从读入到能开始模拟的每一步分开计时，可以同时比较几份代码。
 * 步骤和游戏开局一致（src/app/App.ts → World.replace → RoadRenderer.attach/flush → TrafficSim.reset → Worker 里 new Simulation）：
 *   读快照（JSON.parse、RoadNetwork.fromJSON、validateNetwork；只有 demo 有这一步）、
 *   几何（new GeometryCache）、车道图（路段、节点、打包三步）、道路网格（RoadRenderer.flush，在 Node 里只生成顶点数据）、
 *   建模拟（new Simulation，即 Worker 收到 init 后做的事）；
 *   再做一次编辑（从一条路段中点修出 80 m 支路）：规划、画线中再规划（终点挪动后重新规划，缓存是热的）、路网修改加几何增量、网格增量、车道图增量编译加打包、Worker 换图（setGraph）。
 * structuredClone 一步代替 postMessage 的复制（transfer 只免掉类型化数组的复制，其余对象照样序列化）。
 * 每份代码先用 Vite 打包（scripts/bundle-src.mjs），每轮在新 Node 子进程里跑，几份代码轮流跑以抵消机器负载的变化。
 *
 * 用法（在仓库根目录运行；<目录> 是一份代码的仓库根目录，默认当前目录）：
 *   node scripts/measure-load.mjs [目录...] [--scene demo,stress-grid] [--rounds 3] [--profile 函数个数]
 *     --scene     demo（示例城市快照文件）、stress-grid（?stress=grid 的 40 × 40 网格）、stress-traffic（再加 160 个出入口），
 *                 或 scenarios.ts 里的测试场景名；默认 demo,stress-grid
 *     --rounds    每份代码每个场景跑几个子进程（默认 3），每步取中位数
 *     --profile N 再跑一次 CPU 采样，每一步列出自身耗时最多的 N 个函数
 *     --total N   同 --profile，但按含子调用的耗时排（函数在一次采样的调用栈里出现几次都只算一次）
 * 输出：每个场景一张表，每行一步，列为各份代码的中位数（ms），最后一行是总和与 Node 堆增量。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { loadavg } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { bundleAll, srcPath } from './bundle-src.mjs';

const options = { scene: 'demo,stress-grid', rounds: 3, profile: 0, total: 0 };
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
  } else options[a.slice(2)] = a === '--scene' ? args[++i] : Number(args[++i]);
}
if (roots.length === 0) roots.push(process.cwd());
const scenes = options.scene.split(',');

/** 子进程入口：参数是 JSON {scene, profile}，输出一行 JSON {steps: [[名称, ms]], heapMB, top}。 */
function entrySource(root) {
  const src = (p) => srcPath(root, p);
  return `
import { readFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { GeometryCache } from ${src('core/geometry/GeometryCache')};
import { RoadNetwork } from ${src('core/network/RoadNetwork')};
import { validateNetwork } from ${src('core/network/validate')};
import { SCENARIOS, buildGrid, buildScenario, planRoad } from ${src('core/testing/scenarios')};
import { frameAt } from ${src('core/math/curve')};
import { LaneGraphCompiler } from ${src('sim/graph/compile')};
import { buildNodePart } from ${src('sim/graph/nodePart')};
import { packLaneGraph } from ${src('sim/graph/pack')};
import { findBorderNodes } from ${src('sim/graph/border')};
import { DEFAULT_COMPILE_OPTIONS, buildSegmentPart } from ${src('sim/graph/segmentPart')};
import { Simulation } from ${src('sim/engine/Simulation')};
import { STRESS_SIZE, STRESS_SPACING, STRESS_STUB } from ${src('sim/stressScene')};
import { RoadRenderer } from ${src('render/roads/RoadRenderer')};

const { scene, profile, total } = JSON.parse(process.argv[2]);
const steps = [];
let session = null;
const samples = [];
async function step(name, fn) {
  globalThis.gc?.();
  if (session) await session.post('Profiler.start');
  const t = performance.now();
  const r = fn();
  const ms = performance.now() - t;
  if (session) samples.push([name, (await session.post('Profiler.stop')).profile]);
  steps.push([name, ms]);
  return r;
}
if (profile) {
  session = new Session();
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.setSamplingInterval', { interval: 200 });
}
globalThis.gc?.();
const heap0 = process.memoryUsage().heapUsed;

let net;
if (scene === 'demo') {
  const text = readFileSync(${src('core/samples/demoCity.snapshot.json')}, 'utf8');
  const json = await step('读快照：JSON.parse', () => JSON.parse(text));
  net = await step('读快照：RoadNetwork.fromJSON', () => RoadNetwork.fromJSON(json.network));
  await step('读快照：validateNetwork', () => validateNetwork(net));
} else if (scene === 'stress-grid' || scene === 'stress-traffic') {
  net = await step('生成路网：buildGrid', () => {
    const n = new RoadNetwork();
    buildGrid(n, STRESS_SIZE, STRESS_SPACING, 'collector-4', scene === 'stress-traffic' ? STRESS_STUB : 0);
    return n;
  });
} else if (scene in SCENARIOS) {
  net = await step('生成路网：buildScenario', () => buildScenario(scene));
} else {
  throw new Error('未知场景 ' + scene);
}
const cache = await step('几何：new GeometryCache', () => new GeometryCache(net));
// RoadRenderer 只往图层里 add / remove 网格；入口文件在临时目录里解析不到 three，用只记数的替身
const layer = () => ({ add() {}, remove() {} });
const roads = new RoadRenderer({ ground: layer(), segments: layer(), intersections: layer(), markings: layer(), vehicles: layer(), overlay: layer() });
await step('道路网格：RoadRenderer.flush', () => {
  roads.attach(cache, net.ground);
  roads.flush();
});
const segmentParts = new Map();
const nodeParts = new Map();
const segmentIds = net.segmentIds();
const nodeIds = net.nodeIds();
await step('车道图：路段', () => {
  for (const sid of segmentIds) segmentParts.set(sid, buildSegmentPart(net, cache, sid, DEFAULT_COMPILE_OPTIONS));
});
await step('车道图：节点', () => {
  for (const nid of nodeIds) nodeParts.set(nid, buildNodePart(cache, nid, (sid) => segmentParts.get(sid)));
});
const graph = await step('车道图：打包', () => packLaneGraph(segmentIds, segmentParts, nodeIds, nodeParts, findBorderNodes(net, nodeIds)));
await step('建模拟：structuredClone 车道图', () => structuredClone(graph));
const sim = await step('建模拟：new Simulation', () => new Simulation(graph, {}, 1));
const counts = { segments: net.segmentCount, nodes: net.nodeCount, edges: graph.edgeCount, triangles: roads.getStats().triangles };

// 一次编辑：从某条路段中点垂直修出 80 m 的支路（T 形路口，切分原路段），按游戏里的顺序分步计时。
// 编译器先整图编译一次（不计时），之后只重算受影响的路段和节点，和 TrafficSim 一样。
const compiler = new LaneGraphCompiler(net, cache);
compiler.compile();
const splits = [];
net.events.on('change', (e) => {
  for (const x of e.splits) splits.push({ ...x, merge: false });
  for (const x of e.merges) splits.push({ ...x, merge: true });
});
let drawn;
const plan = await step('编辑：规划', () => {
  for (const sid of net.segmentIds()) {
    const c = net.getCurve(sid);
    if (c.length < 60) continue;
    const f = frameAt(c, c.length / 2);
    for (const side of [1, -1]) {
      const end = { x: f.point.x - side * f.tangent.y * 80, y: f.point.y + side * f.tangent.x * 80 };
      const r = planRoad(net, f.point, end, { cs: 'local-2' });
      if (r.ok) {
        drawn = { start: f.point, end, along: f.tangent };
        return r;
      }
    }
  }
  throw new Error('找不到能修支路的路段');
});
// 画线时鼠标每动一下就重新规划一次，规划的缓存（planBase、planPierWorld）是热的：终点沿原路段方向每次挪 0.5 m，取每次的平均
const REPLANS = 10;
await step('编辑：画线中再规划（每次）', () => {
  for (let k = 1; k <= REPLANS; k++) {
    const end = { x: drawn.end.x + drawn.along.x * 0.5 * k, y: drawn.end.y + drawn.along.y * 0.5 * k };
    planRoad(net, drawn.start, end, { cs: 'local-2' });
  }
});
steps[steps.length - 1][1] /= REPLANS;
await step('编辑：路网修改 + 几何增量', () => net.applyChangeset(plan.changeset, 'forward'));
await step('编辑：道路网格增量', () => roads.flush());
const graph2 = await step('编辑：车道图增量编译 + 打包', () => compiler.compile());
await step('编辑：structuredClone 车道图', () => structuredClone(graph2));
await step('编辑：Simulation.setGraph', () => sim.setGraph(graph2, splits));
globalThis.gc?.();
const heapMB = (process.memoryUsage().heapUsed - heap0) / 2 ** 20;

/** 每一步按函数汇总耗时，取前 profile 个；total 为真时含子调用（沿调用栈往上，每个函数每次采样只算一次）。 */
function top(p) {
  const byId = new Map(p.nodes.map((nd) => [nd.id, nd]));
  const parent = new Map();
  for (const nd of p.nodes) for (const c of nd.children ?? []) parent.set(c, nd.id);
  const keyOf = (f) => {
    if (f.url.startsWith('node:') || f.functionName === '(idle)' || f.functionName === '(program)' || f.functionName === '(root)') return null;
    const at = f.url.includes('/out/') ? f.url.slice(f.url.indexOf('/out/') + 5) : f.url.split('/').pop();
    return (f.functionName || '(匿名)') + '  ' + at + (f.url ? ':' + (f.lineNumber + 1) : '');
  };
  const acc = new Map();
  for (let i = 0; i < p.samples.length; i++) {
    const keys = new Set();
    for (let id = p.samples[i]; id !== undefined; id = total ? parent.get(id) : undefined) {
      const k = keyOf(byId.get(id).callFrame);
      if (k) keys.add(k);
    }
    for (const k of keys) acc.set(k, (acc.get(k) ?? 0) + p.timeDeltas[i] / 1000);
  }
  return [...acc].sort((a, b) => b[1] - a[1]).slice(0, profile);
}
process.stdout.write(JSON.stringify({ steps, heapMB, counts, top: samples.map(([n, p]) => [n, top(p)]) }));
`;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const names = roots.map((r) => basename(r));
const { files, cleanup } = await bundleAll(roots, entrySource, 'load', true);

function run(file, scene, profile, total = false) {
  const r = spawnSync(process.execPath, ['--expose-gc', '--max-old-space-size=8192', file, JSON.stringify({ scene, profile, total })], {
    encoding: 'utf8',
    maxBuffer: 1 << 30,
  });
  if (r.status !== 0) throw new Error(`子进程失败：${r.stderr}`);
  return JSON.parse(r.stdout);
}

try {
  console.log(`平均负载（开始时）：${loadavg().map((x) => x.toFixed(1)).join(' / ')}`);
  for (const scene of scenes) {
    const results = roots.map(() => []);
    for (let r = 0; r < options.rounds; r++) {
      for (let k = 0; k < roots.length; k++) {
        const i = (k + r) % roots.length;
        results[i].push(run(files[i], scene, 0));
      }
    }
    const c = results[0][0].counts;
    console.log(`\n${scene}：路段 ${c.segments}，节点 ${c.nodes}，车道图的边 ${c.edges}，道路三角形 ${c.triangles}`);
    console.log(['步骤', ...names].join('\t'));
    const stepNames = results[0][0].steps.map(([n]) => n);
    const totals = roots.map(() => 0);
    for (const [s, name] of stepNames.entries()) {
      const cols = results.map((rs, i) => {
        const m = median(rs.map((x) => x.steps[s][1]));
        totals[i] += m;
        return m.toFixed(0);
      });
      console.log([name, ...cols].join('\t'));
    }
    console.log(['合计', ...totals.map((t) => t.toFixed(0))].join('\t'));
    console.log(['堆增量 MB', ...results.map((rs) => median(rs.map((x) => x.heapMB)).toFixed(0))].join('\t'));
    for (const [n, total] of [[options.profile, false], [options.total, true]]) {
      if (n <= 0) continue;
      for (const [i, f] of files.entries()) {
        const res = run(f, scene, n, total);
        console.log(`\n${scene} · ${names[i]} 的 CPU 采样（每步${total ? '含子调用' : '自身'}耗时最多的函数，ms）`);
        for (const [stepName, rows] of res.top) {
          console.log(`  ${stepName}`);
          for (const [k, ms] of rows) console.log(`    ${ms.toFixed(1)}\t${k}`);
        }
      }
    }
  }
  console.log(`\n平均负载（结束时）：${loadavg().map((x) => x.toFixed(1)).join(' / ')}`);
} finally {
  cleanup();
}
