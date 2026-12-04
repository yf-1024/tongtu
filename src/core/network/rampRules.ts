import { bezierTangent } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { cross, dot } from '../math/vec';
import { CONTINUATION_MAX_DEVIATION } from '../geometry/constants';
import { nodeType } from '../geometry/nodeType';
import { TRANSITION_SHIFT_TOLERANCE } from '../geometry/transition';
import { combinedPartCount } from './combinedSection';
import type { SegmentEnd } from '../geometry/types';
import { type LaneInfo, isExpresswayOrHighway, isMotorUse, laneInfos, sameElements, totalWidth } from './crossSections';
import { AUX_FULL_MIN, AUX_TAPER_MIN, RAMP_SHIFT_TOLERANCE, RAMP_TANGENT_TOLERANCE } from './rampConstants';
import { MEDIAN_MIN_WIDTH, partAuxAnchor, segmentProfile } from './segmentProfile';
import type { AuxLane, NodeId, SegmentId } from './types';
import type { NetworkView, ReadonlyRoadSegment } from './view';

// 附加车道和匝道端点偏移的合法性规则（docs/modules/ramp-data.md"合法性规则"）。validateNetwork 和匝道规划共用。
// 分合流节点在这里按数据结构认定（有一条臂在这个节点上带偏移），不依赖几何层的节点类型判定。

/** 渐变长度与路段长度比较的余量（米）：路段长度是数值积分的结果，渐变长度按切分时的弧长给出，两者有浮点误差。 */
export const AUX_LENGTH_EPS = 1e-3;

const END_NAME: Readonly<Record<SegmentEnd, string>> = { start: '起点', end: '终点' };

/** 附加车道在路段这一端的渐变段长度；没有渐变时为 0。 */
export function auxTaperAt(aux: AuxLane, end: SegmentEnd): number {
  const t = end === 'start' ? aux.startTaper : aux.endTaper;
  return t !== undefined && t > 0 ? t : 0;
}

/** 路段这一端满宽的附加车道条数（渐变到 0 的不算）。 */
export function fullAuxCountAt(seg: ReadonlyRoadSegment, end: SegmentEnd): number {
  return (seg.auxLanes ?? []).filter((a) => auxTaperAt(a, end) === 0).length;
}

/** 路段在这一端的偏移；没有偏移时为 undefined。 */
export function shiftAt(seg: ReadonlyRoadSegment, end: SegmentEnd): number | undefined {
  return end === 'start' ? seg.startShift : seg.endShift;
}

/** 按数据结构认出的分合流节点。 */
export interface RampJunction {
  readonly node: NodeId;
  /** 匝道离开主线（ramp 的起点在节点上）是分流，驶入主线是合流。 */
  readonly kind: 'diverge' | 'merge';
  /** 匝道：在这个节点上带偏移的那条路段。 */
  readonly ramp: SegmentId;
  /** 主线上游路段（终点在节点上）、下游路段（起点在节点上）。 */
  readonly upstream: SegmentId;
  readonly downstream: SegmentId;
  /** 带附加车道、与匝道车道一一相连的主线路段：分流是上游路段，合流是下游路段。 */
  readonly auxSide: SegmentId;
}

/** 节点上带偏移的那些臂。 */
function shiftedArms(view: NetworkView, nodeId: NodeId): { seg: ReadonlyRoadSegment; end: SegmentEnd }[] {
  const out: { seg: ReadonlyRoadSegment; end: SegmentEnd }[] = [];
  const node = view.getNode(nodeId);
  if (!node) return out;
  for (const sid of node.segments) {
    const seg = view.getSegment(sid);
    if (!seg) continue;
    if (seg.start === nodeId && seg.startShift !== undefined) out.push({ seg, end: 'start' });
    if (seg.end === nodeId && seg.endShift !== undefined) out.push({ seg, end: 'end' });
  }
  return out;
}

/**
 * 按数据结构认出的分幅点（合幅点）：一条不带偏移的路段（主干：双向路，或一组平行路合成的组合路段）在这里分成 2～4 幅
 * （或各幅合成主干）。
 */
export interface DualSplitNode {
  readonly node: NodeId;
  /** 不带偏移的一条。 */
  readonly trunk: SegmentId;
  /** 带偏移的各幅，按 node.segments 的顺序。 */
  readonly parts: readonly SegmentId[];
}

/**
 * 节点作为分合流节点的结构：恰好 3 条不同的路段、只有一条在这里带偏移、另外两条一条驶入一条驶出。
 * 不满足时返回 null（节点上没有偏移、或者是分幅点时也是 null）；问题的说明见 rampNodeProblems。
 */
export function rampJunction(view: NetworkView, nodeId: NodeId): RampJunction | null {
  return rampStructure(view, nodeId).junction;
}

/** 节点作为分幅点的结构：3～5 条不同的路段，恰好一条不带偏移，其余在这里带偏移（两幅同为驶离或驶入、主干是匝道时是匝道分岔节点）。不满足时返回 null。 */
export function dualSplitNode(view: NetworkView, nodeId: NodeId): DualSplitNode | null {
  return rampStructure(view, nodeId).split;
}

/**
 * 按数据结构认出的匝道分岔节点：双车道匝道（主干）在这里直接分成两条单车道匝道（分岔），或两条汇成一条（汇合）。
 * 两条分支都在节点上带偏移，同为驶离或同为驶入节点；主干不带偏移。
 */
export interface RampFork {
  readonly node: NodeId;
  /** 分支驶离节点是分岔（diverge），驶入是汇合（merge）。 */
  readonly kind: 'diverge' | 'merge';
  /** 主干：不带偏移的那条，分岔时终点、汇合时起点在节点上。 */
  readonly trunk: SegmentId;
  /** 偏移较小（面向行车方向偏左）、较大的分支。 */
  readonly left: SegmentId;
  readonly right: SegmentId;
}

/** 节点作为匝道分岔节点的结构：3 条不同的路段，两条在这里带偏移且同为驶离或同为驶入节点。不满足时返回 null。 */
export function rampFork(view: NetworkView, nodeId: NodeId): RampFork | null {
  return rampStructure(view, nodeId).fork;
}

interface RampStructure {
  readonly junction: RampJunction | null;
  readonly split: DualSplitNode | null;
  readonly fork: RampFork | null;
  readonly problem: string | null;
}

function rampStructure(view: NetworkView, nodeId: NodeId): RampStructure {
  const none = (problem: string | null): RampStructure => ({ junction: null, split: null, fork: null, problem });
  const node = view.getNode(nodeId);
  if (!node) return none(null);
  const shifted = shiftedArms(view, nodeId);
  if (shifted.length === 0) return none(null);
  const segs = node.segments.map((sid) => view.getSegment(sid));
  if (segs.some((s) => !s || s.start === s.end) || new Set(node.segments).size !== node.segments.length) {
    return none('分合流节点的路段不能首尾同点或重复');
  }
  if (node.segments.length === 2 && shifted.length === 1) return none(transitionShiftProblem(view, nodeId, shifted[0]!.seg, shifted[0]!.end));
  if (shifted.length >= 2) {
    const trunk = segs.find((s) => !shifted.some((x) => x.seg.id === s!.id));
    if (shifted.length > 4 || !trunk || node.segments.length !== shifted.length + 1) {
      return none(`分幅点必须是 1 条不带端点偏移的路段加 2～4 幅带偏移的路段，现在 ${node.segments.length} 条臂、${shifted.length} 条带偏移`);
    }
    const [a, b] = shifted as [(typeof shifted)[0], (typeof shifted)[0]];
    // 两幅同为驶离或驶入、主干是快速路或匝道时按匝道分岔节点检查；主干是普通道路时是一组同向单行路的合幅点
    const trunkClass = view.getCrossSection(trunk.crossSectionId)?.roadClass;
    if (shifted.length === 2 && a.end === b.end && trunkClass !== undefined && (trunkClass === 'ramp' || isExpresswayOrHighway(trunkClass))) {
      // 匝道分岔节点：两条分支同为驶离（起点在节点上）或同为驶入，按偏移分左右
      const sa = shiftAt(a.seg, a.end)!;
      const sb = shiftAt(b.seg, b.end)!;
      if (Math.abs(sa - sb) <= RAMP_SHIFT_TOLERANCE) return none('匝道分岔节点的两条分支偏移相同，分不出左右');
      const [left, right] = sa < sb ? [a.seg, b.seg] : [b.seg, a.seg];
      const kind = a.end === 'start' ? 'diverge' : 'merge';
      return { junction: null, split: null, fork: { node: nodeId, kind, trunk: trunk.id, left: left.id, right: right.id }, problem: null };
    }
    return { junction: null, split: { node: nodeId, trunk: trunk.id, parts: shifted.map((x) => x.seg.id) }, fork: null, problem: null };
  }
  if (node.segments.length !== 3) return none(`分合流节点（有路段在这里带端点偏移）必须恰好 3 条臂，现在 ${node.segments.length} 条`);
  const ramp = shifted[0]!;
  const main = segs.filter((s) => s!.id !== ramp.seg.id) as ReadonlyRoadSegment[];
  const upstream = main.find((s) => s.end === nodeId);
  const downstream = main.find((s) => s.start === nodeId);
  if (!upstream || !downstream || upstream === downstream) {
    return none('两条主线臂必须同向直通（一条终点、一条起点在这个节点上）');
  }
  const kind = ramp.end === 'start' ? 'diverge' : 'merge';
  return {
    junction: {
      node: nodeId,
      kind,
      ramp: ramp.seg.id,
      upstream: upstream.id,
      downstream: downstream.id,
      auxSide: kind === 'diverge' ? upstream.id : downstream.id,
    },
    split: null,
    fork: null,
    problem: null,
  };
}

/**
 * 节点是带偏移的变宽点（docs/modules/ramp-data.md"合法性规则"）：恰好 2 条路段，其中一条在这里带偏移（左、右红线对齐），几何层判成变宽点。
 * 拆路、在节点上接路时要按它处理（匝道脱钩、拒绝接成路口）。
 */
export function isShiftedTransition(view: NetworkView, nodeId: NodeId): boolean {
  const node = view.getNode(nodeId);
  if (!node || node.segments.length !== 2 || shiftedArms(view, nodeId).length !== 1) return false;
  return nodeType(view, nodeId)?.kind === 'transition';
}

/**
 * 路段带的端点偏移都在边缘对齐的变宽点上（较窄一条），不是匝道或分幅点的偏移；没有偏移也算。
 * 这样的路段仍是主线：能接匝道、能加附加车道（主线车道数增减时附加车道满宽接到这个变宽点）。
 */
export function onlyTransitionShifts(view: NetworkView, seg: ReadonlyRoadSegment): boolean {
  if (seg.startShift !== undefined && !isShiftedTransition(view, seg.start)) return false;
  if (seg.endShift !== undefined && !isShiftedTransition(view, seg.end)) return false;
  return true;
}

/**
 * 变宽点的偏移违反的约束：带偏移的必须是较窄的一条，偏移只能是 0（中心对齐）或 ±两条路总宽之差的一半（左、右红线对齐），
 * 并且节点要能按变宽点处理（元素对应得上、折角 < 10°，几何层判成 'transition'）。没有问题时返回 null。
 */
function transitionShiftProblem(view: NetworkView, nodeId: NodeId, seg: ReadonlyRoadSegment, end: SegmentEnd): string | null {
  const node = view.getNode(nodeId)!;
  const other = view.getSegment(node.segments[0] === seg.id ? node.segments[1]! : node.segments[0]!);
  const cs = view.getCrossSection(seg.crossSectionId);
  const ocs = other && view.getCrossSection(other.crossSectionId);
  if (!other || !cs || !ocs || other.id === seg.id) return null;
  // 幅数增减点（加辅路、去辅路）的偏移由新的一幅的宽度定，不是三种边缘对齐之一
  if (combinedPartCount(cs) !== combinedPartCount(ocs)) {
    return node.laneLinks || node.control ? '变宽点不是路口，不能设定车道连接或控制方式' : null;
  }
  const half = (totalWidth(ocs) - totalWidth(cs)) / 2;
  const shift = shiftAt(seg, end)!;
  if (!(half > TRANSITION_SHIFT_TOLERANCE) && shift !== 0) return `变宽点：带偏移的路段 ${seg.id} 必须比另一条窄`;
  const ok = [0, half, -half].some((v) => Math.abs(shift - v) <= TRANSITION_SHIFT_TOLERANCE);
  if (!ok) return `变宽点：路段 ${seg.id} 的${END_NAME[end]}偏移 ${shift} m 只能是 0 或 ±${half} m（中心或左右红线对齐）`;
  if (node.laneLinks || node.control) return '变宽点不是路口，不能设定车道连接或控制方式';
  if (nodeType(view, nodeId)?.kind !== 'transition') return '带偏移的两条路在这里接不成变宽点（横断面对应不上或折角 ≥ 10°）';
  return null;
}

/** 两端节点都在（端点节点缺失由 validateNetwork 的第 1 条报，这里不求曲线）。 */
function hasEnds(view: NetworkView, seg: ReadonlyRoadSegment): boolean {
  return !!view.getNode(seg.start) && !!view.getNode(seg.end);
}

/** 两个单位向量的夹角（弧度）。 */
function angleBetween(a: Vec2, b: Vec2): number {
  return Math.abs(Math.atan2(cross(a, b), dot(a, b)));
}

const deg = (rad: number) => ((rad * 180) / Math.PI).toFixed(2);

/** 路段在节点那一端沿路段方向（start → end）的切向，曲线含端点偏移。 */
function tangentAtEnd(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd): Vec2 | null {
  if (!hasEnds(view, seg)) return null;
  const c = view.getCurve(seg.id);
  if (!c) return null;
  return bezierTangent(c.bezier, end === 'start' ? 0 : 1);
}

/** 一个分合流节点违反的约束（不含各路段附加车道本身的约束，见 segmentRampProblems）。 */
export function rampNodeProblems(view: NetworkView, nodeId: NodeId): string[] {
  const at = `节点 ${nodeId}`;
  const { junction: j, split, fork, problem } = rampStructure(view, nodeId);
  if (problem) return [`${at}：${problem}`];
  if (split) return splitNodeProblems(view, split);
  if (fork) return forkNodeProblems(view, fork);
  if (!j) return [];
  const errors: string[] = [];
  const node = view.getNode(nodeId)!;
  const up = view.getSegment(j.upstream)!;
  const down = view.getSegment(j.downstream)!;
  const ramp = view.getSegment(j.ramp)!;
  const side = view.getSegment(j.auxSide)!;
  const rampEnd: SegmentEnd = j.kind === 'diverge' ? 'start' : 'end';
  const sideEnd: SegmentEnd = j.kind === 'diverge' ? 'end' : 'start';
  const upCs = view.getCrossSection(up.crossSectionId);
  const downCs = view.getCrossSection(down.crossSectionId);
  const rampCs = view.getCrossSection(ramp.crossSectionId);
  if (!upCs || !downCs || !rampCs) return errors;

  if (node.laneLinks || node.control) {
    errors.push(`${at}：分合流节点不是路口，不能设定车道连接或控制方式`);
  }
  if (!sameElements(upCs.elements, downCs.elements)) errors.push(`${at}：两条主线臂（路段 ${up.id}、${down.id}）的基本横断面不同`);
  const tu = tangentAtEnd(view, up, 'end');
  const td = tangentAtEnd(view, down, 'start');
  if (tu && td) {
    const bend = angleBetween(tu, td);
    if (bend >= CONTINUATION_MAX_DEVIATION) {
      errors.push(`${at}：主线在分合流节点处折角 ${deg(bend)}°，必须小于 ${deg(CONTINUATION_MAX_DEVIATION)}°`);
    }
  }

  // 匝道车道与主线这一端满宽的附加车道一一相连
  const rampLanes = laneInfos(rampCs).filter((l) => isMotorUse(l.use));
  if (rampLanes.length === 0 || rampLanes.some((l) => l.direction !== 'forward')) {
    errors.push(`${at}：匝道（路段 ${ramp.id}）必须是单向的，全部机动车道与路段同向`);
    return errors;
  }
  const full = (side.auxLanes ?? []).map((a, k) => ({ a, k })).filter(({ a }) => auxTaperAt(a, sideEnd) === 0);
  if (full.length !== rampLanes.length) {
    errors.push(
      `${at}：匝道（路段 ${ramp.id}）有 ${rampLanes.length} 条机动车道，主线路段 ${side.id} 在这一端满宽的附加车道有 ${full.length} 条，必须一一对应`,
    );
    return errors;
  }
  let profile;
  try {
    profile = segmentProfile(view, side);
  } catch {
    // 主线没有机动车道：附加车道本身的问题由 segmentRampProblems 报
    return errors;
  }
  const shift = shiftAt(ramp, rampEnd)!;
  // 附加车道从内到外编号，匝道车道从左到右：右侧附加车道第 i 条对匝道第 i 条，左侧附加车道向左排，对匝道倒数第 i 条
  const left = full[0]!.a.left === true;
  full.forEach(({ a, k }, i) => {
    const rl = rampLanes[left ? rampLanes.length - 1 - i : i]!;
    if (Math.abs(a.width - rl.width) > 1e-9) {
      errors.push(`${at}：主线路段 ${side.id} 的附加车道宽 ${a.width} m，与匝道车道宽 ${rl.width} m 不同`);
    }
    // 匝道车道中线 = 偏移 + 它在匝道横断面里的位置，必须落在附加车道中线上（单车道对称匝道即"偏移 = 附加车道中心"）
    const want = profile.lanes[profile.firstAuxLane + k]!.offset - rl.offset;
    if (Math.abs(shift - want) > RAMP_SHIFT_TOLERANCE) {
      errors.push(`${at}：匝道（路段 ${ramp.id}）的${END_NAME[rampEnd]}偏移 ${shift} m，应为 ${want} m（匝道车道落在附加车道中线上）`);
    }
  });

  // 匝道在偏移端与主线相切：切向按移开后的端点量（c1 − p0），主线方向取带附加车道那一臂在节点处的切向
  const tr = tangentAtEnd(view, ramp, rampEnd);
  const ts = tangentAtEnd(view, side, sideEnd);
  if (tr && ts) {
    const a = angleBetween(tr, ts);
    if (a > RAMP_TANGENT_TOLERANCE) {
      errors.push(`${at}：匝道（路段 ${ramp.id}）与主线夹角 ${deg(a)}°，必须相切（不超过 ${deg(RAMP_TANGENT_TOLERANCE)}°）`);
    }
  }
  return errors;
}

/**
 * 分幅点（合幅点）违反的约束：各幅与主干相切；各幅的车道中线（偏移 + 它在本幅横断面里的位置，换到主干坐标系）
 * 从左到右依次落在主干的车道中线上，方向、用途、宽度相同（expressway-6 接两条 expressway-1way-3 时偏移 = 单幅中心到双向路中心线的距离 8 m；
 * 组合路段接一组平行路时偏移见 combinedSection.ts 的 partOffsets）；这一端不能有进口道展宽。
 */
function splitNodeProblems(view: NetworkView, sp: DualSplitNode): string[] {
  const at = `节点 ${sp.node}（分幅点）`;
  const node = view.getNode(sp.node)!;
  const trunk = view.getSegment(sp.trunk)!;
  const trunkCs = view.getCrossSection(trunk.crossSectionId);
  if (!trunkCs) return [];
  const errors: string[] = [];
  if (node.laneLinks || node.control) {
    errors.push(`${at}：分幅点不是路口，不能设定车道连接或控制方式`);
  }
  const trunkEnd: SegmentEnd = trunk.end === sp.node ? 'end' : 'start';
  const tTrunk = tangentAtEnd(view, trunk, trunkEnd);
  // 主干坐标系：面向主干 start → end，向右为正；幅与主干同向时 sign = 1
  const parts: { sid: SegmentId; end: SegmentEnd; shift: number; sign: 1 | -1; lanes: LaneInfo[] }[] = [];
  for (const sid of [sp.trunk, ...sp.parts]) {
    const seg = view.getSegment(sid)!;
    const end: SegmentEnd = seg.start === sp.node ? 'start' : 'end';
    if (end === 'start' ? seg.startApproach : seg.endApproach) errors.push(`${at}：路段 ${sid} 在分幅点这一端不能设进口道展宽`);
    if (sid === sp.trunk) continue;
    const cs = view.getCrossSection(seg.crossSectionId);
    if (!cs) return errors;
    const sign = (trunkEnd === 'end') === (end === 'start') ? 1 : -1;
    const ts = tangentAtEnd(view, seg, end);
    if (tTrunk && ts) {
      const a = angleBetween(tTrunk, sign === 1 ? ts : { x: -ts.x, y: -ts.y });
      if (a > RAMP_TANGENT_TOLERANCE) {
        errors.push(`${at}：幅（路段 ${sid}）与主干（路段 ${trunk.id}）夹角 ${deg(a)}°，必须相切（不超过 ${deg(RAMP_TANGENT_TOLERANCE)}°）`);
      }
    }
    parts.push({ sid, end, shift: shiftAt(seg, end)!, sign, lanes: laneInfos(cs) });
  }
  // 各件的车道换到主干坐标系后按横向位置从左到右排，依次对应主干的车道（一件可以是中间夹着另一件的组合路段）
  const want = laneInfos(trunkCs);
  const all = parts
    .flatMap((p) => p.lanes.map((l) => ({ p, l, pos: p.sign * (l.offset + p.shift), dir: p.sign === 1 ? l.direction : l.direction === 'forward' ? 'backward' : 'forward' })))
    .sort((a, b) => a.pos - b.pos);
  if (all.length !== want.length) {
    errors.push(`${at}：各幅共有 ${all.length} 条车道，主干（路段 ${trunk.id}）有 ${want.length} 条，必须相同`);
    return errors;
  }
  parts.sort((a, b) => a.sign * a.shift - b.sign * b.shift);
  for (const p of parts) {
    const mine = all.flatMap((m, i) => (m.p === p ? [{ ...m, target: want[i]! }] : []));
    if (mine.some((m) => m.dir !== m.target.direction || m.l.use !== m.target.use || Math.abs(m.l.width - m.target.width) > 1e-9)) {
      errors.push(`${at}：幅（路段 ${p.sid}）的车道方向、用途或宽度与主干（路段 ${trunk.id}）对应位置的车道不同`);
      continue;
    }
    if (mine.some((m) => Math.abs(m.pos - m.target.offset) > RAMP_SHIFT_TOLERANCE)) {
      // 最左一条车道对齐时的偏移
      const first = mine[0]!;
      const need = p.sign * first.target.offset - first.l.offset;
      errors.push(`${at}：幅（路段 ${p.sid}）的${END_NAME[p.end]}偏移 ${p.shift} m 时车道对不上主干的车道（应为 ${need} m）`);
    }
  }
  return errors;
}

/**
 * 匝道分岔节点违反的约束（docs/modules/ramp-data.md"合法性规则"）：三条都是全部机动车道同向的单向匝道；主干分岔时驶入、汇合时驶离节点；
 * 主干车道数 = 两条分支之和、同宽；左分支的车道接主干左边的车道，车道中线（偏移 + 它在分支横断面里的位置）对齐；分支与主干相切。
 */
function forkNodeProblems(view: NetworkView, f: RampFork): string[] {
  const at = `节点 ${f.node}（匝道分岔节点）`;
  const node = view.getNode(f.node)!;
  const trunk = view.getSegment(f.trunk)!;
  const errors: string[] = [];
  if (node.laneLinks || node.control) errors.push(`${at}：匝道分岔节点不是路口，不能设定车道连接或控制方式`);
  const trunkEnd: SegmentEnd = f.kind === 'diverge' ? 'end' : 'start';
  if ((trunkEnd === 'end' ? trunk.end : trunk.start) !== f.node) {
    errors.push(`${at}：两条分支${f.kind === 'diverge' ? '都驶离节点时，主干（路段 ' + trunk.id + '）必须驶入' : '都驶入节点时，主干（路段 ' + trunk.id + '）必须驶离'}节点`);
    return errors;
  }
  const branchEnd: SegmentEnd = f.kind === 'diverge' ? 'start' : 'end';
  const lanesOf = (seg: ReadonlyRoadSegment) => {
    const cs = view.getCrossSection(seg.crossSectionId);
    if (!cs) return null;
    const lanes = laneInfos(cs);
    if (cs.roadClass !== 'ramp' || lanes.length === 0 || lanes.some((l) => !isMotorUse(l.use) || l.direction !== 'forward')) {
      errors.push(`${at}：路段 ${seg.id} 必须是匝道，全部车道是与路段同向的机动车道`);
      return null;
    }
    return lanes;
  };
  const left = view.getSegment(f.left)!;
  const right = view.getSegment(f.right)!;
  const tl = lanesOf(trunk);
  const ll = lanesOf(left);
  const rl = lanesOf(right);
  if (!tl || !ll || !rl) return errors;
  if (tl.length !== ll.length + rl.length) {
    errors.push(`${at}：主干（路段 ${trunk.id}）有 ${tl.length} 条车道，两条分支共 ${ll.length + rl.length} 条，必须相等`);
    return errors;
  }
  for (const [seg, lanes, first] of [
    [left, ll, 0],
    [right, rl, ll.length],
  ] as const) {
    const shift = shiftAt(seg, branchEnd)!;
    lanes.forEach((l, k) => {
      const t = tl[first + k]!;
      if (Math.abs(l.width - t.width) > 1e-9) errors.push(`${at}：分支（路段 ${seg.id}）车道宽 ${l.width} m，与主干车道宽 ${t.width} m 不同`);
      const want = t.offset - l.offset;
      if (Math.abs(shift - want) > RAMP_SHIFT_TOLERANCE) {
        errors.push(`${at}：分支（路段 ${seg.id}）的${END_NAME[branchEnd]}偏移 ${shift} m，应为 ${want} m（车道对齐主干的车道）`);
      }
    });
    const tb = tangentAtEnd(view, seg, branchEnd);
    const tt = tangentAtEnd(view, trunk, trunkEnd);
    if (tb && tt) {
      const a = angleBetween(tb, tt);
      if (a > RAMP_TANGENT_TOLERANCE) errors.push(`${at}：分支（路段 ${seg.id}）与主干夹角 ${deg(a)}°，必须相切（不超过 ${deg(RAMP_TANGENT_TOLERANCE)}°）`);
    }
  }
  return errors;
}

/**
 * 附加车道这一端接的东西合不合法：渐变到 0 接延续或断头；满宽接匝道，或与相邻路段的同宽附加车道贯通，
 * 或在变宽点接较宽一条的基本车道（主线车道数增减）。
 */
function auxEndProblem(view: NetworkView, seg: ReadonlyRoadSegment, end: SegmentEnd): string | null {
  const nid = end === 'start' ? seg.start : seg.end;
  const node = view.getNode(nid);
  if (!node) return null;
  const aux = seg.auxLanes ?? [];
  const tapered = aux.map((a) => auxTaperAt(a, end) > 0);
  const name = END_NAME[end];
  if (aux[0]!.part !== undefined && !tapered[0]) {
    // 占用分隔带的变速车道满宽的一端必须接主辅路进出口，不能贯通到别的路段
    return node.sideOpening && nodeType(view, nid)?.kind === 'junction' ? null : `变速车道在${name}满宽，这一端（节点 ${nid}）必须是主辅路进出口`;
  }
  if (tapered.every((t) => t)) {
    if (node.segments.length === 1) return null;
    if (nodeType(view, nid)?.kind === 'continuation') return null;
    return `附加车道在${name}渐变到 0，这一端（节点 ${nid}）必须是延续节点或断头`;
  }
  // (d) 主线车道数增减：满宽到变宽点、接较宽一条的基本车道。几何层只在满宽的在内侧、渐变的在外侧、左红线对齐、
  // 两边车道一一对应时才判成变宽点（transition.ts 的 transitionRoles）
  if (nodeType(view, nid)?.kind === 'transition') return aux[0]!.left ? `左侧附加车道不能接变宽点（节点 ${nid}）` : null;
  if (tapered.some((t) => t)) return `附加车道在${name}有的渐变、有的满宽`;
  const j = rampJunction(view, nid);
  if (j) {
    if (j.auxSide === seg.id) return null;
    return `附加车道在${name}满宽，但这一端（节点 ${nid}）的匝道不从这条路段${j.kind === 'diverge' ? '驶出' : '驶入'}`;
  }
  const bad = `附加车道在${name}满宽，这一端（节点 ${nid}）必须是接匝道的分合流节点，或与相邻路段同宽的附加车道贯通`;
  if (node.segments.length !== 2) return bad;
  const oid = node.segments[0] === seg.id ? node.segments[1]! : node.segments[0]!;
  const other = view.getSegment(oid);
  if (!other || oid === seg.id) return bad;
  // 相邻路段同向接着走：这一段的终点是它的起点，或这一段的起点是它的终点
  const otherEnd: SegmentEnd = end === 'end' ? 'start' : 'end';
  if ((otherEnd === 'start' ? other.start : other.end) !== nid) return bad;
  const oa = other.auxLanes ?? [];
  if (oa.length !== aux.length) return bad;
  for (let k = 0; k < aux.length; k++) {
    if (oa[k]!.width !== aux[k]!.width || oa[k]!.left !== aux[k]!.left || auxTaperAt(oa[k]!, otherEnd) > 0) return bad;
  }
  if (nodeType(view, nid)?.kind !== 'continuation') return `${bad}（节点 ${nid} 不是延续节点）`;
  return null;
}

/** 占用分隔带的变速车道（AuxLane.part）自己的约束：只有 1 条、在组合横断面里找得到位置、这一幅同向、剩下的分隔带不窄于 MEDIAN_MIN_WIDTH。 */
function partAuxProblems(view: NetworkView, seg: ReadonlyRoadSegment): string[] {
  const at = `路段 ${seg.id}`;
  const aux = seg.auxLanes!;
  const cs = view.getCrossSection(seg.crossSectionId);
  if (!cs) return [];
  if (aux.length !== 1) return [`${at}：占用分隔带的变速车道只能有 1 条`];
  const a = aux[0]!;
  if (a.part === undefined) return [`${at}：占用分隔带的变速车道和普通附加车道不能混用`];
  const anchor = partAuxAnchor((id) => view.getCrossSection(id), cs, a.part, a.left === true);
  if (!anchor) return [`${at}：第 ${a.part + 1} 幅在${a.left ? '左' : '右'}侧没有可占用的绿化分隔带`];
  if (anchor.forward === false) return [`${at}：变速车道只能加在与路段同向的一幅上`];
  const median = cs.elements[anchor.medianAt]!;
  if (!(median.width - a.width >= MEDIAN_MIN_WIDTH - 1e-9)) return [`${at}：变速车道占用后分隔带只剩 ${(median.width - a.width).toFixed(2)} m，至少 ${MEDIAN_MIN_WIDTH} m`];
  return [];
}

/** 一条路段的附加车道违反的约束（端点偏移的约束在 rampNodeProblems 里按节点检查）。 */
export function segmentRampProblems(view: NetworkView, sid: SegmentId): string[] {
  const seg = view.getSegment(sid);
  if (!seg || seg.auxLanes === undefined) return [];
  const at = `路段 ${sid}`;
  const aux = seg.auxLanes;
  if (aux.length === 0) return [`${at}：auxLanes 是空数组（没有附加车道时不写这个键）`];
  const errors: string[] = [];
  if (aux[0]!.part !== undefined) errors.push(...partAuxProblems(view, seg));
  if (aux.length > 2) errors.push(`${at}：附加车道 ${aux.length} 条，最多 2 条`);
  if (aux.some((a) => a.width !== aux[0]!.width)) errors.push(`${at}：附加车道宽度必须相同`);
  if (aux.some((a) => a.left !== aux[0]!.left)) errors.push(`${at}：附加车道必须都在同一侧`);
  if (!onlyTransitionShifts(view, seg)) errors.push(`${at}：匝道（带端点偏移的路段）不能加附加车道`);
  const cs = view.getCrossSection(seg.crossSectionId);
  if (!cs) return errors;
  const partAux = aux[0]!.part !== undefined;
  if (!partAux && !isExpresswayOrHighway(cs.roadClass) && cs.roadClass !== 'ramp') errors.push(`${at}：附加车道只能加在快速路、高速公路或匝道上`);
  const motor = laneInfos(cs).filter((l) => isMotorUse(l.use));
  if (!partAux && (motor.length === 0 || motor.some((l) => l.direction !== 'forward'))) {
    errors.push(`${at}：附加车道只能加在全部机动车道同向（与路段方向相同）的单向路段上`);
  }
  if (!hasEnds(view, seg)) return errors;
  const length = view.getCurve(sid)!.length;
  for (const a of aux) {
    if (!(a.width > 0)) errors.push(`${at}：附加车道宽度 ${a.width} m 不是正数`);
    for (const end of ['start', 'end'] as const) {
      const t = end === 'start' ? a.startTaper : a.endTaper;
      if (t !== undefined && !(t >= AUX_TAPER_MIN)) errors.push(`${at}：附加车道${END_NAME[end]}渐变段 ${t} m，至少 ${AUX_TAPER_MIN} m`);
    }
    const ts = auxTaperAt(a, 'start');
    const te = auxTaperAt(a, 'end');
    // 两端都渐变时中间至少留 AUX_FULL_MIN 满宽；只有一端渐变时（直接式出口的渐变段）可以占满整条路段
    if (ts > 0 && te > 0 && ts + te > length - AUX_FULL_MIN + AUX_LENGTH_EPS) {
      errors.push(`${at}：附加车道两端渐变之和 ${(ts + te).toFixed(2)} m，超过路段长度 ${length.toFixed(2)} m 减 ${AUX_FULL_MIN} m`);
    } else if (Math.max(ts, te) > length + AUX_LENGTH_EPS) {
      errors.push(`${at}：附加车道渐变段 ${Math.max(ts, te).toFixed(2)} m，长于路段（${length.toFixed(2)} m）`);
    }
  }
  if (errors.length) return errors;
  for (const end of ['start', 'end'] as const) {
    const p = auxEndProblem(view, seg, end);
    if (p) errors.push(`${at}：${p}`);
  }
  return errors;
}

/** 给定路段、节点上的附加车道和匝道偏移违反的约束（中文），空数组表示通过。规划时只查改动涉及的对象。 */
export function rampProblems(view: NetworkView, segmentIds: readonly SegmentId[], nodeIds: readonly NodeId[]): string[] {
  const errors: string[] = [];
  for (const sid of segmentIds) errors.push(...segmentRampProblems(view, sid));
  for (const nid of nodeIds) errors.push(...rampNodeProblems(view, nid));
  return errors;
}
