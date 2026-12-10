import type { NodeId } from '../core/network/types';
import type { CrosswalkReadings } from '../ui/store';
import { NodeWatch } from './NodeWatch';
import type { TrafficSim } from './TrafficSim';

// 信号模式选中路口时查询它的横道行人统计（docs/modules/pedestrians.md"统计"），给交通子面板的"行人过街"一行。

export class CrosswalkWatch extends NodeWatch<CrosswalkReadings> {
  constructor(
    private readonly traffic: TrafficSim,
    push: (info: CrosswalkReadings | null) => void,
  ) {
    super(0.5, push);
  }

  protected query(node: NodeId, done: (info: CrosswalkReadings | null) => void): void {
    this.traffic.inspectCrosswalks(node, (readings) => done(readings === null ? null : { node, readings }));
  }
}
