import { MID_CROSSING_END_GAP } from '../geometry/constants';
import { isCombinedSectionId } from './combinedSection';
import type { LaneEditResult } from './laneOperations';
import { checkPlannedChange } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import { done, fail, removeMidMark, splitSegmentWithNode } from './segmentNodeEdit';
import type { NodeId, SegmentId } from './types';
import type { NetworkView, ReadonlyRoadSegment } from './view';

// 分段点（docs/design/road-rules.md"一条路"）：路段中间的一个 2 条臂节点，带 splitPoint。
// 放分段点把路段切成两段（都沿用原路段的交通属性），两侧成为两条路，分别改横断面和限速；
// 去掉分段点时两侧能合成一段就合回去（segmentNodeEdit.ts 的 removeMidMark）。

/** 分段点离路口、断头或另一个分段点至少这么远（米），沿路量到节点中心；够放下横断面变化的渐变段和路口退让。 */
export const SPLIT_POINT_END_GAP = MID_CROSSING_END_GAP;

/** splitPoint 的结构问题（validateNetwork 用）：节点要正好是 2 条不同路段的臂。 */
export function splitPointProblems(net: RoadNetwork, nodeId: NodeId): string[] {
  const node = net.getNode(nodeId);
  if (!node) return [];
  if (node.segments.length !== 2 || node.segments[0] === node.segments[1]) return [`节点 ${nodeId} 是分段点，但不是 2 条不同路段相接的节点`];
  return [];
}

/** 端点的叫法：另一个分段点，或路口、断头。 */
function endName(view: NetworkView, nodeId: NodeId): string {
  return view.getNode(nodeId)?.splitPoint ? '另一个分段点' : '路口或路的尽头';
}

/** 距离 d（米）不够时的提示：写离什么、现在多远、还差多少（距离取整数下限，差值 = 最小距离 − 该整数，两数相加正好是最小距离）。 */
function shortMessage(what: string, d: number): string {
  return `离${what}只有 ${Math.floor(d)} m，至少要 ${SPLIT_POINT_END_GAP} m，再远 ${SPLIT_POINT_END_GAP - Math.floor(d)} m`;
}

/** 路段 seg 上弧长 s 处放分段点的距离问题：离某一端不到 SPLIT_POINT_END_GAP 时写明离什么、差多少米。 */
function gapProblem(view: NetworkView, seg: ReadonlyRoadSegment, length: number, s: number): string | null {
  const ends: [number, NodeId][] = [
    [s, seg.start],
    [length - s, seg.end],
  ];
  for (const [d, nid] of ends) {
    if (d < SPLIT_POINT_END_GAP) return shortMessage(endName(view, nid), d);
  }
  return null;
}

/** 拖动后的分段点要满足的放置条件：两侧路段离各自另一端都不近于 SPLIT_POINT_END_GAP；满足返回 null。 */
export function splitPointPlacementProblem(view: NetworkView, nodeId: NodeId): string | null {
  const node = view.getNode(nodeId);
  if (!node?.splitPoint) return null;
  for (const sid of node.segments) {
    const seg = view.getSegment(sid)!;
    const length = view.getCurve(sid)!.length;
    const far = seg.start === nodeId ? seg.end : seg.start;
    if (length < SPLIT_POINT_END_GAP) return shortMessage(endName(view, far), length);
  }
  return null;
}

/**
 * 在路段弧长 s 处放一个分段点。
 * 环形路段、主辅路的组合路段、带变速车道或端点偏移的路段、离端点不到 SPLIT_POINT_END_GAP、桥上、隧道里、两端路口放不下时拒绝。
 */
export function planAddSplitPoint(net: RoadNetwork, segmentId: SegmentId, s: number): LaneEditResult {
  const seg = net.getSegment(segmentId);
  const c = net.getCurve(segmentId);
  if (!seg || !c) return fail(`路段 ${segmentId} 不存在`);
  if (seg.start === seg.end) return fail('首尾相接的环形路段上不能设分段点');
  if (isCombinedSectionId(seg.crossSectionId)) return fail('主辅路里不能设分段点');
  // 附加车道的渐变位置和端点偏移按整条路段记，切开后两段都带着不对应的数据
  if (seg.auxLanes?.length) return fail('带变速车道的路段上不能设分段点');
  if (seg.startShift !== undefined || seg.endShift !== undefined) return fail('接在匝道或变宽点上的路段不能设分段点');
  const gap = gapProblem(net, seg, c.length, s);
  if (gap) return fail(gap);
  const split = splitSegmentWithNode(net, seg, c, s, () => ({ splitPoint: true }), '分段点');
  if (typeof split === 'string') return fail(split);
  const { base, a, b, changeset } = split;
  const errors: string[] = [];
  const warnings: string[] = [];
  checkPlannedChange(base, changeset, [a.id, b.id], errors, warnings);
  if (errors.length) return { ok: false, errors, warnings };
  return done(changeset, warnings);
}

/** 去掉分段点；两侧路段能无损合成一段时合回去，合不成（两侧横断面或限速不同等）时留下普通接缝。 */
export function planRemoveSplitPoint(net: RoadNetwork, nodeId: NodeId): LaneEditResult {
  if (!net.getNode(nodeId)?.splitPoint) return fail('这里没有分段点');
  return removeMidMark(net, nodeId, 'splitPoint');
}
