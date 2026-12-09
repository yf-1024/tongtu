import { type CombinedPart, mainPart, parseCombinedSectionId, partOffsets } from '../network/combinedSection';
import { elementSpans, isExpresswayOrHighway, totalWidth } from '../network/crossSections';
import { SIDE_LANE_WIDTH } from '../network/rampConstants';
import { sideOpeningKind } from '../network/sideOpenings';
import { partSpeedsOf } from '../network/segmentSpeed';
import type { CrossSection, NodeId, SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';
import { nextAcrossNode } from './approachChain';
import type { JunctionLayout } from './junctionLayout';
import { EXIT_SIGN_DISTANCES, mergeSignDistance } from './rampSigns';
import { sideOpeningLanes } from './sideOpening';
import type { SegmentEnd } from './types';

// 主辅路进出口的指路和警告标志（docs/modules/junction-signs.md"主辅路进出口标志"）。都立在主路上、主幅与开口相邻辅幅之间的分隔带里，面对主路来车：
// - 出口，主幅是快速路、高速公路：出口预告离减速车道渐变段起点（没有变速车道时离开口上游端）2000、1000、500、0 m（GB 51038-2015 第 9.7.2 条），
//   开口下游端的分隔带端部立出口标志（第 9.9.2 条）；
// - 出口，主幅是其他等级：分岔起始点立地点方向标志"辅路"（第 8.6.1、8.6.2 条）；
// - 入口：开口上游端再往上游 mergeSignDistance 处立注意合流（第 7.16.2 条），够不着时退到上游同一横断面路段上能立的最远处，辅路在左侧时连续两块、间距 100 m（第 7.16.4 条）。
// 这里只算路段、弧长、行驶方向和立柱的横向位置；立柱的三维位置由渲染层按路段几何求。

/** 开口端到分隔带上立柱的纵向余量（米）：开口端的分隔带端面不立柱。 */
export const SIDE_SIGN_GAP = 2;
/** 立柱离分隔带辅路一侧边缘的距离（米）；分隔带窄于它的两倍时立在中线。 */
export const SIDE_SIGN_INSET = 0.75;
/** 左侧合流时两块注意合流标志的间距（米），GB 51038-2015 第 7.16.4 条。 */
export const LEFT_MERGE_SPACING = 100;

export type SideOpeningSignKind =
  /** 出口预告（快速路主幅），distance 是离减速车道渐变段起点的距离。 */
  | 'exitAdvance'
  /** 出口标志（快速路主幅），在开口下游端分隔带端部。 */
  | 'exit'
  /** 地点方向标志"辅路"（其他等级的主幅），在分岔起始点。 */
  | 'sideRoad'
  | 'merge';

export interface SideOpeningSign {
  readonly kind: SideOpeningSignKind;
  /** 出口预告：离基准点的距离；其他：0。 */
  readonly distance: number;
  readonly segmentId: SegmentId;
  /** 在路段曲线上的弧长（从 start 节点算起）。 */
  readonly station: number;
  /** 主路车辆经过这里的行驶方向（沿路段方向为 forward）。 */
  readonly direction: 'forward' | 'backward';
  /** 立柱的横向位置（向右为正，面向路段 start → end）。 */
  readonly offset: number;
  /** 辅幅在主路行驶方向的左侧：箭头和合流图形镜像。 */
  readonly sideOnLeft: boolean;
  /** 主幅是快速路、高速公路（指路标志绿底，其余蓝底）。 */
  readonly expressway: boolean;
}

interface PathPart {
  readonly segmentId: SegmentId;
  /** 朝开口节点的一端。 */
  readonly toward: SegmentEnd;
  readonly length: number;
  /** 这条路段上能立柱的弧长范围：两端节点退让之外。 */
  readonly from: number;
  readonly to: number;
}

/** 路网里所有生效的主辅路进出口的标志。layoutOf 取节点的布局（判断开口是否生效、各臂的退让）。 */
export function sideOpeningSigns(view: NetworkView, nodeIds: readonly NodeId[], layoutOf: (id: NodeId) => JunctionLayout | undefined): SideOpeningSign[] {
  const out: SideOpeningSign[] = [];
  for (const nodeId of nodeIds) {
    const layout = layoutOf(nodeId);
    if (!layout?.side) continue;
    out.push(...signsAt(view, nodeId, layout, layoutOf));
  }
  return out;
}

function signsAt(view: NetworkView, nodeId: NodeId, layout: JunctionLayout, layoutOf: (id: NodeId) => JunctionLayout | undefined): SideOpeningSign[] {
  const side = layout.side!;
  const opening = view.getNode(nodeId)!.sideOpening!;
  const lookup = (id: string) => view.getCrossSection(id);
  const up = layout.arms[side.upstream]!;
  const down = layout.arms[1 - side.upstream]!;
  const cs = up.crossSection;
  const lanes = sideOpeningLanes(lookup, cs, opening)!;
  const exit = sideOpeningKind(lookup, cs, opening) === 'exit';
  const main = mainPart(lookup, cs)!;
  const mainLane = exit ? lanes.from : lanes.to;
  const sideLane = exit ? lanes.to : lanes.from;
  const direction = mainLane.direction === 'backward' ? 'backward' : 'forward';
  const sideOnLeft = direction === 'forward' ? sideLane.offset < mainLane.offset : sideLane.offset > mainLane.offset;
  const parsed = parseCombinedSectionId(cs.id)!;
  const expressway = isExpresswayOrHighway(lookup(parsed.parts[main]!.crossSectionId)!.roadClass);
  // 立柱横向位置：变速车道在开口上游（出口）或下游（入口）、新增车道在另一侧，同一处分隔带只被其中一条占着；
  // 标志立在新增车道的纵向范围里时避开它，其余位置分隔带是整条的
  const sidePart = exit ? opening.to : opening.from;
  const free = postOffset(lookup, cs, parsed, main, sidePart, 0);
  const besideSideLane = postOffset(lookup, cs, parsed, main, sidePart, side.sideLane ? SIDE_LANE_WIDTH : 0);
  // 主幅和辅幅之间没有绿化分隔带（两侧护栏、间距 0）时没有地方立柱
  if (free === null || besideSideLane === null) return [];
  const base = { offset: free, sideOnLeft, expressway };

  const upCut = layout.cuts[side.upstream]!.cutback;
  const path = upstreamPath(view, up.segmentId, up.end, cs, layoutOf);
  const at = (d: number) => pointOnPath(path, d);
  const out: SideOpeningSign[] = [];
  const push = (kind: SideOpeningSignKind, distance: number, d: number) => {
    const p = at(d);
    // 入口上游的新增车道占满上游一臂整条路段（从开口节点起）
    if (p) out.push({ kind, distance, ...p, ...base, ...(!exit && side.sideLane !== null && d <= path[0]!.length ? { offset: besideSideLane } : {}) });
  };

  if (!exit) {
    const speed = partSpeedsOf(view, view.getSegment(up.segmentId)!)![main]!;
    // 前置距离够不着（上游路段先到了路口等）时退到上游同一横断面路段上能立的最远处（第 7.16.2 条允许不满足前置距离）
    const want = upCut + mergeSignDistance(speed);
    const d = at(want) ? want : farthestBefore(path, want);
    if (d < upCut + SIDE_SIGN_GAP) return out;
    if (!sideOnLeft) {
      push('merge', 0, d);
      return out;
    }
    // 左侧连续两块：第二块够不着时两块一起往开口方向挪
    const far = at(d + LEFT_MERGE_SPACING) ? d + LEFT_MERGE_SPACING : farthestBefore(path, d + LEFT_MERGE_SPACING);
    const near = far - LEFT_MERGE_SPACING;
    if (near >= upCut + SIDE_SIGN_GAP && at(near)) {
      push('merge', 0, near);
      push('merge', 0, far);
    } else push('merge', 0, d);
    return out;
  }

  // 分岔起始点：有减速车道时是渐变段起点（减速车道占满上游一臂整条路段，渐变段在远端），没有时是开口上游端
  const decel = side.speedChange !== null && side.speedChange.arm === side.upstream;
  const split = decel ? path[0]!.length : upCut + SIDE_SIGN_GAP;
  if (!expressway) {
    push('sideRoad', 0, split);
    return out;
  }
  for (const d of EXIT_SIGN_DISTANCES) push('exitAdvance', d, split + d);
  // 出口标志：开口下游一臂上、离开口端 SIDE_SIGN_GAP 处的分隔带端部
  const downLen = view.getCurve(down.segmentId)!.length;
  const s = layout.cuts[1 - side.upstream]!.cutback + SIDE_SIGN_GAP;
  const farCut = cutAt(view, layoutOf, down.segmentId, down.end === 'start' ? 'end' : 'start');
  if (s <= downLen - farCut) out.push({ kind: 'exit', distance: 0, segmentId: down.segmentId, station: down.end === 'start' ? s : downLen - s, direction, ...base, offset: besideSideLane });
  return out;
}

/**
 * 立柱的横向位置：主幅与辅幅交界处的绿化分隔带里，离辅路一侧边缘 SIDE_SIGN_INSET；
 * 分隔带被辅路一侧的新增车道占去 sideWidth 后，立在这条分隔带剩下的部分里。
 * 两幅之间没有绿化分隔带时为 null。
 */
function postOffset(
  lookup: (id: string) => CrossSection | undefined,
  cs: CrossSection,
  parsed: { parts: CombinedPart[]; gaps: number[] },
  main: number,
  sidePart: number,
  sideWidth: number,
): number | null {
  // 两幅交界处：靠左一幅的右边缘再加半个间距。分隔带由两幅的边缘元素和间距合成，一定盖住这个位置
  const k = Math.min(main, sidePart);
  const centers = partOffsets(lookup, parsed.parts, parsed.gaps);
  const boundary = centers[k]! + totalWidth(lookup(parsed.parts[k]!.crossSectionId)!) / 2 + parsed.gaps[k]! / 2;
  const median = elementSpans(cs).find(
    (s) => s.element.kind === 'median' && s.element.style === 'green' && s.left <= boundary + 1e-6 && s.right >= boundary - 1e-6,
  );
  if (!median) return null;
  // 主幅在分隔带左侧时，辅路新增车道从右边占；主幅在右侧时从左边占
  const mainLeft = sidePart > main;
  const lo = median.left + (mainLeft ? 0 : sideWidth);
  const hi = median.right - (mainLeft ? sideWidth : 0);
  const inset = Math.min(SIDE_SIGN_INSET, Math.max(0, hi - lo) / 2);
  return mainLeft ? hi - inset : lo + inset;
}

/** 路段一端节点的退让距离（节点没有布局或这条路段不是它的臂时为 0）。 */
function cutAt(view: NetworkView, layoutOf: (id: NodeId) => JunctionLayout | undefined, sid: SegmentId, end: SegmentEnd): number {
  const seg = view.getSegment(sid)!;
  const layout = layoutOf(end === 'start' ? seg.start : seg.end);
  const i = layout?.arms.findIndex((a) => a.segmentId === sid && a.end === end) ?? -1;
  return i < 0 ? 0 : layout!.cuts[i]!.cutback;
}

/**
 * 从开口节点沿主路往上游的路段链：走过只连两条路段的节点，换了横断面、方向反了、走到路口或断头就停。
 * 每条路段记下两端节点退让之外能立柱的弧长范围。
 */
function upstreamPath(view: NetworkView, first: SegmentId, firstEnd: SegmentEnd, cs: CrossSection, layoutOf: (id: NodeId) => JunctionLayout | undefined): PathPart[] {
  const parts: PathPart[] = [];
  const seen = new Set<SegmentId>();
  let cur = first;
  let toward = firstEnd;
  for (;;) {
    const seg = view.getSegment(cur)!;
    if (seen.has(cur) || seg.crossSectionId !== cs.id) break;
    seen.add(cur);
    const length = view.getCurve(cur)!.length;
    parts.push({ segmentId: cur, toward, length, from: cutAt(view, layoutOf, cur, 'start'), to: length - cutAt(view, layoutOf, cur, 'end') });
    const away: SegmentEnd = toward === 'end' ? 'start' : 'end';
    const next = nextAcrossNode(view, cur, away);
    // 方向一致：下一条路段朝开口的一端与这一条相同
    if (!next || next.end !== toward) break;
    cur = next.segmentId;
  }
  return parts;
}

/** 离开口节点 d 米（沿 parts 往上游）处的路段和弧长；超出 parts、落在节点退让范围里时为 null。 */
function pointOnPath(parts: readonly PathPart[], d: number): Pick<SideOpeningSign, 'segmentId' | 'station' | 'direction'> | null {
  let before = 0;
  for (const p of parts) {
    if (d <= before + p.length + 1e-9) {
      const x = Math.max(0, d - before);
      const station = p.toward === 'end' ? p.length - x : x;
      if (station < p.from - 1e-9 || station > p.to + 1e-9) return null;
      return { segmentId: p.segmentId, station, direction: p.toward === 'end' ? 'forward' : 'backward' };
    }
    before += p.length;
  }
  return null;
}

/** 不超过 want 的、沿 parts 往上游能立柱的最远距离；一处都没有时为 0。 */
function farthestBefore(parts: readonly PathPart[], want: number): number {
  let best = 0;
  let before = 0;
  for (const p of parts) {
    // 这条路段能立柱的范围换算成离开口的距离
    const near = before + (p.toward === 'end' ? p.length - p.to : p.from);
    const far = before + (p.toward === 'end' ? p.length - p.from : p.to);
    if (near > want) break;
    if (far >= near) best = Math.min(far, want);
    before += p.length;
  }
  return best;
}
