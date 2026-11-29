import { type Changeset, cloneNode, cloneSegment, isEmptyChangeset } from '../commands/Changeset';
import { nodeHeightAboveGround } from '../ground';
import { distance, sub } from '../math/vec';
import type { Vec2 } from '../math/types';
import { approachFixes } from './approachRules';
import { isCombinedSectionId } from './combinedSection';
import { isSingleCarriageway, totalWidth } from './crossSections';
import { GROUND_TOLERANCE, MIN_HEIGHT_ABOVE_GROUND, tooDeepMessage } from './rules';
import { type PlanBase, checkPlannedChange, toPlanBase, urbanRunWarnings, extendBase } from './planBase';
import { dualSplitNode, isShiftedTransition, rampFork, rampJunction } from './rampRules';
import type { RoadNetwork } from './RoadNetwork';
import type { NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { OverlayView } from './view';

// 拖动节点：改位置和离地高度，只改形状（节点、路段 id 不变，连接关系不变）。
// 节点上每条路段在这一端的控制点跟着平移，端点处的切向保持；校验沿用 checkPlannedChange。

export interface MoveNodeRequest {
  readonly nodeId: NodeId;
  /** 新位置；不给时位置不变。 */
  readonly position?: Vec2;
  /** 新高程（米，绝对高度）；不给时不变。 */
  readonly elevation?: number;
}

export type MoveNodeResult =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[]; readonly segmentIds: SegmentId[] }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

/** 与 sid 贴合成双幅的另一幅：同一个单幅横断面、反向、中线间距等于单幅宽（护栏贴护栏）。 */
export function pairedCarriageway(base: PlanBase, sid: SegmentId): SegmentId | null {
  const seg = base.getSegment(sid)!;
  const cs = base.getCrossSection(seg.crossSectionId)!;
  if (!isSingleCarriageway(cs)) return null;
  const width = totalWidth(cs);
  const c = base.getCurve(sid)!;
  const mid = c.points[Math.floor(c.points.length / 2)]!;
  const reach = width + 2;
  const found = base.querySegments({ minX: mid.x - reach, minY: mid.y - reach, maxX: mid.x + reach, maxY: mid.y + reach });
  for (const other of found) {
    if (other === sid) continue;
    const o = base.getSegment(other)!;
    if (o.crossSectionId !== seg.crossSectionId) continue;
    const oc = base.getCurve(other)!;
    let best = Infinity;
    for (const p of oc.points) best = Math.min(best, distance(p, mid));
    if (Math.abs(best - width) < 1.5) {
      // 反向：o 的起点到终点的方向与 seg 大致相反
      const dseg = sub(c.points[c.points.length - 1]!, c.points[0]!);
      const dother = sub(oc.points[oc.points.length - 1]!, oc.points[0]!);
      if (dseg.x * dother.x + dseg.y * dother.y < 0) return other;
    }
  }
  return null;
}

/** 节点上有不能直接拖动的东西时返回原因：匝道的分合流节点、带偏移或附加车道的路段、双幅成对的路段。 */
export function nodeMoveBlocker(base: PlanBase, nodeId: NodeId): string | null {
  const node = base.getNode(nodeId);
  if (!node) return '节点不存在';
  if (rampJunction(base, nodeId) || dualSplitNode(base, nodeId) || rampFork(base, nodeId) || isShiftedTransition(base, nodeId)) {
    return '分合流点、分幅点和变宽点不能拖动（在匝道上重画整条匝道，或拆了重修）';
  }
  for (const sid of node.segments) {
    const s = base.getSegment(sid)!;
    if (s.auxLanes?.length || s.startShift !== undefined || s.endShift !== undefined) return '带变速车道或匝道偏移的路段不能拖动节点（重画整条匝道）';
    if (pairedCarriageway(base, sid) !== null) return '双幅成对的路段不支持拖动（拆了重修）';
    // 组合路段两端的合幅点按各幅的位置放好，拖动交点会让组合路段与两侧的各条平行路错开
    if (isCombinedSectionId(s.crossSectionId)) return '连着组合路段（主辅路合幅）的节点不能拖动（拆了重修）';
  }
  return null;
}

export function planMoveNode(network: RoadNetwork | PlanBase, req: MoveNodeRequest): MoveNodeResult {
  const base = toPlanBase(network);
  const blocked = nodeMoveBlocker(base, req.nodeId);
  if (blocked) return { ok: false, errors: [blocked], warnings: [] };
  const node = base.getNode(req.nodeId)! as RoadNode;
  const position = req.position ?? node.position;
  const elevation = req.elevation ?? node.elevation;
  const dx = position.x - node.position.x;
  const dy = position.y - node.position.y;
  const next: RoadNode = { ...cloneNode(node), position: { x: position.x, y: position.y }, elevation };
  const above = nodeHeightAboveGround(base, next);
  if (above < MIN_HEIGHT_ABOVE_GROUND - GROUND_TOLERANCE) return { ok: false, errors: [`${tooDeepMessage('道路')}（离地 ${above.toFixed(1)} m）`], warnings: [] };
  const modified: { before: RoadSegment; after: RoadSegment }[] = [];
  const ids: SegmentId[] = [];
  for (const sid of [...node.segments].sort((a, b) => a - b)) {
    const s = base.getSegment(sid)! as RoadSegment;
    const after = cloneSegment(s);
    if (s.start === node.id) after.c1 = { x: s.c1.x + dx, y: s.c1.y + dy };
    if (s.end === node.id) after.c2 = { x: s.c2.x + dx, y: s.c2.y + dy };
    modified.push({ before: cloneSegment(s), after });
    ids.push(sid);
  }
  let changeset: Changeset = {
    nodes: { added: [], removed: [], modified: [{ before: cloneNode(node), after: next }] },
    segments: { added: [], removed: [], modified },
  };
  const errors: string[] = [];
  const warnings: string[] = [];
  checkPlannedChange(base, changeset, ids, errors, warnings);
  if (errors.length > 0) return { ok: false, errors, warnings };
  // 展宽、掉头开口放不下：拒绝，不悄悄清掉玩家的设定
  const view = new OverlayView(base, changeset);
  const touched = new Set<NodeId>([node.id]);
  for (const sid of ids) {
    const s = view.getSegment(sid)!;
    touched.add(s.start);
    touched.add(s.end);
  }
  const fix = approachFixes(view, touched);
  if (!isEmptyChangeset(fix.changeset)) return { ok: false, errors: ['进口道展宽或掉头开口在新位置放不下（先去掉再拖动）'], warnings };
  warnings.push(...urbanRunWarnings(extendBase(base, changeset), ids));
  return { ok: true, changeset, warnings: [...new Set(warnings)], segmentIds: ids };
}
