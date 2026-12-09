/**
 * 从代码生成 docs/generated/file-index.md：`src/` 下超过 600 行的非测试源文件的导出清单。
 * 每个文件一节，每个导出一行：名字、起始行号、声明上方文档注释的第一句。
 *
 * 用法：
 *   node scripts/gen-file-index.mjs          重新生成文件
 *   node scripts/gen-file-index.mjs --check  只检查生成物与代码是否一致，不一致时失败（npm run verify-file-index）
 *
 * 做法：用 rolldown 自带的解析器（vite 的依赖，`rolldown/utils` 的 parseSync）解析语法树，不打包、不运行代码；
 * typescript 7 没有 JS 版编译器 API。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parseSync } from 'rolldown/utils';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'docs/generated/file-index.md');
const MIN_LINES = 600;
const check = process.argv.includes('--check');

function listSources(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listSources(path));
    else if (/\.tsx?$/.test(entry.name) && !/\.(test|perf\.test)\.tsx?$/.test(entry.name)) files.push(path);
  }
  return files;
}

/** 注释折成一行，只留第一句。 */
function firstSentence(text) {
  const one = text.replace(/\s+/g, ' ').trim();
  const end = one.search(/[。；]|\.(\s|$)/);
  return end >= 0 ? one.slice(0, end) : one;
}

const cell = (text) => text.replace(/\|/g, '\\|');

/** 紧挨在 start 之前（中间只有空白）的文档注释的第一句。 */
function docBefore(source, comments, start) {
  const c = comments.findLast((x) => x.end <= start);
  if (!c || c.type !== 'Block' || !c.value.startsWith('*')) return '';
  if (source.slice(c.end, start).trim() !== '') return '';
  return firstSentence(c.value.split('\n').map((l) => l.replace(/^\s*\*+ ?/, '')).join(' '));
}

function exportsOf(source) {
  const { program, comments, errors } = parseSync('x.ts', source);
  if (errors.length > 0) throw new Error(errors[0].message);
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (pos) => lineStarts.findLastIndex((s) => s <= pos) + 1;
  const items = [];
  for (const node of program.body) {
    if (node.type !== 'ExportNamedDeclaration' || !node.declaration) continue;
    const d = node.declaration;
    const add = (name, kind) => items.push({ name, kind, line: lineOf(node.start), doc: docBefore(source, comments, node.start) });
    if (d.type === 'FunctionDeclaration' && d.id) add(d.id.name, '函数');
    else if (d.type === 'ClassDeclaration' && d.id) add(d.id.name, '类');
    else if (d.type === 'TSInterfaceDeclaration') add(d.id.name, '接口');
    else if (d.type === 'TSTypeAliasDeclaration') add(d.id.name, '类型');
    else if (d.type === 'TSEnumDeclaration') add(d.id.name, '枚举');
    else if (d.type === 'VariableDeclaration') {
      for (const v of d.declarations) {
        if (v.id.type !== 'Identifier') continue;
        const fn = v.init && (v.init.type === 'ArrowFunctionExpression' || v.init.type === 'FunctionExpression');
        add(v.id.name, fn ? '函数' : '常量');
      }
    }
  }
  return items;
}

const sections = [];
for (const file of listSources(join(ROOT, 'src')).sort()) {
  const text = readFileSync(file, 'utf8');
  const lineCount = text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
  if (lineCount <= MIN_LINES) continue;
  const rows = exportsOf(text).map((e) => `| \`${e.name}\` | ${e.kind} | ${e.line} | ${cell(e.doc)} |`);
  const path = relative(ROOT, file).split('\\').join('/');
  sections.push({ lineCount, path, body: `## \`${path}\`（${lineCount} 行）\n\n| 名称 | 种类 | 行号 | 说明 |\n|---|---|---|---|\n${rows.join('\n')}\n` });
}
sections.sort((a, b) => a.path.localeCompare(b.path));

const output = `# 大文件索引

本文由 \`node scripts/gen-file-index.mjs\` 从代码生成，不要手改；\`npm run verify-file-index\` 检查它与代码一致（行号变化也算不一致）。改了下列源文件后重新运行该命令并一起提交。

覆盖 \`src/\` 下超过 ${MIN_LINES} 行的非测试源文件，共 ${sections.length} 个。每个导出一行：起始行号是声明语句本身的行（不含上方注释），说明取自上方文档注释的第一句，没有注释的留空。读这些文件先查本页，再按行号读相关段落。

${sections.map((s) => s.body).join('\n')}`;

if (check) {
  if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== output) {
    console.error('docs/generated/file-index.md 与代码不一致：运行 node scripts/gen-file-index.mjs 重新生成并提交');
    process.exit(1);
  }
  console.log('大文件索引与代码一致');
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, output);
  console.log(`已写入 ${OUT}`);
}
