import { type Changeset, cloneNode, emptyChangeset, sameNode } from '../commands/Changeset';
import { buildJunctionGeometry } from '../geometry/junction';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { junctionShapeProblem } from '../geometry/junctionProblems';
import { openingArmProblem } from '../geometry/nodeType';
import { UTURN_OPENING_ZONE_GAP, UTURN_ZONE_FAR } from '../geometry/constants';
import { approachFixes } from './approachRules';
import type { LaneEditResult } from './laneOperations';
import { checkPlannedChange } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_SEGMENT_LENGTH } from './rules';
import { segmentProfile } from './segmentProfile';
import { done, fail, removeMidMark, splitSegmentWithNode } from './segmentNodeEdit';
import type { NodeId, RoadNode, RoadSegment, SegmentId, UturnOpening } from './types';
import { type NetworkView, OverlayView } from './view';

// 掉头开口（docs/modules/junction-settings.md"掉头开口"）：路段中间的一个节点，带 uturnOpening。
// 放开口把路段切成两段，去掉开口时两段能合成一段就合回去。几何和车道连接见 geometry/nodeType.ts 的 openingFrom。

/** uturnOpening 的结构问题（validateNetwork 用）：from 非空、升序不重复、都是这个节点的臂。 */
export function uturnOpeningProblems(view: NetworkView, nodeId: NodeId, opening: UturnOpening): string[] {
  const node = view.getNode(nodeId);
  if (!node) return [];
  const out: string[] = [];
  const from = opening.from;
  if (from.length === 0) out.push(`节点 ${nodeId} 的掉头开口没有允许掉头的方向`);
  for (let i = 1; i < from.length; i++) if (!(from[i - 1]! < from[i]!)) out.push(`节点 ${nodeId} 的掉头开口方向没有按升序或有重复`);
  for (const s of from) if (!node.segments.includes(s)) out.push(`节点 ${nodeId} 的掉头开口引用的路段 ${s} 不是它的臂`);
  return out;
}

/**
 * 在路段弧长 s 处放一个掉头开口：把路段切成两段（都沿用原路段的交通属性），中间的新节点带 uturnOpening，两个方向都能掉头。
 * 路段不能放开口、离端点太近、开口或两端路口放不下、放不下掉头路径时拒绝。
 */
export function planAddUturnOpening(net: RoadNetwork, segmentId: SegmentId, s: number): LaneEditResult {
  const seg = net.getSegment(segmentId);
  const cs = seg && net.getCrossSection(seg.crossSectionId);
  const c = net.getCurve(segmentId);
  if (!seg || !cs || !c) return fail(`路段 ${segmentId} 不存在`);
  if (seg.start === seg.end) return fail('首尾相接的环形路段上不能设掉头开口');
  const problem = openingArmProblem(seg, cs, segmentProfile(net, seg));
  if (problem) return fail(problem);
  if (s < MIN_SEGMENT_LENGTH || c.length - s < MIN_SEGMENT_LENGTH) return fail('离路段端点太近，放不下掉头开口');
  if (nearZone(net, seg, s, c.length)) return fail(`离路口掉头段不到 ${UTURN_OPENING_ZONE_GAP} m，不能设掉头开口`);
  const split = splitSegmentWithNode(net, seg, c, s, (first, second) => ({ uturnOpening: { from: [first, second] } }), '桥上不能设掉头开口');
  if (typeof split === 'string') return fail(split);
  const { base, node, a, b, changeset } = split;
  // 先查开口自己：离路口太近时端点路口的退让往往也放不下，按节点 id 顺序检查会先报出路口的通用文字
  const view = new OverlayView(net, changeset);
  const layout = computeJunctionLayout(view, node.id);
  if (!layout?.opening) return fail('这里不能设掉头开口');
  const own = junctionShapeProblem(layout);
  if (own) return fail(own);
  if (approachFixes(view, [seg.start, seg.end]).warnings.length) return fail('离进口道加车道的位置太近，放不下掉头开口');
  const errors: string[] = [];
  const warnings: string[] = [];
  checkPlannedChange(base, changeset, [a.id, b.id], errors, warnings);
  if (errors.length) return { ok: false, errors, warnings };
  const opening = openingUturns(view, node.id);
  if (opening.length === 0) return fail('路面太窄，放不下掉头路径');
  node.uturnOpening = { from: opening };
  return done(changeset, warnings);
}

/** 弧长 s 处离这条路段两端路口的掉头段上游端不到 UTURN_OPENING_ZONE_GAP：两处掉头挨得太近，掉头车流互相干扰。 */
function nearZone(net: RoadNetwork, seg: RoadSegment, s: number, length: number): boolean {
  for (const end of ['start', 'end'] as const) {
    const layout = computeJunctionLayout(net, end === 'start' ? seg.start : seg.end);
    const i = layout ? layout.arms.findIndex((a) => a.segmentId === seg.id && a.end === end) : -1;
    if (i < 0 || !layout!.zones[i]) continue;
    const far = layout!.cuts[i]!.cutback + UTURN_ZONE_FAR;
    const d = end === 'start' ? s - far : length - s - far;
    if (d < UTURN_OPENING_ZONE_GAP) return true;
  }
  return false;
}

/** 开口节点上实际生成了掉头连接的驶入路段，升序。 */
function openingUturns(view: NetworkView, nodeId: NodeId): SegmentId[] {
  const j = buildJunctionGeometry(view, nodeId);
  if (!j) return [];
  return [...new Set(j.connections.filter((c) => c.turn === 'uturn').map((c) => c.from.segment))].sort((x, y) => x - y);
}

/** 改开口允许掉头的方向；from 不能为空，每个方向都要放得下掉头路径。 */
export function planSetUturnOpening(net: RoadNetwork, nodeId: NodeId, from: readonly SegmentId[]): LaneEditResult {
  const n = net.getNode(nodeId);
  if (!n?.uturnOpening) return fail('这里没有掉头开口');
  const sorted = [...new Set(from)].sort((x, y) => x - y);
  if (sorted.length === 0) return fail('至少要留一个方向能掉头；不要开口时删除它');
  const before = cloneNode(n as RoadNode);
  const after: RoadNode = { ...cloneNode(before), uturnOpening: { from: sorted } };
  const problems = uturnOpeningProblems(net, nodeId, after.uturnOpening!);
  if (problems.length) return fail(...problems);
  if (sameNode(before, after)) return done(emptyChangeset());
  const changeset: Changeset = {
    nodes: { added: [], removed: [], modified: [{ before, after }] },
    segments: { added: [], removed: [], modified: [] },
  };
  const possible = new Set(openingUturns(new OverlayView(net, changeset), nodeId));
  if (sorted.some((s) => !possible.has(s))) return fail('这个方向放不下掉头路径');
  return done(changeset);
}

/** 去掉开口；两侧路段能无损合成一段时合回去，合不成（两侧交通属性不同等）时留下普通接缝。 */
export function planRemoveUturnOpening(net: RoadNetwork, nodeId: NodeId): LaneEditResult {
  if (!net.getNode(nodeId)?.uturnOpening) return fail('这里没有掉头开口');
  return removeMidMark(net, nodeId, 'uturnOpening');
}
