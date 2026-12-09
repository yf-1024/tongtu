import { type Changeset, cloneNode, cloneSegment, isEmptyChangeset } from '../commands/Changeset';
import { MID_CROSSING_END_GAP } from '../geometry/constants';
import { junctionCrossings } from '../geometry/crossings';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { junctionShapeProblem } from '../geometry/junctionProblems';
import { nodeHeightAboveGround } from '../ground';
import { projectOnPolyline } from '../math/polyline';
import { add, distance, scale, sub } from '../math/vec';
import type { Vec2 } from '../math/types';
import { approachFixes } from './approachRules';
import { isSingleCarriageway, totalWidth } from './crossSections';
import { GROUND_TOLERANCE, MIN_HEIGHT_ABOVE_GROUND, tooDeepMessage } from './rules';
import { type PlanBase, checkPlannedChange, toPlanBase, urbanRunWarnings, extendBase } from './planBase';
import { laneBalanceProblem, laneReductionWarnings, mainRadiusWarnings, rampSpacingWarnings, speedStepWarnings } from './rampChecks';
import { speedChangeLength } from './rampConstants';
import { speedOf } from './segmentSpeed';
import { openingUturns } from './uturnOpenings';
import { splitPointPlacementProblem } from './splitPoints';
import { sideOpeningPlacementProblem, sideOpeningSpacingWarnings } from './sideOpenings';
import { dualSplitNode, isShiftedTransition, rampFork, rampJunction, rampProblems } from './rampRules';
import type { PlanBlocker } from './planBlocker';
import type { RoadNetwork } from './RoadNetwork';
import type { AuxLane, NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { type NetworkView, OverlayView } from './view';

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
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[]; readonly blocker?: PlanBlocker };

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

/** 沿主线外推的长度（米）：只有一侧有主线的节点（分幅点、分岔节点）往另一侧沿切向可拖的范围。 */
const SLIDE_EXTENSION = 300;

/** 从节点出发离开的路段曲线采样点（第一个点在节点处）。 */
function armPoints(base: PlanBase, sid: SegmentId, nodeId: NodeId): Vec2[] {
  const pts = [...base.getCurve(sid)!.points];
  return base.getSegment(sid)!.start === nodeId ? pts : pts.reverse();
}

/** 只能沿路拖的节点：拖动路径（折线，节点在其中）和沿路径的路段（拖动时手柄长度随弦长缩放，不沿路径的支路整体平移）。 */
interface Slide {
  readonly path: Vec2[];
  readonly along: readonly SegmentId[];
}

/**
 * 分合流点、变宽点沿两侧主线；分幅点、分岔节点沿主干并向另一侧沿切向外推；
 * 掉头开口、路段人行横道、主辅路进出口沿两侧的路。不是这些节点时返回 null（可以向任意方向拖）。
 */
function slideOf(base: PlanBase, nodeId: NodeId): Slide | null {
  const node = base.getNode(nodeId);
  if (!node) return null;
  const through = (a: SegmentId, b: SegmentId): Slide => ({ path: [...armPoints(base, a, nodeId).reverse(), ...armPoints(base, b, nodeId).slice(1)], along: [a, b] });
  const ramp = rampJunction(base, nodeId);
  if (ramp) return through(ramp.upstream, ramp.downstream);
  const trunk = dualSplitNode(base, nodeId)?.trunk ?? rampFork(base, nodeId)?.trunk;
  if (trunk !== undefined) {
    const pts = armPoints(base, trunk, nodeId);
    const dir = sub(pts[0]!, pts[1]!);
    const len = Math.hypot(dir.x, dir.y);
    const out = add(pts[0]!, scale(dir, SLIDE_EXTENSION / len));
    return { path: [...pts.reverse(), out], along: [trunk] };
  }
  if (node.segments.length === 2 && (isShiftedTransition(base, nodeId) || node.uturnOpening || node.midCrossing || node.sideOpening || node.splitPoint)) {
    return through(node.segments[0]!, node.segments[1]!);
  }
  return null;
}

export function slidePath(base: PlanBase, nodeId: NodeId): Vec2[] | null {
  return slideOf(base, nodeId)?.path ?? null;
}

/** 把想拖到的位置落到拖动路径上；可以任意方向拖的节点原样返回。 */
export function slideTarget(base: PlanBase, nodeId: NodeId, p: Vec2): Vec2 {
  const path = slidePath(base, nodeId);
  if (!path) return p;
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1]! + distance(path[i - 1]!, path[i]!));
  return projectOnPolyline(path, cum, p).point;
}

/**
 * 渐变段占满整条路段的变速车道（直接式出口、平行式入口的渐变一端），路段变长变短时渐变段跟着变；
 * 渐变段只占一部分的保持长度，放不下由匝道规则拒绝。
 */
function followAuxTapers(base: PlanBase, changeset: Changeset): void {
  const view = new OverlayView(base, changeset);
  for (const m of changeset.segments.modified) {
    const aux = m.after.auxLanes;
    if (!aux?.length) continue;
    const before = base.getCurve(m.after.id)!.length;
    const now = view.getCurve(m.after.id)!.length;
    if (Math.abs(now - before) < 1e-9) continue;
    const fills = (a: AuxLane, key: 'startTaper' | 'endTaper', other: number | undefined) => a[key] !== undefined && other === undefined && a[key]! >= before - 1e-3;
    m.after.auxLanes = aux.map((a) => {
      const next: AuxLane = { ...a };
      if (fills(a, 'startTaper', a.endTaper)) Object.assign(next, { startTaper: now });
      if (fills(a, 'endTaper', a.startTaper)) Object.assign(next, { endTaper: now });
      return next;
    });
  }
}

/** 分流点、合流点移动后变速车道的长度对照规范长度；偏短只建议，照建。 */
function shortAuxWarnings(view: NetworkView, nodeId: NodeId): string[] {
  const j = rampJunction(view, nodeId);
  if (!j) return [];
  const main = view.getSegment(j.auxSide)!;
  const aux = main.auxLanes ?? [];
  if (aux.length === 0) return [];
  const have = view.getCurve(j.auxSide)!.length;
  const speed = speedOf(view, main);
  const need = speedChangeLength(j.kind === 'diverge' ? 'decel' : 'accel', speed, aux.length >= 2 ? 2 : 1).total;
  if (have >= need - 1e-6) return [];
  return [`变速车道偏短：现长 ${have.toFixed(0)} m，规范 ${need.toFixed(0)} m，差 ${(need - have).toFixed(0)} m，车辆的变道距离不够`];
}

/** 掉头开口、路段人行横道、主辅路进出口拖到新位置后，与新建时同样的放置条件；不满足返回原因。 */
function placementProblem(view: NetworkView, node: RoadNode): string | null {
  if (node.sideOpening) return sideOpeningPlacementProblem(view, node.id);
  if (node.splitPoint) return splitPointPlacementProblem(view, node.id);
  if (!node.uturnOpening && !node.midCrossing) return null;
  const layout = computeJunctionLayout(view, node.id);
  if (node.midCrossing) {
    if (node.segments.some((sid) => view.getCurve(sid)!.length < MID_CROSSING_END_GAP)) return `离路段端点不到 ${MID_CROSSING_END_GAP} m，不能设路段人行横道`;
    if (!layout?.crossing) return '这里不能设路段人行横道';
    if (junctionCrossings(layout).bands.length === 0) return '这条路两侧没有人行道或位置太窄，放不下人行横道';
    return null;
  }
  if (!layout?.opening) return '这里不能设掉头开口';
  const own = junctionShapeProblem(layout);
  if (own) return own;
  const possible = new Set(openingUturns(view, node.id));
  if (node.uturnOpening!.from.some((sid) => !possible.has(sid))) return '路面太窄，放不下掉头路径';
  return null;
}

/** 节点移到 position 后，路段两端点的距离与原来的比值；手柄按它缩放，直路拖动后仍是直的。 */
function chordRatio(base: PlanBase, s: RoadSegment, node: RoadNode, position: Vec2): number {
  const otherId = s.start === node.id ? s.end : s.start;
  const other = base.getNode(otherId)!.position;
  const before = distance(node.position, other);
  return before < 1e-9 ? 1 : distance(position, other) / before;
}

export function planMoveNode(network: RoadNetwork | PlanBase, req: MoveNodeRequest): MoveNodeResult {
  const base = toPlanBase(network);
  const node = base.getNode(req.nodeId)! as RoadNode;
  const position = req.position ? slideTarget(base, req.nodeId, req.position) : node.position;
  const elevation = req.elevation ?? node.elevation;
  const next: RoadNode = { ...cloneNode(node), position: { x: position.x, y: position.y }, elevation };
  const above = nodeHeightAboveGround(base, next);
  if (above < MIN_HEIGHT_ABOVE_GROUND - GROUND_TOLERANCE) return { ok: false, errors: [`${tooDeepMessage('道路')}（离地 ${above.toFixed(1)} m）`], warnings: [] };
  const along = new Set(slideOf(base, req.nodeId)?.along);
  const modified: { before: RoadSegment; after: RoadSegment }[] = [];
  const ids: SegmentId[] = [];
  for (const sid of [...node.segments].sort((a, b) => a - b)) {
    const s = base.getSegment(sid)! as RoadSegment;
    const after = cloneSegment(s);
    const k = along.has(sid) ? chordRatio(base, s, node, position) : 1;
    if (s.start === node.id) after.c1 = { x: position.x + (s.c1.x - node.position.x) * k, y: position.y + (s.c1.y - node.position.y) * k };
    if (s.end === node.id) after.c2 = { x: position.x + (s.c2.x - node.position.x) * k, y: position.y + (s.c2.y - node.position.y) * k };
    modified.push({ before: cloneSegment(s), after });
    ids.push(sid);
  }
  let changeset: Changeset = {
    nodes: { added: [], removed: [], modified: [{ before: cloneNode(node), after: next }] },
    segments: { added: [], removed: [], modified },
  };
  followAuxTapers(base, changeset);
  const errors: string[] = [];
  const warnings: string[] = [];
  const blockers: PlanBlocker[] = [];
  checkPlannedChange(base, changeset, ids, errors, warnings, blockers);
  if (errors.length > 0) return { ok: false, errors, warnings, ...(blockers[0] ? { blocker: blockers[0] } : {}) };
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
  const placement = placementProblem(view, view.getNode(node.id)! as RoadNode);
  if (placement) return { ok: false, errors: [placement], warnings };
  // 带变速车道、匝道偏移的路段：渐变段放得下、匝道仍与主线相切等规则；偏短的变速车道只建议
  const after = extendBase(base, changeset);
  const rampErrors = rampProblems(view, ids, [...touched]);
  if (rampErrors.length > 0) return { ok: false, errors: [...new Set(rampErrors)], warnings };
  for (const nid of [...touched].sort((a, b) => a - b)) {
    const balance = laneBalanceProblem(view, nid);
    if (balance) warnings.push(balance);
    warnings.push(...shortAuxWarnings(view, nid), ...rampSpacingWarnings(view, nid), ...laneReductionWarnings(view, nid), ...speedStepWarnings(view, nid), ...mainRadiusWarnings(view, nid));
  }
  if (node.sideOpening) warnings.push(...sideOpeningSpacingWarnings(view, node.id));
  warnings.push(...urbanRunWarnings(after, ids));
  return { ok: true, changeset, warnings: [...new Set(warnings)], segmentIds: ids };
}
