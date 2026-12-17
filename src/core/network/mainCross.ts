import type { Degrade } from './degrades';
import { type Changeset, cloneNode, cloneSegment, combineChangesets } from '../commands/Changeset';
import { bezierPoint, bezierTangent, subBezier, tAtLength } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { add, distance, rightNormal, scale } from '../math/vec';
import { endCapFor } from '../geometry/junctionEndCap';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { defaultControlKindBy } from '../geometry/junctionControl';
import { findOppositePairs } from '../geometry/movements';
import { type SegmentEnd } from '../geometry/types';
import { COVER_MIN_DEPTH, COVER_PAST_PORTAL, TUNNEL_WALL_THICKNESS } from '../geometry/tunnel';
import { hermite } from './autoCombine';
import { type CombinedPart, combinedSectionId, isCombinedSectionId, oppositeShift, parseCombinedSectionId, partOffsets } from './combinedSection';
import { carryJunctionSettings } from './controlLinkage';
import { approachProblems, approachRoom, defaultLength, defaultTaper, RANK } from './approachRules';
import { type CrossingKind, type ProfileResult, crossingProfile } from './crossingProfile';
import { type CrossingMark, crossingDesign } from './crossingRoad';
import { totalWidth } from './crossSections';
import { mainParts } from './mainSideRange';
import { type PlanBase, checkPlannedChange, extendBase, toPlanBase } from './planBase';
import { rampProblems } from './rampRules';
import { SIDE_JOIN_CROSSING_WARNING } from './sideJoinRules';
import { type ThroughPair, mainSplitSite, throughPair, throughPairs } from './mainCrossSite';
import { type MainCrossTrench, inboundSide, mainCrossTrench, newLaneCount } from './mainCrossTrench';
import { plannedLayout } from './planLayouts';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_SEGMENT_LENGTH } from './rules';
import { mergeSeams } from './seamCleanup';
import { partBansOf, partNoLaneChangeOf, partSpeedsOf, storePartBans, storePartNoLaneChange } from './segmentSpeed';
import { approachFits } from './segmentProfile';
import type { ApproachWidening, NodeId, RoadClass, RoadNode, RoadSegment, SegmentId } from './types';
import { type NetworkView, OverlayView, segmentElevationAt, tangentControlPoint } from './view';

// 主路单独下穿、上跨（docs/modules/road-planning-combine-main-cross.md）：主辅路与横路平交的路口，主幅在路口前后单独拆出一段下穿或上跨，
// 两侧辅路合成一条组合路段（中间分隔带含主路）与横路成一个普通路口。两端是合幅点，件是主幅和两侧辅路合成的组合路段。

/** 主路下穿、上跨能做的路口：一条组合路段穿过路口（驶入、驶出各一段，横断面相同），主幅两侧都有辅路。 */
export interface MainCrossSite {
  readonly node: NodeId;
  /** 终点、起点在路口上的两段组合路段。 */
  readonly inSeg: SegmentId;
  readonly outSeg: SegmentId;
  /** 主幅（相邻的一幅或几幅）在组合横断面里的幅序范围。 */
  readonly first: number;
  readonly last: number;
}

export type MainCrossResult =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[]; readonly degrades?: readonly Degrade[]; readonly warningDetails?: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly error: string };

const CURVE_WARNING = /^(凸|凹)形竖曲线(半径|长度) /;

const fail = (error: string): MainCrossResult => ({ ok: false, error });

/** 路口 nid 建成时记下的、仍然有效的"辅路没设进口道展宽"说明：那条路段还在路口上，并且这一端仍没有展宽。 */
export function approachDegradeTexts(view: NetworkView, nid: NodeId): string[] {
  const node = view.getNode(nid);
  const out: string[] = [];
  for (const d of node?.approachDegrades ?? []) {
    const seg = view.getSegment(d.segment);
    if (!seg || !node!.segments.includes(d.segment)) continue;
    if ((seg.end === nid ? seg.endApproach : seg.startApproach) === undefined) out.push(d.text);
  }
  return out;
}

/**
 * 路口 nid 能做主路下穿、上跨时返回它；不是路口、没有穿过的主辅路、主幅在最外侧时返回 null。
 * 节点上有两对主辅路组合路段（两条主辅路交叉）时用 pair 指定哪一对，不给取第一对。
 */
export function mainCrossSite(view: NetworkView, nid: NodeId, pair?: ThroughPair): MainCrossSite | null {
  if ((view.getNode(nid)?.segments.length ?? 0) < 3) return null;
  const chosen = pair ?? throughPair(view, nid);
  if (!chosen) return null;
  const main = mainParts(view, view.getSegment(chosen.inSeg)!.crossSectionId);
  const first = main.indexOf(true);
  const last = main.lastIndexOf(true);
  if (first <= 0 || last >= main.length - 1 || main.slice(first, last + 1).some((m) => !m)) return null;
  return { node: nid, ...chosen, first, last };
}

/** 主幅和两侧辅路两件的横断面、横向位置（按组合路段方向）和幅序。 */
interface Pieces {
  readonly main: { readonly id: string; readonly reversed: boolean; readonly offset: number; readonly parts: number[] };
  readonly side: { readonly id: string; readonly parts: number[] };
}

function piecesOf(view: NetworkView, comboId: string, first: number, last: number): Pieces {
  const parsed = parseCombinedSectionId(comboId)!;
  const lookup = (id: string) => view.getCrossSection(id);
  const offsets = partOffsets(lookup, parsed.parts, parsed.gaps);
  const widths = parsed.parts.map((p) => totalWidth(lookup(p.crossSectionId)!));
  const mainIdx = parsed.parts.map((_, i) => i).filter((i) => i >= first && i <= last);
  const sideIdx = parsed.parts.map((_, i) => i).filter((i) => i < first || i > last);
  const left = offsets[first]! - widths[first]! / 2;
  const right = offsets[last]! + widths[last]! / 2;
  const main =
    first === last
      ? { id: parsed.parts[first]!.crossSectionId, reversed: parsed.parts[first]!.reversed }
      : { id: combinedSectionId(parsed.parts.slice(first, last + 1), parsed.gaps.slice(first, last)), reversed: false };
  // 两侧辅路合成：跨过主幅的间距 = 主幅左侧间距 + 主幅宽 + 右侧间距
  const sideParts: CombinedPart[] = sideIdx.map((i) => parsed.parts[i]!);
  const sideGaps: number[] = [];
  for (let k = 0; k + 1 < sideIdx.length; k++) {
    const i = sideIdx[k]!;
    const j = sideIdx[k + 1]!;
    sideGaps.push(j === i + 1 ? parsed.gaps[i]! : parsed.gaps[i]! + (right - left) + parsed.gaps[j - 1]!);
  }
  return {
    main: { ...main, offset: (left + right) / 2, parts: mainIdx },
    side: { id: combinedSectionId(sideParts, sideGaps), parts: sideIdx },
  };
}

/** 从组合路段 k 取出幅序 idx 这几幅的限速、限行、禁止变道，写进新路段 seg（seg 是一幅或这几幅合成的组合路段）。 */
function carryPartFields(view: NetworkView, k: RoadSegment, idx: readonly number[], seg: RoadSegment): void {
  const parsed = parseCombinedSectionId(k.crossSectionId)!;
  const speeds = partSpeedsOf(view, k)!;
  const bans = partBansOf(k)!;
  const noChange = partNoLaneChangeOf(k)!;
  for (const key of ['speedLimitKmh', 'partSpeedsKmh', 'bannedVehicleTypes', 'partBannedVehicleTypes', 'noLaneChange', 'partNoLaneChange', 'auxLanes', 'startShift', 'endShift', 'startApproach', 'endApproach', 'profile'] as const) {
    delete seg[key];
  }
  const preset = idx.map((i) => view.getCrossSection(parsed.parts[i]!.crossSectionId)!.speedLimitKmh);
  const mine = idx.map((i) => speeds[i]!);
  if (idx.length === 1) {
    if (mine[0] !== preset[0]) seg.speedLimitKmh = mine[0]!;
    if (bans[idx[0]!] !== 0) seg.bannedVehicleTypes = bans[idx[0]!]!;
    if (noChange[idx[0]!]) seg.noLaneChange = true;
    return;
  }
  if (mine.some((v, i) => v !== preset[i])) seg.partSpeedsKmh = mine;
  storePartBans(seg, idx.map((i) => bans[i]!));
  storePartNoLaneChange(seg, idx.map((i) => noChange[i]!));
}

/** 节点 nid 上路段 sid 那一臂的退让（路口布置里的 cutback）；节点没有布置时为 0。 */
function cutAt(base: PlanBase, nid: NodeId, sid: SegmentId, end: 'start' | 'end'): number {
  const l = base.layout(nid);
  if (!l) return 0;
  const i = l.arms.findIndex((a) => a.segmentId === sid && a.end === end);
  return i < 0 ? 0 : l.cuts[i]!.cutback;
}

/** 自动展宽依次试的条数（新车道、出口道展宽），取第一个放得下的。 */
const AUTO_COUNTS: readonly (readonly [number, number])[] = [[2, 2], [2, 1], [1, 1], [1, 0]];

/**
 * 主路下穿、上跨后路口两侧辅路组合路段在路口一端的进口道展宽：左转、压缩中间分隔带，条数按 AUTO_COUNTS 取放得下的；
 * 展宽段、渐变段取默认长度。辅路组合横断面放不下时为 null。
 */
function autoWidening(base: PlanBase, sideId: string, nid: NodeId, arms: readonly SegmentId[], speedKmh: number): ApproachWidening | null {
  const cs = base.getCrossSection(sideId)!;
  const counts = AUTO_COUNTS.find(([lanes, exitLanes]) => approachFits(cs, 'end', 'median', { lanes, exitLanes }).ok);
  if (!counts) return null;
  const [lanes, exitLanes] = counts;
  let cross: RoadClass = 'local';
  for (const sid of base.getNode(nid)!.segments) {
    if (arms.includes(sid)) continue;
    const c = base.getCrossSection(base.getSegment(sid)!.crossSectionId)!.roadClass;
    if (RANK[c] > RANK[cross]) cross = c;
  }
  return {
    turn: 'left',
    length: defaultLength(cs.roadClass, cross),
    taper: defaultTaper(cs.roadClass, speedKmh),
    method: 'median',
    ...(lanes !== 1 ? { lanes } : {}),
    ...(exitLanes ? { exitLanes } : {}),
  };
}

/**
 * 主路下穿时路口一侧辅路的进口道展宽（#267）：驶入一侧加左转新车道、驶离一侧加出口道，条数按槽宽和两侧腾出的宽度算
 * （`newLaneCount`，最多 3 条）；满宽段从路口端口起，渐变段紧接在满宽段后面、在满宽段末尾和主路开始下坡处 descent（弧长）
 * 之间收完（#291）。一条新车道都放不下、没有长度时返回 null；满宽段和渐变段放不进路段时返回原因（不设）。
 */
function underWidening(
  view: NetworkView,
  seg: RoadSegment,
  end: SegmentEnd,
  trench: MainCrossTrench,
  descent: number,
  sideSpeed: number,
): ApproachWidening | { problem: string } | null {
  const sides = inboundSide(trench, end);
  const lanes = newLaneCount(sides.lanes);
  if (lanes === 0) return null;
  const exits = newLaneCount(sides.exits);
  const layout = plannedLayout(view, end === 'start' ? seg.start : seg.end);
  const cut = layout ? endCapFor(layout, seg.id, end).cutback : 0;
  const taper = defaultTaper(view.getCrossSection(seg.crossSectionId)!.roadClass, sideSpeed);
  // 渐变段收在下坡点以内：收窄后的辅路车道边要落在主幅已经低于地面的位置，绿化带才不会从辅路车道里冒出来
  // （原来渐变段放在下坡点外侧，楔形末端约 0.5 m 压在主幅绿化带上，#291）
  const full = descent - cut - taper;
  const room = approachRoom(view, seg, end);
  if (!(full > 0)) return { problem: `主路下穿空间不足：距路口过近，无法布置满宽段和渐变段` };
  if (room - taper < full - 1e-6) return { problem: `路段长度不足，无法布置主路下穿满宽段和渐变段` };
  return {
    turn: 'left',
    length: full,
    taper,
    method: 'median',
    ...(lanes !== 1 ? { lanes } : {}),
    ...(exits ? { exitLanes: exits } : {}),
    newLaneWidth: sides.lanes.newLaneWidth,
    ...(exits ? { exitLaneWidth: sides.exits.newLaneWidth } : {}),
  };
}

/**
 * 主路下穿或上跨路口 nid（路口圆盘"主路下穿""主路上跨"）：主幅在路口前后单独成路段，按交叉方式的默认坡度和净空
 * （crossingDesign，与修路的下穿、上跨相同）下穿或上跨路口，两端合幅点放在主幅离开地面处（第一个变坡点再往外一个竖曲线切线长）；
 * 两侧辅路合成一条组合路段，与横路仍是这个路口。结果是普通节点和路段。路口两侧的组合路段放不下时报错，写明差多少；
 * 中间有进出口时报错，说明是哪个节点。
 */
export function planMainCross(
  network: RoadNetwork | PlanBase,
  nid: NodeId,
  kind: CrossingKind,
  isNewNode: (id: NodeId) => boolean = () => false,
  through?: ThroughPair,
): MainCrossResult {
  const base = toPlanBase(network);
  const site = mainCrossSite(base, nid, through);
  if (!site) return fail('这个路口没有可分开的主辅路，或主路在最外侧');
  const s1 = base.getSegment(site.inSeg)! as RoadSegment;
  const s2 = base.getSegment(site.outSeg)! as RoadSegment;
  const c1 = base.getCurve(site.inSeg)!;
  const c2 = base.getCurve(site.outSeg)!;
  const L1 = c1.length;
  const L2 = c2.length;
  const J = base.getNode(nid)!;
  const pieces = piecesOf(base, s1.crossSectionId, site.first, site.last);
  const speed = Math.min(...pieces.main.parts.map((i) => partSpeedsOf(base, s1)![i]!));
  const design = crossingDesign(kind, false, speed, undefined);

  // 沿主辅路的弧长 u：从 s1 起点量起，路口在 L1，s2 终点在 L1 + L2
  const at = (u: number): { point: Vec2; tangent: Vec2; elevation: number } => {
    const [seg, c, s] = u <= L1 ? [s1, c1, u] : [s2, c2, u - L1];
    const t = tAtLength(c.table, Math.max(0, Math.min(c.length, s)));
    return { point: bezierPoint(c.bezier, t), tangent: bezierTangent(c.bezier, t), elevation: segmentElevationAt(base, seg, s, c.length) };
  };
  // 两端留给远端节点退让和最短路段
  const u0 = cutAt(base, s1.start, s1.id, 'start') + MIN_SEGMENT_LENGTH + 0.5;
  const u1 = L1 + L2 - cutAt(base, s2.end, s2.id, 'end') - MIN_SEGMENT_LENGTH - 0.5;
  const cut = Math.max(cutAt(base, nid, s1.id, 'end'), cutAt(base, nid, s2.id, 'start'));
  const sideSpeeds = partSpeedsOf(base, s1)!;
  const sideSpeed = Math.min(...pieces.side.parts.map((i) => sideSpeeds[i]!));
  // 展宽段和渐变段占用中间分隔带，这一段主路要在暗埋段或桥上，所以约束区间从路口延到渐变段外端。
  // 下穿只在路口下面是隧道（#262），辅路的展宽不占约束区间，按槽宽另算（见下）
  const under = kind === 'under';
  const widening = under ? null : autoWidening(base, pieces.side.id, nid, [s1.id, s2.id], sideSpeed);
  const halfWith = (w: ApproachWidening | null) => cut + (w ? w.length + w.taper : 0) + (under ? TUNNEL_WALL_THICKNESS + 0.5 : 0) + 1;
  // 路口处主幅要比被交路低的高度：净空 5.5 m；下穿还要让洞口处离地不低于 COVER_MIN_DEPTH，不够时整体压低（见下）
  let crossZ = J.elevation;
  const solveWith = (half: number) =>
    crossingProfile({
      kind,
      length: u1 - u0,
      startElevation: at(u0).elevation,
      endElevation: at(u1).elevation,
      grade: design.grade,
      tangent: design.tangent,
      constraints: [{ s: L1 - u0, half, elevation: crossZ }],
      ...(design.vertexTangent !== undefined ? { vertexTangent: design.vertexTangent } : {}),
    });
  const profileWith = (half: number) => (u1 > u0 ? solveWith(half) : null);
  // 带展宽放不下时退回不展宽（下穿没有上跨那种约束，展宽在下面另算）
  const solve = () => {
    const p = profileWith(halfWith(widening));
    return widening && (!p || !p.ok) ? { profile: profileWith(halfWith(null)), approach: null as ApproachWidening | null } : { profile: p, approach: widening };
  };
  let { profile, approach } = solve();
  // 说明哪一端不够：驶入、驶出一侧，远端节点是本次新修的还是已有的，该端离路口多远
  const shortMessage = (end: 'start' | 'end', extra: number) => {
    const farId = end === 'start' ? s1.start : s2.end;
    const far = base.getNode(farId)!;
    void far;
    return `主路下穿或上跨空间不足`;
  };
  if (!profile || !profile.ok) {
    const end = profile && !profile.ok ? profile.end : 'start';
    const extra = profile && !profile.ok ? Math.ceil(profile.extraLength) : 0;
    return fail(shortMessage(end, extra));
  }
  // 拼出变更集。下穿时洞口在端口线外 COVER_PAST_PORTAL 处（路口退让要按换完横断面以后的重算），
  // 那里离地要够 COVER_MIN_DEPTH；不够时加深 V 形坡底重建一次（坡底在洞口以内，压低多少洞口就加深多少）。
  const assemble = (profile: ProfileResult & { ok: true }) => {
    const pts = profile.points;
    const reach = Math.max(design.tangent, MIN_SEGMENT_LENGTH + 0.5);
    const firstBreak = u0 + pts[1]!.s;
    const lastBreak = u0 + pts[pts.length - 2]!.s;
    const ua = Math.max(u0, firstBreak - reach);
    const ub = Math.min(u1, lastBreak + reach);
    for (const [end, gap] of [['start', firstBreak - ua], ['end', ub - lastBreak]] as const) {
      if (gap < MIN_SEGMENT_LENGTH) return { result: fail(shortMessage(end, Math.ceil(MIN_SEGMENT_LENGTH - gap))), deficit: 0 };
    }
    const zAt = (u: number) => (u <= u0 ? at(u0).elevation : profile.at(u - u0));

    let nextNode = base.peekNextNodeId();
    let nextSeg = base.peekNextSegmentId();
    const addedNodes: RoadNode[] = [];
    const addedSegs: RoadSegment[] = [];
    const modifiedNodes: { before: RoadNode; after: RoadNode }[] = [];

    // 两端合幅点
    const nodeAt = (u: number, lateral: number, elevation: number): RoadNode => {
      const p = at(u);
      const node: RoadNode = { id: nextNode++, position: add(p.point, scale(rightNormal(p.tangent), lateral)), elevation, segments: [] };
      addedNodes.push(node);
      return node;
    };
    const A = nodeAt(ua, 0, at(ua).elevation);
    const B = nodeAt(ub, 0, at(ub).elevation);
    // 路口两侧的组合路段各切成两截：远端一截仍是三幅（换新 id），靠路口一截换成两侧辅路的组合路段
    const ta = tAtLength(c1.table, ua);
    const tb = tAtLength(c2.table, ub - L1);
    const far1: RoadSegment = { ...cloneSegment(s1), id: nextSeg++, end: A.id };
    const sb1 = subBezier(c1.bezier, 0, ta);
    far1.c1 = sb1.p1;
    far1.c2 = sb1.p2;
    delete far1.endApproach;
    const near1: RoadSegment = { ...cloneSegment(s1), id: nextSeg++, start: A.id, crossSectionId: pieces.side.id, startShift: 0 };
    const sn1 = subBezier(c1.bezier, ta, 1);
    near1.c1 = sn1.p1;
    near1.c2 = sn1.p2;
    carryPartFields(base, s1, pieces.side.parts, near1);
    near1.startShift = 0;
    if (approach) near1.endApproach = approach;
    const near2: RoadSegment = { ...cloneSegment(s2), id: nextSeg++, end: B.id, crossSectionId: pieces.side.id, endShift: 0 };
    const sn2 = subBezier(c2.bezier, 0, tb);
    near2.c1 = sn2.p1;
    near2.c2 = sn2.p2;
    carryPartFields(base, s2, pieces.side.parts, near2);
    near2.endShift = 0;
    if (approach) near2.startApproach = approach;
    const far2: RoadSegment = { ...cloneSegment(s2), id: nextSeg++, start: B.id };
    const sb2 = subBezier(c2.bezier, tb, 1);
    far2.c1 = sb2.p1;
    far2.c2 = sb2.p2;
    delete far2.startApproach;
    addedSegs.push(far1, near1, near2, far2);
    A.segments.push(far1.id, near1.id);
    B.segments.push(near2.id, far2.id);

    // 主幅：合幅点、各变坡点之间一段，平面按组合路段的切向用三次曲线连接
    const us = [ua, ...pts.slice(1, -1).map((p) => u0 + p.s), ub];
    const off = pieces.main.offset;
    const mainNodes: RoadNode[] = [A, ...us.slice(1, -1).map((u) => nodeAt(u, off, zAt(u))), B];
    const forward = !pieces.main.reversed;
    const mainIds: SegmentId[] = [];
    for (let i = 0; i + 1 < us.length; i++) {
      const na = mainNodes[i]!;
      const nb = mainNodes[i + 1]!;
      const pa = at(us[i]!);
      const pb = at(us[i + 1]!);
      const ea = add(pa.point, scale(rightNormal(pa.tangent), off));
      const eb = add(pb.point, scale(rightNormal(pb.tangent), off));
      const bez = hermite(ea, pa.tangent, eb, pb.tangent);
      const seg: RoadSegment = { ...cloneSegment(s1), id: nextSeg++, crossSectionId: pieces.main.id, start: 0, end: 0, c1: bez.p1, c2: bez.p2 };
      carryPartFields(base, s1, pieces.main.parts, seg);
      if (forward) {
        seg.start = na.id;
        seg.end = nb.id;
      } else {
        seg.start = nb.id;
        seg.end = na.id;
        seg.c1 = bez.p2;
        seg.c2 = bez.p1;
      }
      // 接合幅点的一端带偏移，控制点按偏移后的端点取
      const shiftEnd = (node: RoadNode, tangent: Vec2, which: 'start' | 'end', handleFrom: Vec2, handleTo: Vec2) => {
        const shift = forward ? off : oppositeShift(off);
        const dir = forward ? tangent : scale(tangent, -1);
        const cp = tangentControlPoint(node.position, dir, shift, distance(handleFrom, handleTo), which);
        if (which === 'start') {
          seg.startShift = shift;
          seg.c1 = cp;
        } else {
          seg.endShift = shift;
          seg.c2 = cp;
        }
      };
      if (i === 0) {
        if (forward) shiftEnd(A, pa.tangent, 'start', bez.p0, bez.p1);
        else shiftEnd(A, pa.tangent, 'end', bez.p0, bez.p1);
      }
      if (i + 1 === us.length - 1) {
        if (forward) shiftEnd(B, pb.tangent, 'end', bez.p3, bez.p2);
        else shiftEnd(B, pb.tangent, 'start', bez.p3, bez.p2);
      }
      addedSegs.push(seg);
      mainIds.push(seg.id);
      na.segments.push(seg.id);
      nb.segments.push(seg.id);
    }
    for (const n of addedNodes) n.segments.sort((x, y) => x - y);

    // 远端节点改指新的远端一截；路口的两条臂换成辅路组合路段，车道变了，车道连接和信号恢复默认
    const afterSeg = (id: SegmentId) => addedSegs.find((x) => x.id === id) ?? base.getSegment(id);
    const rename = (node: NodeId, map: Map<SegmentId, SegmentId>, keep: boolean) => {
      const before = cloneNode(base.getNode(node)! as RoadNode);
      const after = cloneNode(before);
      after.segments = after.segments.map((x) => map.get(x) ?? x).sort((a, b) => a - b);
      carryJunctionSettings(before, after, keep ? map : new Map(), { base, after: afterSeg });
      modifiedNodes.push({ before, after });
    };
    rename(s1.start, new Map([[s1.id, far1.id]]), true);
    if (s2.end !== s1.start) rename(s2.end, new Map([[s2.id, far2.id]]), true);
    rename(nid, new Map([[s1.id, near1.id], [s2.id, near2.id]]), false);
    // 原来是信号路口时仍装信号灯（自动配时）：辅路等级低，按等级默认会变成无信号路口
    const wantSignal = signalBefore(base, nid);

    const cs: Changeset = {
      nodes: { added: addedNodes, removed: [], modified: modifiedNodes },
      segments: { added: addedSegs, removed: [cloneSegment(s1), cloneSegment(s2)], modified: [] },
      splits: [
        { whole: s1.id, pieces: [far1.id, near1.id], at: [ua / L1] },
        { whole: s2.id, pieces: [near2.id, far2.id], at: [(ub - L1) / L2] },
      ],
    };
    const notes: Degrade[] = [];
    // 某一臂没能设展宽的原因：preview 标签、建成后圆盘中心都写它；segment 记在路口节点上（RoadNode.approachDegrades）
    const noWidening: { segment: SegmentId; degrade: Degrade }[] = [];
    const skip = (seg: RoadSegment, text: string) => {
      const degrade: Degrade = { code: 'approach-widening', part: 'approach', text: `辅路这一侧不设进口道展宽` };
      notes.push(degrade);
      noWidening.push({ segment: seg.id, degrade });
    };
    if (!under && !approach) {
      for (const seg of [near1, near2]) skip(seg, `路段放不下进口道展宽，辅路不设展宽`);
    }
    const arms = [
      [near1, 'end', 'endApproach'],
      [near2, 'start', 'startApproach'],
    ] as const;
    // 下穿时辅路的展宽按槽宽算（#267）：满宽段从路口端口起，渐变段接在满宽段上游、收在主路开始下坡处之前。先按不加展宽的变更集
    // 求槽宽和放得下的长度，再挂上、统一校验（合幅点、路口退让都要按挂上以后的算）
    if (under) {
      const pre = new OverlayView(base, cs);
      const trench = mainCrossTrench(pre, nid, near1.id);
      if (trench) {
        for (const [seg, end, key, descent] of [
          [near1, 'end', 'endApproach', L1 - firstBreak],
          [near2, 'start', 'startApproach', lastBreak - L1],
        ] as const) {
          const w = underWidening(pre, seg, end, trench, descent, sideSpeed);
          if (w && 'problem' in w) skip(seg, w.problem);
          else if (w) seg[key] = w;
        }
      }
    }
    // 自动设的展宽也要合法（如丁字路口一侧没有左转出口、路段放不下），不合法的那一臂不设
    const view = new OverlayView(base, cs);
    for (const [seg, end, key] of arms) {
      const w = seg[key];
      if (!w) continue;
      const problems = approachProblems(view, seg, end, w);
      if (problems.length === 0) continue;
      delete seg[key];
      skip(seg, problems[0]!);
    }

    // 变更集后的路口退让：换成的组合路段臂的退让与规划前可能不同（横断面宽了，转角要留更多）
    let deficit = 0;
    if (under) {
      const after = computeJunctionLayout(new OverlayView(base, cs), nid);
      for (const [seg, sign] of [[near1, -1], [near2, 1]] as const) {
        const k = after ? after.arms.findIndex((a) => a.segmentId === seg.id) : -1;
        if (!after || k < 0) continue;
        const s = L1 + sign * (after.cuts[k]!.cutback + COVER_PAST_PORTAL);
        const q = at(s);
        const p = add(q.point, scale(rightNormal(q.tangent), pieces.main.offset));
        deficit = Math.max(deficit, COVER_MIN_DEPTH - (base.ground.heightAt(p.x, p.y) - zAt(s)));
      }
    }
    const result = finish(base, cs, [...mainIds, near1.id, near2.id, far1.id, far2.id], [A.id, B.id], notes);
    if (result.ok) {
      const junction = cs.nodes.modified.find((m) => m.after.id === nid)!.after;
      // 校验时会按"接入口取消"重置玩家设定，信号灯要在校验之后写回
      if (wantSignal) junction.control = { kind: 'signal' };
      if (noWidening.length) junction.approachDegrades = noWidening.map((x) => ({ segment: x.segment, text: x.degrade.text }));
    }
    return { result, deficit };
  };
  let built = assemble(profile);
  // 压低坡底后洞口处加深得比压低量小（坡底到接地点之间按坡度摊开），一次不够就再压低剩下的欠深，最多几轮
  for (let round = 0; under && built.result.ok && built.deficit > 1e-6 && round < 6; round++) {
    crossZ -= built.deficit;
    const again = solve();
    const p = again.profile;
    if (!p || !p.ok) {
      const end = p && !p.ok ? p.end : 'start';
      const extra = p && !p.ok ? Math.ceil(p.extraLength) : 0;
      return fail(shortMessage(end, extra));
    }
    approach = again.approach;
    built = assemble(p);
  }
  return withCurveSummary(built.result, kind);
}

/** 竖曲线的逐条警告（半径、长度的数值）收成一句，数值和规范值放进悬停说明。 */
function withCurveSummary(result: MainCrossResult, kind: CrossingKind): MainCrossResult {
  if (!result.ok) return result;
  const curve = result.warnings.filter((w) => CURVE_WARNING.test(w));
  if (curve.length === 0) return result;
  const summary = kind === 'under' ? '主路下穿段竖曲线低于规范' : '主路上跨段竖曲线低于规范';
  const warnings: string[] = [];
  let replaced = false;
  for (const w of result.warnings) {
    if (!CURVE_WARNING.test(w)) warnings.push(w);
    else if (!replaced) {
      warnings.push(summary);
      replaced = true;
    }
  }
  return {
    ...result,
    warnings,
    warningDetails: { ...(result.warningDetails ?? {}), [summary]: [...new Set(curve)].join('；') },
  };
}

/** 路口 nid 现在生效的是不是信号灯（玩家设的，或按道路等级默认的）。 */
function signalBefore(base: PlanBase, nid: NodeId): boolean {
  const control = base.getNode(nid)!.control;
  if (control) return control.kind === 'signal';
  const l = base.layout(nid)!;
  const classOf = new Map(l.arms.map((a) => [a.segmentId, a.crossSection.roadClass]));
  return defaultControlKindBy({ arms: l.arms, oppositePairs: findOppositePairs(l.arms) }, (sid) => classOf.get(sid)) === 'signal';
}

/** 校验变更集：修路的检查（隧道、坡度、重叠、净空、路口形状）加合幅点的规则。 */
function finish(base: PlanBase, cs: Changeset, segIds: readonly SegmentId[], nodeIds: readonly NodeId[], degrades: readonly Degrade[] = []): MainCrossResult {
  const errors: string[] = [];
  const warnings: string[] = degrades.map((d) => d.text);
  checkPlannedChange(base, cs, segIds, errors, warnings);
  if (errors.length === 0) errors.push(...rampProblems(new OverlayView(base, cs), segIds, nodeIds));
  if (errors.length) return fail(errors[0]!);
  return { ok: true, changeset: cs, warnings, ...(degrades.length ? { degrades } : {}) };
}

/**
 * 主路回到地面（切到平交、仅辅路或换一种分开方式时的一步）：去掉主幅单独的一段和两端合幅点，路口两侧接回组合路段穿过路口。
 * 两侧辅路组合路段上的限速、限行按幅带回；主幅取单独一段里第一段的设定。
 */
export function planMainAtGrade(network: RoadNetwork | PlanBase, nid: NodeId): MainCrossResult {
  const base = toPlanBase(network);
  const site = mainSplitSite(base, nid);
  if (!site) return fail('这个路口的主路没有单独下穿或上跨');
  const tIn = base.getSegment(site.trunkIn)! as RoadSegment;
  const pIn = base.getSegment(site.inSeg)! as RoadSegment;
  const pOut = base.getSegment(site.outSeg)! as RoadSegment;
  let nextSeg = base.peekNextSegmentId();
  // 靠路口的两截换回整组的组合路段，属性取外侧那一截，主幅、辅路的限速按幅拼回
  const parsed = parseCombinedSectionId(tIn.crossSectionId)!;
  const main = mainParts(base, tIn.crossSectionId);
  const first = main.indexOf(true);
  const last = main.lastIndexOf(true);
  const pieces = piecesOf(base, tIn.crossSectionId, first, last);
  const m0 = base.getSegment(site.mainChain[0]!)! as RoadSegment;
  const rebuild = (p: RoadSegment, outer: RoadSegment): RoadSegment => {
    const seg: RoadSegment = { ...cloneSegment(outer), id: nextSeg++, start: p.start, end: p.end, c1: p.c1, c2: p.c2 };
    delete seg.startShift;
    delete seg.endShift;
    if (p.end === nid) delete seg.startApproach;
    else delete seg.endApproach;
    const n = parsed.parts.length;
    const speeds = new Array<number>(n);
    const bans = new Array<number>(n);
    const noChange = new Array<boolean>(n);
    const sideSpeeds = partSpeedsOf(base, p)!;
    const sideBans = partBansOf(p)!;
    const sideNo = partNoLaneChangeOf(p)!;
    pieces.side.parts.forEach((i, k) => {
      speeds[i] = sideSpeeds[k]!;
      bans[i] = sideBans[k]!;
      noChange[i] = sideNo[k]!;
    });
    const mainSpeeds = isCombinedSectionId(m0.crossSectionId) ? partSpeedsOf(base, m0)! : [m0.speedLimitKmh ?? base.getCrossSection(m0.crossSectionId)!.speedLimitKmh];
    const mainBans = isCombinedSectionId(m0.crossSectionId) ? partBansOf(m0)! : [m0.bannedVehicleTypes ?? 0];
    const mainNo = isCombinedSectionId(m0.crossSectionId) ? partNoLaneChangeOf(m0)! : [m0.noLaneChange === true];
    pieces.main.parts.forEach((i, k) => {
      speeds[i] = mainSpeeds[k]!;
      bans[i] = mainBans[k]!;
      noChange[i] = mainNo[k]!;
    });
    delete seg.speedLimitKmh;
    delete seg.partSpeedsKmh;
    if (speeds.some((v, i) => v !== base.getCrossSection(parsed.parts[i]!.crossSectionId)!.speedLimitKmh)) seg.partSpeedsKmh = speeds;
    storePartBans(seg, bans);
    storePartNoLaneChange(seg, noChange);
    return seg;
  };
  const tOut = base.getSegment(site.trunkOut)! as RoadSegment;
  const newIn = rebuild(pIn, tIn);
  const newOut = rebuild(pOut, tOut);
  const removedSegs = [...site.mainChain, site.inSeg, site.outSeg].map((id) => cloneSegment(base.getSegment(id)! as RoadSegment));
  const removedNodes = site.mainNodes.map((id) => cloneNode(base.getNode(id)! as RoadNode));
  const modifiedNodes: { before: RoadNode; after: RoadNode }[] = [];
  const afterSeg = (id: SegmentId) => [newIn, newOut].find((x) => x.id === id) ?? base.getSegment(id);
  const edit = (node: NodeId, map: Map<SegmentId, SegmentId>, drop: readonly SegmentId[], keep: boolean) => {
    const before = cloneNode(base.getNode(node)! as RoadNode);
    const after = cloneNode(before);
    after.segments = after.segments.filter((x) => !drop.includes(x)).map((x) => map.get(x) ?? x).sort((a, b) => a - b);
    carryJunctionSettings(before, after, keep ? map : new Map(), { base, after: afterSeg });
    delete after.approachDegrades;
    modifiedNodes.push({ before, after });
  };
  edit(site.a, new Map([[site.inSeg, newIn.id]]), [site.mainChain[0]!], true);
  edit(site.b, new Map([[site.outSeg, newOut.id]]), [site.mainChain[site.mainChain.length - 1]!], true);
  edit(nid, new Map([[site.inSeg, newIn.id], [site.outSeg, newOut.id]]), [], false);
  const cs: Changeset = {
    nodes: { added: [], removed: removedNodes, modified: modifiedNodes },
    segments: { added: [newIn, newOut], removed: removedSegs, modified: [] },
  };
  // 合幅点只剩两段，按接缝合掉
  const merge = mergeSeams(new OverlayView(base, cs), [site.a, site.b].sort((x, y) => x - y), extendBase(base, cs).peekNextSegmentId());
  const all = combineChangesets(cs, merge);
  const view = new OverlayView(base, all);
  const ids = all.segments.added.map((s) => s.id).filter((id) => view.getSegment(id));
  return finish(base, all, ids, [], []);
}


/** 修路结果里必要的主辅路交叉信息：变更集、警告，以及新路的路段（用来认出路口上新路那一对组合路段）。 */
type MainCrossPlan = {
  readonly changeset: Changeset;
  readonly warnings: string[];
  readonly newSegmentIds: readonly SegmentId[];
  readonly warningDetails?: Readonly<Record<string, string>>;
};

type MainCrossApplied<T> =
  | (T & { readonly ok: true; readonly degrades?: readonly Degrade[]; readonly warningDetails?: Readonly<Record<string, string>> })
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

/**
 * 修主辅路或平行路时的交叉方式（下穿、上跨）只作用于主幅：整笔按平交修，这一笔新成的主辅路路口（主幅两侧都有辅路）逐个做主路下穿或上跨。
 * 路口上有两对主辅路组合路段（穿过已有主辅路）时只改新路那一对（按 newSegmentIds 认）；某个路口做不了时整笔报错，写明原因。
 */
export function withMainCrossings<T extends MainCrossPlan>(
  network: RoadNetwork | PlanBase,
  plan: T,
  kind: CrossingKind,
): MainCrossApplied<T> {
  return applyMainCrosses(network, plan, () => kind);
}

/** 按交点标签选的交叉方式：新成的主辅路路口取离它最近的非平交标签（2 m 内），没标或平交的路口保持平交。 */
export function withMainCrossChoices<T extends MainCrossPlan>(
  network: RoadNetwork | PlanBase,
  plan: T,
  marks: readonly CrossingMark[],
): MainCrossApplied<T> {
  return applyMainCrosses(network, plan, (position) => {
    let best: CrossingKind | null = null;
    let bestD = 2;
    for (const m of marks) {
      if (m.water !== undefined || m.mode === 'level') continue;
      const d = Math.hypot(m.position.x - position.x, m.position.y - position.y);
      if (d < bestD) {
        bestD = d;
        best = m.mode;
      }
    }
    return best;
  });
}

function applyMainCrosses<T extends MainCrossPlan>(
  network: RoadNetwork | PlanBase,
  plan: T,
  kindAt: (position: Vec2) => CrossingKind | null,
): MainCrossApplied<T> {
  const base = toPlanBase(network);
  let cs = plan.changeset;
  let view = extendBase(base, cs);
  const touched = new Set<NodeId>();
  for (const s of cs.segments.added) {
    if (!view.getSegment(s.id)) continue;
    touched.add(s.start);
    touched.add(s.end);
  }
  // 中间态按平交规划时新路口是仅辅路，两侧之间过不去的提示不适用于最终的下穿、上跨
  const warnings = plan.warnings.filter((w) => w !== SIDE_JOIN_CROSSING_WARNING);
  const warningDetails: Record<string, string> = { ...(plan.warningDetails ?? {}) };
  const addWarning = (w: string, detail?: string): void => {
    if (!warnings.includes(w)) warnings.push(w);
    if (detail === undefined) return;
    const parts = warningDetails[w]?.split('；') ?? [];
    for (const d of detail.split('；')) if (!parts.includes(d)) parts.push(d);
    warningDetails[w] = parts.join('；');
  };
  const degrades: Degrade[] = [];
  // 节点上可能有两对主辅路组合路段（已有主辅路穿过）：只改这次新修的那一对
  const newSegs = new Set(plan.newSegmentIds);
  for (const nid of [...touched].sort((a, b) => a - b)) {
    const pair = throughPairs(view, nid).find((p) => newSegs.has(p.inSeg) && newSegs.has(p.outSeg));
    if (!pair || !mainCrossSite(view, nid, pair)) continue;
    const node = view.getNode(nid);
    if (!node) continue;
    const kind = kindAt(node.position);
    if (!kind) continue;
    const r = planMainCross(view, nid, kind, (id) => !base.getNode(id), pair);
    if (!r.ok) return { ok: false, errors: [r.error], warnings };
    cs = combineChangesets(cs, r.changeset);
    for (const w of r.warnings) addWarning(w, r.warningDetails?.[w]);
    for (const s of r.changeset.segments.added) newSegs.add(s.id);
    degrades.push(...(r.degrades ?? []));
    view = extendBase(base, cs);
  }
  return {
    ...plan,
    ok: true,
    changeset: cs,
    warnings,
    ...(degrades.length ? { degrades } : {}),
    ...(Object.keys(warningDetails).length ? { warningDetails } : {}),
  };
}
