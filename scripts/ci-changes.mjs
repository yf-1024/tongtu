#!/usr/bin/env node
// CI 用：根据 PR 相对基准提交的改动，决定测试范围。
// 用法：node scripts/ci-changes.mjs <基准提交>，比较基准提交和当前 HEAD（PR 的合并提交），写入 $GITHUB_OUTPUT（没有该变量时打印到标准输出）：
//   docs_only=true|false  只改了文档范围内的文件（范围见 scripts/lib/docs-files.mjs）
//   test_scope=none|related|daily
//     daily：改了配置文件或 src/ 下的数据文件（见 scripts/lib/test-scope.mjs），跑完整日常档；
//     related：改了 src/ 下的 .ts/.tsx 文件，只跑受它们影响的测试；
//     none：其余（只改文档、或只改 src/ 之外的非配置文件），不启动测试作业。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { isDocsFile } from './lib/docs-files.mjs';
import { isSourceCode, needsDailyTests } from './lib/test-scope.mjs';

const base = process.argv[2];
if (!base) {
  console.error('用法：node scripts/ci-changes.mjs <基准提交>');
  process.exit(2);
}
const r = spawnSync('git', ['-c', 'core.quotepath=false', 'diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' });
if (r.status !== 0) {
  console.error(r.stderr);
  process.exit(1);
}
const files = r.stdout.split('\n').filter(Boolean);
const docsOnly = files.length > 0 && files.every(isDocsFile);
const testScope = files.some(needsDailyTests) ? 'daily' : files.some(isSourceCode) ? 'related' : 'none';
console.log(`改动 ${files.length} 个文件，只改文档：${docsOnly}，测试范围：${testScope}`);
const text = `docs_only=${docsOnly}\ntest_scope=${testScope}\n`;
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, text);
else process.stdout.write(text);
