/**
 * 从代码生成 docs/generated/catalog.md：测试场景、内置横断面预设、模拟配置默认值。
 * 文档需要引用这些清单时链接到生成物，不手抄。
 *
 * 用法：
 *   node scripts/gen-doc-catalog.mjs          重新生成文件
 *   node scripts/gen-doc-catalog.mjs --check  只检查生成物与代码是否一致，不一致时失败（npm run verify-catalog）
 *
 * 做法：用 Vite 的 ssrLoadModule 直接加载 TypeScript 源码取运行时值；
 * 场景和配置项的说明取自源码里紧挨着的注释（场景表项上方的 `//` 行、SimConfig 字段上方的文档注释）。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'vite';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'docs/generated/catalog.md');
const check = process.argv.includes('--check');

const server = await createServer({
  root: ROOT,
  configFile: false,
  logLevel: 'silent',
  appType: 'custom',
  server: { middlewareMode: true, watch: null },
  optimizeDeps: { noDiscovery: true },
});

let scenarios, cross, config;
try {
  scenarios = await server.ssrLoadModule('/src/core/testing/scenarios.ts');
  cross = await server.ssrLoadModule('/src/core/network/crossSections.ts');
  config = await server.ssrLoadModule('/src/sim/engine/config.ts');
} finally {
  await server.close();
}

const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const cell = (text) => String(text).replace(/\|/g, '\\|');

/** 注释折成一行，只留第一句。 */
function firstSentence(text) {
  const one = text.replace(/\s+/g, ' ').trim();
  const end = one.search(/[。；]/);
  return end >= 0 ? one.slice(0, end) : one;
}

// ---- 场景 ----
const scenarioSource = read('src/core/testing/scenarios.ts');
const table = scenarioSource.slice(scenarioSource.indexOf('export const SCENARIOS'));
function scenarioComment(name) {
  const lines = table.split('\n');
  const i = lines.findIndex((l) => new RegExp(`^  ${name}:`).test(l));
  if (i < 0) return '';
  const comments = [];
  for (let j = i - 1; j >= 0 && /^  \/\//.test(lines[j]); j--) comments.unshift(lines[j].replace(/^  \/\/\s?/, ''));
  return firstSentence(comments.join(' '));
}
// HEAVY_SCENARIOS 没有导出，从 tier.ts 源码取名单
const heavyNames = new Set(
  [...(/HEAVY_SCENARIOS[^=]*=\s*new Set<[^>]*>\(\[([^\]]*)\]/.exec(read('src/core/testing/tier.ts'))?.[1] ?? '').matchAll(/'(\w+)'/g)].map((m) => m[1]),
);
const scenarioNames = Object.keys(scenarios.SCENARIOS);
const scenarioRows = scenarioNames.map((name) => {
  const flags = [scenarios.RAMP_SCENARIOS.has(name) ? '匝道' : '', tierOf(name)].filter(Boolean).join('、');
  return `| \`${name}\` | ${cell(scenarioComment(name))} | ${flags} |`;
});
function tierOf(name) {
  return heavyNames.has(name) ? '验收档' : '';
}

// ---- 横断面预设 ----
const KIND = { sidewalk: '人行道', paint: '路肩/缘带', green: '绿化带', barrier: '隔离墩' };
const LANE = { car: '机动车道', bus: '公交道', bike: '非机动车道' };
const DIR = { forward: '→', backward: '←' };
function elementText(e) {
  if (e.kind === 'lane') return `${LANE[e.use] ?? e.use}${DIR[e.direction]}${e.width}`;
  if (e.kind === 'median') return `${KIND[e.style] ?? e.style}${e.width}`;
  return `${KIND[e.kind]}${e.width}`;
}
const panel = new Set(cross.PANEL_CROSS_SECTIONS.map((c) => c.id));
const crossRows = cross.BUILTIN_CROSS_SECTIONS.map((c) => {
  const motor = cross.laneInfos(c).filter((l) => cross.isMotorUse(l.use)).length;
  const legacy = cross.LEGACY_CROSS_SECTION_IDS.has(c.id) ? '旧存档专用' : panel.has(c.id) ? '' : '不进面板';
  return `| \`${c.id}\` | ${c.roadClass} | ${cell(c.name)} | ${cross.totalWidth(c)} | ${c.speedLimitKmh} | ${motor} | ${legacy} | ${cell(c.elements.map(elementText).join(' '))} |`;
});

// ---- 模拟配置 ----
const configSource = read('src/sim/engine/config.ts');
const iface = configSource.slice(configSource.indexOf('export interface SimConfig'), configSource.indexOf('export const DEFAULT_CONFIG'));
// 字段 → 上方最近一段文档注释（同一段注释下的多个字段共用）
const configComment = new Map();
{
  let pending = '';
  const lines = iface.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\/\*\*/.test(line)) {
      let block = line;
      while (!block.includes('*/')) block += ' ' + lines[++i];
      pending = firstSentence(block.replace(/\/\*\*|\*\//g, '').replace(/\s\*\s/g, ' '));
      continue;
    }
    const m = /^\s*readonly (\w+):/.exec(line);
    if (m) configComment.set(m[1], pending);
  }
}
const configRows = Object.entries(config.DEFAULT_CONFIG).map(
  ([key, value]) => `| \`${key}\` | \`${JSON.stringify(value)}\` | ${cell(configComment.get(key) ?? '')} |`,
);

const output = `# 生成目录

本文由 \`node scripts/gen-doc-catalog.mjs\` 从代码生成，不要手改；\`npm run verify-catalog\` 检查它与代码一致。改了下列源文件后重新运行该命令并一起提交。

## 测试场景（\`?scene=<名称>\`）

出处：\`src/core/testing/scenarios.ts\` 的 \`SCENARIOS\`、\`RAMP_SCENARIOS\`，分档见 \`src/core/testing/tier.ts\`。共 ${scenarioNames.length} 个。

| 名称 | 说明 | 标记 |
|---|---|---|
${scenarioRows.join('\n')}

## 内置横断面预设

出处：\`src/core/network/crossSections.ts\` 的 \`BUILTIN_CROSS_SECTIONS\`，顺序与修路面板一致。宽度单位米；元素从左到右，→ 为 forward，← 为 backward，数字是宽度。共 ${cross.BUILTIN_CROSS_SECTIONS.length} 个。

| id | 分类 | 名称 | 总宽 | 限速 km/h | 机动车道数 | 标记 | 元素 |
|---|---|---|---|---|---|---|---|
${crossRows.join('\n')}

## 模拟配置默认值

出处：\`src/sim/engine/config.ts\` 的 \`DEFAULT_CONFIG\`（字段含义见 \`SimConfig\`）。固定步长 \`STEP_SECONDS\` = ${config.STEP_SECONDS} s。共 ${configRows.length} 项。

| 字段 | 默认值 | 说明 |
|---|---|---|
${configRows.join('\n')}
`;

if (check) {
  if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== output) {
    console.error('docs/generated/catalog.md 与代码不一致：运行 node scripts/gen-doc-catalog.mjs 重新生成并提交');
    process.exit(1);
  }
  console.log('生成目录与代码一致');
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, output);
  console.log(`已写入 ${OUT}`);
}
