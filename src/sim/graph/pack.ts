import type { BorderNodes } from './border';
import { ALL_VEHICLE_TYPES } from '../../core/vehicleTypes';
import type { NodeId, SegmentId } from '../../core/network/types';
import { packCrosswalks } from './packCrosswalks';
import { packSignals } from './packSignals';
import type { NodePart } from './nodePart';
import type { ConflictDraft } from './drafts';
import { type PathBlock, pathLength } from './paths';
import { columnOf, laneOfColumn } from './bikeColumns';
import type { SegmentPart } from './segmentPart';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph, TURN_NONE } from './types';

// 整图打包：把各路段、各节点的中间结果按边的编号规则写进一份新的车道图。
// 每次编译都整图打包一次，车道图的数组全部新分配，不与中间结果共用（车道图会整体转移给 Worker）。

/** 从 (项, 值) 对构造 CSR；同一项内按对的出现顺序排列。 */
function pairsToCsr(n: number, owners: Int32Array, values: Int32Array): { start: Uint32Array; items: Int32Array } {
  const start = new Uint32Array(n + 1);
  for (let k = 0; k < owners.length; k++) start[owners[k]! + 1]!++;
  for (let i = 0; i < n; i++) start[i + 1]! += start[i]!;
  const fill = start.slice(0, n);
  const items = new Int32Array(owners.length);
  for (let k = 0; k < owners.length; k++) items[fill[owners[k]!]!++] = values[k]!;
  return { start, items };
}

/** CSR 每项内部按值升序（插入排序：每项只有几个元素）。 */
function sortWithinItems(start: Uint32Array, items: Int32Array): void {
  for (let e = 0; e + 1 < start.length; e++) {
    const lo = start[e]!;
    const hi = start[e + 1]!;
    for (let i = lo + 1; i < hi; i++) {
      const x = items[i]!;
      let j = i - 1;
      while (j >= lo && items[j]! > x) {
        items[j + 1] = items[j]!;
        j--;
      }
      items[j + 1] = x;
    }
  }
}

/**
 * 边编号：先是全部机动车道边（路段 id 升序；路段内先是各车道、再是掉头段车道边，都按车道号升序），再是全部机动车连接边（节点 id 升序），
 * 然后是全部非机动车道边（路段 id 升序、车道号升序）、全部自行车连接边（节点 id 升序）。
 * segmentIds、nodeIds 必须升序，并且每个 id 都有中间结果。
 */
export function packLaneGraph(
  segmentIds: readonly SegmentId[],
  segmentParts: ReadonlyMap<SegmentId, SegmentPart>,
  nodeIds: readonly NodeId[],
  nodeParts: ReadonlyMap<NodeId, NodePart>,
  border: BorderNodes,
): LaneGraph {
  const segs = segmentIds.map((id) => segmentParts.get(id)!);
  const nodes = nodeIds.map((id) => nodeParts.get(id)!);
  // 各路段第一条车道边的编号
  const laneBase = new Map<SegmentId, number>();
  let n = 0;
  let pointTotal = 0;
  for (const p of segs) {
    laneBase.set(p.segment, n);
    n += p.count;
    pointTotal += p.paths.pointS.length + p.bike.paths.pointS.length;
  }
  const laneEdgeCount = n;
  let linkTotal = 0;
  let conflictTotal = 0;
  let connectionTotal = 0;
  for (const p of nodes) {
    n += p.count;
    connectionTotal += p.count + p.bikeCount;
    pointTotal += p.paths.pointS.length;
    linkTotal += (p.links.length + p.bikeLinks.length) / 4;
    conflictTotal += p.conflicts.length + p.bikeConflicts.length;
  }
  // 自行车边排在全部机动车边之后：机动车边的编号、冲突编号与不编自行车时相同
  const bikeEdgeStart = n;
  const bikeLaneBase = new Map<SegmentId, number>();
  for (const p of segs) {
    bikeLaneBase.set(p.segment, n);
    n += p.bike.count;
  }
  const bikeConnectionBase: number[] = [];
  for (const p of nodes) {
    bikeConnectionBase.push(n);
    n += p.bikeCount;
  }
  const laneEdge = (sid: SegmentId, laneIndex: number) => laneBase.get(sid)! + segmentParts.get(sid)!.byLane[laneIndex]!;
  // 非机动车道的车道号是编码车道号（bikeColumns.ts）：第 0 列的边加列号
  const bikeLaneEdge = (sid: SegmentId, code: number) =>
    bikeLaneBase.get(sid)! + segmentParts.get(sid)!.bike.byLane[laneOfColumn(code)]! + columnOf(code);
  // 自行车连接边的两端：非机动车道，或混行车道（非机动车道与混行车道之间补的连接，nodePart.ts 的 mixedBikeConnections）
  const bikeEnd = (sid: SegmentId, code: number) =>
    segmentParts.get(sid)!.bike.byLane[laneOfColumn(code)]! >= 0 ? bikeLaneEdge(sid, code) : laneEdge(sid, code);
  const zoneEdge = (sid: SegmentId, laneIndex: number) => laneBase.get(sid)! + segmentParts.get(sid)!.byLaneZone![laneIndex]!;
  let zoneLinkTotal = 0;
  for (const p of segs) zoneLinkTotal += p.zoneLinks.length / 2;

  const edgeKind = new Uint8Array(n);
  const edgeLength = new Float64Array(n);
  const edgeSpeed = new Float64Array(n);
  const edgeSpeedOther = new Float64Array(n);
  const edgeSegment = new Int32Array(n);
  const edgeLane = new Int32Array(n);
  const edgeDirection = new Uint8Array(n);
  const edgeFromNode = new Int32Array(n);
  const edgeToNode = new Int32Array(n);
  const edgeClassRank = new Uint8Array(n);
  const edgeTurn = new Uint8Array(n);
  const edgeVehicleTypes = new Uint8Array(n).fill(ALL_VEHICLE_TYPES);
  const edgeInLane = new Int32Array(n).fill(-1);
  const edgeOutLane = new Int32Array(n).fill(-1);
  const edgeLeft = new Int32Array(n).fill(-1);
  const edgeRight = new Int32Array(n).fill(-1);
  const edgeSolidStart = new Float64Array(n);
  const edgeNoChangeFrom = new Float64Array(n).fill(Infinity);
  const edgeNoChangeTo = new Float64Array(n);
  // 普通边的值：变道不受起点限制、没有车道尽头；有附加车道的路段再写入自己的值
  const edgeChangeFrom = new Float64Array(n);
  const edgeLaneEnd = new Float64Array(n).fill(Infinity);
  const edgeAux = new Uint8Array(n);
  const edgeUturnZone = new Uint8Array(n);
  const edgeEntryS = new Float64Array(n);
  const edgeAlternate = new Uint8Array(n);
  const edgeRing = new Uint8Array(n);
  const ringSegments = new Set<SegmentId>();
  for (const p of segs) if (p.ring) ringSegments.add(p.segment);
  const edgeFirstColumn = Int32Array.from({ length: n }, (_, e) => e);
  const edgeComfortStart = new Uint32Array(n + 1);
  const comfortAt = new Map<number, Float64Array>();
  const pointStart = new Uint32Array(n + 1);
  const points = new Float64Array(pointTotal * 3);
  const pointS = new Float64Array(pointTotal);
  const keys: string[] = new Array<string>(n);

  let pointNext = 0;
  /** 把一组边里第 from … from+count-1 条的采样点复制到第 base 条边起，同时写 pointStart 和边长。必须按边编号升序调用。 */
  const copyPaths = (b: PathBlock, from: number, count: number, base: number) => {
    const p0 = b.pointStart[from]!;
    const p1 = b.pointStart[from + count]!;
    for (let i = 0; i < count; i++) {
      pointStart[base + i] = pointNext + b.pointStart[from + i]! - p0;
      edgeLength[base + i] = pathLength(b, from + i);
    }
    points.set(b.points.subarray(p0 * 3, p1 * 3), pointNext * 3);
    pointS.set(b.pointS.subarray(p0, p1), pointNext);
    pointNext += p1 - p0;
  };

  // 后继以 (边, 后继) 对收集：零长度直连（延续节点、分合流节点、分幅点、进口车道前一段 → 掉头段车道边）、进口车道 → 连接边、连接边 → 出口车道
  const succOwners = new Int32Array(linkTotal + zoneLinkTotal + 2 * connectionTotal);
  const succValues = new Int32Array(succOwners.length);
  let k = 0;
  /** 节点第 from … from+count-1 条连接边写到第 base 条边起；lane 由路段 id 和车道号得到车道边编号（机动车道或非机动车道）。 */
  const copyConnections = (p: NodePart, from: number, count: number, base: number, lane: (sid: SegmentId, laneIndex: number) => number) => {
    const to = from + count;
    copyPaths(p.paths, from, count, base);
    edgeKind.fill(EDGE_CONNECTION, base, base + count);
    edgeFromNode.fill(p.node, base, base + count);
    edgeToNode.fill(p.node, base, base + count);
    edgeSegment.set(p.inSegment.subarray(from, to), base);
    // 自行车连接的进口车道号是编码车道号（bikeColumns.ts），这里只存车道号
    for (let i = from; i < to; i++) edgeLane[base + i - from] = laneOfColumn(p.inLane[i]!);
    edgeSpeed.set(p.speed.subarray(from, to), base);
    edgeSpeedOther.set(p.speedOther.subarray(from, to), base);
    edgeDirection.set(p.direction.subarray(from, to), base);
    edgeClassRank.set(p.classRank.subarray(from, to), base);
    edgeTurn.set(p.turn.subarray(from, to), base);
    edgeEntryS.set(p.entry.subarray(from, to), base);
    edgeAlternate.set(p.alternate.subarray(from, to), base);
    for (let i = from; i < to; i++) edgeRing[base + i - from] = (ringSegments.has(p.inSegment[i]!) ? 1 : 0) | (ringSegments.has(p.outSegment[i]!) ? 2 : 0);
    edgeVehicleTypes.set(p.vehicleTypes.subarray(from, to), base);
    for (let i = from; i < to; i++) {
      const e = base + i - from;
      const a = p.inZone[i] === 1 ? zoneEdge(p.inSegment[i]!, p.inLane[i]!) : lane(p.inSegment[i]!, p.inLane[i]!);
      const b = lane(p.outSegment[i]!, p.outLane[i]!);
      keys[e] = p.keys[i]!;
      edgeInLane[e] = a;
      edgeOutLane[e] = b;
      // 一端是混行车道（机动车道边）的自行车连接边与那条机动车道边之间不记后继、前驱：机动车的导航、寻路、选车道、找前后车
      // 只看机动车边的后继和前驱，结果与不补这些连接时相同；自行车按 edgeInLane、edgeOutLane 另建后继表（engine/biking/bikeRoutes.ts）
      if (e < bikeEdgeStart || a >= bikeEdgeStart) {
        succOwners[k] = a;
        succValues[k++] = e;
      }
      if (e < bikeEdgeStart || b >= bikeEdgeStart) {
        succOwners[k] = e;
        succValues[k++] = b;
      }
    }
  };

  let e0 = 0;
  for (const p of segs) {
    copyPaths(p.paths, 0, p.count, e0);
    edgeSegment.fill(p.segment, e0, e0 + p.count);
    if (p.ring) edgeRing.fill(3, e0, e0 + p.count);
    edgeSpeed.set(p.edgeSpeed, e0);
    edgeSpeedOther.set(p.edgeSpeedOther, e0);
    edgeVehicleTypes.set(p.edgeTypes, e0);
    edgeClassRank.fill(p.classRank, e0, e0 + p.count);
    edgeLane.set(p.lane, e0);
    edgeDirection.set(p.direction, e0);
    edgeFromNode.set(p.fromNode, e0);
    edgeToNode.set(p.toNode, e0);
    edgeSolidStart.set(p.solidStart, e0);
    if (p.noChangeFrom) {
      edgeNoChangeFrom.set(p.noChangeFrom, e0);
      edgeNoChangeTo.set(p.noChangeTo!, e0);
    }
    if (p.changeFrom) edgeChangeFrom.set(p.changeFrom, e0);
    if (p.laneEnd) edgeLaneEnd.set(p.laneEnd, e0);
    if (p.aux) edgeAux.set(p.aux, e0);
    if (p.zone) edgeUturnZone.set(p.zone, e0);
    for (let i = 0; i < p.count; i++) {
      keys[e0 + i] = p.keys[i]!;
      if (p.mixed[i] === 1) edgeVehicleTypes[e0 + i]! |= p.bikeTypes;
      if (p.left[i]! >= 0) edgeLeft[e0 + i] = e0 + p.left[i]!;
      if (p.right[i]! >= 0) edgeRight[e0 + i] = e0 + p.right[i]!;
      const comfort = p.comfort[i];
      if (comfort) comfortAt.set(e0 + i, comfort);
    }
    e0 += p.count;
  }
  for (const p of segs) {
    const base = laneBase.get(p.segment)!;
    for (let i = 0; i < p.zoneLinks.length; i += 2) {
      succOwners[k] = base + p.zoneLinks[i]!;
      succValues[k++] = base + p.zoneLinks[i + 1]!;
    }
  }
  const connectionBase: number[] = [];
  for (const p of nodes) {
    const l = p.links;
    for (let i = 0; i < l.length; i += 4) {
      succOwners[k] = laneEdge(l[i]!, l[i + 1]!);
      succValues[k++] = laneEdge(l[i + 2]!, l[i + 3]!);
    }
    connectionBase.push(e0);
    copyConnections(p, 0, p.count, e0, laneEdge);
    e0 += p.count;
  }
  // ---- 自行车边：非机动车道边，再是自行车连接边 ----
  for (const p of segs) {
    const b = p.bike;
    copyPaths(b.paths, 0, b.count, e0);
    edgeSegment.fill(p.segment, e0, e0 + b.count);
    edgeSpeed.fill(p.speed, e0, e0 + b.count);
    edgeSpeedOther.fill(p.speedOther, e0, e0 + b.count);
    edgeVehicleTypes.fill(p.bikeTypes, e0, e0 + b.count);
    edgeClassRank.fill(p.classRank, e0, e0 + b.count);
    edgeLane.set(b.lane, e0);
    edgeDirection.set(b.direction, e0);
    edgeFromNode.set(b.fromNode, e0);
    edgeToNode.set(b.toNode, e0);
    for (let i = 0; i < b.count; i++) {
      const e = e0 + i;
      keys[e] = b.keys[i]!;
      // 列之间整条都能变道（自行车的变道见 engine/laneChange/laneChanger.ts 的 considerBike）
      edgeSolidStart[e] = edgeLength[e]!;
      const c = b.column[i]!;
      edgeFirstColumn[e] = e - c;
      if (c > 0) {
        edgeLeft[e] = e - 1;
        edgeRight[e - 1] = e;
      }
    }
    e0 += b.count;
  }
  for (const p of nodes) {
    const l = p.bikeLinks;
    for (let i = 0; i < l.length; i += 4) {
      succOwners[k] = bikeLaneEdge(l[i]!, l[i + 1]!);
      succValues[k++] = bikeLaneEdge(l[i + 2]!, l[i + 3]!);
    }
    copyConnections(p, p.count, p.bikeCount, e0, bikeEnd);
    e0 += p.bikeCount;
  }
  pointStart[n] = pointTotal;
  edgeKind.fill(EDGE_LANE, 0, laneEdgeCount);
  edgeTurn.fill(TURN_NONE, 0, laneEdgeCount);

  const succ = pairsToCsr(n, succOwners.subarray(0, k), succValues.subarray(0, k));
  sortWithinItems(succ.start, succ.items);
  // 前驱：把 (后继, 边) 对按边编号升序生成，所以每条边的前驱也按编号升序
  const predOwners = new Int32Array(succ.items.length);
  const predValues = new Int32Array(succ.items.length);
  for (let e = 0, j = 0; e < n; e++) {
    for (let i = succ.start[e]!; i < succ.start[e + 1]!; i++, j++) {
      predOwners[j] = succ.items[i]!;
      predValues[j] = e;
    }
  }
  const pred = pairsToCsr(n, predOwners, predValues);

  // ---- 冲突：先是机动车连接之间的（节点 id 升序，节点内沿用中间结果里的顺序），再是含自行车连接的（同样排法） ----
  const m = conflictTotal;
  const conflictKind = new Uint8Array(m);
  const conflictA = new Int32Array(m);
  const conflictB = new Int32Array(m);
  const conflictSA = new Float64Array(m);
  const conflictSB = new Float64Array(m);
  const conflictWinner = new Uint8Array(m);
  const conflictSignalWinner = new Uint8Array(m);
  const conflictRule = new Uint8Array(m);
  const conflictOwners = new Int32Array(m * 2);
  const conflictValues = new Int32Array(m * 2);
  let c = 0;
  /** 节点内序号 → 边编号：机动车连接边、自行车连接边。 */
  const edgeOf = (ni: number, local: number) => {
    const p = nodes[ni]!;
    return local < p.count ? connectionBase[ni]! + local : bikeConnectionBase[ni]! + local - p.count;
  };
  const addConflicts = (ni: number, list: readonly ConflictDraft[], winners: Uint8Array) => {
    for (let i = 0; i < list.length; i++) {
      const d = list[i]!;
      const a = edgeOf(ni, d.a);
      const b = edgeOf(ni, d.b);
      conflictKind[c] = d.kind;
      conflictA[c] = a;
      conflictB[c] = b;
      conflictSA[c] = d.sa;
      conflictSB[c] = d.sb;
      conflictWinner[c] = d.winner;
      conflictSignalWinner[c] = winners[i]!;
      conflictRule[c] = d.rule;
      conflictOwners[c * 2] = a;
      conflictOwners[c * 2 + 1] = b;
      conflictValues[c * 2] = c;
      conflictValues[c * 2 + 1] = c;
      c++;
    }
  };
  for (let ni = 0; ni < nodes.length; ni++) addConflicts(ni, nodes[ni]!.conflicts, nodes[ni]!.signalWinners);
  // 含自行车连接的冲突排在全部机动车冲突之后
  for (let ni = 0; ni < nodes.length; ni++) addConflicts(ni, nodes[ni]!.bikeConflicts, nodes[ni]!.bikeSignalWinners);
  let comfortTotal = 0;
  for (let e = 0; e < n; e++) {
    edgeComfortStart[e] = comfortTotal;
    comfortTotal += comfortAt.get(e)?.length ?? 0;
  }
  edgeComfortStart[n] = comfortTotal;
  const comfortSpeed = new Float64Array(comfortTotal);
  for (const [e, v] of comfortAt) comfortSpeed.set(v, edgeComfortStart[e]!);
  const edgeConflicts = pairsToCsr(n, conflictOwners, conflictValues);
  const signals = packSignals(n, nodes, connectionBase, bikeConnectionBase);
  for (let ni = 0; ni < nodes.length; ni++) signals.edgeSign.set(nodes[ni]!.bikeSign, bikeConnectionBase[ni]!);

  return {
    edgeCount: n,
    laneEdgeCount,
    bikeEdgeStart,
    borderNodes: border.borderNodes,
    borderSide: border.borderSide,
    edgeKind,
    edgeLength,
    edgeSpeed,
    edgeSpeedOther,
    edgeSegment,
    edgeLane,
    edgeDirection,
    edgeFromNode,
    edgeToNode,
    edgeClassRank,
    edgeTurn,
    edgeVehicleTypes,
    edgeInLane,
    edgeOutLane,
    edgeLeft,
    edgeRight,
    edgeSolidStart,
    ...(segs.some((p) => p.noChangeFrom) ? { edgeNoChangeFrom, edgeNoChangeTo } : {}),
    edgeChangeFrom,
    edgeLaneEnd,
    edgeAux,
    edgeUturnZone,
    edgeEntryS,
    edgeAlternate,
    edgeRing,
    edgeFirstColumn,
    edgeComfortStart,
    comfortSpeed,
    pointStart,
    points,
    pointS,
    succStart: succ.start,
    succ: succ.items,
    predStart: pred.start,
    pred: pred.items,
    conflictCount: m,
    conflictKind,
    conflictA,
    conflictB,
    conflictSA,
    conflictSB,
    conflictWinner,
    conflictRule,
    edgeConflictStart: edgeConflicts.start,
    edgeConflicts: edgeConflicts.items,
    conflictSignalWinner,
    ...signals,
    ...packCrosswalks(n, nodes, connectionBase, bikeConnectionBase),
    keys,
  };
}
