import { type LaneInfo, isMotorUse, laneInfos } from '../network/crossSections';
import { speedOf } from '../network/segmentSpeed';
import type { CrossSection, NodeId, SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';
import { SOLID_APPROACH_LENGTH, STOP_LINE_SETBACK } from './constants';
import { firstArrowGap, rightYieldLanes, stopMarkingHalfDepth } from './controlMarkings';
import { junctionGeometryFromLayout } from './junction';
import { endCapFor } from './junctionEndCap';
import type { JunctionLayout } from './junctionLayout';
import { FIRST_GROUP_GAP, approachLaneTurns } from './laneArrows';
import { type JunctionGeometry, type SegmentEnd, type TurnType, isIntersection } from './types';

// 进口道、渐变段沿延续节点往上游接续（决策记录"进口道标线和车道数变少标志跨接缝"）。
// 一条看起来连续的路常被看不见的延续节点切成几段；路口进口道的实线、导向箭头和变宽点的"注意车道数变少"标志
// 按离路口（变宽点）的距离放，可以落在上游路段上。这里从路口那一段起，沿延续节点往上游排出一串路段（"链"），
// 链上每条路段都用同一串数据算自己那一部分，所以几段的结果互相接得上。

/**
 * 沿延续节点最多量这么远（米，从路口端口起，或从路段另一端起，见 chainNeighbors）。要盖住：进口道实线最长
 * APPROACH_SOLID_MAX（100 m）加停止线；导向箭头第三组尾端在实线起点再往上游 30 m，避开接缝时再挪一个箭头长（≤ 9 m）；
 * 注意车道数变少标志超出较宽路段的部分不超过前置距离 M（≤ 100 m）。几何缓存的增量重算范围用同一个数。
 */
export const CHAIN_REACH = 160;

/** 链上的一条路段。 */
export interface ChainPart {
  readonly segmentId: SegmentId;
  /** 朝路口（变宽点）的一端。 */
  readonly toward: SegmentEnd;
  /** 朝路口一端的路面端口离路口端口的距离（米）。 */
  readonly from: number;
  /** 裁剪后的路面长度（两端退让之间）。 */
  readonly length: number;
  readonly maxCurvature: number;
}

interface ChainBase {
  /** 路口或变宽点。 */
  readonly node: NodeId;
  /** parts[0] 是接在路口（变宽点）上的路段，往后依次往上游。 */
  readonly parts: readonly ChainPart[];
  /** 链在上游的尽头（不是延续节点的节点）离路口端口的距离；量够 CHAIN_REACH 还没到尽头时为 Infinity。 */
  readonly end: number;
  /** 进口路段（parts[0]）的横断面；链上各段元素相同，车道按行驶方向的序号一一对应。 */
  readonly crossSection: CrossSection;
}

/** 路口进口道。 */
export interface ApproachChain extends ChainBase {
  readonly kind: 'approach';
  /** 停止线（让行线）上游边离端口的距离，与 segment.ts 画停止线的规则一致；没有停止线时为 0。 */
  readonly stopCut: number;
  /** 进口道实线的设定长度（进口路段的）。 */
  readonly solidLength: number;
  /** 进口路段的限速（km/h），选导向箭头尺寸。 */
  readonly speedKmh: number;
  /** 每条驶入机动车道的转向，按行驶方向从左到右（inboundLanes 的顺序）。 */
  readonly turns: readonly (readonly TurnType[])[];
  /** 导向箭头第一组尖端离停止线中心的距离（laneArrows.ts 的 FIRST_GROUP_GAP，有减速让行的倒三角时更远）。 */
  readonly firstArrowGap: number;
}

/** 变宽点的渐变段（较宽路段驶向变宽点的一侧有车道收掉）。 */
export interface TaperChain extends ChainBase {
  readonly kind: 'taper';
  /** 注意车道数变少标志、换道线起点离节点的距离（TransitionCap.changeLineFrom）。 */
  readonly signDistance: number;
  /** 收掉的车道，按 laneIndex 升序：在驶向节点的全部车道里按行驶方向从左到右的序号、是不是机动车道、并入哪一侧。 */
  readonly drops: readonly { readonly rank: number; readonly motor: boolean; readonly toward: 'left' | 'right' }[];
}

export type SegmentChain = ApproachChain | TaperChain;

/** 路段一端所在的链和它在链上的序号。 */
export interface ChainRef {
  readonly chain: SegmentChain;
  readonly index: number;
}

export interface SegmentChains {
  readonly start?: ChainRef;
  readonly end?: ChainRef;
}

/** 驶向路段 toward 一端的车道，按行驶方向从左到右。 */
export function inboundLanes(cs: CrossSection, toward: SegmentEnd, motorOnly: boolean): LaneInfo[] {
  const dir = toward === 'end' ? 'forward' : 'backward';
  const lanes = laneInfos(cs).filter((l) => l.direction === dir && (!motorOnly || isMotorUse(l.use)));
  return toward === 'end' ? lanes : lanes.reverse();
}

const opposite = (e: SegmentEnd): SegmentEnd => (e === 'start' ? 'end' : 'start');

/**
 * 沿一条路过节点：路段 sid 在 end 一端的节点若只连着另一条路段，返回那条路段和它在这个节点上的一端；
 * 节点连着不是两条路段、或首尾同点的环时返回 null。往上游排链（walkUpstream）、判断增量重算范围、
 * 规划时沿路合接缝（seamCleanup.ts）都用它，往上游找路口只有这一套走法。
 */
export function nextAcrossNode(view: NetworkView, sid: SegmentId, end: SegmentEnd): { segmentId: SegmentId; end: SegmentEnd } | null {
  const seg = view.getSegment(sid);
  if (!seg) return null;
  const nid = end === 'start' ? seg.start : seg.end;
  const node = view.getNode(nid);
  if (!node || node.segments.length !== 2) return null;
  const other = node.segments.find((x) => x !== sid);
  if (other === undefined) return null;
  const o = view.getSegment(other);
  if (!o || o.start === o.end) return null;
  return { segmentId: other, end: o.start === nid ? 'start' : 'end' };
}

function cutbackAt(layout: JunctionLayout | undefined, sid: SegmentId, end: SegmentEnd): number {
  if (!layout) return 0;
  const i = layout.arms.findIndex((a) => a.segmentId === sid && a.end === end);
  return i < 0 ? 0 : layout.cuts[i]!.cutback;
}

/** 附加车道、进口道展宽改变了车道位置，这样的路段不进链（链按基本横断面的车道排）。 */
function hasAux(view: NetworkView, sid: SegmentId): boolean {
  const s = view.getSegment(sid);
  return (s?.auxLanes !== undefined && s.auxLanes.length > 0) || s?.startApproach !== undefined || s?.endApproach !== undefined;
}

type LayoutOf = (nid: NodeId) => JunctionLayout | undefined;
type JunctionOf = (nid: NodeId) => JunctionGeometry | undefined;

/**
 * 从接在路口（变宽点）上的路段起，沿延续节点往上游排出链，排到离端口 limit 为止；带附加车道、进口道展宽的路段不进链。
 * 进口道按 CHAIN_REACH 排；渐变段只要排到标志所在处（较宽路段本身可能很长，标志超出它的部分不超过前置距离 M）。
 */
function walkUpstream(view: NetworkView, layoutOf: LayoutOf, first: SegmentId, toward: SegmentEnd, limit: number): { parts: ChainPart[]; end: number } {
  const parts: ChainPart[] = [];
  const seen = new Set<SegmentId>();
  let sid = first;
  let tw = toward;
  let from = 0;
  for (;;) {
    const seg = view.getSegment(sid)!;
    const curve = view.getCurve(sid)!;
    seen.add(sid);
    // 与 segment.ts 的裁剪相同：s0 = 起点退让，s1 = 全长 − 终点退让，s1 不小于 s0
    const s0 = cutbackAt(layoutOf(seg.start), sid, 'start');
    const s1 = Math.max(s0, curve.length - cutbackAt(layoutOf(seg.end), sid, 'end'));
    parts.push({ segmentId: sid, toward: tw, from, length: s1 - s0, maxCurvature: curve.maxCurvature });
    from += s1 - s0;
    if (from >= limit) return { parts, end: Infinity };
    const farEnd = opposite(tw);
    const layout = layoutOf(farEnd === 'start' ? seg.start : seg.end);
    const next = layout?.kind === 'continuation' ? nextAcrossNode(view, sid, farEnd) : null;
    if (!next || seen.has(next.segmentId) || hasAux(view, next.segmentId)) return { parts, end: from };
    sid = next.segmentId;
    tw = next.end;
  }
}

function approachChain(view: NetworkView, layoutOf: LayoutOf, junctionOf: JunctionOf, sid: SegmentId, toward: SegmentEnd, layout: JunctionLayout): ApproachChain | null {
  const seg = view.getSegment(sid)!;
  const cs = view.getCrossSection(seg.crossSectionId)!;
  const { parts, end } = walkUpstream(view, layoutOf, sid, toward, CHAIN_REACH);
  const cap = endCapFor(layout, sid, toward);
  // 接入口的直通臂（主路、对侧辅路）不画停止线、进口道实线和导向箭头，上游分段时也不做进口道链
  if (cap.sideJoinPass) return null;
  // 只有一段（上游不是延续节点、或进口路段本身就够长）时用不到转向，不必算路口几何
  let turns: (readonly TurnType[])[] = [];
  let triangles = cap.sign === 'yield';
  if (parts.length > 1) {
    const j = junctionOf(layout.nodeId) ?? junctionGeometryFromLayout(layout);
    const laneTurns = approachLaneTurns(j, laneInfos(cs), sid, toward);
    const byLane = new Map(laneTurns.map((t) => [t.laneIndex, t.turns]));
    turns = inboundLanes(cs, toward, true).map((l) => byLane.get(l.laneIndex) ?? []);
    triangles ||= rightYieldLanes(j, sid, laneTurns).length > 0;
  }
  // 与 segment.ts 一致：停止线中心离端口 STOP_LINE_SETBACK（路段很短时退到中点），实线从它的上游边量起
  const stopCut = cap.noStopLine
    ? 0
    : Math.min(parts[0]!.length / 2, STOP_LINE_SETBACK) + stopMarkingHalfDepth(cap.sign ?? (triangles ? 'yield' : undefined));
  return {
    kind: 'approach',
    node: layout.nodeId,
    parts,
    end,
    crossSection: cs,
    stopCut,
    solidLength: seg.approachSolidLength ?? SOLID_APPROACH_LENGTH,
    speedKmh: speedOf(view, seg),
    turns,
    firstArrowGap: firstArrowGap(triangles, FIRST_GROUP_GAP),
  };
}

function taperChain(view: NetworkView, layoutOf: LayoutOf, sid: SegmentId, toward: SegmentEnd, layout: JunctionLayout): TaperChain | null {
  const t = endCapFor(layout, sid, toward).transition;
  if (!t || t.role !== 'wide') return null;
  const seg = view.getSegment(sid)!;
  const cs = view.getCrossSection(seg.crossSectionId)!;
  const lanes = laneInfos(cs);
  const inbound = inboundLanes(cs, toward, false);
  const drops = t.lanes
    .filter((l) => l.kind === 'drop')
    .sort((a, b) => a.laneIndex - b.laneIndex)
    .map((l) => ({ rank: inbound.findIndex((x) => x.laneIndex === l.laneIndex), motor: isMotorUse(lanes[l.laneIndex]!.use), toward: l.toward }));
  // 与 segment.ts 一致：只有收掉机动车道时才立标志
  if (!drops.some((d) => d.motor) || drops.some((d) => d.rank < 0)) return null;
  const { parts, end } = walkUpstream(view, layoutOf, sid, toward, t.changeLineFrom);
  return { kind: 'taper', node: layout.nodeId, parts, end, crossSection: cs, signDistance: t.changeLineFrom, drops };
}

/** 接在路口或变宽点上的路段 sid（toward 一端）的链；不是这两种节点时为 null。 */
function terminalChain(view: NetworkView, layoutOf: LayoutOf, junctionOf: JunctionOf, sid: SegmentId, toward: SegmentEnd, layout: JunctionLayout): SegmentChain | null {
  if (isIntersection(layout)) return hasAux(view, sid) ? null : approachChain(view, layoutOf, junctionOf, sid, toward, layout);
  if (layout.kind === 'transition') return taperChain(view, layoutOf, sid, toward, layout);
  return null;
}

/**
 * 路段两端各自所在的链：
 * - 这一端直接接路口（变宽点），并且上游经延续节点还有路段在 CHAIN_REACH 以内：序号 0；
 * - 这一端是延续节点，沿延续节点往下游走（中间各段合计不到 CHAIN_REACH）到路口（变宽点），并且这条路段在那条链上：序号 ≥ 1。
 * 其余情况没有（只有一段的链不返回，路段几何按原来的规则画，结果逐位不变）。带附加车道的路段不参与。
 */
export function segmentChains(view: NetworkView, sid: SegmentId, layoutOf: LayoutOf, junctionOf: JunctionOf): SegmentChains {
  const seg = view.getSegment(sid);
  if (!seg || hasAux(view, sid)) return {};
  const out: { start?: ChainRef; end?: ChainRef } = {};
  for (const end of ['start', 'end'] as const) {
    const layout = layoutOf(end === 'start' ? seg.start : seg.end);
    if (!layout) continue;
    if (layout.kind !== 'continuation') {
      const chain = terminalChain(view, layoutOf, junctionOf, sid, end, layout);
      if (chain && chain.parts.length > 1) out[end] = { chain, index: 0 };
      continue;
    }
    const term = downstreamTerminal(view, layoutOf, sid, end);
    if (!term) continue;
    const chain = terminalChain(view, layoutOf, junctionOf, term.segmentId, term.toward, term.layout);
    if (!chain) continue;
    const index = chain.parts.findIndex((p) => p.segmentId === sid && p.toward === end);
    if (index >= 1) out[end] = { chain, index };
  }
  return out;
}

/**
 * 从路段 sid 的 end 一端沿延续节点往下游走，到第一个不是延续节点的节点为止：返回接在那个节点上的路段和它朝节点的一端。
 * 中间各段（不含 sid 和最后一段）合计达到 CHAIN_REACH、遇到带附加车道的路段或绕回来时返回 null。
 */
function downstreamTerminal(
  view: NetworkView,
  layoutOf: LayoutOf,
  sid: SegmentId,
  end: SegmentEnd,
): { segmentId: SegmentId; toward: SegmentEnd; layout: JunctionLayout } | null {
  const seen = new Set<SegmentId>([sid]);
  let cur = sid;
  let curEnd = end;
  let between = 0;
  for (;;) {
    const seg = view.getSegment(cur);
    if (!seg) return null;
    const layout = layoutOf(curEnd === 'start' ? seg.start : seg.end);
    if (!layout) return null;
    if (layout.kind !== 'continuation') return cur === sid ? null : { segmentId: cur, toward: curEnd, layout };
    const next = nextAcrossNode(view, cur, curEnd);
    if (!next || seen.has(next.segmentId) || hasAux(view, next.segmentId)) return null;
    // 两端都是延续节点的路段退让为 0，裁剪后的长度就是曲线长
    if (cur !== sid) between += view.getCurve(cur)!.length;
    if (between >= CHAIN_REACH) return null;
    seen.add(next.segmentId);
    cur = next.segmentId;
    curEnd = opposite(next.end);
  }
}

/**
 * 几何缓存的增量重算范围：路段 sid 经延续节点往两侧、中间各段合计不到 CHAIN_REACH 的路段。
 * 链上一条路段的几何取决于链上离它不到 CHAIN_REACH 的路段和节点（见 segmentChains），所以这些路段、节点变了，
 * 从它们关联的路段往两侧走这么远就能找全受影响的路段。layoutOf 取节点的布局（几何缓存里已经算好的）。
 */
export function chainNeighbors(view: NetworkView, sid: SegmentId, layoutOf: LayoutOf): SegmentId[] {
  const out: SegmentId[] = [];
  const seg = view.getSegment(sid);
  if (!seg) return out;
  const seen = new Set<SegmentId>([sid]);
  for (const end of ['start', 'end'] as const) {
    let cur = sid;
    let curEnd: SegmentEnd = end;
    let between = 0;
    for (;;) {
      const s = view.getSegment(cur);
      if (!s) break;
      const layout = layoutOf(curEnd === 'start' ? s.start : s.end);
      if (layout?.kind !== 'continuation') break;
      const next = nextAcrossNode(view, cur, curEnd);
      if (!next || seen.has(next.segmentId)) break;
      if (cur !== sid) between += view.getCurve(cur)?.length ?? 0;
      if (between >= CHAIN_REACH) break;
      seen.add(next.segmentId);
      out.push(next.segmentId);
      cur = next.segmentId;
      curEnd = opposite(next.end);
    }
  }
  return out;
}
