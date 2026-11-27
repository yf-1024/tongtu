/**
 * 文档字数上限检查：按 scripts/doc-budgets.manifest.json 检查常驻和高频文档的字节数、行数。
 * 条目的 path 是仓库相对路径，只支持最后一段用 `*`；精确路径条目优先于通配条目。
 * 通配条目匹配不到任何文件、精确路径文件不存在，都算失败（防止文件改名后上限悄悄失效）。
 *
 * 用法：node scripts/verify-doc-budgets.mjs
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const { budgets } = JSON.parse(readFileSync(join(ROOT, 'scripts/doc-budgets.manifest.json'), 'utf8'));

/** 返回条目匹配的仓库相对路径列表。 */
function expand(path) {
  if (!path.includes('*')) return existsSync(join(ROOT, path)) ? [path] : [];
  const dir = dirname(path);
  const pattern = new RegExp(`^${path.slice(dir.length + 1).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  if (!existsSync(join(ROOT, dir))) return [];
  return readdirSync(join(ROOT, dir))
    .filter((name) => pattern.test(name))
    .map((name) => `${dir}/${name}`);
}

const limits = new Map();
const errors = [];
for (const entry of budgets.filter((b) => b.path.includes('*'))) {
  const files = expand(entry.path);
  if (files.length === 0) errors.push(`${entry.path}: 没有匹配的文件`);
  for (const file of files) limits.set(file, entry);
}
for (const entry of budgets.filter((b) => !b.path.includes('*'))) {
  if (expand(entry.path).length === 0) errors.push(`${entry.path}: 文件不存在`);
  limits.set(entry.path, entry);
}

for (const [file, { maxBytes, maxLines }] of limits) {
  if (!existsSync(join(ROOT, file))) continue;
  const text = readFileSync(join(ROOT, file), 'utf8');
  const bytes = Buffer.byteLength(text);
  const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  if (bytes > maxBytes) errors.push(`${file}: ${bytes} 字节，超过上限 ${maxBytes}`);
  if (maxLines !== undefined && lines > maxLines) errors.push(`${file}: ${lines} 行，超过上限 ${maxLines}`);
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  console.error('\n超出上限时先搬走属于别处的内容，再压缩，最后才抬上限（见 docs/AGENTS.md "字数上限"）');
  process.exit(1);
}
console.log(`字数上限检查通过（${limits.size} 个文件）`);
