// 在本机 Google Chrome 里量一个场景的画面性能并把 JSON 写到文件：指标和基线见 docs/performance.md。
//
// 用法（开发服务器要先开好：TONGTU_NO_HMR=1 npx vite --port <端口> --strictPort）：
//   node scripts/perf-run.mjs --query "scene=demo&demand=300" --steps '<JSON 数组>' --out <文件.json> [--port 5173] [--size 1280x800] [--force]
// --steps 的每一项是 src/app/perfAuto.ts 的 PerfStep：{ name, camera?: [x, y, 半径], warmupSeconds?, seconds, sampleSeconds? }。
//
// 做的事：拿全机排队锁（别的 npm test / test:accept / test:perf 排队）；1 分钟平均负载超过核数一半时拒绝开始（--force 忽略）；
// 用独立的临时用户目录开一个 Chrome 窗口，带关闭后台、被遮挡节流的参数，窗口不在最前也按正常帧率出帧；页面量完把结果 POST 回来。
// 结果里记录 Chrome 版本、窗口大小、量前和量后的负载。
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { availableParallelism, loadavg } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { acquire } from './lib/queue-lock.mjs';

// 默认是 macOS 的路径；别的系统用 CHROME_PATH 指定
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BUSY_LOAD_RATIO = 0.5;

const opts = { query: '', steps: '[]', out: '', port: '5173', size: '1280x800' };
let force = false;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const key = args[i].replace(/^--/, '');
  if (key === 'force') force = true;
  else if (key in opts && i + 1 < args.length) opts[key] = args[++i];
  else throw new Error(`不认识的参数或缺少值：${args[i]}`);
}
if (!opts.out) throw new Error('缺少 --out <文件.json>');
const steps = JSON.parse(opts.steps);
const budgetS = steps.reduce((sum, s) => sum + (s.warmupSeconds ?? 0) / 5 + s.seconds + 5, 0) + 120;

const cores = availableParallelism();
const loadStart = loadavg()[0];
if (!force && loadStart > cores * BUSY_LOAD_RATIO) {
  console.error(`机器忙，结果不可信：1 分钟平均负载 ${loadStart.toFixed(1)} > 核数 ${cores} 的 ${BUSY_LOAD_RATIO * 100}%；等空闲后重跑，或加 --force`);
  process.exit(3);
}

const lock = await acquire({ pid: process.pid, cwd: process.cwd(), command: 'perf-run', since: Date.now(), limitS: budgetS }, '拿到锁，开始量');

const version = await new Promise((done) => {
  const p = spawn(CHROME, ['--version']);
  let out = '';
  p.stdout.on('data', (c) => (out += c));
  p.on('close', () => done(out.trim()));
});

const profile = mkdtempSync(join(tmpdir(), 'tongtu-perf-chrome-'));
let chrome = null;
const finish = () => {
  chrome?.kill();
  rmSync(profile, { recursive: true, force: true });
};
process.on('exit', finish);

const result = await new Promise((done, fail) => {
  const server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (req.method !== 'POST') return void res.writeHead(204).end();
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200).end('ok');
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (body.error) fail(new Error(`页面里测量失败：${body.error}`));
      else done(body);
    });
  });
  server.listen(0, '127.0.0.1', () => {
    const recvPort = server.address().port;
    const query = `${opts.query}${opts.query ? '&' : ''}perfAuto=${recvPort}&perfPlan=${encodeURIComponent(JSON.stringify(steps))}`;
    chrome = spawn(CHROME, [
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      `--window-size=${opts.size.replace('x', ',')}`,
      '--new-window',
      `http://localhost:${opts.port}/?${query}`,
    ], { stdio: 'ignore' });
    setTimeout(() => fail(new Error(`超过 ${budgetS} s 没收到结果`)), budgetS * 1000).unref();
  });
});

const loadEnd = loadavg()[0];
const out = { chrome: version, query: opts.query, requestedSize: opts.size, cores, loadStart, loadEnd, ...result };
writeFileSync(resolve(opts.out), JSON.stringify(out));
console.log(`已写入 ${resolve(opts.out)}（负载 ${loadStart.toFixed(1)} → ${loadEnd.toFixed(1)}，${version}）`);
lock.close();
process.exit(0);
