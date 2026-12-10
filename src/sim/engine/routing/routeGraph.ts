import { EDGE_LANE, type LaneGraph, TURN_NONE } from '../../graph/types';

// 寻路用的图（docs/modules/routing.md"路线图"）：顶点是有向路段（路段 + 方向），边是路口里存在机动车道连接的转向；
// 延续节点处前后两条车道直接相连，转向记为 TURN_NONE（代价 0）。
// 掉头段车道边（LaneGraph.edgeUturnZone）与进口车道前一段属于同一个有向路段，不算车道（dsLanes 里没有），它接的连接算这个有向路段的转向。
// 只由车道图决定，编译一次后不变。

export interface RouteGraph {
  /** 有向路段的数量。 */
  readonly count: number;
  /** 车道边 → 所在有向路段；连接边为 -1（用它的出口车道边查）。 */
  readonly edgeDs: Int32Array;
  readonly dsSegment: Int32Array;
  readonly dsDirection: Uint8Array;
  readonly dsFromNode: Int32Array;
  readonly dsToNode: Int32Array;
  /** 各车道边长度（含接在后面的掉头段车道边）的平均值（米），用作路段长度。 */
  readonly dsLength: Float64Array;
  /** 各车道限速的最大值（m/s）。 */
  readonly dsSpeedLimit: Float64Array;
  /** 终点节点的位置（节点处各车道端点的平均），用于启发函数。 */
  readonly dsEndX: Float64Array;
  readonly dsEndY: Float64Array;
  /** 有向路段的车道边：dsLanes[dsLaneStart[d]] …，按车道号升序。 */
  readonly dsLaneStart: Uint32Array;
  readonly dsLanes: Int32Array;
  /** 有向路段是环道的路段（LaneGraph.edgeRing 为 3 的车道边）时为 1。 */
  readonly dsRing: Uint8Array;
  /** 后继有向路段（CSR，按编号升序）。 */
  readonly succStart: Uint32Array;
  readonly succ: Int32Array;
  /** 每个后继的转向种类，位掩码 1 << TURN_*；同一对有向路段之间可能有多种转向，寻路时取惩罚最小的。 */
  readonly succTurns: Uint8Array;
  /** 每个后继能走的车型，位 i 为车型 i：底下各条边 edgeVehicleTypes 的并（半径不够的掉头不让大车走）。 */
  readonly succVehicleTypes: Uint8Array;
  /**
   * 每个后继 u → w 由 u 的哪几条车道接出：succLanes[succLaneStart[k]] …，按编号升序（寻路的转向代价用，EdgeStats.turnExtra）。
   * 掉头段车道边接出的连接记在它前面那段车道上；延续节点处是直接相连的车道。
   */
  readonly succLaneStart: Uint32Array;
  readonly succLanes: Int32Array;
}

export function buildRouteGraph(g: LaneGraph): RouteGraph {
  const edgeDs = new Int32Array(g.edgeCount).fill(-1);
  const dsByKey = new Map<number, number>();
  const segs: number[] = [];
  const dirs: number[] = [];
  const lanesOf: number[][] = [];
  for (let e = 0; e < g.laneEdgeCount; e++) {
    if (g.edgeKind[e] !== EDGE_LANE) continue;
    const key = g.edgeSegment[e]! * 2 + g.edgeDirection[e]!;
    let d = dsByKey.get(key);
    if (d === undefined) {
      d = segs.length;
      dsByKey.set(key, d);
      segs.push(g.edgeSegment[e]!);
      dirs.push(g.edgeDirection[e]!);
      lanesOf.push([]);
    }
    edgeDs[e] = d;
    // 掉头段车道边与前一段同属一个有向路段，不另算车道：路段长度、车道数、选车道都按前一段
    if (g.edgeUturnZone[e] === 0) lanesOf[d]!.push(e);
  }
  const count = segs.length;

  // 节点位置：节点处各车道端点的平均
  const nodeSum = new Map<number, [number, number, number]>();
  const addNodePoint = (node: number, p: number) => {
    const acc = nodeSum.get(node) ?? [0, 0, 0];
    acc[0] += g.points[p * 3]!;
    acc[1] += g.points[p * 3 + 1]!;
    acc[2] += 1;
    nodeSum.set(node, acc);
  };
  for (let e = 0; e < g.laneEdgeCount; e++) {
    addNodePoint(g.edgeFromNode[e]!, g.pointStart[e]!);
    addNodePoint(g.edgeToNode[e]!, g.pointStart[e + 1]! - 1);
  }
  const nodePos = (node: number): [number, number] => {
    const acc = nodeSum.get(node)!;
    return [acc[0] / acc[2], acc[1] / acc[2]];
  };

  const dsSegment = Int32Array.from(segs);
  const dsDirection = Uint8Array.from(dirs);
  const dsFromNode = new Int32Array(count);
  const dsToNode = new Int32Array(count);
  const dsLength = new Float64Array(count);
  const dsSpeedLimit = new Float64Array(count);
  const dsEndX = new Float64Array(count);
  const dsEndY = new Float64Array(count);
  const dsLaneStart = new Uint32Array(count + 1);
  const dsLaneList: number[] = [];
  for (let d = 0; d < count; d++) {
    const lanes = lanesOf[d]!;
    const e0 = lanes[0]!;
    dsFromNode[d] = g.edgeFromNode[e0]!;
    dsToNode[d] = g.edgeToNode[e0]!;
    let len = 0;
    let speed = 0;
    for (const e of lanes) {
      len += g.edgeLength[e]!;
      speed = Math.max(speed, g.edgeSpeed[e]!);
      // 进口车道被掉头段切开时加上掉头段车道边：路段长度是整条车道的
      const z = g.succStart[e + 1]! > g.succStart[e]! ? g.succ[g.succStart[e]!]! : -1;
      if (z >= 0 && g.edgeUturnZone[z] === 1) len += g.edgeLength[z]!;
    }
    dsLength[d] = len / lanes.length;
    dsSpeedLimit[d] = speed;
    const [bx, by] = nodePos(dsToNode[d]!);
    dsEndX[d] = bx;
    dsEndY[d] = by;
    dsLaneStart[d] = dsLaneList.length;
    dsLaneList.push(...lanes);
  }
  dsLaneStart[count] = dsLaneList.length;

  // 后继：车道边的后继若是车道边（延续节点），转向为 TURN_NONE；若是连接边，取它的转向和出口车道
  const succSets: Map<number, number>[] = Array.from({ length: count }, () => new Map());
  const typeSets: Map<number, number>[] = Array.from({ length: count }, () => new Map());
  const laneSets: Map<number, Set<number>>[] = Array.from({ length: count }, () => new Map());
  // 掉头段车道边 → 它前面那段车道
  const zoneOwner = new Map<number, number>();
  for (let e = 0; e < g.laneEdgeCount; e++) {
    if (g.edgeKind[e] !== EDGE_LANE || g.edgeUturnZone[e] === 1) continue;
    for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) if (g.edgeUturnZone[g.succ[k]!] === 1) zoneOwner.set(g.succ[k]!, e);
  }
  for (let e = 0; e < g.laneEdgeCount; e++) {
    const d = edgeDs[e]!;
    const lane = zoneOwner.get(e) ?? e;
    for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
      const n = g.succ[k]!;
      if (g.edgeUturnZone[n] === 1) continue;
      const to = g.edgeKind[n] === EDGE_LANE ? n : g.edgeOutLane[n]!;
      const turn = g.edgeKind[n] === EDGE_LANE ? TURN_NONE : g.edgeTurn[n]!;
      const w = edgeDs[to]!;
      const m = succSets[d]!;
      m.set(w, (m.get(w) ?? 0) | (1 << turn));
      const t = typeSets[d]!;
      t.set(w, (t.get(w) ?? 0) | g.edgeVehicleTypes[n]!);
      const l = laneSets[d]!;
      if (!l.has(w)) l.set(w, new Set());
      l.get(w)!.add(lane);
    }
  }
  const succStart = new Uint32Array(count + 1);
  const succList: number[] = [];
  const turnList: number[] = [];
  const typeList: number[] = [];
  const succLaneStart: number[] = [];
  const succLaneList: number[] = [];
  for (let d = 0; d < count; d++) {
    succStart[d] = succList.length;
    for (const [w, turns] of [...succSets[d]!].sort((a, b) => a[0] - b[0])) {
      succList.push(w);
      turnList.push(turns);
      typeList.push(typeSets[d]!.get(w)!);
      succLaneStart.push(succLaneList.length);
      succLaneList.push(...[...laneSets[d]!.get(w)!].sort((a, b) => a - b));
    }
  }
  succStart[count] = succList.length;
  succLaneStart.push(succLaneList.length);

  const dsRing = new Uint8Array(count);
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeRing[e] === 3) dsRing[edgeDs[e]!] = 1;

  return {
    count,
    edgeDs,
    dsSegment,
    dsDirection,
    dsFromNode,
    dsToNode,
    dsLength,
    dsSpeedLimit,
    dsEndX,
    dsEndY,
    dsLaneStart,
    dsLanes: Int32Array.from(dsLaneList),
    dsRing,
    succStart,
    succ: Int32Array.from(succList),
    succTurns: Uint8Array.from(turnList),
    succVehicleTypes: Uint8Array.from(typeList),
    succLaneStart: Uint32Array.from(succLaneStart),
    succLanes: Int32Array.from(succLaneList),
  };
}

/** 边 e 通向的有向路段：车道边是自己所在的，连接边是出口车道所在的。 */
export function edgeTargetDs(g: LaneGraph, rg: RouteGraph, e: number): number {
  return g.edgeKind[e] === EDGE_LANE ? rg.edgeDs[e]! : rg.edgeDs[g.edgeOutLane[e]!]!;
}
