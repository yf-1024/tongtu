#!/usr/bin/env node
// scripts/test-queue.mjs 的自检，改了排队脚本后手动跑：node scripts/test-queue-selftest.mjs，约 10 s。
// 用单独的锁路径和假的子进程代替 vitest，不影响正在排队的检查。不放进 npm test：要同时起十几个进程并依赖计时，
// 和并行跑的测试文件一起跑时结果不稳。
//   1. 抢锁：几轮里各同时启动多个排队者，全部以 0 退出，持有期间互不重叠。
//   2. 时限：持有者的子进程连同它派生的进程一起死循环，超过时限后被结束，排队脚本以 124 退出；
//      之后排着的排队者拿到锁正常跑完。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const QUEUE = fileURLToPath(new URL('./test-queue.mjs', import.meta.url));

// 作为假的 vitest 被排队脚本启动
if (process.argv[2] === 'hold') {
  // 持有一段时间，记下开始和结束时刻
  const [, , , ms, log] = process.argv;
  const start = Date.now();
  setTimeout(() => {
    fs.appendFileSync(log, `${start} ${Date.now()}\n`);
  }, Number(ms));
} else if (process.argv[2] === 'hang') {
  // 派生一个同样死循环的进程（模拟 vitest 的工作进程），记下它的进程号，然后自己也死循环
  const worker = spawn(process.execPath, [SELF, 'spin'], { stdio: 'ignore' });
  fs.writeFileSync(process.argv[3], String(worker.pid));
  setTimeout(() => {
    for (;;) {}
  }, 100);
} else if (process.argv[2] === 'spin') {
  for (;;) {}
} else {
  await main();
}

function runQueue(env, args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [QUEUE, ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('exit', (code) => resolve({ code, out }));
  });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tongtu-test-queue-selftest-'));
  // Unix 域套接字路径长度有上限（macOS 104 字节），不放进可能很长的 TMPDIR
  const lock = process.platform === 'win32'
    ? `\\\\?\\pipe\\tongtu-test-queue-selftest-${process.pid}`
    : `/tmp/tongtu-test-queue-selftest-${process.pid}.sock`;
  const env = { TONGTU_TEST_QUEUE_LOCK: lock, TONGTU_TEST_QUEUE_CHILD: SELF };
  let failed = false;
  const fail = (msg) => {
    failed = true;
    console.error(`失败：${msg}`);
  };

  // 1. 抢锁
  const log = path.join(dir, 'hold.log');
  const ROUNDS = 10;
  const RACERS = 5;
  for (let round = 0; round < ROUNDS; round++) {
    const results = await Promise.all(Array.from({ length: RACERS }, () => runQueue(env, ['hold', '50', log])));
    for (const r of results) {
      if (r.code !== 0) fail(`第 ${round + 1} 轮有排队者以 ${r.code} 退出：\n${r.out}`);
    }
  }
  const spans = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => l.split(' ').map(Number)).sort((a, b) => a[0] - b[0]);
  if (spans.length !== ROUNDS * RACERS) fail(`应有 ${ROUNDS * RACERS} 次持有，实际 ${spans.length}`);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i][0] < spans[i - 1][1]) fail(`两次持有重叠：${spans[i - 1].join('～')} 与 ${spans[i].join('～')}`);
  }
  if (!failed) console.log(`抢锁：${ROUNDS} 轮各 ${RACERS} 个排队者同时启动，全部以 0 退出，持有不重叠`);

  // 2. 时限
  const pidFile = path.join(dir, 'worker.pid');
  const started = Date.now();
  const hung = runQueue({ ...env, TONGTU_TEST_QUEUE_LIMIT_S: '2' }, ['hang', pidFile]);
  await new Promise((r) => setTimeout(r, 500));
  const waiter = runQueue(env, ['hold', '10', path.join(dir, 'after.log')]);
  const h = await hung;
  const took = (Date.now() - started) / 1000;
  if (h.code !== 124) fail(`超时的持有者应以 124 退出，实际 ${h.code}：\n${h.out}`);
  if (!h.out.includes('超过时限')) fail(`超时的持有者没有打印"超过时限"：\n${h.out}`);
  if (took > 10) fail(`时限 2 s，实际 ${took.toFixed(1)} s 才结束`);
  await new Promise((r) => setTimeout(r, 300));
  const workerPid = Number(fs.readFileSync(pidFile, 'utf8'));
  if (alive(workerPid)) {
    fail(`子进程派生的进程 ${workerPid} 没被结束`);
    process.kill(workerPid, 'SIGKILL');
  }
  const w = await waiter;
  if (w.code !== 0) fail(`排在超时持有者后面的排队者以 ${w.code} 退出：\n${w.out}`);
  if (!failed) console.log(`时限：持有者 ${took.toFixed(1)} s 后被结束（退出码 124），派生的进程已结束，后面的排队者正常跑完`);

  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
