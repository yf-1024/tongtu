import { describe, expect, it } from 'vitest';
import { demoCity } from './demoCity';
import { demoCityFromFile, demoCityJSON } from './demoCitySnapshot';

// 测试里唯一现场调用 demoCity() 逐条修路的地方，单独一个文件，与其他测试文件并行。
// 放日常档：改了修路、路口规则使示例城市变化时，在 npm run check 里就能发现快照文件过时。

describe('示例城市快照文件', () => {
  it('与 demoCity() 逐字相同；读文件得到的路网与文件逐字相同', () => {
    const file = JSON.stringify(demoCityJSON());
    expect(
      JSON.stringify(demoCity().toJSON()) === file,
      '示例城市变了，运行 node scripts/gen-demo-snapshot.mjs 重新生成 src/core/samples/demoCity.snapshot.json 并提交',
    ).toBe(true);
    expect(JSON.stringify(demoCityFromFile().toJSON())).toBe(file);
    // 逐条修路单独跑约 18 s，并行跑全部测试时会超过默认的 30 s
  }, 120_000);
});
