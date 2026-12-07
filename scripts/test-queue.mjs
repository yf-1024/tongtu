#!/usr/bin/env node
// 拿到整台机器共用的锁后再运行 vitest：同一时间只有一个 npm test / test:accept / test:perf 在跑，
// 后来的排队。几个 worktree 的检查同时跑测试时，几十个工作进程抢核，单条测试从约 2 s 拖到 30 s 以上而超时。
//
// 用法：node scripts/test-queue.mjs <vitest 参数...>，参数原样转给 vitest，退出码与 vitest 相同。
//
// 锁是一个本机套接字：POSIX 上是 /tmp 里的 Unix 域套接字（不用 os.tmpdir()：不同会话的 TMPDIR 可能不同，
// 排不到同一个队里），Windows 上是命名管道。持有者监听它，排队者连上去等连接关闭，不轮询。
// 持有者退出（包括被 kill -9）时连接随之关闭：命名管道随进程消失；Unix 域套接字的文件会残留，
// 连接被拒说明持有者已不在，删掉文件后重新抢。
//
// 持有时限：vitest 跑超过时限（日常 15 分钟、验收档 60 分钟、性能档 30 分钟）时，结束 vitest 及其工作进程，
// 打印超时时还没跑完的测试文件和用例，以退出码 124 退出。一次死循环的测试曾占着锁约 1 小时 45 分钟，后面的检查全部干等。
//
// 锁的实现在 scripts/lib/queue-lock.mjs。
//
// 改了本脚本后跑自检：node scripts/test-queue-selftest.mjs。
//
// 环境变量（自检脚本用；TONGTU_TEST_QUEUE_LIMIT_S 也可临时放宽时限）：
//   TONGTU_TEST_QUEUE_LIMIT_S  时限（秒），代替按档的默认值
//   TONGTU_TEST_QUEUE_LOCK     锁的路径，代替默认路径
//   TONGTU_TEST_QUEUE_CHILD    用 node 运行这个脚本代替 vitest，参数照样转给它
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquire } from './lib/queue-lock.mjs';

const WINDOWS = process.platform === 'win32';

const VITEST_BIN = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
const REPORTER = fileURLToPath(new URL('./test-queue-reporter.mjs', import.meta.url));
const args = process.argv.slice(2);

/** 各档时限（分钟）：日常 npm test 平时 2～5 分钟；验收档多跑大规模模拟；性能档逐个文件串行 */
const LIMIT_MINUTES = { daily: 15, accept: 60, perf: 30 };
/** 超时先发 SIGTERM，过这么久还没退出就 SIGKILL：卡在同步死循环里的工作进程收不到正常的结束通知 */
const KILL_GRACE_MS = 5000;
/** 超时退出码，与 coreutils timeout 相同 */
const TIMEOUT_EXIT_CODE = 124;
function modeOf(argv) {
  const i = argv.indexOf('--mode');
  const mode = i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length);
  return mode === 'accept' || mode === 'perf' ? mode : 'daily';
}

function limitSeconds() {
  const raw = process.env.TONGTU_TEST_QUEUE_LIMIT_S;
  if (raw === undefined || raw === '') return LIMIT_MINUTES[modeOf(args)] * 60;
  const s = Number(raw);
  if (!(s > 0)) {
    console.error(`[test-queue] TONGTU_TEST_QUEUE_LIMIT_S 应为正数（秒），实际是 ${raw}`);
    process.exit(2);
  }
  return s;
}

const LIMIT_S = limitSeconds();

const holderInfo = {
  pid: process.pid,
  cwd: process.cwd(),
  command: `vitest ${args.join(' ')}`.trim(),
  since: Date.now(),
  limitS: LIMIT_S,
};

/** 结束 vitest 和它的工作进程。POSIX 上 vitest 在自己的进程组里，按组发信号；Windows 用 taskkill 结束进程树 */
function killTree(pid, signal) {
  if (WINDOWS) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {}
}

function printUnfinished(progressFile) {
  let progress;
  try {
    progress = JSON.parse(fs.readFileSync(progressFile, 'utf8'));
  } catch {
    console.error('[test-queue] 读不出正在跑的测试（vitest 还没开始跑测试文件，或没有用排队脚本的报告器）');
    return;
  }
  const lines = [
    ...progress.files.map((f) => `  文件：${f}`),
    ...progress.cases.map((c) => `  用例：${c}`),
  ];
  console.error(lines.length > 0
    ? `[test-queue] 超时时还没跑完的测试：\n${lines.join('\n')}`
    : '[test-queue] 超时时没有正在跑的测试文件（可能卡在启动或收尾）');
}

const server = await acquire(holderInfo, '开始跑测试');
// server.close() 会删掉套接字文件；排队者的连接在本进程退出时关闭，它们随即醒来抢锁
const progressFile = path.join(os.tmpdir(), `tongtu-test-queue-progress-${process.pid}.json`);
const childArgs = process.env.TONGTU_TEST_QUEUE_CHILD
  ? [process.env.TONGTU_TEST_QUEUE_CHILD, ...args]
  // 加一个报告器记下正在跑的文件和用例，超时时打印；参数里自带 --reporter 时不加，免得替换掉调用者要的输出
  : [VITEST_BIN, ...args, ...(args.some((a) => a.startsWith('--reporter')) ? [] : ['--reporter=default', `--reporter=${REPORTER}`])];
// POSIX 上让 vitest 自成进程组，超时时连同工作进程一起结束
const child = spawn(process.execPath, childArgs, {
  stdio: 'inherit',
  detached: !WINDOWS,
  env: { ...process.env, TONGTU_TEST_QUEUE_PROGRESS: progressFile },
});
let timedOut = false;

const limitTimer = setTimeout(() => {
  timedOut = true;
  const took = LIMIT_S >= 120 ? `${Math.round(LIMIT_S / 60)} 分钟` : `${LIMIT_S} s`;
  console.error(`\n[test-queue] 测试跑了 ${took}，超过时限，结束 vitest（${holderInfo.command}）`);
  printUnfinished(progressFile);
  killTree(child.pid, 'SIGTERM');
  setTimeout(() => killTree(child.pid, 'SIGKILL'), KILL_GRACE_MS).unref();
}, LIMIT_S * 1000);

// POSIX 上 vitest 自成进程组后，终端的 Ctrl-C 只到包装进程，由它转给 vitest 的进程组。
// Windows 上 Ctrl-C 已经发给同一控制台的所有进程，包装进程只忽略它，等 vitest 清理完退出
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (!WINDOWS) killTree(child.pid, signal);
    else if (signal !== 'SIGINT') child.kill(signal);
  });
}

function finish(code) {
  clearTimeout(limitTimer);
  try {
    fs.unlinkSync(progressFile);
  } catch {}
  server.close();
  process.exit(code);
}

child.on('error', (err) => {
  console.error(`[test-queue] 启动 vitest 失败：${err.message}`);
  finish(1);
});
child.on('exit', (code, signal) => {
  if (timedOut) {
    // vitest 主进程退出了，卡住的工作进程可能还在
    killTree(child.pid, 'SIGKILL');
    finish(TIMEOUT_EXIT_CODE);
  }
  finish(code ?? (signal ? 1 : 0));
});
