import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { SplitRecord } from './engine/segmentSplits';
import { LaneGraphCompiler } from './graph/compile';
import type { CompileOptions } from './graph/segmentPart';
import type { LaneGraph } from './graph/types';

// 路网到模拟的同步：增量编译车道图，并按顺序收集上次换图以来的路段切分与合并（Simulation.setGraph 用）。
// 浏览器（TrafficSim）和 Node（api/headless.ts）共用，不依赖 three。

export class GraphSync {
  private readonly compiler: LaneGraphCompiler;
  private splits: SplitRecord[] = [];
  private readonly unsubscribe: () => void;

  constructor(network: RoadNetwork, geometry: GeometryCache, options: CompileOptions) {
    this.compiler = new LaneGraphCompiler(network, geometry, options);
    this.unsubscribe = network.events.on('change', (e) => {
      for (const s of e.splits) this.splits.push({ ...s, merge: false });
      for (const s of e.merges) this.splits.push({ ...s, merge: true });
    });
  }

  /** 当前路网的车道图；出错时抛出，已收集的切分记录保留。 */
  compile(): LaneGraph {
    return this.compiler.compile();
  }

  /** 取走并清空上次取走以来的切分与合并记录；车道图成功交给模拟之后调用。 */
  takeSplits(): SplitRecord[] {
    const out = this.splits;
    this.splits = [];
    return out;
  }

  dispose(): void {
    this.unsubscribe();
    this.compiler.dispose();
  }
}
