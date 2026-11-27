import { cloneNode, emptyChangeset, sameNode } from '../commands/Changeset';
import { MID_CROSSING_END_GAP } from '../geometry/constants';
import { junctionCrossings } from '../geometry/crossings';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { midCrossingArmProblem } from '../geometry/nodeType';
import type { LaneEditResult } from './laneOperations';
import { checkPlannedChange } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import { done, fail, removeMidMark, splitSegmentWithNode } from './segmentNodeEdit';
import { segmentProfile } from './segmentProfile';
import type { MidCrossingControl, NodeId, RoadNode, SegmentId } from './types';
import { OverlayView } from './view';

// 路段人行横道（docs/modules/junction-settings.md"路段人行横道"）：路段中间的一个 2 条臂节点，带 midCrossing。
// 放横道把路段切成两段，去掉横道时两段能合成一段就合回去。几何见 geometry/nodeType.ts 的 crossingFrom。

/** midCrossing 的结构问题（validateNetwork 用）：节点要正好是 2 条不同路段的臂。 */
export function midCrossingProblems(net: RoadNetwork, nodeId: NodeId): string[] {
  const node = net.getNode(nodeId);
  if (!node) return [];
  if (node.segments.length !== 2 || node.segments[0] === node.segments[1]) return [`节点 ${nodeId} 带路段人行横道，但不是 2 条不同路段相接的节点`];
  return [];
}

/**
 * 在路段弧长 s 处放一条路段人行横道：把路段切成两段（都沿用原路段的交通属性），中间的新节点带 midCrossing。
 * 路段不能放、离端点不到 MID_CROSSING_END_GAP、桥上、两端路口放不下时拒绝。
 */
export function planAddMidCrossing(net: RoadNetwork, segmentId: SegmentId, s: number, control: MidCrossingControl): LaneEditResult {
  const seg = net.getSegment(segmentId);
  const cs = seg && net.getCrossSection(seg.crossSectionId);
  const c = net.getCurve(segmentId);
  if (!seg || !cs || !c) return fail(`路段 ${segmentId} 不存在`);
  if (seg.start === seg.end) return fail('首尾相接的环形路段上不能设路段人行横道');
  const problem = midCrossingArmProblem(seg, cs, segmentProfile(net, seg));
  if (problem) return fail(problem);
  if (s < MID_CROSSING_END_GAP || c.length - s < MID_CROSSING_END_GAP) return fail(`离路段端点不到 ${MID_CROSSING_END_GAP} m，不能设路段人行横道`);
  const split = splitSegmentWithNode(net, seg, c, s, () => ({ midCrossing: { control } }), '桥上不能设路段人行横道');
  if (typeof split === 'string') return fail(split);
  const { base, node, a, b, changeset } = split;
  // 横道带画不出来（两侧没有人行道、退让放不下）时，停止线和灯会画出来但没有横道，拒绝
  const layout = computeJunctionLayout(new OverlayView(net, changeset), node.id);
  if (!layout?.crossing) return fail('这里不能设路段人行横道');
  if (junctionCrossings(layout).bands.length === 0) return fail('这条路两侧没有人行道或位置太窄，放不下人行横道');
  const errors: string[] = [];
  const warnings: string[] = [];
  checkPlannedChange(base, changeset, [a.id, b.id], errors, warnings);
  if (errors.length) return { ok: false, errors, warnings };
  return done(changeset, warnings);
}

/** 改路段横道的控制方式（斑马线 / 行人按钮信号）。 */
export function planSetMidCrossingControl(net: RoadNetwork, nodeId: NodeId, control: MidCrossingControl): LaneEditResult {
  const n = net.getNode(nodeId);
  if (!n?.midCrossing) return fail('这里没有路段人行横道');
  const before = cloneNode(n as RoadNode);
  const after: RoadNode = { ...cloneNode(before), midCrossing: { control } };
  if (sameNode(before, after)) return done(emptyChangeset());
  return done({
    nodes: { added: [], removed: [], modified: [{ before, after }] },
    segments: { added: [], removed: [], modified: [] },
  });
}

/** 去掉横道；两侧路段能无损合成一段时合回去，合不成（两侧交通属性不同等）时留下普通接缝。 */
export function planRemoveMidCrossing(net: RoadNetwork, nodeId: NodeId): LaneEditResult {
  if (!net.getNode(nodeId)?.midCrossing) return fail('这里没有路段人行横道');
  return removeMidMark(net, nodeId, 'midCrossing');
}
