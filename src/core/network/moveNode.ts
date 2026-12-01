import { type Changeset, cloneNode, cloneSegment, isEmptyChangeset } from '../commands/Changeset';
import { nodeHeightAboveGround } from '../ground';
import { projectOnPolyline } from '../math/polyline';
import { add, distance, scale, sub } from '../math/vec';
import type { Vec2 } from '../math/types';
import { approachFixes } from './approachRules';
import { isCombinedSectionId } from './combinedSection';
import { isSingleCarriageway, totalWidth } from './crossSections';
import { GROUND_TOLERANCE, MIN_HEIGHT_ABOVE_GROUND, tooDeepMessage } from './rules';
import { type PlanBase, checkPlannedChange, toPlanBase, urbanRunWarnings, extendBase } from './planBase';
import { laneBalanceProblem, laneReductionWarnings, mainRadiusWarnings, rampSpacingWarnings, speedStepWarnings } from './rampChecks';
import { speedChangeLength } from './rampConstants';
import { dualSplitNode, isShiftedTransition, rampFork, rampJunction, rampProblems } from './rampRules';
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

/** 节点上有不能直接拖动的东西时返回原因：双幅成对的路段、组合路段（整组编辑另做）。 */
export function nodeMoveBlocker(base: PlanBase, nodeId: NodeId): string | null {
  const node = base.getNode(nodeId);
  if (!node) return '节点不存在';
  for (const sid of node.segments) {
    const s = base.getSegment(sid)!;
    // 成对的另一幅也接在这个节点上（分幅点上的两幅）时一起动，不算
    const pair = pairedCarriageway(base, sid);
    if (pair !== null && !node.segments.includes(pair)) return '双幅成对的路段不支持拖动（拆了重修）';
    // 组合路段两端的合幅点按各幅的位置放好，拖动交点会让组合路段与两侧的各条平行路错开
    if (isCombinedSectionId(s.crossSectionId)) return '连着组合路段（主辅路合幅）的节点不能拖动（拆了重修）';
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

/**
 * 只能沿路拖的节点的拖动路径（折线，节点在其中）：分合流点、变宽点沿两侧主线；分幅点、分岔节点沿主干并向另一侧沿切向外推；
 * 掉头开口、路段人行横道沿两侧的路。不是这些节点时返回 null（可以向任意方向拖）。
 */
export function slidePath(base: PlanBase, nodeId: NodeId): Vec2[] | null {
  const node = base.getNode(nodeId);
  if (!node) return null;
  const through = (a: SegmentId, b: SegmentId): Vec2[] => [...armPoints(base, a, nodeId).reverse(), ...armPoints(base, b, nodeId).slice(1)];
  const ramp = rampJunction(base, nodeId);
  if (ramp) return through(ramp.upstream, ramp.downstream);
  const trunk = dualSplitNode(base, nodeId)?.trunk ?? rampFork(base, nodeId)?.trunk;
  if (trunk !== undefined) {
    const pts = armPoints(base, trunk, nodeId);
    const dir = sub(pts[0]!, pts[1]!);
    const len = Math.hypot(dir.x, dir.y);
    const out = add(pts[0]!, scale(dir, SLIDE_EXTENSION / len));
    return [...pts.reverse(), out];
  }
  if (node.segments.length === 2 && (isShiftedTransition(base, nodeId) || node.uturnOpening || node.midCrossing)) {
    return through(node.segments[0]!, node.segments[1]!);
  }
  return null;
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
  const speed = main.speedLimitKmh ?? view.getCrossSection(main.crossSectionId)!.speedLimitKmh;
  const need = speedChangeLength(j.kind === 'diverge' ? 'decel' : 'accel', speed, aux.length >= 2 ? 2 : 1).total;
  if (have >= need - 1e-6) return [];
  return [`变速车道偏短：现长 ${have.toFixed(0)} m，规范 ${need.toFixed(0)} m，差 ${(need - have).toFixed(0)} m，车辆的变道距离不够`];
}

export function planMoveNode(network: RoadNetwork | PlanBase, req: MoveNodeRequest): MoveNodeResult {
  const base = toPlanBase(network);
  const blocked = nodeMoveBlocker(base, req.nodeId);
  if (blocked) return { ok: false, errors: [blocked], warnings: [] };
  const node = base.getNode(req.nodeId)! as RoadNode;
  const position = req.position ? slideTarget(base, req.nodeId, req.position) : node.position;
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
  followAuxTapers(base, changeset);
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
  // 带变速车道、匝道偏移的路段：渐变段放得下、匝道仍与主线相切等规则；偏短的变速车道只建议
  const after = extendBase(base, changeset);
  const rampErrors = rampProblems(view, ids, [...touched]);
  if (rampErrors.length > 0) return { ok: false, errors: [...new Set(rampErrors)], warnings };
  for (const nid of [...touched].sort((a, b) => a - b)) {
    const balance = laneBalanceProblem(view, nid);
    if (balance) warnings.push(balance);
    warnings.push(...shortAuxWarnings(view, nid), ...rampSpacingWarnings(view, nid), ...laneReductionWarnings(view, nid), ...speedStepWarnings(view, nid), ...mainRadiusWarnings(view, nid));
  }
  warnings.push(...urbanRunWarnings(after, ids));
  return { ok: true, changeset, warnings: [...new Set(warnings)], segmentIds: ids };
}
