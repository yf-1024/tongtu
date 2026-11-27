/**
 * 模块页引用检查：docs/modules/*.md 行内代码里写的文件路径和符号名必须仍然存在。
 *
 * - 路径：含 `/` 或以 .ts/.tsx/.mjs/.json/.md 结尾的行内代码。带目录的按仓库根（或该页所在目录）解析，
 *   必须存在；不带目录的文件名（`rules.ts`）在 src/、scripts/ 下任意位置存在即可。含 `*`、`<`、空格的是模式，跳过。
 * - 符号：形如标识符、含大写字母或下划线或带 `()` 的行内代码（`planAddRoad`、`NetworkView`、`Class.method()`），
 *   每一段都必须作为单词出现在 src/、scripts/ 的某个文件里。全小写的词（`forward`、`auto`）当作普通词，不查。
 * - 例外（外部 API、文档里的示意名）写进 scripts/module-refs-ignore.json。
 * 文件主名（`stopSign`）也算符号。跳过代码块。
 *
 * 用法：node scripts/verify-module-refs.mjs
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const PAGES_DIR = join(ROOT, 'docs/modules');
const { ignore } = JSON.parse(readFileSync(join(ROOT, 'scripts/module-refs-ignore.json'), 'utf8'));
const ignored = new Set(ignore);

const SOURCE_DIRS = ['src', 'scripts'];
/** 只用来解析路径（文档、决策记录目录），不取符号。 */
const PATH_DIRS = ['docs', '.agents/notes'];
const SOURCE_EXT = /\.(ts|tsx|mjs|js|json|css|html)$/;

const files = []; // 仓库相对路径
const names = new Set(); // 所有文件名
const dirs = new Set(); // 所有目录（仓库相对）
const words = new Set(); // 源码里出现过的全部单词；文件主名（去掉 .test、扩展名）也算，页面常写 `stopSign` 指 stopSign.test.ts
function walk(dir, collectWords = true) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || (entry.name.startsWith('.') && !PATH_DIRS.includes(relative(ROOT, join(dir, entry.name))))) continue;
    const path = join(dir, entry.name);
    const rel = relative(ROOT, path).split(sep).join('/');
    if (entry.isDirectory()) {
      dirs.add(rel);
      walk(path, collectWords);
    } else {
      files.push(rel);
      names.add(entry.name);
      if (collectWords) words.add(entry.name.replace(/(\.test)?\.\w+$/, ''));
      if (collectWords && SOURCE_EXT.test(entry.name)) for (const m of readFileSync(path, 'utf8').matchAll(/[A-Za-z_$][\w$]*/g)) words.add(m[0]);
    }
  }
}
for (const dir of SOURCE_DIRS) walk(join(ROOT, dir));
for (const dir of PATH_DIRS) walk(join(ROOT, dir), false);

function pathExists(ref, pageDir) {
  const clean = ref.replace(/\/$/, '');
  if (clean.includes('/')) {
    if ([join(ROOT, clean), resolve(pageDir, clean)].some((p) => existsSync(p))) return true;
    // 模块页常省略前缀目录（`roads/palette.ts`）：任一路径以它结尾即可
    return files.some((f) => f.endsWith('/' + clean)) || [...dirs].some((d) => d.endsWith('/' + clean));
  }
  return names.has(clean) || dirs.has(clean) || [...dirs].some((d) => d.endsWith('/' + clean));
}

const PATH_LIKE = /(\/|\.(ts|tsx|mjs|json|md)$)/;
const SYMBOL = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*(\(\))?$/;

const errors = [];
const pages = readdirSync(PAGES_DIR).filter((n) => n.endsWith('.md'));
for (const page of pages) {
  const pagePath = join(PAGES_DIR, page);
  let fence = false;
  readFileSync(pagePath, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fence = !fence;
        return;
      }
      if (fence) return;
      for (const m of line.matchAll(/`([^`]+)`/g)) {
        const text = m[1].trim();
        if (ignored.has(text)) continue;
        const where = `docs/modules/${page}:${i + 1}`;
        if (/[*<>\s{}|=:,]/.test(text) || text.startsWith('http') || text.startsWith('npm ') ) continue;
        if (PATH_LIKE.test(text)) {
          if (!pathExists(text, PAGES_DIR)) errors.push(`${where}: 路径不存在：${text}`);
        } else if (SYMBOL.test(text)) {
          if (!/[A-Z_$]/.test(text) && !text.endsWith('()')) continue;
          for (const part of text.replace(/\(\)$/, '').split('.')) {
            if (!words.has(part) && !ignored.has(part)) errors.push(`${where}: 符号在 src/、scripts/ 里找不到：${text}（${part}）`);
          }
        }
      }
    });
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  console.error(`\n共 ${errors.length} 处失效引用；确属外部 API 或示意名的，加进 scripts/module-refs-ignore.json`);
  process.exit(1);
}
console.log(`模块页引用检查通过（${pages.length} 页）`);
