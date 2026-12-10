import type { NodeId } from '../core/network/types';
import type { ApproachStats } from '../sim/engine/junctionStats';
import { NodeWatch } from './NodeWatch';
import type { TrafficSim } from './TrafficSim';

// 编辑模式选中路口时查询各进口的平均延误，给圆盘菜单中心显示（docs/design/ui.md"点选编辑"）。

/** 路口的平均延误（秒/车）：各进口延误按流量加权平均；没有车通过的进口不算，都没有时为 null。 */
export interface JunctionDelay {
  readonly node: NodeId;
  readonly seconds: number | null;
}

export class JunctionDelayWatch extends NodeWatch<JunctionDelay> {
  constructor(
    private readonly traffic: TrafficSim,
    push: (delay: JunctionDelay | null) => void,
  ) {
    super(1, push);
  }

  protected query(node: NodeId, done: (delay: JunctionDelay) => void): void {
    this.traffic.inspectJunction(node, (stats) => done({ node, seconds: weightedDelay(stats?.approaches ?? []) }));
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
