import { describe, expect, it } from 'vitest';
import { deserialize, serialize } from 'node:v8';
import { type CheckpointFile, type CheckpointIO, type RawOptions, type Row, measure, normalizeOptions } from './measure';

// 测量检查点（scripts/measure.mjs --checkpoint-save / --checkpoint-load）：排查过饱和卡死时从检查点续跑代替从 0 跑几百分钟，
// 续跑的结果必须与不中断逐位相同，否则在检查点上查到的现象不可信。

/** 检查点经 v8 序列化存在内存里，与脚本写文件走同样的序列化。 */
function run(raw: RawOptions, files: Map<string, Buffer>, warnings: string[] = []): Row[] {
  const out: Row[] = [];
  const io: CheckpointIO = {
    save: (f, d) => void files.set(f, serialize(d)),
    load: (f) => deserialize(files.get(f)!) as CheckpointFile,
    warn: (m) => void warnings.push(m),
  };
  measure(normalizeOptions(raw), (r) => out.push(r), io);
  return out;
}

describe('测量检查点', () => {
  // 干路走廊的路口自动装信号，步行、自行车都开：信号控制器、行人、步行、自行车、路口控制的状态都在里面
  const base = { scene: 'corridor', demand: '120', walk: '2', bike: '1', every: '15', fields: 'stateHash,completedTrips,walkDeparted,bikeDeparted,pedestrianCrossings,standing,turns,bikeStalls' };

  it('跑到一半存检查点、读入再跑完，完整状态哈希和统计与不中断逐位相同', () => {
    const files = new Map<string, Buffer>();
    const whole = run({ ...base, minutes: '1', 'checkpoint-save': 'cp@0.5' }, files);
    const warnings: string[] = [];
    const resumed = run({ ...base, minutes: '1', 'checkpoint-load': 'cp' }, files, warnings);
    const last = whole.at(-1)!;
    expect(last.walkDeparted).toBeGreaterThan(0);
    expect(last.bikeDeparted).toBeGreaterThan(0);
    expect(resumed).toEqual(whole.filter((r) => (r.time as number) > 30));
    expect(warnings).toEqual([]);
  });

  it('参数对不上时拒绝续跑', () => {
    const files = new Map<string, Buffer>();
    run({ ...base, minutes: '0.2', 'checkpoint-save': 'cp@0.1', 'no-checks': true }, files);
    expect(() => run({ ...base, demand: '60', minutes: '0.2', 'checkpoint-load': 'cp' }, files)).toThrow(/出行率/);
  });
});
