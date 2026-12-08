import { EDGE_CONNECTION, EDGE_LANE, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from '../graph/types';
import type { LaneGraph } from '../graph/types';
import type { EngineState } from './state';

// 路口各进口的排队、延误和转向流量（docs/modules/sim-engine.md"路段用车与路口统计"）。只读引擎状态，不改变模拟。

/** 车速低于它（m/s）算在排队。 */
const QUEUE_SPEED = 1;
/** 计算延误时平均车速的下限（m/s），避免车速接近 0 时延误趋于无穷。 */
const MIN_SPEED = 0.5;
/** 进口的总流量低于它（辆/小时）时没有观测，延误为 null。 */
const OBSERVED_FLOW = 1;

/**
 * 车道边的后继全是另一路段的车道边：车到达节点只能直行（接入口主路、对侧辅路的零长度直连）。
 * 同一路段的掉头段切分前后两段也是车道边直连，但不在节点上过路口，不能算直行。
 */
function straightOnly(g: LaneGraph, e: number): boolean {
  const start = g.succStart[e]!;
  const end = g.succStart[e + 1]!;
  if (start === end) return false;
  for (let k = start; k < end; k++) {
    const next = g.succ[k]!;
    if (g.edgeKind[next] !== EDGE_LANE || g.edgeSegment[next] === g.edgeSegment[e]) return false;
  }
  return true;
}

/** 一个进口（驶入该节点的有向路段）。 */
export interface ApproachStats {
  readonly segment: number;
  /** 0 从 start 到 end，1 反向。 */
  readonly direction: number;
  /** 进口车道边上车速低于 1 m/s 的车数。 */
  readonly queueCount: number;
  /** 这些车里车尾离停止线最远的距离（米）：各车道取最大，不超过边长（排到上游边的部分不计）。 */
  readonly queueLength: number;
  /** 平均延误（秒/车，估算）：各进口车道边 L / 平均车速 − L / 限速，按流量加权，不小于 0；没有观测时为 null。 */
  readonly delay: number | null;
  /** 各转向的流量（辆/小时）：该进口的连接边流量按转向求和；接入口主路、对侧辅路的零长度直连直行流量计入 straight。 */
  readonly left: number;
  readonly straight: number;
  readonly right: number;
  readonly uturn: number;
}

export interface JunctionStats {
  readonly node: number;
  readonly approaches: readonly ApproachStats[];
}

export function junctionStats(st: EngineState, node: number): JunctionStats {
  const { g, store, lists, edgeStats } = st;
  type Acc = {
    segment: number;
    direction: number;
    queueCount: number;
    queueLength: number;
    delaySum: number;
    flowSum: number;
    turns: [number, number, number, number];
    /** 只能直行通过节点的车道边的流量（接入口主路、对侧辅路的零长度直连）。 */
    through: number;
  };
  const byKey = new Map<number, Acc>();
  // 延续、分合流等节点的直连也没有连接边，但那整个节点都不是路口；有连接边的节点上才把直连算作路口直行
  let hasConnection = false;
  const acc = (e: number): Acc => {
    const segment = g.edgeSegment[e]!;
    const direction = g.edgeDirection[e]!;
    const key = segment * 2 + direction;
    let a = byKey.get(key);
    if (!a) byKey.set(key, (a = { segment, direction, queueCount: 0, queueLength: 0, delaySum: 0, flowSum: 0, turns: [0, 0, 0, 0], through: 0 }));
    return a;
  };
  for (let e = 0; e < g.bikeEdgeStart; e++) {
    if (g.edgeKind[e] === EDGE_LANE && g.edgeToNode[e] === node) {
      const a = acc(e);
      const length = g.edgeLength[e]!;
      for (let v = lists.front[e]!; v !== -1; v = store.behind[v]!) {
        if (store.v[v]! >= QUEUE_SPEED) continue;
        a.queueCount++;
        a.queueLength = Math.max(a.queueLength, Math.min(length, length - store.s[v]! + store.length[v]!));
      }
      const flow = edgeStats.flow[e]!;
      const delay = Math.max(0, length / Math.max(MIN_SPEED, edgeStats.speed[e]!) - length / g.edgeSpeed[e]!);
      a.delaySum += delay * flow;
      a.flowSum += flow;
      if (straightOnly(g, e)) a.through += flow;
    } else if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeFromNode[e] === node) {
      hasConnection = true;
      const a = acc(e);
      const flow = edgeStats.flow[e]!;
      const turn = g.edgeTurn[e];
      if (turn === TURN_LEFT) a.turns[0] += flow;
      else if (turn === TURN_STRAIGHT) a.turns[1] += flow;
      else if (turn === TURN_RIGHT) a.turns[2] += flow;
      else if (turn === TURN_UTURN) a.turns[3] += flow;
    }
  }
  const approaches = [...byKey.values()]
    .sort((x, y) => x.segment - y.segment || x.direction - y.direction)
    .map((a) => ({
      segment: a.segment,
      direction: a.direction,
      queueCount: a.queueCount,
      queueLength: a.queueLength,
      delay: a.flowSum < OBSERVED_FLOW ? null : a.delaySum / a.flowSum,
      left: a.turns[0],
      straight: a.turns[1] + (hasConnection ? a.through : 0),
      right: a.turns[2],
      uturn: a.turns[3],
    }));
  return { node, approaches };
}
