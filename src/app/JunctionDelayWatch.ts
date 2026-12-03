import type { NodeId } from '../core/network/types';
import type { ApproachStats } from '../sim/engine/junctionStats';
import type { TrafficSim } from './TrafficSim';

// 编辑模式选中路口时查询各进口的平均延误，给圆盘菜单中心显示（docs/design/ui.md"点选编辑"）。

/** 选中期间每隔这么久（真实时间，秒）查询一次。 */
const QUERY_INTERVAL = 1;

/** 路口的平均延误（秒/车）：各进口延误按流量加权平均；没有车通过的进口不算，都没有时为 null。 */
export interface JunctionDelay {
  readonly node: NodeId;
  readonly seconds: number | null;
}

export class JunctionDelayWatch {
  private node: NodeId | null = null;
  private timer = 0;
  /** 每次换选中的路口加 1；查询结果回来时选中的已经换了就丢弃。 */
  private serial = 0;

  constructor(
    private readonly traffic: TrafficSim,
    private readonly push: (delay: JunctionDelay | null) => void,
  ) {}

  /** 每帧调用：node 是选中的路口，realDt 是真实时间（秒）。 */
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
    this.traffic.inspectJunction(node, (stats) => {
      if (serial !== this.serial) return;
      this.push({ node, seconds: weightedDelay(stats?.approaches ?? []) });
    });
  }
}

/** 各进口延误按流量（各转向流量之和）加权平均；没有观测的进口不算，都没有或总流量为 0 时为 null。 */
export function weightedDelay(approaches: readonly ApproachStats[]): number | null {
  let sum = 0;
  let flow = 0;
  for (const a of approaches) {
    if (a.delay === null) continue;
    const q = a.left + a.straight + a.right + a.uturn;
    sum += a.delay * q;
    flow += q;
  }
  return flow > 0 ? sum / flow : null;
}
