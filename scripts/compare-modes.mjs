/**
 * 对比打开、关闭行人和自行车：同一场景、同一组种子，在四种组合下各跑一次 scripts/measure.mjs，并行运行，输出对比表。
 * 用法：node scripts/compare-modes.mjs [--scene demo] [--demand 300] [--seeds 1,2,3] [--minutes 10] [--walk 2] [--bike 0.5] [--json]
 * 组合：全关（--pedestrians off --bikes off）、做法A行人（只有横道上按流量生成的行人，步行倍数 0）、只步行、只自行车、都开。每个种子一行，另有各列的三种子合计行（--sum）。
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const raw = { scene: 'demo', demand: '300', seeds: '1,2,3', minutes: '10', walk: '2', bike: '0.5' };
const args = process.argv.slice(2);
let asJson = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--json') asJson = true;
  else if (args[i].startsWith('--') && i + 1 < args.length) raw[args[i].slice(2)] = args[++i];
  else {
    console.error(`参数 ${args[i]} 不认识`);
    process.exit(2);
  }
}

const combos = [
  { name: '全关', extra: ['--pedestrians', 'off', '--bikes', 'off'] },
  { name: '做法A行人', extra: ['--bikes', 'off'] },
  { name: '只步行', extra: ['--bikes', 'off', '--walk', raw.walk] },
  { name: '只自行车', extra: ['--pedestrians', 'off', '--bike', raw.bike] },
  { name: '都开', extra: ['--walk', raw.walk, '--bike', raw.bike] },
];
const measure = fileURLToPath(new URL('./measure.mjs', import.meta.url));
const base = ['--scene', raw.scene, '--demand', raw.demand, '--seeds', raw.seeds, '--minutes', raw.minutes, '--sum'];

function run(c) {
  return new Promise((resolve, reject) => {
    const p = spawn('node', [measure, ...base, ...c.extra]);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => (code === 0 ? resolve(out.split('\n').filter(Boolean).map((l) => JSON.parse(l))) : reject(new Error(err))));
  });
}

const results = await Promise.all(combos.map(run));
if (asJson) {
  console.log(JSON.stringify(combos.map((c, k) => ({ combo: c.name, rows: results[k] }))));
  process.exit(0);
}
const sum = (rows) => rows.find((r) => String(r.seed).includes('+')) ?? rows[0];
const delayAvg = (r) => {
  const d = r.junctionDelay ?? [];
  const n = r.junctionPasses ?? [];
  let t = 0;
  let c = 0;
  d.forEach((x, i) => {
    t += x * (n[i] ?? 0);
    c += n[i] ?? 0;
  });
  return c > 0 ? t / c : 0;
};
const cols = [
  ['机动车完成', (r) => r.completedTrips],
  ['路口平均延误(s)', (r) => delayAvg(r).toFixed(1)],
  ['兜底(含行人/含自行车/只机动车)', (r) => `${r.deadlockBreaks}(${r.deadlockBreaksPedestrians}/${r.deadlockBreaksBikes}/${r.deadlockBreaksVehicles})`],
  ['闯红灯', (r) => r.redLightEntries],
  ['防重叠', (r) => r.antiOverlap],
  ['路口车身相交', (r) => r.bodyOverlapHits],
  ['不变量违反', (r) => r.invariantViolations],
  ['步行完成', (r) => r.walkCompleted ?? '-'],
  ['步行绕行系数', (r) => r.walkDetour ?? '-'],
  ['步行绕行>2占比', (r) => r.walkDetourOver2 ?? '-'],
  ['步行不可达', (r) => r.walkUnreachable ?? '-'],
  ['自行车完成', (r) => r.bikeCompleted ?? '-'],
  ['自行车出发', (r) => r.bikeDeparted ?? '-'],
  ['自行车不可达', (r) => r.bikeUnreachable ?? '-'],
  ['自行车无合适终点', (r) => r.bikeNoDestination ?? '-'],
];
console.log(`场景 ${raw.scene}，${raw.demand} 次/分，种子 ${raw.seeds}（合计行：数量取和、延误取平均），${raw.minutes} 分钟`);
console.log(['组合', ...cols.map((c) => c[0])].join(' | '));
combos.forEach((c, k) => {
  for (const r of results[k]) console.log([`${c.name} 种子${r.seed}`, ...cols.map((x) => x[1](r))].join(' | '));
});
