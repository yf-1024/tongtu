import { loadavg } from 'node:os';
import { describe, expect, it } from 'vitest';
import { UndoStack } from '../../core/commands/UndoStack';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { planRemoveSegment } from '../../core/network/operations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { machineSpeedReport, scaledLimit } from '../../core/testing/machineSpeed';
import { cpuNow, skipIfBusy } from '../../core/testing/perfGuard';
import { buildGrid } from '../../core/testing/scenarios';
import { LaneGraphCompiler, compileLaneGraph } from './compile';
import { laneGraphDiff } from './testing';

// 性能测试：实测数字打印出来写进报告。耗时阈值是在 MacBook Pro M4 上定的，按机器速度换算（src/core/testing/machineSpeed.ts）。
// 计时量的是线程 CPU 时间（perfGuard.ts 的 cpuNow）；机器忙（1 分钟平均负载超过核数一半）时跳过，不判失败。

/**
 * 每次计时前先做一次完整的垃圾回收。编译会新建整张车道图的数组，建网格和前一次编译留下的垃圾
 * 会在后面某一次编译里触发长时间回收，耗时算到那一次头上，增量编译和全量编译的比较因此失真。
 * gc 由 vite.config.ts 在性能测试模式下打开（--expose-gc）。
 */
function collectGarbage(): void {
  (globalThis as { gc?: () => void }).gc?.();
}

describe('车道图编译性能（40 × 40 网格）', () => {
  it('全量编译 < 300 ms（M4）', (ctx) => {
    skipIfBusy(ctx);
    const net = new RoadNetwork();
    buildGrid(net, 40, 100);
    const cache = new GeometryCache(net);
    // 第一次包含即时编译的预热，单独计时打印；之后 5 次取中位数
    const t0 = cpuNow();
    let g = compileLaneGraph(net, cache);
    const coldMs = cpuNow() - t0;
    const times: number[] = [];
    for (let k = 0; k < 5; k++) {
      collectGarbage();
      const t1 = cpuNow();
      g = compileLaneGraph(net, cache);
      times.push(cpuNow() - t1);
    }
    const sorted = [...times].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    console.log(
      [
        `路段 ${net.segmentCount}，节点 ${net.nodeCount}`,
        `边 ${g.edgeCount}（车道边 ${g.laneEdgeCount}），采样点 ${g.points.length / 3}，冲突 ${g.conflictCount}`,
        `全量编译：第一次 ${coldMs.toFixed(0)} ms；之后 5 次 ${times.map((t) => t.toFixed(0)).join(' / ')} ms，中位数 ${median.toFixed(0)} ms，阈值 ${scaledLimit(300).toFixed(0)} ms`,
        machineSpeedReport(loadavg()),
      ].join('\n'),
    );
    // 车道边：3120 条路段 × 4 条机动车道，每条车道在掉头连接汇入处（离端口 21.2 m）分成两条边；
    // 驶离 4 个折角的 16 条车道没有掉头汇入，不分。
    // 连接边：内部十字 20 条、边上 T 形 12 条（都含每条臂一条掉头；T 形支路的唯一左转车道多接出口的右侧车道）、角上折角 4 条
    expect(g.edgeCount).toBe(2 * 40 * 39 * 4 * 2 - 16 + 38 * 38 * 20 + 4 * 38 * 12 + 4 * 4);
    // 用中位数判断：单次耗时还会受机器上其他进程的影响
    expect(median).toBeLessThan(scaledLimit(300));
  }, 300000);

  it('修改一条路后增量编译 ≤ 全量编译的五分之一', (ctx) => {
    skipIfBusy(ctx);
    const net = new RoadNetwork();
    buildGrid(net, 40, 100);
    const undo = new UndoStack(net);
    const cache = new GeometryCache(net);
    const compiler = new LaneGraphCompiler(net, cache);
    compiler.compile();
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    // 比的是同一台机器上的两个耗时，阈值不随机器换算。交替进行"删掉网格中部的一条路段"和"撤销"，每次修改后计时增量编译，再计时同一时刻的全量编译
    const ids = net.segmentIds();
    const incTimes: number[] = [];
    const fullTimes: number[] = [];
    for (let k = 0; k < 10; k++) {
      if (k % 2 === 0) {
        const r = planRemoveSegment(net, ids[Math.floor(ids.length / 2) + k * 7]!);
        if (!r.ok) throw new Error(r.errors.join('；'));
        undo.execute('删除', r.changeset);
      } else {
        undo.undo();
      }
      collectGarbage();
      const t0 = cpuNow();
      const inc = compiler.compile();
      incTimes.push(cpuNow() - t0);
      collectGarbage();
      const t1 = cpuNow();
      const full = compileLaneGraph(net, cache);
      fullTimes.push(cpuNow() - t1);
      expect(laneGraphDiff(inc, full)).toBeNull();
    }
    const inc = median(incTimes);
    const full = median(fullTimes);
    console.log(
      [
        machineSpeedReport(loadavg()),
        `增量编译 ${incTimes.map((t) => t.toFixed(1)).join(' / ')} ms，中位数 ${inc.toFixed(1)} ms`,
        `全量编译 ${fullTimes.map((t) => t.toFixed(0)).join(' / ')} ms，中位数 ${full.toFixed(0)} ms`,
      ].join('\n'),
    );
    expect(inc).toBeLessThanOrEqual(full / 5);
    compiler.dispose();
  }, 300000);
});
