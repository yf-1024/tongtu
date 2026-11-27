/**
 * 决策记录检查：路径分类、头部、各生命周期的章节骨架、活跃记录的相对链接、归档冻结。
 * 规则本体在 .agents/notes/README.md；本脚本只做机械检查。
 *
 * 用法：
 *   node scripts/verify-notes.mjs            检查
 *   node scripts/verify-notes.mjs --write    把新归档记录的内容哈希追加进 MANIFEST
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

const NOTES = '.agents/notes';
const MANIFEST = join(NOTES, 'archived/MANIFEST.txt');
const LIFECYCLES = ['proposed', 'implemented', 'rejected', 'archived'];
const CLASSES = ['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing'];
const EXEMPT = new Set(['README.md', 'AGENTS.md', 'MANIFEST.txt']);

/** 各生命周期的必需章节：按顺序出现即可，之间允许穿插自定义章节。归档记录保留封存时的格式，不检查章节。 */
const SECTIONS = {
  proposed: ['## 问题', '## 提案', '## 曾考虑的替代方案', '## 验收标准', '## 风险'],
  implemented: ['## 问题', '## 决定', '## 曾考虑的替代方案', '## 影响'],
  rejected: ['## 问题', '## 提案', '## 曾考虑的替代方案'],
};

/** 已实现记录描述交付的现实，提案阶段的规格用语不得出现。 */
const FORBIDDEN_IN_IMPLEMENTED = ['## 提案', '## 计划', '## 迁移计划', '## 验收标准'];

/** 状态行与所在生命周期目录必须一致。 */
const STATUS = {
  proposed: /^状态：提案中$/u,
  implemented: /^状态：已实现$/u,
  rejected: /^状态：已否决 —— .+$/u,
  archived: /^状态：已实现$/u,
};

const errors = [];
const fail = (file, message) => errors.push(`${file}: ${message}`);

/**
 * 相对 .agents/notes 的路径，分隔符一律归一为 `/`。
 * Windows 上 `relative` 返回反斜杠，而路径分段和 MANIFEST 的键都必须跨平台一致。
 */
function notePath(file) {
  return relative(NOTES, file).split(sep).join('/');
}

async function collect(dir) {
  const out = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    // 目录还不存在（例如尚无任何归档）时视为空
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await collect(path)));
    else if (entry.name.endsWith('.md') && !EXEMPT.has(entry.name)) out.push(path);
  }
  return out;
}

function checkPath(file) {
  const parts = notePath(file).split('/');
  if (parts.length !== 3) {
    fail(file, `路径应为 {生命周期}/{类别}/文件名，实际 ${parts.length} 段`);
    return undefined;
  }
  const [lifecycle, klass, name] = parts;
  if (!LIFECYCLES.includes(lifecycle)) fail(file, `未知生命周期 ${lifecycle}，应为 ${LIFECYCLES.join(' | ')}`);
  if (!CLASSES.includes(klass)) fail(file, `未知类别 ${klass}，应为 ${CLASSES.join(' | ')}`);
  if (!/^\d{4}-\d{2}-\d{2}-.+\.md$/u.test(name)) fail(file, '文件名应为 yyyy-mm-dd-标题.md');
  return LIFECYCLES.includes(lifecycle) ? lifecycle : undefined;
}

function checkFormat(file, lifecycle, lines) {
  if (!/^# 决策：.+$/u.test(lines[0] ?? '')) fail(file, '第 1 行应为 `# 决策：<标题>`');
  if ((lines[1] ?? '') !== '') fail(file, '第 2 行应为空行');
  const statusLine = lines[2] ?? '';
  if (!STATUS[lifecycle].test(statusLine)) fail(file, `第 3 行状态与 ${lifecycle}/ 不符：${JSON.stringify(statusLine)}`);

  if (lifecycle === 'archived') {
    if (!/^归档于：\d{4}-\d{2}-\d{2}$/u.test(lines[3] ?? '')) fail(file, '归档记录第 4 行应为 `归档于：YYYY-MM-DD`');
    return;
  }

  const firstHeading = lines.find((line) => line.startsWith('## '));
  if (firstHeading !== '## 问题') fail(file, '正文应以 `## 问题` 开头');

  const headings = lines.filter((line) => line.startsWith('## '));
  let cursor = 0;
  for (const section of SECTIONS[lifecycle]) {
    const at = headings.indexOf(section, cursor);
    if (at === -1) fail(file, `缺少章节 ${section}（或顺序不对）`);
    else cursor = at + 1;
  }
  if (lifecycle === 'implemented') {
    for (const heading of headings) {
      if (FORBIDDEN_IN_IMPLEMENTED.includes(heading)) fail(file, `已实现记录不得出现提案阶段标题 ${heading}`);
    }
  }
}

/** 活跃记录里的相对链接必须指向存在的文件；归档记录的出站链接不检查。 */
function checkLinks(file, text) {
  const body = text.replace(/```[\s\S]*?```/gu, '');
  for (const match of body.matchAll(/\]\(([^)\s]+)\)/gu)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith('#')) continue;
    const path = decodeURI(target.split('#')[0]);
    if (!existsSync(join(dirname(file), path))) fail(file, `链接目标不存在：${target}`);
  }
}

/**
 * 归档记录的内容哈希。
 * 按归一化换行后的文本计算，而非原始字节：不同平台检出时的换行转换会改变字节。
 */
function sha(text) {
  return createHash('sha256').update(text.split(/\r?\n/u).join('\n')).digest('hex');
}

function checkArchiveSeal(archived, write) {
  const recorded = new Map();
  if (existsSync(MANIFEST)) {
    for (const line of readFileSync(MANIFEST, 'utf8').split(/\r?\n/u)) {
      const [hash, path] = line.split('  ');
      if (hash && path) recorded.set(path, hash);
    }
  }
  const added = [];
  for (const { file, text } of archived) {
    const key = notePath(file);
    const actual = sha(text);
    const known = recorded.get(key);
    if (known === undefined) {
      if (write) added.push(`${actual}  ${key}`);
      else fail(file, '归档记录未登记到 MANIFEST；确认内容最终后运行 npm run verify-notes -- --write');
    } else if (known !== actual) {
      fail(file, '归档记录已被修改。归档内容永久冻结，不得编辑');
    }
  }
  for (const [path] of recorded) {
    if (!existsSync(join(NOTES, path))) fail(path, '已登记的归档记录消失了。归档内容不得删除或移动');
  }
  if (write && added.length > 0) {
    const existing = existsSync(MANIFEST) ? readFileSync(MANIFEST, 'utf8').replace(/\n*$/u, '\n') : '';
    writeFileSync(MANIFEST, `${existing}${added.sort().join('\n')}\n`);
    console.log(`已登记 ${added.length} 份归档记录`);
  }
}

const write = process.argv.includes('--write');
const files = await collect(NOTES);
const archived = [];
for (const file of files) {
  const lifecycle = checkPath(file);
  if (lifecycle === undefined) continue;
  const text = readFileSync(file, 'utf8');
  checkFormat(file, lifecycle, text.split(/\r?\n/u));
  if (lifecycle === 'archived') archived.push({ file, text });
  else checkLinks(file, text);
}
checkArchiveSeal(archived, write);

if (errors.length > 0) {
  console.error(`决策记录检查未通过（${errors.length} 项）：\n`);
  for (const error of errors) console.error(`  ${error}`);
  process.exit(1);
}
console.log(`决策记录检查通过（${files.length} 份）`);
