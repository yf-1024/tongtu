/**
 * Markdown 相对链接检查：目标文件必须存在；指向 .md 的 `#锚点` 必须对应真实标题。
 * 只检查 AGENTS.md、docs/、.agents/notes/ 下的活跃文档（不含 archived/ 和 docs/standards/ 原文）。
 * 不检查 http(s)/mailto 等外部地址和以 `/` 开头的路径；跳过代码块和行内代码。
 *
 * 用法：node scripts/verify-md-links.mjs
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join, resolve, relative, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const SKIP_DIRS = ['.agents/notes/archived', 'docs/standards'];

async function collect(dir, out) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const rel = relative(ROOT, path).split(sep).join('/');
    if (SKIP_DIRS.includes(rel)) continue;
    if (entry.isDirectory()) await collect(path, out);
    else if (entry.name.endsWith('.md')) out.push(path);
  }
}

/** 去掉代码块和行内代码，返回 [行号, 文本] 列表。 */
function proseLines(text) {
  const lines = text.split('\n');
  const out = [];
  let fence = null;
  lines.forEach((line, i) => {
    const m = /^\s*(```+|~~~+)/.exec(line);
    if (m) {
      if (fence === null) fence = m[1][0];
      else if (m[1][0] === fence) fence = null;
      return;
    }
    if (fence === null) out.push([i + 1, line.replace(/`[^`]*`/g, '')]);
  });
  return out;
}

/** 与 GitHub 标题锚点规则一致：小写，去掉标点，空格换成连字符，保留中文。 */
function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

const anchorCache = new Map();
function anchorsOf(file) {
  if (!anchorCache.has(file)) {
    const set = new Set();
    for (const [, line] of proseLines(readFileSync(file, 'utf8'))) {
      const m = /^#{1,6}\s+(.*?)\s*#*$/.exec(line);
      if (m) set.add(slug(m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')));
    }
    anchorCache.set(file, set);
  }
  return anchorCache.get(file);
}

const files = [join(ROOT, 'AGENTS.md')];
await collect(join(ROOT, 'docs'), files);
await collect(join(ROOT, '.agents/notes'), files);

const errors = [];
const LINK = /\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

for (const file of files) {
  if (!existsSync(file)) continue;
  for (const [lineNo, line] of proseLines(readFileSync(file, 'utf8'))) {
    for (const match of line.matchAll(LINK)) {
      const url = match[1];
      if (/^([a-z][a-z0-9+.-]*:|\/\/|\/)/i.test(url)) continue;
      const [target, fragment] = url.split('#');
      const targetFile = target === '' ? file : resolve(dirname(file), decodeURIComponent(target));
      const where = `${relative(ROOT, file)}:${lineNo}`;
      if (!existsSync(targetFile)) {
        errors.push(`${where}: 链接目标不存在：${url}`);
        continue;
      }
      if (fragment && targetFile.endsWith('.md') && statSync(targetFile).isFile()) {
        if (!anchorsOf(targetFile).has(decodeURIComponent(fragment).toLowerCase())) {
          errors.push(`${where}: 锚点不存在：${url}`);
        }
      }
    }
  }
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  console.error(`\n共 ${errors.length} 处无效链接`);
  process.exit(1);
}
console.log(`链接检查通过（${files.length} 个文件）`);
