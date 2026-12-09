#!/usr/bin/env node
// worker 交付前自查，只读 GitHub 状态，不改 PR。
// 用法：node scripts/pr-ready.mjs <PR 号>（适合 run_in_background；每项完成打印一行，全过退出 0）
// 检查：1 正文第一行 Closes 与标题一致；2 分支已含最新 origin/main；3 issue 要求截图时 PR 里有图；4 CI：先等检查记录出现（最多 3 分钟），再等全部结束，check 作业通过。
import { spawnSync } from 'node:child_process';
import {
  allFinished,
  checkClosesLine,
  checkScreenshot,
  judgeChecks,
  runIdOf,
  titleIssue,
} from './lib/pr-ready-checks.mjs';

const pr = process.argv[2];
if (!/^\d+$/.test(pr ?? '')) {
  console.error('用法：node scripts/pr-ready.mjs <PR 号>');
  process.exit(2);
}
const APPEAR_TIMEOUT_MS = 3 * 60 * 1000;
const POLL_MS = 15 * 1000;

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return { status: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}
function gh(args) {
  const r = run('gh', args);
  if (r.status !== 0) throw new Error(`gh ${args.join(' ')} 失败：${r.err.trim()}`);
  return JSON.parse(r.out);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let failures = 0;
function report(name, result) {
  console.log(`${result.ok ? '通过' : '失败'} ${name}：${result.message}`);
  if (!result.ok) failures += 1;
}

const info = gh(['pr', 'view', pr, '--json', 'title,body,comments']);
report('Closes 行', checkClosesLine(info.title, info.body));

const fetched = run('git', ['fetch', 'origin', 'main']);
if (fetched.status !== 0) {
  report('合入 main', { ok: false, message: `git fetch origin main 失败：${fetched.err.trim()}` });
} else {
  const behind = run('git', ['rev-list', '--count', 'HEAD..origin/main']).out.trim();
  report('合入 main', behind === '0'
    ? { ok: true, message: '分支已包含最新 origin/main' }
    : { ok: false, message: `分支落后 origin/main ${behind} 个提交，先 git merge origin/main、解决冲突、check:quick、推送` });
}

const issueNumber = titleIssue(info.title);
if (issueNumber === null) {
  report('截图', { ok: false, message: '标题没有 issue 号，无法读 issue' });
} else {
  const issue = gh(['issue', 'view', String(issueNumber), '--json', 'body']);
  report('截图', checkScreenshot(issue.body, info.body, info.comments.map((c) => c.body)));
}

// 刚开 PR 时 CI 还没登记，gh pr checks 会报 "no checks reported"，不能当成已结束
async function readChecks() {
  const r = run('gh', ['pr', 'checks', pr, '--json', 'name,bucket,link']);
  if (r.status !== 0 && !r.out.trim()) return [];
  return JSON.parse(r.out);
}
const start = Date.now();
let checks = await readChecks();
while (checks.length === 0 && Date.now() - start < APPEAR_TIMEOUT_MS) {
  await sleep(POLL_MS);
  checks = await readChecks();
}
if (checks.length === 0) {
  report('CI', { ok: false, message: '受阻：等了 3 分钟 PR 上仍没有检查记录，把情况告诉 router' });
} else {
  while (!allFinished(checks)) {
    await sleep(POLL_MS);
    checks = await readChecks();
  }
  const verdict = judgeChecks(checks);
  report('CI', verdict);
  const runIds = new Set(verdict.failed.map((c) => runIdOf(c.link)).filter(Boolean));
  for (const id of runIds) console.log(`  看失败日志：gh run view ${id} --log-failed`);
}

console.log(failures === 0 ? '全部通过，可以通知 router' : `${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
