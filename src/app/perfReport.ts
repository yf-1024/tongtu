import type { SimLoadInfo } from '../ui/store';
import type { Quantiles } from '../sim/ring';
import { type FramePerf, type FrameReport } from './framePerf';
import type { TrafficSim } from './TrafficSim';

/** 开局各阶段的时间点（loadMarks.ts），按发生顺序；没到的阶段不出现。 */
const LOAD_STAGES = ['脚本开始', '读档', '几何', '车道图发出', '首帧开始', '道路网格', '首帧', '首份快照'] as const;

interface PerformanceWithMemory extends Performance {
  readonly memory?: { readonly usedJSHeapSize: number };
}

export interface PerfReport {
  /** 帧时间和主线程每帧分项，窗口见 framePerf.ts。 */
  readonly frame: FrameReport;
  readonly render: {
    /** 最近一帧的几何体、贴图数量（GPU 资源，只涨不落说明泄漏）。 */
    readonly geometries: number;
    readonly textures: number;
  };
  readonly sim: {
    /** 状态栏用的最近约 1 秒负载；统计时间不够时为 null。 */
    readonly load: SimLoadInfo | null;
    /** 最近一份快照的字节数。 */
    readonly snapshotBytes: number;
    /** 推进请求发出到收到结果（毫秒），含 Worker 计算、写快照、排队和线程间传递。 */
    readonly roundTripMs: Quantiles;
    /** roundTripMs 扣掉 Worker 里 Simulation.advance 的耗时后的部分。 */
    readonly transferMs: Quantiles;
  };
  /** 已用 JS 堆（MB）；浏览器不支持（非 Chromium）时为 null。 */
  readonly heapMB: number | null;
  readonly scale: {
    readonly segments: number;
    readonly vehicles: number;
    /** 过街的人加人行道上的人。 */
    readonly pedestrians: number;
  };
  /** 各开局阶段距页面导航开始的毫秒数。 */
  readonly loadMs: Readonly<Record<string, number>>;
}

export function buildPerfReport(frame: FramePerf, gpu: { geometries: number; textures: number }, traffic: TrafficSim, segments: number): PerfReport {
  const client = traffic.simClient;
  const snapshot = traffic.latestSnapshot();
  const heap = (performance as PerformanceWithMemory).memory?.usedJSHeapSize;
  const loadMs: Record<string, number> = {};
  for (const stage of LOAD_STAGES) {
    const mark = performance.getEntriesByName(`tongtu:${stage}`)[0];
    if (mark) loadMs[stage] = mark.startTime;
  }
  const empty = { median: 0, p95: 0, p99: 0, max: 0 };
  return {
    frame: frame.report(),
    render: { geometries: gpu.geometries, textures: gpu.textures },
    sim: {
      load: traffic.loadInfo(),
      snapshotBytes: client?.snapshotBytesLast ?? 0,
      roundTripMs: client?.roundTripMs.quantiles() ?? empty,
      transferMs: client?.transferMs.quantiles() ?? empty,
    },
    heapMB: heap === undefined ? null : heap / 1048576,
    scale: { segments, vehicles: snapshot?.count ?? 0, pedestrians: snapshot ? snapshot.personCount + snapshot.walkerCount : 0 },
    loadMs,
  };
}
