#!/usr/bin/env node
// worker 提交前的快速检查：只跑类型检查和重复代码检查，测试交给 CI（PR 上跑受改动影响的测试，每晚跑全量）。
// 改动文件 = 相对 main 的分支改动（含未提交改动和未跟踪文件）。
//   - 全部改动都在文档范围内：只跑 npm run check:docs（几秒）；
//   - 否则：类型检查、重复代码检查；改了文档范围内的文件时再加 check:docs。
import { spawnSync } from 'node:child_process';
import { isDocsFile } from './lib/docs-files.mjs';

function git(...args) {
  const r = spawnSync('git', ['-c', 'core.quotepath=false', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${r.stderr}`);
  return r.stdout.split('\n').filter(Boolean);
}

function run(label, command, args) {
  console.log(`\n[check:quick] ${label}`);
  const r = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`[check:quick] ${label} 失败`);
    process.exit(r.status ?? 1);
  }
}

{
  const mainRef = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'main']).status === 0 ? 'main' : 'origin/main';
  const base = git('merge-base', mainRef, 'HEAD')[0];
  const changed = [
    ...git('diff', '--name-only', '--diff-filter=d', base),
    ...git('ls-files', '--others', '--exclude-standard', '--full-name'),
  ];
  const files = [...new Set(changed)];
  const docs = files.filter(isDocsFile);
  const others = files.filter((f) => !isDocsFile(f));
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

  if (files.length === 0) {
    console.log('[check:quick] 相对 main 没有改动');
    process.exit(0);
  }
  if (others.length > 0) {
    run('类型检查', npm, ['run', 'typecheck']);
    run('重复代码检查', npm, ['run', 'duplication']);
  }
  if (docs.length > 0) run('文档检查', npm, ['run', 'check:docs']);
  console.log('\n[check:quick] 通过');
}
