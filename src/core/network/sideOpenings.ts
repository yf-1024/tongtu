import type { SampledCurve } from '../math/curve';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { junctionShapeProblem } from '../geometry/junctionProblems';
import { type SideOpeningLanes, sideOpeningLaneLength, sideOpeningLanes } from '../geometry/sideOpening';
import { mainPart, parseCombinedSectionId, partOffsets } from './combinedSection';
import { elementSpans, isExpresswayOrHighway, totalWidth } from './crossSections';
import type { LaneEditResult } from './laneOperations';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_SEGMENT_LENGTH } from './rules';
import { type Changeset, cloneNode, cloneSegment, combineChangesets, isEmptyChangeset } from '../commands/Changeset';
import { AUX_FULL_MIN, AUX_TAPER_MIN, SIDE_LANES_MIN_MEDIAN, SIDE_LANE_ENTRY_TAPER, SIDE_LANE_FULL, SIDE_LANE_WIDTH, SIDE_SPEED_LANE_WIDTH, sideLaneExitTaper, sideSpeedChangeLengths } from './rampConstants';
import { type SplitCut, done, fail, removeMidMark, splitSegmentAt, splitSegmentWithNode } from './segmentNodeEdit';
import { checkPlannedChange, extendBase, networkBase } from './planBase';
import { walkToSideOpening } from './alongRoad';
import type { Degrade, DegradeFootprint } from './degrades';
import { sideJoinNearOpeningWarnings } from './sideJoinRules';
import { mergeSeams } from './seamCleanup';
import { partSpeedsOf } from './segmentSpeed';
import { partAuxAnchor } from './segmentProfile';
import type { AuxLane, CrossSection, NodeId, RoadNode, RoadSegment, SegmentId, SideOpening } from './types';
import { type NetworkView, OverlayView, type ReadonlyRoadSegment, segmentElevationAt } from './view';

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

export type SideOpeningKind = 'exit' | 'entry';

export const SIDE_OPENING_NAMES: Record<SideOpeningKind, string> = { exit: '出口', entry: '入口' };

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
  // 辅路接入口的进口道只算横路臂和辅路上横路口的范围（开口退让），没有展宽段的默认长度
  if (layout.sideJoin) return layout.cuts[i]!.cutback;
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
    if (reach > 0 && view.getCurve(sid)!.length < reach + half) return `与路口进口道重叠：放不下 ${layout.side.length.toFixed(0)} m 的开口，路段还差 ${(reach + half - view.getCurve(sid)!.length).toFixed(0)} m`;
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
    const found = walkToSideOpening(view, nodeId, start, cs.id, n, median, SPACING_SEARCH);
    if (!found) continue;
    const downstream = sign * travel > 0;
    const foundKind: SideOpeningKind = found.from === main ? 'exit' : 'entry';
    const [first, second] = downstream ? [kind, foundKind] : [foundKind, kind];
    const d = need(first, second);
    if (found.distance >= d - 1e-6) continue;
    const where = downstream ? '下游' : '上游';
    out.push(`与同侧${where}的${SIDE_OPENING_NAMES[foundKind]}相距 ${Math.round(found.distance)} m，建议不少于 ${d} m`);
  }
  out.push(...sideJoinNearOpeningWarnings(view, nodeId));
  return out;
}

/**
 * 已建成的进出口缺了哪些车道、为什么：按现有横断面和路段长度重算（不存进路网）。主路一侧没有变速车道、辅路一侧没有新增车道，
 * 并且按放置时的规则本该带上的，才有说明；两侧都带着车道、或不是进出口时返回空数组。
 * 开口两侧的路段视作放置前的一整段（节点在开口弧长处），与放置预览里的数字一致。
 */
export function sideOpeningDegrades(view: NetworkView, nodeId: NodeId): Degrade[] {
  const node = view.getNode(nodeId);
  const opening = node?.sideOpening;
  if (!node || !opening) return [];
  const segs = node.segments.map((sid) => view.getSegment(sid)!);
  const up = segs.find((x) => x.end === nodeId);
  const down = segs.find((x) => x.start === nodeId);
  const upCurve = up && view.getCurve(up.id);
  const downCurve = down && view.getCurve(down.id);
  if (!up || !down || !upCurve || !downCurve) return [];
  const cs = view.getCrossSection(up.crossSectionId);
  if (!cs || !parseCombinedSectionId(cs.id)) return [];
  const lookup = (id: string) => view.getCrossSection(id);
  const base = sideOpeningLanes(lookup, cs, opening);
  if (!base) return [];
  const kind = sideOpeningKind(lookup, cs, opening);
  const whole = { length: upCurve.length + downCurve.length } as SampledCurve;
  const plan = openingLanePlan(view, up, whole, upCurve.length, opening, kind, base, {}, SIDE_OPENING_NAMES[kind], base.from.direction === 'forward');
  const found = 'error' in plan ? (plan.degrade ? [plan.degrade] : []) : plan.degrades;
  const mainIdx = kind === 'exit' ? opening.from : opening.to;
  const sideIdx = kind === 'exit' ? opening.to : opening.from;
  const built = new Set(segs.flatMap((x) => (x.auxLanes ?? []).map((a) => a.part)));
  return found.filter((d) => !built.has(d.part === 'main' ? mainIdx : sideIdx));
}

/** 占用分隔带 medianAt 的附加车道（贴着分隔带靠它所在幅的一侧，宽 width）的中线横向位置；left 为车道在所在幅的左侧。 */
function auxCenter(cs: CrossSection, medianAt: number, left: boolean, width: number): number {
  const median = elementSpans(cs)[medianAt]!;
  return left ? median.right - width / 2 : median.left + width / 2;
}

/** 开口旁一条附加车道：宽度、渐变段、总长、中线横向位置、在它所在幅的哪一侧。 */
interface OpeningLane {
  readonly width: number;
  readonly taper: number;
  /** 车道总长（满宽段 + 渐变段）。 */
  readonly length: number;
  readonly center: number;
  readonly left: boolean;
}

/** 一个进出口要加的车道，以及开口长度和建议。 */
interface OpeningLanePlan {
  /** 主路一侧的变速车道（主幅、满宽接开口）。 */
  readonly main: OpeningLane | null;
  /** 辅路一侧的新增车道（辅幅、满宽接开口）。 */
  readonly side: OpeningLane | null;
  /** 开口长度：带车道时按两侧车道（只有一侧时另一侧用基本横断面车道）中线的距离，两侧都没有时是加长开口的长度。 */
  readonly length: number;
  readonly degrades: readonly Degrade[];
  /** 不算缺车道的建议（玩家给的变速车道长度短于规范）。 */
  readonly advice: readonly string[];
}

/** 车道规划失败：error 是拒绝原因；degrade 有值时调用方可以退回没有这条车道的开口。 */
interface OpeningLaneFail {
  readonly error: string;
  readonly degrade?: Degrade;
}

/**
 * 进出口两侧的附加车道：主路一侧的变速车道在 lane 给了时按规范长度取（玩家给的更短时照建并建议），
 * 辅路一侧的新增车道宽 SIDE_LANE_WIDTH、满宽 SIDE_LANE_FULL、出口渐变段按辅幅限速取 GB 5768.3-2025 式（1）（sideLaneExitTaper）、入口 SIDE_LANE_ENTRY_TAPER；
 * 分隔带窄于 SIDE_LANES_MIN_MEDIAN 时两条车道都不加、给建议说明还差多少。
 * 主路一侧的变速车道放不下时返回原因，由调用方决定是否退回没有变速车道的开口。
 */
function openingLanePlan(
  net: NetworkView,
  seg: ReadonlyRoadSegment,
  c: SampledCurve,
  s: number,
  opening: SideOpening,
  kind: SideOpeningKind,
  base: SideOpeningLanes,
  lane: SideOpeningLane | null | undefined,
  what: string,
  /** 开口这一侧的车辆沿路段方向（start → end）行驶；反向一侧从终点驶向起点，变速车道、新增车道在弧长上的上下游随之对调。 */
  forward: boolean,
): OpeningLanePlan | OpeningLaneFail {
  const lookup = (id: string) => net.getCrossSection(id);
  const cs = net.getCrossSection(seg.crossSectionId)!;
  const decel = kind === 'exit';
  const mainIdx = decel ? opening.from : opening.to;
  const sideIdx = decel ? opening.to : opening.from;
  const degrades: Degrade[] = [];
  const advice: string[] = [];
  const speeds = partSpeedsOf(net, seg)!;
  const mainBelow = decel === forward;
  // 缺的车道在开口外侧的位置：沿行驶方向变速车道在开口上游（出口）或下游（入口），辅路新增车道在另一边；沿开口外缘排开
  const footprint = (laneIsMain: boolean, center: number, width: number, length: number): DegradeFootprint => {
    const half = base.length / 2;
    const below = laneIsMain === mainBelow;
    return below ? { s0: -half - length, s1: -half, center, width } : { s0: half, s1: half + length, center, width };
  };
  let main: OpeningLane | null = null;
  let side: OpeningLane | null = null;
  const mainLeft = sideIdx < mainIdx;
  const mainAnchor = lane ? partAuxAnchor(lookup, cs, mainIdx, mainLeft) : null;
  if (lane) {
    if (!mainAnchor) {
      const text = `主幅在${mainLeft ? '左' : '右'}侧没有可占用的绿化分隔带，放不下${what}的变速车道`;
      return { error: text, degrade: { code: 'no-median', part: 'main', text } };
    }
    if ((mainAnchor.forward !== false) !== forward) {
      const text = `主幅贴紧分隔带的车道与开口的行驶方向不一致，放不下${what}的变速车道`;
      return { error: text, degrade: { code: 'direction-mismatch', part: 'main', text } };
    }
    const median = cs.elements[mainAnchor.medianAt]!;
    const speed = speeds[mainIdx]!;
    // 纵坡取开口旁一段标准长度上的平均坡度（行驶方向，上坡为正）
    const probe = Math.min(c.length - s, s, 200);
    const sign = forward ? 1 : -1;
    const grade = (segmentElevationAt(net, seg, s + sign * (decel ? 0 : probe), c.length) - segmentElevationAt(net, seg, s - sign * (decel ? probe : 0), c.length)) / probe;
    const standard = sideSpeedChangeLengths(kind, speed, grade);
    const length = lane.length ?? standard.span;
    if (median.width < SIDE_LANES_MIN_MEDIAN - 1e-9) {
      const gap = SIDE_LANES_MIN_MEDIAN - median.width;
      const text = `分隔带窄，主路没有变速车道：分隔带宽 ${median.width.toFixed(2)} m，${SIDE_SPEED_LANE_WIDTH} m 的变速车道要分隔带至少 ${SIDE_LANES_MIN_MEDIAN} m，差 ${gap.toFixed(2)} m，已按加长开口加导流线建${what}`;
      const fp = footprint(true, auxCenter(cs, mainAnchor.medianAt, mainLeft, SIDE_SPEED_LANE_WIDTH), SIDE_SPEED_LANE_WIDTH, length);
      return { error: text, degrade: { code: 'median-narrow', part: 'main', text, gap, footprint: fp } };
    }
    if (!(length >= AUX_TAPER_MIN + AUX_FULL_MIN)) return { error: `变速车道长 ${length.toFixed(0)} m，至少 ${AUX_TAPER_MIN + AUX_FULL_MIN} m` };
    main = {
      width: SIDE_SPEED_LANE_WIDTH,
      taper: Math.min(standard.taper, length - AUX_FULL_MIN),
      length,
      center: auxCenter(cs, mainAnchor.medianAt, mainLeft, SIDE_SPEED_LANE_WIDTH),
      left: mainLeft,
    };
    if (length < standard.span - 0.5) {
      // 玩家给的长度短于规范：车道照建，只建议；不算缺车道
      advice.push(`变速车道长 ${length.toFixed(0)} m，短于规范建议的 ${standard.span.toFixed(0)} m（主幅 ${speed} km/h${Math.abs(grade) > 0.02 ? `、纵坡 ${(grade * 100).toFixed(1)}%` : ''}）`);
    }
  }
  // 辅路一侧的新增车道：出口在开口下游、入口在开口上游，与变速车道在纵向上错开，分隔带同一处只放一条，宽度只扣它自己
  const sideLeft = mainIdx < sideIdx;
  const sideAnchor = partAuxAnchor(lookup, cs, sideIdx, sideLeft);
  const sameMedian = sideAnchor !== null && (!lane || mainAnchor?.medianAt === sideAnchor.medianAt);
  if (lane !== null && sideAnchor && sameMedian) {
    const median = cs.elements[sideAnchor.medianAt]!;
    if ((sideAnchor.forward !== false) !== forward) {
      degrades.push({ code: 'direction-mismatch', part: 'side', text: `辅幅贴紧分隔带的车道与开口的行驶方向不一致，放不下辅路一侧的新增车道，已建不带新增车道的${what}` });
    } else if (median.width >= SIDE_LANES_MIN_MEDIAN - 1e-9) {
      const speed = speeds[sideIdx]!;
      const taper = decel ? sideLaneExitTaper(speed, SIDE_LANE_WIDTH) : SIDE_LANE_ENTRY_TAPER;
      side = {
        width: SIDE_LANE_WIDTH,
        taper,
        length: SIDE_LANE_FULL + taper,
        center: auxCenter(cs, sideAnchor.medianAt, sideLeft, SIDE_LANE_WIDTH),
        left: sideLeft,
      };
    } else {
      const gap = SIDE_LANES_MIN_MEDIAN - median.width;
      const taper = decel ? sideLaneExitTaper(speeds[sideIdx]!, SIDE_LANE_WIDTH) : SIDE_LANE_ENTRY_TAPER;
      degrades.push({
        code: 'median-narrow',
        part: 'side',
        text: `分隔带窄，辅路一侧没有新增车道：分隔带宽 ${median.width.toFixed(2)} m，至少 ${SIDE_LANES_MIN_MEDIAN} m，差 ${gap.toFixed(2)} m，已按加长开口加导流线建${what}`,
        gap,
        footprint: footprint(false, auxCenter(cs, sideAnchor.medianAt, sideLeft, SIDE_LANE_WIDTH), SIDE_LANE_WIDTH, SIDE_LANE_FULL + taper),
      });
    }
  }
  const openingLength = () => {
    // 两侧都没有车道：加长开口
    if (!main && !side) return base.length;
    const fromCenter = decel ? (main?.center ?? base.from.offset) : (side?.center ?? base.from.offset);
    const toCenter = decel ? (side?.center ?? base.to.offset) : (main?.center ?? base.to.offset);
    return sideOpeningLaneLength(fromCenter, toCenter);
  };
  let length = openingLength();
  if (side) {
    // 新增车道远端切口到路段端点也要放得下渐变段；放不下时退回不带新增车道的开口
    const at = decel === forward ? s + length / 2 + side.length : s - length / 2 - side.length;
    if (at < MIN_SEGMENT_LENGTH || c.length - at < MIN_SEGMENT_LENGTH) {
      const need = length / 2 + side.length + MIN_SEGMENT_LENGTH;
      const gap = need - (decel === forward ? c.length - s : s);
      degrades.push({
        code: 'segment-short',
        part: 'side',
        text: `路段放不下 ${side.length.toFixed(0)} m 的辅路新增车道（${decel === forward ? '离路段终点' : '离路段起点'}至少要 ${need.toFixed(0)} m，差 ${gap.toFixed(0)} m），已按加长开口加导流线建${what}`,
        gap,
        footprint: footprint(false, side.center, side.width, side.length),
      });
      side = null;
      length = openingLength();
    }
  }
  if (main) {
    // 主路一侧的变速车道远端切口到路段端点也要放得下渐变段；放不下时拒绝，由调用方退回没有变速车道的开口
    const half = length / 2;
    const at = mainBelow ? s - half - main.length : s + half + main.length;
    if (at < MIN_SEGMENT_LENGTH || c.length - at < MIN_SEGMENT_LENGTH) {
      const need = half + main.length + MIN_SEGMENT_LENGTH;
      const gap = need - (mainBelow ? s : c.length - s);
      const text = `路段放不下 ${main.length.toFixed(0)} m 的变速车道：${mainBelow ? '离路段起点' : '离路段终点'}至少要 ${need.toFixed(0)} m，差 ${gap.toFixed(0)} m`;
      return { error: text, degrade: { code: 'segment-short', part: 'main', text, gap, footprint: footprint(true, main.center, main.width, main.length) } };
    }
  }
  return { main, side, length, degrades, advice };
}

/** 放进出口、入口的车道，piece 是 splitSegmentAt 返回的路段序号（从 0 起），lane 是这一段的附加车道。 */
interface PieceLane {
  readonly piece: number;
  readonly lane: AuxLane;
}

/**
 * 在路段弧长 s 处放一个进出口：把路段切成两段（都沿用原路段的交通属性），中间的新节点带 sideOpening。
 * 两侧各加一条满宽接开口的附加车道：主路一侧的变速车道（lane 给了时）和辅路一侧的新增车道（放得下时）；
 * 每条车道在自己那一端多切一刀，只铺在开口旁的一段路段上。
 * lane 为 null 时两侧都不加车道，建加长开口加导流线（分隔带窄或路段放不下车道时的做法）。
 * 不是主辅路、两幅之间不能开、桥上、隧道里、与路口进口道重叠、离路口或别的开口太近时拒绝；同侧间距不足只建议。
 */
export function planAddSideOpening(net: RoadNetwork, segmentId: SegmentId, s: number, opening: SideOpening, lane?: SideOpeningLane | null): LaneEditResult {
  const seg = net.getSegment(segmentId);
  const cs = seg && net.getCrossSection(seg.crossSectionId);
  const c = net.getCurve(segmentId);
  if (!seg || !cs || !c) return fail(`这条路不存在`);
  const lookup = (id: string) => net.getCrossSection(id);
  const problem = sideOpeningSegmentProblem(seg, cs);
  if (problem) return fail(problem);
  const kind = sideOpeningKind(lookup, cs, opening);
  const what = SIDE_OPENING_NAMES[kind];
  if (seg.start === seg.end) return fail(`首尾相接的环形路段上不能设${what}`);
  const base = sideOpeningLanes(lookup, cs, opening);
  if (!base) return fail(`这两幅之间不能设${what}`);
  if (s < MIN_SEGMENT_LENGTH || c.length - s < MIN_SEGMENT_LENGTH) return fail(`离路段端点太近，放不下${what}`);
  const forward = base.from.direction === 'forward';
  const plan = openingLanePlan(net, seg, c, s, opening, kind, base, lane, what, forward);
  if ('error' in plan) return { ok: false, errors: [plan.error], warnings: [], ...(plan.degrade ? { degrades: [plan.degrade] } : {}) };
  if (!plan.main && !plan.side) return plainOpening(net, seg, c, s, opening, what, plan.degrades, plan.advice);
  const decel = kind === 'exit';
  const mainIdx = decel ? opening.from : opening.to;
  const sideIdx = decel ? opening.to : opening.from;
  const half = plan.length / 2;
  // 沿行驶方向，出口的变速车道在开口上游、新增车道在下游，入口反过来；反向一侧上游在弧长较大的一边
  const mainBelow = decel === forward;
  const cuts: SplitCut[] = [];
  const lanes: PieceLane[] = [];
  const mark = { sideOpening: { from: opening.from, to: opening.to } };
  // 出口：主路一侧的变速车道在开口上游、辅路一侧的新增车道在下游；入口反过来。
  // 每条车道满宽的一端接开口，另一端（渐变段）再切一刀，车道只铺在切出的那一段上。
  if (plan.main) {
    cuts.push({ s: mainBelow ? s - half - plan.main.length : s + half + plan.main.length });
  }
  cuts.push({ s, mark });
  if (plan.side) cuts.push({ s: mainBelow ? s + half + plan.side.length : s - half - plan.side.length });
  cuts.sort((a, b) => a.s - b.s);
  // 各车道所在的那一段：开口弧长较小一侧的一段是 1 号，较大一侧的一段是 2 号（缺一条时顺延）。
  // 车道满宽的一端接开口，渐变段在远离开口的一端：在开口弧长较小一侧的车道是起点渐变，较大一侧的是终点渐变
  const lower = 1;
  const upper = cuts.length === 3 ? 2 : 1;
  if (plan.main) {
    lanes.push({
      piece: mainBelow ? lower : upper,
      lane: { width: plan.main.width, ...(mainBelow ? { startTaper: plan.main.taper } : { endTaper: plan.main.taper }), ...(plan.main.left ? { left: true as const } : {}), part: mainIdx },
    });
  }
  if (plan.side) {
    lanes.push({
      piece: mainBelow ? upper : lower,
      lane: { width: plan.side.width, ...(mainBelow ? { endTaper: plan.side.taper } : { startTaper: plan.side.taper }), ...(plan.side.left ? { left: true as const } : {}), part: sideIdx },
    });
  }
  const split = splitSegmentAt(net, seg, c, cuts, what);
  if (typeof split === 'string') return fail(split);
  const { base: nb, nodes, pieces, changeset } = split;
  for (const { piece, lane: aux } of lanes) pieces[piece]!.auxLanes = [aux];
  const opened = nodes.find((n) => n.sideOpening)!;
  const view = new OverlayView(net, changeset);
  const own = sideOpeningPlacementProblem(view, opened.id);
  if (own) return fail(own);
  const errors: string[] = [];
  const warnings: string[] = [];
  checkPlannedChange(nb, changeset, pieces.map((p) => p.id), errors, warnings);
  if (errors.length) return { ok: false, errors, warnings };
  return done(changeset, [...plan.degrades.map((d) => d.text), ...plan.advice, ...sideOpeningSpacingWarnings(view, opened.id), ...warnings], plan.degrades);
}

/**
 * 放进出口，默认带主路变速车道：带不了（放不下、分隔带太窄）时退回加长开口加导流线（不带车道），
 * 结果的 degrades 写明缺了什么；退回后仍放不下时拒绝。
 */
export function planAddSideOpeningAuto(net: RoadNetwork, segmentId: SegmentId, s: number, opening: SideOpening): LaneEditResult {
  const withLane = planAddSideOpening(net, segmentId, s, opening, {});
  if (withLane.ok || !withLane.degrades?.length) return withLane;
  const plain = planAddSideOpening(net, segmentId, s, opening, null);
  if (!plain.ok) return plain;
  const degrades = [...withLane.degrades, ...(plain.degrades ?? [])];
  return { ...plain, degrades, warnings: [...withLane.degrades.map((d) => d.text), ...plain.warnings] };
}

/** 只放开口、两侧都不加车道：把路段切成两段，中间的新节点带 sideOpening。 */
function plainOpening(net: RoadNetwork, seg: ReadonlyRoadSegment, c: SampledCurve, s: number, opening: SideOpening, what: string, degrades: readonly Degrade[] = [], advice: readonly string[] = []): LaneEditResult {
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
  return done(changeset, [...degrades.map((d) => d.text), ...advice, ...sideOpeningSpacingWarnings(view, node.id), ...warnings], degrades);
}

/** 去掉进出口；两侧加的车道跟着去掉，能无损合成一段的接缝都合回去，合不成时留下普通接缝。 */
export function planRemoveSideOpening(net: RoadNetwork, nodeId: NodeId): LaneEditResult {
  const node = net.getNode(nodeId);
  if (!node?.sideOpening) return fail('这里没有出口、入口');
  const laneSegs = node.segments.map((id) => net.getSegment(id)!).filter((x) => x.auxLanes?.[0]?.part !== undefined);
  if (laneSegs.length === 0) return removeMidMark(net, nodeId, 'sideOpening');
  // 车道跟着开口一起去掉，开口两侧、各车道另一端的接缝能合成一段的都合回去
  const before = cloneNode(node as RoadNode);
  const after = cloneNode(before);
  delete after.sideOpening;
  const removal: Changeset = {
    nodes: { added: [], removed: [], modified: [{ before, after }] },
    segments: {
      added: [],
      removed: [],
      modified: laneSegs.map((x) => {
        const bare: RoadSegment = cloneSegment(x as RoadSegment);
        delete bare.auxLanes;
        return { before: cloneSegment(x as RoadSegment), after: bare };
      }),
    },
  };
  const farIds = new Set(laneSegs.map((x) => (x.start === nodeId ? x.end : x.start)));
  const view = new OverlayView(net, removal);
  const merge = mergeSeams(view, [nodeId, ...farIds], extendBase(networkBase(net), removal).peekNextSegmentId());
  return done(isEmptyChangeset(merge) ? removal : combineChangesets(removal, merge));
}

