import { loadavg } from 'node:os';
import { describe, expect, it } from 'vitest';
import { GeometryCache } from './geometry/GeometryCache';
import { planAddRoad } from './network/operations';
import { RoadNetwork } from './network/RoadNetwork';
import { validateNetwork } from './network/validate';
import { computeSnap, measureRoad } from './snapping/snap';
import type { SnapQuery } from './snapping/types';
import { mulberry32 } from './testing/fuzz';
import { machineSpeedReport, scaledLimit } from './testing/machineSpeed';
import { cpuNow, skipIfBusy } from './testing/perfGuard';
import { buildGrid, roadRequest, v } from './testing/scenarios';

// 性能测试：断言放得很宽，实测数字打印出来写进报告。阈值是在 MacBook Pro M4 上定的，按机器速度换算（src/core/testing/machineSpeed.ts）。
// 计时量的是线程 CPU 时间（perfGuard.ts 的 cpuNow）；机器忙（1 分钟平均负载超过核数一半）时跳过，不判失败。

function time<T>(fn: () => T): [T, number] {
  const t0 = cpuNow();
  const r = fn();
  return [r, cpuNow() - t0];
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

describe('性能（40 × 40 网格）', () => {
  it('全量几何、单次规划、增量几何', (ctx) => {
    skipIfBusy(ctx);
    const net = new RoadNetwork();
    const [, buildMs] = time(() => buildGrid(net, 40, 100));
    expect(net.segmentCount).toBe(2 * 40 * 39);
    expect(validateNetwork(net)).toEqual([]);

    const [cache, fullMs] = time(() => new GeometryCache(net));

    // 单次规划：在网格的一个街区里修一条短路（T 形接到路段中间）、一条穿过一条路的路、一条空地上的路
    // 网格线在 x, y = -1950 + 100k。新路口离两侧路口各 50 m，每条臂最多用 22.5 m（路段长的 45%）；
    // collector-4 正交时转角路缘弧起点离节点 19.5 m 放得下，斜交十几度就超出
    const reqs = [
      roadRequest(net, v(-1900, -1950), v(-1900, -1890)),
      roadRequest(net, v(-1900, -1900), v(-1900, -1800)),
      roadRequest(net, v(3000, 3000), v(3100, 3000)),
    ];
    console.log(`建网格 ${buildMs.toFixed(0)} ms，全量几何 ${fullMs.toFixed(0)} ms`);
    const planTimes: number[][] = reqs.map(() => []);
    for (let k = 0; k < 30; k++) {
      reqs.forEach((req, i) => {
        const [r, ms] = time(() => planAddRoad(net, req));
        if (!r.ok) throw new Error(r.errors.join('；'));
        planTimes[i]!.push(ms);
      });
    }
    const planMedian = planTimes.map(median);

    // 局部修改后的增量几何
    const r = planAddRoad(net, reqs[1]!);
    if (!r.ok) throw new Error(r.errors.join());
    let updated = 0;
    cache.events.on('change', (e) => (updated = e.segments.updated.length + e.nodes.updated.length));
    const [, incMs] = time(() => net.applyChangeset(r.changeset, 'forward'));

    console.log(
      [
        `路段数 ${net.segmentCount}，节点数 ${net.nodeCount}`,
        `用 planAddRoad 建网格（80 条长路，含分割）：${buildMs.toFixed(0)} ms`,
        `全量几何：${fullMs.toFixed(0)} ms`,
        `单次 planAddRoad 中位数：T 形 ${planMedian[0]!.toFixed(2)} ms，穿过一条路 ${planMedian[1]!.toFixed(2)} ms，空地 ${planMedian[2]!.toFixed(2)} ms`,
        `增量几何（应用变更集 + 重算 ${updated} 个对象）：${incMs.toFixed(2)} ms`,
        machineSpeedReport(loadavg()),
      ].join('\n'),
    );
    // 宽松断言：规格目标是规划 < 2 ms、局部修改 < 16 ms
    expect(planMedian.every((t) => t < scaledLimit(20))).toBe(true);
    expect(incMs).toBeLessThan(scaledLimit(100));
    expect(fullMs).toBeLessThan(scaledLimit(30000));
  }, 300000);

  it('computeSnap / measureRoad 单次调用', (ctx) => {
    skipIfBusy(ctx);
    const net = new RoadNetwork();
    buildGrid(net, 40, 100);
    const rnd = mulberry32(7);
    const settings = { grid: true, align: true, angle: true };
    // 光标在网格范围内随机取（网格线在 -1950 + 100k）；起点放在一条横向路上
    const start = computeSnap(net, {
      cursor: v(-1925, -1950),
      elevation: 0,
      radius: 8,
      role: 'start',
      crossSectionId: 'local-2',
      start: null,
      control: null,
      previousDirection: null,
      settings,
      free: false,
    });
    expect(start.kind).toBe('segment');
    const placed = { position: start.position, elevation: 0, target: start.target };
    const queries: SnapQuery[] = [];
    for (let i = 0; i < 600; i++) {
      const cursor = v(-1950 + rnd() * 3900, -1950 + rnd() * 3900);
      const radius = [4, 8, 16][i % 3]!;
      const role = i % 2 === 0 ? 'start' : 'end';
      queries.push({
        cursor,
        elevation: 0,
        radius,
        role,
        crossSectionId: 'local-2',
        start: role === 'end' ? placed : null,
        control: null,
        previousDirection: role === 'end' && i % 4 === 1 ? { x: 1, y: 0 } : null,
        settings,
        free: false,
      });
    }
    // 预热（JIT、路段曲线缓存）
    for (const q of queries) computeSnap(net, q);
    const snapTimes: number[] = [];
    const kinds = new Map<string, number>();
    for (const q of queries) {
      const [r, ms] = time(() => computeSnap(net, q));
      snapTimes.push(ms);
      kinds.set(r.kind, (kinds.get(r.kind) ?? 0) + 1);
    }
    const measureTimes: number[] = [];
    for (const q of queries.slice(0, 200)) {
      const end = computeSnap(net, { ...q, role: 'end', start: placed });
      const [, ms] = time(() =>
        measureRoad(net, { start: placed, end: { position: end.position, elevation: 0, target: end.target }, control: null, previousDirection: null }),
      );
      measureTimes.push(ms);
    }
    const sorted = [...snapTimes].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
    console.log(
      [
        `computeSnap（路段 ${net.segmentCount}，${queries.length} 次，半径 4 / 8 / 16 m）：中位数 ${median(snapTimes).toFixed(3)} ms，p95 ${p95.toFixed(3)} ms，最大 ${sorted[sorted.length - 1]!.toFixed(3)} ms`,
        `结果分布：${[...kinds].map(([k, n]) => `${k} ${n}`).join('，')}`,
        `measureRoad 中位数 ${median(measureTimes).toFixed(3)} ms`,
        machineSpeedReport(loadavg()),
      ].join('\n'),
    );
    // 规格目标：中位数 < 1 ms（M4）
    expect(median(snapTimes)).toBeLessThan(scaledLimit(1));
  }, 300000);
});
