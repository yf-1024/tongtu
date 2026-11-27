import type { NodeId } from '../core/network/types';
import type { CrosswalkReadings } from '../ui/store';
import type { TrafficSim } from './TrafficSim';

// 信号模式选中路口时查询它的横道行人统计（docs/modules/pedestrians.md"统计"），给交通子面板的"行人过街"一行。

/** 选中期间每隔这么久（真实时间，秒）查询一次。 */
const QUERY_INTERVAL = 0.5;

export class CrosswalkWatch {
  private node: NodeId | null = null;
  private timer = 0;
  /** 每次换选中的路口加 1；查询结果回来时选中的已经换了就丢弃。 */
  private serial = 0;

  constructor(
    private readonly traffic: TrafficSim,
    /** 结果变化时调用：查询结果回来、换选中的路口时。 */
    private readonly push: (info: CrosswalkReadings | null) => void,
  ) {}

  /** 每帧调用：node 是信号模式选中的路口（TrafficTool.signalNode），realDt 是真实时间（秒）。 */
  frame(node: NodeId | null, realDt: number): void {
    if (node !== this.node) {
      this.node = node;
      this.serial++;
      this.timer = 0;
      this.push(null);
    }
    if (node === null) return;
    this.timer -= realDt;
    if (this.timer > 0) return;
    this.timer = QUERY_INTERVAL;
    const serial = this.serial;
    this.traffic.inspectCrosswalks(node, (readings) => {
      if (serial === this.serial) this.push(readings === null ? null : { node, readings });
    });
  }
}
