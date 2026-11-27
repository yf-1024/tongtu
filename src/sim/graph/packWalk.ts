import type { NodeId, SegmentId } from '../../core/network/types';
import { PathBlockBuilder, pathLength } from './paths';
import { type WalkNodePart, type WalkSegmentPart, effectiveWidth, sidewalkKey } from './walkPart';
import { WALK_SIDEWALK, type WalkGraph } from './walkTypes';

// 整图打包步行网络：编号规则见 walkTypes.ts。数组全部新分配。

/** segmentIds、nodeIds 必须升序，并且每个 id 都有中间结果。 */
export function packWalk(
  segmentIds: readonly SegmentId[],
  segmentParts: ReadonlyMap<SegmentId, WalkSegmentPart>,
  nodeIds: readonly NodeId[],
  nodeParts: ReadonlyMap<NodeId, WalkNodePart>,
): WalkGraph {
  const segs = segmentIds.map((id) => segmentParts.get(id)!);
  const nodes = nodeIds.map((id) => nodeParts.get(id)!);
  // 顶点：各节点依次排；人行道端点 (路段, 端, 侧) → 全图顶点编号
  const vertexBase: number[] = [];
  const endVertex = new Map<number, number>();
  const endId = (segment: number, end: number, side: number) => segment * 4 + end * 2 + side;
  let vertexCount = 0;
  for (const p of nodes) {
    vertexBase.push(vertexCount);
    for (let i = 0; i < p.ends.length; i += 4) endVertex.set(endId(p.ends[i]!, p.ends[i + 1]!, p.ends[i + 2]!), vertexCount + p.ends[i + 3]!);
    vertexCount += p.vertices.length / 3;
  }
  const vertexPoints = new Float64Array(vertexCount * 3);
  nodes.forEach((p, ni) => vertexPoints.set(p.vertices, vertexBase[ni]! * 3));

  // 路段人行道边：没有对应顶点说明两端节点的中间结果与路段不同步，属于编译错误
  const sidewalks = new PathBlockBuilder();
  const swKind: number[] = [];
  const swFrom: number[] = [];
  const swTo: number[] = [];
  const swWidth: number[] = [];
  const swSegment: number[] = [];
  const swKeys: string[] = [];
  for (const p of segs) {
    for (const [side, ws] of [[0, p.left] as const, [1, p.right] as const]) {
      if (!ws) continue;
      const from = endVertex.get(endId(p.segment, 0, side));
      const to = endVertex.get(endId(p.segment, 1, side));
      if (from === undefined || to === undefined) throw new Error(`路段 ${p.segment} 的人行道端点不在步行网络里`);
      sidewalks.add(ws.line);
      swKind.push(WALK_SIDEWALK);
      swFrom.push(from);
      swTo.push(to);
      swWidth.push(effectiveWidth(ws.width));
      swSegment.push(p.segment);
      swKeys.push(sidewalkKey(p.segment, side === 0 ? 'left' : 'right'));
    }
  }
  const swPaths = sidewalks.build();
  const swCount = swKeys.length;

  let edgeCount = swCount;
  let pointTotal = swPaths.pointS.length;
  for (const p of nodes) {
    edgeCount += p.count;
    pointTotal += p.paths.pointS.length;
  }
  const edgeKind = new Uint8Array(edgeCount);
  const edgeFrom = new Int32Array(edgeCount);
  const edgeTo = new Int32Array(edgeCount);
  const edgeLength = new Float64Array(edgeCount);
  const edgeWidth = new Float64Array(edgeCount);
  const edgeSegment = new Int32Array(edgeCount);
  const edgeNode = new Int32Array(edgeCount).fill(-1);
  const edgeCrosswalk = new Int32Array(edgeCount).fill(-1);
  const pointStart = new Uint32Array(edgeCount + 1);
  const points = new Float64Array(pointTotal * 3);
  const pointS = new Float64Array(pointTotal);
  const keys: string[] = [];

  edgeKind.set(swKind);
  edgeFrom.set(swFrom);
  edgeTo.set(swTo);
  edgeWidth.set(swWidth);
  edgeSegment.set(swSegment);
  pointStart.set(swPaths.pointStart);
  points.set(swPaths.points);
  pointS.set(swPaths.pointS);
  keys.push(...swKeys);
  for (let e = 0; e < swCount; e++) edgeLength[e] = pathLength(swPaths, e);

  let e = swCount;
  let crosswalkBase = 0;
  nodes.forEach((p, ni) => {
    const vb = vertexBase[ni]!;
    const pointBase = pointStart[e]!;
    points.set(p.paths.points, pointBase * 3);
    pointS.set(p.paths.pointS, pointBase);
    for (let k = 0; k < p.count; k++, e++) {
      edgeKind[e] = p.kind[k]!;
      edgeFrom[e] = vb + p.from[k]!;
      edgeTo[e] = vb + p.to[k]!;
      edgeLength[e] = pathLength(p.paths, k);
      edgeWidth[e] = p.width[k]!;
      edgeSegment[e] = p.segment[k]!;
      edgeNode[e] = p.node;
      edgeCrosswalk[e] = p.crosswalk[k]! < 0 ? -1 : crosswalkBase + p.crosswalk[k]!;
      pointStart[e + 1] = pointBase + p.paths.pointStart[k + 1]!;
      keys.push(p.keys[k]!);
    }
    crosswalkBase += p.crosswalkCount;
  });

  // 顶点连着的边（CSR，按边编号升序）
  const vertexEdgeStart = new Uint32Array(vertexCount + 1);
  for (let k = 0; k < edgeCount; k++) {
    vertexEdgeStart[edgeFrom[k]! + 1]!++;
    if (edgeTo[k] !== edgeFrom[k]) vertexEdgeStart[edgeTo[k]! + 1]!++;
  }
  for (let v = 0; v < vertexCount; v++) vertexEdgeStart[v + 1]! += vertexEdgeStart[v]!;
  const vertexEdges = new Int32Array(vertexEdgeStart[vertexCount]!);
  const fill = vertexEdgeStart.slice(0, vertexCount);
  for (let k = 0; k < edgeCount; k++) {
    vertexEdges[fill[edgeFrom[k]!]!++] = k;
    if (edgeTo[k] !== edgeFrom[k]) vertexEdges[fill[edgeTo[k]!]!++] = k;
  }

  return {
    vertexCount,
    vertexPoints,
    vertexEdgeStart,
    vertexEdges,
    edgeCount,
    edgeKind,
    edgeFrom,
    edgeTo,
    edgeLength,
    edgeWidth,
    edgeSegment,
    edgeNode,
    edgeCrosswalk,
    pointStart,
    points,
    pointS,
    keys,
  };
}
