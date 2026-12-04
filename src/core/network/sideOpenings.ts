import { computeJunctionLayout } from '../geometry/junctionLayout';
import { junctionShapeProblem } from '../geometry/junctionProblems';
import { sideOpeningLanes } from '../geometry/sideOpening';
import { parseCombinedSectionId, partOffsets } from './combinedSection';
import { isExpresswayOrHighway, totalWidth } from './crossSections';
import type { LaneEditResult } from './laneOperations';
import { checkPlannedChange } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_SEGMENT_LENGTH } from './rules';
import { done, fail, removeMidMark, splitSegmentWithNode } from './segmentNodeEdit';
import { partSpeedsOf } from './segmentSpeed';
import type { CrossSection, NodeId, RoadClass, SegmentId, SideOpening } from './types';
import { type NetworkView, OverlayView, type ReadonlyRoadNode, type ReadonlyRoadSegment } from './view';

// 主辅路进出口（docs/modules/junction-settings.md"主辅路进出口"）：组合路段中间的一个 2 条臂节点，带 sideOpening。
// 放进出口把路段切成两段，去掉时两段能合成一段就合回去。几何和车道连接见 geometry/nodeType.ts 的 sideOpeningFrom。

/** 多臂路口没有进口道展宽时，进口道按这个长度（米）算，从路口退让处量起。 */
export const SIDE_OPENING_APPROACH_DEFAULT = 30;

/** 同一条分隔带上相邻进出口的建议最小间距（米），快速路以外的道路。 */
export const SIDE_OPENING_SPACING = 300;

/**
 * 快速路主路相邻进出口的最小间距（米，GB 50647-2011 表 5.3.3），按主幅设计速度 100 / 80 / 60 km/h 取。
 * 键是"上游种类-下游种类"。
 */
const EXPRESSWAY_SPACING: Record<string, readonly [number, number, number]> = {
  'exit-exit': [760, 610, 460],
  'exit-entry': [260, 210, 160],
  'entry-entry': [760, 610, 460],
  'entry-exit': [1270, 1020, 760],
};

/** 沿路查相邻进出口时最远走多远（米）：最大的建议间距。 */
const SPACING_SEARCH = 1270;

const CLASS_RANK: Record<RoadClass, number> = { ramp: 0, local: 1, collector: 2, arterial: 3, expressway: 4, highway: 5 };

export type SideOpeningKind = 'exit' | 'entry';

export const SIDE_OPENING_NAMES: Record<SideOpeningKind, string> = { exit: '出口', entry: '入口' };

/** 组合路段的主幅：道路等级最高的一幅，等级相同时取离中线最近的。不是组合路段时为 null。 */
export function mainPart(lookup: (id: string) => CrossSection | undefined, cs: CrossSection): number | null {
  const parsed = parseCombinedSectionId(cs.id);
  if (!parsed) return null;
  const centers = partOffsets(lookup, parsed.parts, parsed.gaps);
  let best = 0;
  parsed.parts.forEach((p, i) => {
    const r = CLASS_RANK[lookup(p.crossSectionId)!.roadClass];
    const rb = CLASS_RANK[lookup(parsed.parts[best]!.crossSectionId)!.roadClass];
    if (r > rb || (r === rb && Math.abs(centers[i]!) < Math.abs(centers[best]!))) best = i;
  });
  return best;
}

/** 组合横断面上能设的进出口：主幅与相邻各幅之间，出口从主幅驶向辅幅，入口反过来；没有同向车道的不列。 */
export function sideOpeningChoices(lookup: (id: string) => CrossSection | undefined, cs: CrossSection): { kind: SideOpeningKind; opening: SideOpening }[] {
  const main = mainPart(lookup, cs);
  if (main === null) return [];
  const n = parseCombinedSectionId(cs.id)!.parts.length;
  const out: { kind: SideOpeningKind; opening: SideOpening }[] = [];
  for (const other of [main - 1, main + 1]) {
    if (other < 0 || other >= n) continue;
    for (const [kind, opening] of [
      ['exit', { from: main, to: other }],
      ['entry', { from: other, to: main }],
    ] as const) {
      if (sideOpeningLanes(lookup, cs, opening)) out.push({ kind, opening });
    }
  }
  return out;
}

/** 进出口的种类：从主幅驶出是出口，驶入主幅是入口。 */
export function sideOpeningKind(lookup: (id: string) => CrossSection | undefined, cs: CrossSection, opening: SideOpening): SideOpeningKind {
  return opening.from === mainPart(lookup, cs) ? 'exit' : 'entry';
}

/** 两幅之间分隔带中线的横向位置（向右为正，面向路段 start → end）。 */
export function sideOpeningMedianOffset(lookup: (id: string) => CrossSection | undefined, cs: CrossSection, opening: SideOpening): number {
  const parsed = parseCombinedSectionId(cs.id)!;
  const centers = partOffsets(lookup, parsed.parts, parsed.gaps);
  const lo = Math.min(opening.from, opening.to);
  const right = centers[lo]! + totalWidth(lookup(parsed.parts[lo]!.crossSectionId)!) / 2;
  const left = centers[lo + 1]! - totalWidth(lookup(parsed.parts[lo + 1]!.crossSectionId)!) / 2;
  return (right + left) / 2;
}

/** sideOpening 的结构问题（validateNetwork 用）：节点要正好是 2 条不同路段的臂，from、to 是相邻的两个非负整数。 */
export function sideOpeningProblems(view: NetworkView, nodeId: NodeId, opening: SideOpening): string[] {
  const node = view.getNode(nodeId);
  if (!node) return [];
  const out: string[] = [];
  if (node.segments.length !== 2 || node.segments[0] === node.segments[1]) out.push(`节点 ${nodeId} 带主辅路进出口，但不是 2 条不同路段相接的节点`);
  const { from, to } = opening;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || Math.abs(from - to) !== 1) out.push(`节点 ${nodeId} 的主辅路进出口 from、to 不是相邻的两幅`);
  return out;
}

/** 路段能不能设进出口：要是组合路段（主辅路），没有附加车道。 */
export function sideOpeningSegmentProblem(seg: ReadonlyRoadSegment, cs: CrossSection): string | null {
  if (!parseCombinedSectionId(cs.id)) return '只有主辅路能设出口、入口';
  if (seg.auxLanes?.length) return '有附加车道的路段不能设出口、入口';
  return null;
}

/** 路段 far 一端是多臂路口时，路口进口道从这一端占去的长度（退让 + 展宽段和渐变段，没有展宽按默认长度）；否则 0。 */
function approachReach(view: NetworkView, seg: ReadonlyRoadSegment, far: 'start' | 'end'): number {
  const nid = seg[far];
  if (view.getNode(nid)!.segments.length < 3) return 0;
  const layout = computeJunctionLayout(view, nid);
  if (!layout || layout.kind !== 'junction') return 0;
  const i = layout.arms.findIndex((a) => a.segmentId === seg.id && a.end === far);
  if (i < 0) return 0;
  const w = far === 'start' ? seg.startApproach : seg.endApproach;
  return layout.cuts[i]!.cutback + (w ? w.length + w.taper : SIDE_OPENING_APPROACH_DEFAULT);
}

/** 节点上的进出口放在这里的问题：不生效、与路口进口道重叠、离路口或别的开口太近。没有问题返回 null。 */
export function sideOpeningPlacementProblem(view: NetworkView, nodeId: NodeId): string | null {
  const node = view.getNode(nodeId)!;
  const layout = computeJunctionLayout(view, nodeId);
  if (!layout?.side) return '这里不能设出口、入口';
  const half = layout.side.length / 2;
  for (const sid of node.segments) {
    const seg = view.getSegment(sid)!;
    const reach = approachReach(view, seg, seg.start === nodeId ? 'end' : 'start');
    if (reach > 0 && view.getCurve(sid)!.length < reach + half) return '与路口进口道重叠';
  }
  return junctionShapeProblem(layout);
}

/**
 * 同一条分隔带上与上下游最近的进出口的间距建议：不足建议值时各给一条，照建。
 * 沿路往两边走，只经过横断面相同的 2 条臂节点；路段方向反过来时幅序跟着反过来。
 */
export function sideOpeningSpacingWarnings(view: NetworkView, nodeId: NodeId): string[] {
  const node = view.getNode(nodeId)!;
  const opening = node.sideOpening!;
  const segs = node.segments.map((sid) => view.getSegment(sid)!);
  const up = segs.find((s) => s.end === nodeId);
  const down = segs.find((s) => s.start === nodeId);
  if (!up || !down) return [];
  const cs = view.getCrossSection(up.crossSectionId)!;
  const lookup = (id: string) => view.getCrossSection(id);
  const lanes = sideOpeningLanes(lookup, cs, opening);
  const main = mainPart(lookup, cs);
  if (!lanes || main === null) return [];
  const n = parseCombinedSectionId(cs.id)!.parts.length;
  const median = Math.min(opening.from, opening.to);
  const kind = sideOpeningKind(lookup, cs, opening);
  // 车辆沿路段方向行驶时 +1，逆向 −1
  const travel = lanes.from.direction === 'forward' ? 1 : -1;
  const mainCs = lookup(parseCombinedSectionId(cs.id)!.parts[main]!.crossSectionId)!;
  const speed = partSpeedsOf(view, up)![main]!;
  const need = (first: SideOpeningKind, second: SideOpeningKind) => {
    if (!isExpresswayOrHighway(mainCs.roadClass)) return SIDE_OPENING_SPACING;
    const row = EXPRESSWAY_SPACING[`${first}-${second}`]!;
    return speed >= 100 ? row[0] : speed >= 80 ? row[1] : row[2];
  };
  const out: string[] = [];
  for (const [start, sign] of [
    [down, 1],
    [up, -1],
  ] as const) {
    const found = walkToOpening(view, nodeId, start, cs.id, median, n);
    if (!found) continue;
    const downstream = sign * travel > 0;
    const [first, second] = downstream ? [kind, found.kind(main)] : [found.kind(main), kind];
    const d = need(first, second);
    if (found.distance >= d - 1e-6) continue;
    const where = downstream ? '下游' : '上游';
    out.push(`与同侧${where}的${SIDE_OPENING_NAMES[found.kind(main)]}相距 ${Math.round(found.distance)} m，建议不少于 ${d} m`);
  }
  return out;
}

/** 从节点 from 沿路段 seg 往外走，找同一条分隔带（幅序 median 与 median + 1 之间）上的第一个进出口。 */
function walkToOpening(
  view: NetworkView,
  from: NodeId,
  seg: ReadonlyRoadSegment,
  csId: string,
  median: number,
  n: number,
): { distance: number; kind: (main: number) => SideOpeningKind } | null {
  let distance = 0;
  let at = from;
  let cur = seg;
  // 路段方向与出发路段相同为 false
  const startRev = seg.end === from;
  for (;;) {
    distance += view.getCurve(cur.id)!.length;
    if (distance > SPACING_SEARCH) return null;
    const rev = (cur.start === at) === startRev;
    const next = cur.start === at ? cur.end : cur.start;
    if (next === from) return null;
    const node: ReadonlyRoadNode = view.getNode(next)!;
    const o = node.sideOpening;
    if (o) {
      const map = (i: number) => (rev ? n - 1 - i : i);
      const f = map(o.from);
      const t = map(o.to);
      if (Math.min(f, t) === median) return { distance, kind: (main) => (f === main ? 'exit' : 'entry') };
    }
    if (node.segments.length !== 2 || node.segments[0] === node.segments[1]) return null;
    const other = view.getSegment(node.segments[0] === cur.id ? node.segments[1]! : node.segments[0]!)!;
    if (other.crossSectionId !== csId) return null;
    at = next;
    cur = other;
  }
}

/**
 * 在路段弧长 s 处放一个进出口：把路段切成两段（都沿用原路段的交通属性），中间的新节点带 sideOpening。
 * 不是主辅路、两幅之间不能开、桥上、隧道里、与路口进口道重叠、离路口或别的开口太近时拒绝；同侧间距不足只建议。
 */
export function planAddSideOpening(net: RoadNetwork, segmentId: SegmentId, s: number, opening: SideOpening): LaneEditResult {
  const seg = net.getSegment(segmentId);
  const cs = seg && net.getCrossSection(seg.crossSectionId);
  const c = net.getCurve(segmentId);
  if (!seg || !cs || !c) return fail(`路段 ${segmentId} 不存在`);
  const lookup = (id: string) => net.getCrossSection(id);
  const problem = sideOpeningSegmentProblem(seg, cs);
  if (problem) return fail(problem);
  const what = SIDE_OPENING_NAMES[sideOpeningKind(lookup, cs, opening)];
  if (seg.start === seg.end) return fail(`首尾相接的环形路段上不能设${what}`);
  if (!sideOpeningLanes(lookup, cs, opening)) return fail(`这两幅之间不能设${what}`);
  if (s < MIN_SEGMENT_LENGTH || c.length - s < MIN_SEGMENT_LENGTH) return fail(`离路段端点太近，放不下${what}`);
  const split = splitSegmentWithNode(net, seg, c, s, () => ({ sideOpening: { from: opening.from, to: opening.to } }), what);
  if (typeof split === 'string') return fail(split);
  const { base, node, a, b, changeset } = split;
  const view = new OverlayView(net, changeset);
  const own = sideOpeningPlacementProblem(view, node.id);
  if (own) return fail(own);
  const errors: string[] = [];
  const warnings: string[] = [];
  checkPlannedChange(base, changeset, [a.id, b.id], errors, warnings);
  if (errors.length) return { ok: false, errors, warnings };
  return done(changeset, [...sideOpeningSpacingWarnings(view, node.id), ...warnings]);
}

/** 去掉进出口；两侧路段能无损合成一段时合回去，合不成时留下普通接缝。 */
export function planRemoveSideOpening(net: RoadNetwork, nodeId: NodeId): LaneEditResult {
  if (!net.getNode(nodeId)?.sideOpening) return fail('这里没有出口、入口');
  return removeMidMark(net, nodeId, 'sideOpening');
}
