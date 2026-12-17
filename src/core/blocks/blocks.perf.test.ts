import { loadavg } from 'node:os';
import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { planAddRoad, planRemoveSegment } from '../network/operations';
import { RoadNetwork } from '../network/RoadNetwork';
import { machineSpeedReport, scaledLimit } from '../testing/machineSpeed';
import { cpuNow, skipIfBusy } from '../testing/perfGuard';
import { buildGrid, roadRequest, v } from '../testing/scenarios';
import { BlockCache, computeBlocks } from './BlockCache';

// 性能测试：断言放得很宽，实测数字打印出来写进报告。阈值是在 MacBook Pro M4 上定的，按机器速度换算（src/core/testing/machineSpeed.ts）。
// 计时量的是线程 CPU 时间（perfGuard.ts 的 cpuNow）；机器忙（1 分钟平均负载超过核数一半）时跳过，不判失败。
// 性能目标（决策记录"街坊识别"）：40 × 40 网格全量识别 < 200 ms，单次修路后的更新 < 10 ms。

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

describe('街坊识别性能（40 × 40 网格）', () => {
  it('全量识别与单次修路后的增量更新', (ctx) => {
    skipIfBusy(ctx);
    const net = new RoadNetwork();
    buildGrid(net, 40, 100);
    const geo = new GeometryCache(net);

    // 全量：先跑两次预热，再取 5 次的中位数
    const fullTimes: number[] = [];
    let count = 0;
    for (let k = 0; k < 7; k++) {
      const t0 = cpuNow();
      count = computeBlocks(net, geo).length;
      if (k >= 2) fullTimes.push(cpuNow() - t0);
    }
    expect(count).toBe(39 * 39);

    // 增量：在几何缓存的事件处理前后各挂一个监听器，中间就是街坊缓存的处理时间
    let t0 = 0;
    let blockMs = 0;
    geo.events.on('change', () => (t0 = cpuNow()));
    const cache = new BlockCache(net, geo);
    geo.events.on('change', () => (blockMs = cpuNow() - t0));

    // 网格线在 x, y = -1950 + 100k
    const cases: [string, () => void][] = [];
    const add = (name: string, a: { x: number; y: number }, b: { x: number; y: number }) =>
      cases.push([
        name,
        () => {
          const r = planAddRoad(net, roadRequest(net, a, b));
          if (!r.ok) throw new Error(`${name}：${r.errors.join('；')}`);
          net.applyChangeset(r.changeset, 'forward');
          return r;
        },
      ]);
    const times = new Map<string, number[]>();
    const record = (name: string) => {
      const xs = times.get(name) ?? [];
      xs.push(blockMs);
      times.set(name, xs);
    };
    for (let k = 0; k < 9; k++) {
      // 每轮换一个街坊，避免同一处反复修改。新路口离两侧路口都留 50 m：collector-4 路口每条臂要 19.5 m（转角路缘弧起点），
      // 最多只能用路段长的 45%
      const ox = -1950 + 100 * (5 + k * 3);
      const oy = -1950 + 100 * (5 + k * 3);
      add('断头路伸进街坊', v(ox + 50, oy), v(ox + 50, oy + 35));
      add('贯穿街坊（一分为二）', v(ox, oy + 50), v(ox + 100, oy + 50));
      add('街坊内的孤立路段', v(ox + 130, oy + 30), v(ox + 170, oy + 40));
    }
    for (const [name, run] of cases) {
      run();
      record(name);
    }
    // 删路：删掉一条内部路段（两个街坊合并）
    for (let k = 0; k < 9; k++) {
      const x = -1950 + 100 * (6 + k * 3);
      const y = -1950 + 100 * (30 - k);
      const sid = net.querySegments({ minX: x - 1, minY: y + 40, maxX: x + 1, maxY: y + 60 }).find((id) => {
        const s = net.getSegment(id)!;
        return Math.abs(net.getNode(s.start)!.position.x - x) < 1e-6 && Math.abs(net.getNode(s.end)!.position.x - x) < 1e-6;
      })!;
      const rm = planRemoveSegment(net, sid);
      if (!rm.ok) throw new Error(rm.errors.join());
      net.applyChangeset(rm.changeset, 'forward');
      record('删除内部路段（两个街坊合并）');
    }
    expect(cache.blocks()).toEqual(computeBlocks(net, geo));

    const lines = [`街坊数 ${count}，全量识别中位数 ${median(fullTimes).toFixed(1)} ms（${fullTimes.map((t) => t.toFixed(0)).join(' / ')}）`];
    for (const [name, xs] of times) lines.push(`${name}：中位数 ${median(xs).toFixed(2)} ms，最大 ${Math.max(...xs).toFixed(2)} ms`);
    lines.push(machineSpeedReport(loadavg()));
    console.log(lines.join('\n'));
    // 宽松断言：规格目标是全量 < 200 ms、增量 < 10 ms
    expect(median(fullTimes)).toBeLessThan(scaledLimit(1000));
    for (const xs of times.values()) expect(median(xs)).toBeLessThan(scaledLimit(50));
  }, 300000);
});
