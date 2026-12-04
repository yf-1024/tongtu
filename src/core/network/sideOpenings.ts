import type { SampledCurve } from '../math/curve';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { junctionShapeProblem } from '../geometry/junctionProblems';
import { SIDE_OPENING_MIN_LENGTH, SIDE_OPENING_SLOPE, sideOpeningLanes } from '../geometry/sideOpening';
import { parseCombinedSectionId, partOffsets } from './combinedSection';
import { isExpresswayOrHighway, isMotorUse, laneInfos, totalWidth } from './crossSections';
import type { LaneEditResult } from './laneOperations';
import { checkPlannedChange } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_SEGMENT_LENGTH } from './rules';
import { type Changeset, cloneNode, cloneSegment, combineChangesets, isEmptyChangeset } from '../commands/Changeset';
import { AUX_FULL_MIN, AUX_TAPER_MIN } from './rampConstants';
import { rampLaneLengths } from './rampStage';
import { extendBase, networkBase } from './planBase';
import { mergeSeams } from './seamCleanup';
import { done, fail, removeMidMark, splitSegmentAt, splitSegmentWithNode } from './segmentNodeEdit';
import { partSpeedsOf } from './segmentSpeed';
import { partAuxAnchor, MEDIAN_MIN_WIDTH } from './segmentProfile';
import type { AuxLane, CrossSection, NodeId, RoadClass, RoadNode, RoadSegment, SegmentId, SideOpening } from './types';
import { type NetworkView, OverlayView, type ReadonlyRoadNode, type ReadonlyRoadSegment, segmentElevationAt } from './view';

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

/** 变速车道的设置：length 是整条变速车道的长度（米），不给按规范标准长度。 */
export interface SideOpeningLane {
  readonly length?: number;
}

/**
 * 变速车道的默认：主幅是快速路、高速公路时带变速车道，其余等级的主辅路开口默认不带（玩家可以加）。
 * 带不带都按主幅的等级定，辅路一幅不影响。
 */
export function sideOpeningLaneByDefault(lookup: (id: string) => CrossSection | undefined, cs: CrossSection): boolean {
  const main = mainPart(lookup, cs);
  if (main === null) return false;
  return isExpresswayOrHighway(lookup(parseCombinedSectionId(cs.id)!.parts[main]!.crossSectionId)!.roadClass);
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
export function planAddSideOpening(net: RoadNetwork, segmentId: SegmentId, s: number, opening: SideOpening, lane?: SideOpeningLane): LaneEditResult {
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
  if (lane) return planAddSideOpeningWithLane(net, seg, c, s, opening, lane, what);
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
  const laneSeg = laneSegmentAt(net, nodeId);
  if (!laneSeg) return removeMidMark(net, nodeId, 'sideOpening');
  // 变速车道跟着开口一起去掉，开口两侧、车道另一端的接缝能合成一段的都合回去
  const farId = laneSeg.start === nodeId ? laneSeg.end : laneSeg.start;
  const before = cloneNode(net.getNode(nodeId)! as RoadNode);
  const after = cloneNode(before);
  delete after.sideOpening;
  const bare: RoadSegment = cloneSegment(laneSeg as RoadSegment);
  delete bare.auxLanes;
  const removal: Changeset = {
    nodes: { added: [], removed: [], modified: [{ before, after }] },
    segments: { added: [], removed: [], modified: [{ before: cloneSegment(laneSeg as RoadSegment), after: bare }] },
  };
  const view = new OverlayView(net, removal);
  const merge = mergeSeams(view, [nodeId, farId], extendBase(networkBase(net), removal).peekNextSegmentId());
  return done(isEmptyChangeset(merge) ? removal : combineChangesets(removal, merge));
}

/**
 * 带变速车道的进出口：出口的变速车道在开口上游、入口的在下游，满宽的一端接开口节点；
 * 路段在车道的另一端多切一刀（普通接缝节点），车道只铺在开口旁的一段路段上。
 * 长度默认按主幅限速和纵坡查规范标准；玩家给的更短时照建并给建议，不够车道最小长度、放不进路段时拒绝，从不自动缩短。
 */
function planAddSideOpeningWithLane(net: RoadNetwork, seg: ReadonlyRoadSegment, c: SampledCurve, s: number, opening: SideOpening, lane: SideOpeningLane, what: string): LaneEditResult {
  const lookup = (id: string) => net.getCrossSection(id);
  const cs = net.getCrossSection(seg.crossSectionId)!;
  const parsed = parseCombinedSectionId(cs.id)!;
  const kind = sideOpeningKind(lookup, cs, opening);
  const main = kind === 'exit' ? opening.from : opening.to;
  const other = kind === 'exit' ? opening.to : opening.from;
  const left = other < main;
  const lanes = sideOpeningLanes(lookup, cs, opening)!;
  if (lanes.from.direction !== 'forward') {
    // 附加车道只支持与路段同向，反向一侧照建没有变速车道的开口，给建议
    const plain = planAddSideOpening(net, seg.id, s, opening);
    return plain.ok ? { ...plain, warnings: [`这一侧车辆行驶方向与路段方向相反，变速车道暂只支持与路段同向的一侧，已建没有变速车道的${what}`, ...plain.warnings] } : plain;
  }
  const anchor = partAuxAnchor(lookup, cs, main, left);
  if (!anchor) return fail(`主幅在${left ? '左' : '右'}侧没有可占用的绿化分隔带，放不下${what}的变速车道`);
  const median = cs.elements[anchor.medianAt]!;
  // 变速车道宽取主幅的车道宽；占用后分隔带不能窄于最小宽度
  const mainLane = laneInfos(lookup(parsed.parts[main]!.crossSectionId)!).find((l) => isMotorUse(l.use))!;
  const width = mainLane.width;
  if (median.width - width < MEDIAN_MIN_WIDTH - 1e-9) return fail(`分隔带宽 ${median.width.toFixed(2)} m，占去 ${width} m 的变速车道后不足 ${MEDIAN_MIN_WIDTH} m，放不下${what}`);
  const speed = partSpeedsOf(net, seg)![main]!;
  const decel = kind === 'exit';
  // 纵坡取开口旁一段标准长度上的平均坡度（行驶方向，上坡为正）
  const probe = Math.min(c.length - s, s, 200);
  const grade = (segmentElevationAt(net, seg, s + (decel ? 0 : probe), c.length) - segmentElevationAt(net, seg, s - (decel ? probe : 0), c.length)) / probe;
  const standard = rampLaneLengths(decel ? 'exit' : 'entry', speed, grade);
  const length = lane.length ?? standard.span;
  if (!(length >= AUX_TAPER_MIN + AUX_FULL_MIN) && !(decel && length >= AUX_TAPER_MIN)) return fail(`变速车道长 ${length.toFixed(0)} m，至少 ${AUX_TAPER_MIN + AUX_FULL_MIN} m`);
  // 开口节点两侧的路段各退让开口长度的一半，变速车道从退让处量起（满宽的一端接在退让处）：车道的另一端再往外 length
  const edgeLane = decel ? lanes.from : lanes.to;
  const farLane = decel ? lanes.to : lanes.from;
  const auxCentre = edgeLane.offset + (left ? -1 : 1) * (edgeLane.width / 2 + width / 2);
  const lateral = Math.abs(farLane.offset - auxCentre);
  const half = Math.max(SIDE_OPENING_MIN_LENGTH, SIDE_OPENING_SLOPE * lateral) / 2;
  const cutAt = decel ? s - half - length : s + half + length;
  if (cutAt < MIN_SEGMENT_LENGTH || c.length - cutAt < MIN_SEGMENT_LENGTH) {
    return fail(`路段放不下 ${length.toFixed(0)} m 的变速车道（标准 ${standard.span.toFixed(0)} m）：${decel ? '离路段起点' : '离路段终点'}至少要 ${(length + MIN_SEGMENT_LENGTH).toFixed(0)} m`);
  }
  const mark = { sideOpening: { from: opening.from, to: opening.to } };
  const split = splitSegmentAt(net, seg, c, decel ? [{ s: cutAt }, { s, mark }] : [{ s, mark }, { s: cutAt }], what);
  if (typeof split === 'string') return fail(split);
  const { base, nodes, pieces, changeset } = split;
  const opened = nodes.find((n) => n.sideOpening)!;
  // 出口：车道在开口上游那一段、起点渐变、终点满宽；入口：在下游那一段、起点满宽、终点渐变
  const piece = pieces[1]!;
  const taper = decel ? length : Math.min(standard.taper, length - AUX_FULL_MIN);
  const auxLane: AuxLane = { width, ...(decel ? { startTaper: taper } : { endTaper: taper }), ...(left ? { left: true as const } : {}), part: main };
  piece.auxLanes = [auxLane];
  const view = new OverlayView(net, changeset);
  const own = sideOpeningPlacementProblem(view, opened.id);
  if (own) return fail(own);
  const errors: string[] = [];
  const warnings: string[] = [];
  checkPlannedChange(base, changeset, pieces.map((p) => p.id), errors, warnings);
  if (errors.length) return { ok: false, errors, warnings };
  const advice = length < standard.span - 0.5 ? [`变速车道长 ${length.toFixed(0)} m，短于规范建议的 ${standard.span.toFixed(0)} m（主幅 ${speed} km/h${Math.abs(grade) > 0.02 ? `、纵坡 ${(grade * 100).toFixed(1)}%` : ''}）`] : [];
  return done(changeset, [...advice, ...sideOpeningSpacingWarnings(view, opened.id), ...warnings]);
}

/** 带变速车道的路段（节点 nodeId 一侧满宽接在这个开口上）；没有时为 undefined。 */
function laneSegmentAt(view: NetworkView, nodeId: NodeId): ReadonlyRoadSegment | undefined {
  const node = view.getNode(nodeId)!;
  return node.segments.map((id) => view.getSegment(id)!).find((x) => x.auxLanes?.[0]?.part !== undefined);
}
