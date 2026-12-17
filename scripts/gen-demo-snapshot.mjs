/**
 * 由 demoCity() 重新生成示例城市的快照文件 src/core/samples/demoCity.snapshot.json。
 * 页面没有存档时、菜单"载入示例城市"、测试场景 demo 和测试都读这份文件，不再逐条规划修路；
 * src/core/samples/demoCitySnapshot.test.ts 检查它与 demoCity() 逐字相同。改了 demoCity.ts 或道路、路口规则使示例城市变化时运行：
 *
 *   node scripts/gen-demo-snapshot.mjs
 *
 * 做法：用 Vite 的 ssrLoadModule 直接加载 TypeScript 源码（同 gen-doc-catalog.mjs）。
 */

import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'src/core/samples/demoCity.snapshot.json');

const server = await createServer({
  root: ROOT,
  configFile: false,
  logLevel: 'silent',
  appType: 'custom',
  server: { middlewareMode: true, watch: null },
  optimizeDeps: { noDiscovery: true },
});

let demo, snapshot;
try {
  demo = await server.ssrLoadModule('/src/core/samples/demoCity.ts');
  snapshot = await server.ssrLoadModule('/src/app/snapshot.ts');
} finally {
  await server.close();
}

const started = performance.now();
const network = demo.demoCity();
const seconds = ((performance.now() - started) / 1000).toFixed(1);
// 保存时间固定：内容不变时重新生成，文件逐字不变
const data = snapshot.snapshotJSON({ name: '示例城市', savedAt: '2026-01-01T00:00:00.000Z', network });
// 每个节点、路段一行：文件不大，改动时 diff 也看得出是哪几个对象变了
const lines = [
  '{',
  `"format":${JSON.stringify(data.format)},"version":${data.version},"name":${JSON.stringify(data.name)},"savedAt":${JSON.stringify(data.savedAt)},`,
  `"network":{"version":${data.network.version},`,
  ...(data.network.terrain ? [`"terrain":${JSON.stringify(data.network.terrain)},`] : []),
  ...(data.network.settings ? [`"settings":${JSON.stringify(data.network.settings)},`] : []),
  ...(data.network.splitLines ? [`"splitLines":${JSON.stringify(data.network.splitLines)},`] : []),
  ...(data.network.parcelMarkers ? [`"parcelMarkers":[`, data.network.parcelMarkers.map((m) => JSON.stringify(m)).join(',\n'), '],'] : []),
  `"crossSections":${JSON.stringify(data.network.crossSections)},`,
  '"nodes":[',
  data.network.nodes.map((n) => JSON.stringify(n)).join(',\n'),
  '],',
  '"segments":[',
  data.network.segments.map((s) => JSON.stringify(s)).join(',\n'),
  `],"nextNodeId":${data.network.nextNodeId},"nextSegmentId":${data.network.nextSegmentId},"nextGreenWaveId":${data.network.nextGreenWaveId}${data.network.nextSplitLineId !== undefined ? `,"nextSplitLineId":${data.network.nextSplitLineId}` : ''}${data.network.nextParcelMarkerId !== undefined ? `,"nextParcelMarkerId":${data.network.nextParcelMarkerId}` : ''}}}`,
  '',
];
// 拼出来的文本必须仍是同一份数据（键的顺序也相同），不一致时不写文件
if (JSON.stringify(JSON.parse(lines.join('\n'))) !== JSON.stringify(data)) {
  console.error('生成的文件与数据不一致：检查上面的拼接是否漏了字段');
  process.exit(1);
}
writeFileSync(OUT, lines.join('\n'));
console.log(`已写入 ${OUT}：${data.network.nodes.length} 个节点、${data.network.segments.length} 条路段（demoCity() 用时 ${seconds} s）`);
