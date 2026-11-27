import { RoadNetwork } from '../core/network/RoadNetwork';
import { buildGrid } from '../core/testing/scenarios';
import { STRESS_KEEP_DEMAND, STRESS_SIZE, STRESS_SPACING, STRESS_STUB, STRESS_TARGET_VEHICLES, STRESS_WARM_DEMAND } from '../sim/stressScene';
import type { TrafficSim } from './TrafficSim';

export interface StressStats {
  readonly segments: number;
  readonly nodes: number;
  /** buildGrid（规划 + 应用变更集）耗时，毫秒。 */
  readonly generateMs: number;
  /** GeometryCache 全量几何计算耗时。 */
  readonly geometryMs: number;
  /** 首次构建全部网格片段并合并分块的耗时。 */
  readonly meshMs: number;
}

/**
 * 生成 40 × 40 的压力测试网格并换上（setWorld），立即构建网格（flushRoads），分别计时。
 * traffic：每条线两端伸出断头路作出入口，并把出行率设成先升后降。
 */
export function generateStress(
  traffic: boolean,
  sim: TrafficSim,
  setWorld: (net: RoadNetwork) => void,
  flushRoads: () => void,
): StressStats {
  const t0 = performance.now();
  const net = new RoadNetwork();
  buildGrid(net, STRESS_SIZE, STRESS_SPACING, 'collector-4', traffic ? STRESS_STUB : 0);
  const t1 = performance.now();
  setWorld(net);
  const t2 = performance.now();
  flushRoads();
  const t3 = performance.now();
  const stats: StressStats = {
    segments: net.segmentCount,
    nodes: net.nodeCount,
    generateMs: t1 - t0,
    geometryMs: t2 - t1,
    meshMs: t3 - t2,
  };
  if (traffic) {
    // 只改本次的出行率，不写入本地存储
    sim.setDemandRate(STRESS_WARM_DEMAND);
    sim.switchDemandAt(STRESS_TARGET_VEHICLES, STRESS_KEEP_DEMAND);
  }
  return stats;
}

export function stressNotice(s: StressStats): string {
  return (
    `压力测试：${s.segments} 条路段、${s.nodes} 个节点 · 生成 ${(s.generateMs / 1000).toFixed(1)} s · ` +
    `几何 ${s.geometryMs.toFixed(0)} ms · 网格 ${s.meshMs.toFixed(0)} ms`
  );
}
