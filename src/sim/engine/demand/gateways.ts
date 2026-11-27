import type { LaneGraph } from '../../graph/types';
import type { RouteGraph } from '../routing/routeGraph';

// 临时出入口（docs/modules/demand.md"出入口"）：断头节点，即只连着一条路段的节点。落在地图边界上的是对外出入口（LaneGraph.borderNodes）。
// 驶出车道：从这个节点出发、没有前驱、一开始就能驶入（edgeChangeFrom 为 0）的车道边；驶入：到达这个节点、没有后继的车道边所在的有向路段。

export interface Gateways {
  readonly count: number;
  readonly node: Int32Array;
  /** 驶出车道：outLanes[outLaneStart[i]] …，按车道边编号升序。 */
  readonly outLaneStart: Uint32Array;
  readonly outLanes: Int32Array;
  /** 驶出车道所在的有向路段；没有驶出车道为 -1。 */
  readonly outDs: Int32Array;
  /** 驶入车道所在的有向路段（终点）；没有驶入车道为 -1。 */
  readonly inDs: Int32Array;
  /** 驶入车道数（到达这个节点、没有后继的车道边）。 */
  readonly inLaneCount: Uint8Array;
  /** 所在路段的道路等级（ROAD_CLASS_RANK）。 */
  readonly classRank: Uint8Array;
  /** 对外出入口所在的地图边（MAP_SIDES 序号）；内部断头为 -1。 */
  readonly side: Int8Array;
  /** 对外出入口的个数。 */
  readonly borderCount: number;
  /** 节点 id → 出入口编号。 */
  readonly byNode: ReadonlyMap<number, number>;
  /** 从出入口 i 的驶出车道能到达的其他出入口（有驶入车道），升序：reach[reachStart[i]] …。 */
  readonly reachStart: Uint32Array;
  readonly reach: Int32Array;
}

export function findGateways(g: LaneGraph, rg: RouteGraph): Gateways {
  // 每个节点连着的路段（只看车道边）
  const segsAt = new Map<number, Set<number>>();
  const touch = (node: number, seg: number) => {
    let set = segsAt.get(node);
    if (!set) segsAt.set(node, (set = new Set()));
    set.add(seg);
  };
  for (let e = 0; e < g.laneEdgeCount; e++) {
    touch(g.edgeFromNode[e]!, g.edgeSegment[e]!);
    touch(g.edgeToNode[e]!, g.edgeSegment[e]!);
  }
  const nodes = [...segsAt].filter(([, segs]) => segs.size === 1).map(([n]) => n).sort((a, b) => a - b);

  const out: number[][] = nodes.map(() => []);
  const inDs = new Int32Array(nodes.length).fill(-1);
  const inLaneCount = new Uint8Array(nodes.length);
  const classRank = new Uint8Array(nodes.length);
  const side = new Int8Array(nodes.length).fill(-1);
  const byNode = new Map<number, number>();
  nodes.forEach((n, i) => byNode.set(n, i));
  let borderCount = 0;
  g.borderNodes.forEach((n, k) => {
    const i = byNode.get(n);
    if (i === undefined) return;
    side[i] = g.borderSide[k]!;
    borderCount++;
  });
  for (let e = 0; e < g.laneEdgeCount; e++) {
    const from = byNode.get(g.edgeFromNode[e]!);
    // 进口道展宽的新车道（铺满整条路段，起点宽度为 0，只能从旁边车道换入）不生成车辆；附加车道照旧
    const approachOnly = g.edgeChangeFrom[e]! > 0 && g.edgeAux[e] === 0;
    if (from !== undefined && g.predStart[e + 1] === g.predStart[e] && !approachOnly) out[from]!.push(e);
    if (from !== undefined) classRank[from] = g.edgeClassRank[e]!;
    const to = byNode.get(g.edgeToNode[e]!);
    if (to !== undefined && g.succStart[e + 1] === g.succStart[e]) {
      inDs[to] = rg.edgeDs[e]!;
      inLaneCount[to]!++;
      classRank[to] = g.edgeClassRank[e]!;
    }
  }
  const outLaneStart = new Uint32Array(nodes.length + 1);
  const outLanes: number[] = [];
  const outDs = new Int32Array(nodes.length).fill(-1);
  out.forEach((lanes, i) => {
    outLaneStart[i] = outLanes.length;
    outLanes.push(...lanes);
    if (lanes.length > 0) outDs[i] = rg.edgeDs[lanes[0]!]!;
  });
  outLaneStart[nodes.length] = outLanes.length;
  const { reachStart, reach } = findReach(rg, outDs, inDs);
  return {
    count: nodes.length,
    node: Int32Array.from(nodes),
    outLaneStart,
    outLanes: Int32Array.from(outLanes),
    outDs,
    inDs,
    inLaneCount,
    classRank,
    side,
    borderCount,
    byNode,
    reachStart,
    reach,
  };
}

/**
 * 每个出入口沿寻路图（有向路段 + 转向）能到达的其他出入口。每个起点做一次深度优先搜索，
 * 耗时为出入口数 × 有向路段数，只在编译车道图后算一次。
 */
function findReach(rg: RouteGraph, outDs: Int32Array, inDs: Int32Array): { reachStart: Uint32Array; reach: Int32Array } {
  const n = outDs.length;
  // 有向路段 → 以它为驶入路段的出入口；一条有向路段只到达一个节点，最多对应一个出入口
  const gatewayOf = new Int32Array(rg.count).fill(-1);
  for (let j = 0; j < n; j++) if (inDs[j]! >= 0) gatewayOf[inDs[j]!] = j;
  const seen = new Int32Array(rg.count).fill(-1);
  const stack = new Int32Array(rg.count);
  const reachStart = new Uint32Array(n + 1);
  const reach: number[] = [];
  for (let i = 0; i < n; i++) {
    reachStart[i] = reach.length;
    const from = outDs[i]!;
    if (from < 0) continue;
    const found: number[] = [];
    let top = 0;
    stack[top++] = from;
    seen[from] = i;
    while (top > 0) {
      const d = stack[--top]!;
      const j = gatewayOf[d]!;
      if (j >= 0 && j !== i) found.push(j);
      for (let k = rg.succStart[d]!; k < rg.succStart[d + 1]!; k++) {
        const x = rg.succ[k]!;
        if (seen[x] === i) continue;
        seen[x] = i;
        stack[top++] = x;
      }
    }
    found.sort((a, b) => a - b);
    reach.push(...found);
  }
  reachStart[n] = reach.length;
  return { reachStart, reach: Int32Array.from(reach) };
}
