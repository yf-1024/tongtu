import { EDGE_CONNECTION, EDGE_LANE, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from '../graph/types';
import type { LaneGraph } from '../graph/types';
import type { EngineState } from './state';

// 路口各进口的排队、延误和转向流量（docs/modules/sim-engine.md"路段用车与路口统计"）。只读引擎状态，不改变模拟。

/** 车速低于它（m/s）算在排队。 */
const QUEUE_SPEED = 1;
/** 计算延误时平均车速的下限（m/s），避免车速接近 0 时延误趋于无穷。 */
const MIN_SPEED = 0.5;
/** 流量低于它（辆/小时）且边上没有车时没有观测：进口延误为 null，整体车速比不统计这条边。 */
const OBSERVED_FLOW = 1;

/**
 * 车道边的后继全是另一路段的车道边：车到达节点只能直行（接入口的零长度直连）。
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
  /** 各转向的流量（辆/小时）：该进口的连接边流量按转向求和；接入口零长度直连的直行流量计入 straight。 */
  readonly left: number;
  readonly straight: number;
  readonly right: number;
  readonly uturn: number;
}

export interface JunctionStats {
  readonly node: number;
  readonly approaches: readonly ApproachStats[];
}

type Acc = {
  segment: number;
  direction: number;
  queueCount: number;
  queueLength: number;
  delaySum: number;
  flowSum: number;
  turns: [number, number, number, number];
  /** 只能直行通过节点的车道边的流量（接入口的零长度直连）。 */
  through: number;
};

/** 一个节点上按进口累计的中间量。 */
interface NodeAcc {
  readonly byKey: Map<number, Acc>;
  /** 延续、分合流等节点的直连也没有连接边，但那整个节点都不是路口；有连接边的节点上才把直连算作路口直行。 */
  hasConnection: boolean;
}

/** 遍历机动车边累计各节点的进口数据；only 不为 null 时只累计这一个节点。 */
function accumulate(st: EngineState, only: number | null): Map<number, NodeAcc> {
  const { g, store, lists, edgeStats } = st;
  const nodes = new Map<number, NodeAcc>();
  const nodeAcc = (node: number): NodeAcc => {
    let n = nodes.get(node);
    if (!n) nodes.set(node, (n = { byKey: new Map(), hasConnection: false }));
    return n;
  };
  const acc = (n: NodeAcc, e: number): Acc => {
    const segment = g.edgeSegment[e]!;
    const direction = g.edgeDirection[e]!;
    const key = segment * 2 + direction;
    let a = n.byKey.get(key);
    if (!a) n.byKey.set(key, (a = { segment, direction, queueCount: 0, queueLength: 0, delaySum: 0, flowSum: 0, turns: [0, 0, 0, 0], through: 0 }));
    return a;
  };
  for (let e = 0; e < g.bikeEdgeStart; e++) {
    if (g.edgeKind[e] === EDGE_LANE && (only === null || g.edgeToNode[e] === only)) {
      const a = acc(nodeAcc(g.edgeToNode[e]!), e);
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
    } else if (g.edgeKind[e] === EDGE_CONNECTION && (only === null || g.edgeFromNode[e] === only)) {
      const n = nodeAcc(g.edgeFromNode[e]!);
      n.hasConnection = true;
      const a = acc(n, e);
      const flow = edgeStats.flow[e]!;
      const turn = g.edgeTurn[e];
      if (turn === TURN_LEFT) a.turns[0] += flow;
      else if (turn === TURN_STRAIGHT) a.turns[1] += flow;
      else if (turn === TURN_RIGHT) a.turns[2] += flow;
      else if (turn === TURN_UTURN) a.turns[3] += flow;
    }
  }
  return nodes;
}

function finish(node: number, n: NodeAcc | undefined): JunctionStats {
  const approaches = [...(n?.byKey.values() ?? [])]
    .sort((x, y) => x.segment - y.segment || x.direction - y.direction)
    .map((a) => ({
      segment: a.segment,
      direction: a.direction,
      queueCount: a.queueCount,
      queueLength: a.queueLength,
      delay: a.flowSum < OBSERVED_FLOW ? null : a.delaySum / a.flowSum,
      left: a.turns[0],
      straight: a.turns[1] + (n!.hasConnection ? a.through : 0),
      right: a.turns[2],
      uturn: a.turns[3],
    }));
  return { node, approaches };
}

export function junctionStats(st: EngineState, node: number): JunctionStats {
  return finish(node, accumulate(st, node).get(node));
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

export interface BusyJunction {
  readonly node: number;
  /** 平均延误（秒/车），口径同路口面板（weightedDelay）。 */
  readonly delay: number;
  /** 排队最长的进口的排队长度（米）。 */
  readonly queueLength: number;
}

export interface TrafficOverview {
  /** 整体车速比：有观测的车道边按边长加权平均的车速比；路网上没有有观测的路段时为 null。 */
  readonly speedRatio: number | null;
  /** 平均延误最大的路口，从大到小；limit 为 null 时是全部有观测的路口（交通管理清单用）。 */
  readonly busiest: readonly BusyJunction[];
}

/**
 * 整体车速比：有观测的车道边按边长加权平均。
 * GB/T 33171-2016 第 8.1 条按路段评价运行状况，附录 A 的路网指标按严重拥堵里程比例（长度）统计；
 * 不用每辆车瞬时车速的算术平均，避免路口排队等灯的车按辆各算一份、把全城比值压低。
 */
function overallSpeedRatio(st: EngineState): number | null {
  const { g, edgeStats, lists } = st;
  let sum = 0;
  let total = 0;
  for (let e = 0; e < g.bikeEdgeStart; e++) {
    if (g.edgeKind[e] !== EDGE_LANE) continue;
    if (edgeStats.flow[e]! < OBSERVED_FLOW && lists.count[e] === 0) continue;
    const length = g.edgeLength[e]!;
    sum += length * (edgeStats.speed[e]! / g.edgeSpeed[e]!);
    total += length;
  }
  return total > 0 ? sum / total : null;
}

export function trafficOverview(st: EngineState, limit: number | null): TrafficOverview {
  return { speedRatio: overallSpeedRatio(st), busiest: busiestJunctions(st, limit) };
}

/**
 * 平均延误最大的路口，从大到小；只列有连接边的路口，没有观测的不列。
 * limit 为 null 时返回全部（含延误为 0 的），交通管理清单要看全路网；给了数时只取前 limit 个，延误为 0 的不列。
 */
function busiestJunctions(st: EngineState, limit: number | null): BusyJunction[] {
  const result: BusyJunction[] = [];
  for (const [node, n] of accumulate(st, null)) {
    if (!n.hasConnection) continue;
    const stats = finish(node, n);
    const delay = weightedDelay(stats.approaches);
    if (delay === null || (limit !== null && delay <= 0)) continue;
    result.push({ node, delay, queueLength: Math.max(0, ...stats.approaches.map((a) => a.queueLength)) });
  }
  result.sort((x, y) => y.delay - x.delay || x.node - y.node);
  return limit === null ? result : result.slice(0, limit);
}
