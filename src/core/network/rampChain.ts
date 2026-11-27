import type { Vec2 } from '../math/types';
import { type CubicBezier, bezierDerivative, bezierPoint, tAtLength } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { addScaled, normalize } from '../math/vec';
import { type JunctionLayout, computeJunctionLayout } from '../geometry/junctionLayout';
import { nodeType } from '../geometry/nodeType';
import { isSingleCarriageway, laneInfos } from './crossSections';
import { type PlanBase } from './planBase';
import { type RampFork, auxTaperAt, rampFork, rampJunction } from './rampRules';
import { speedOf } from './segmentSpeed';
import type { CrossSection, NodeId, SegmentId } from './types';
import { type NetworkView, type ReadonlyRoadSegment, segmentElevationAt } from './view';
import { U_EPS } from './rampTypes';

// 主线链：从一条单幅路段出发，沿行车方向穿过延续节点和分合流节点（主线直通）连起来的路段串，弧长 u 沿链累加。
// 出入口的位置、附加车道的范围、三角区、间距都按 u 计算。附加车道段（AuxRun）和三角区区间（goreIntervals）也在这里按链算出。

/** 主线链向两侧走的最远距离：覆盖间距警告（1000 m）和贯通判断。 */
const CHAIN_REACH = 3000;

export interface ChainPiece {
  readonly seg: ReadonlyRoadSegment;
  readonly length: number;
  readonly u0: number;
}

export interface ChainNode {
  readonly id: NodeId;
  readonly u: number;
  /** 链内节点：延续或分合流；链两端：end。 */
  readonly kind: 'continuation' | 'merge' | 'diverge' | 'end';
}

export interface MainChain {
  readonly pieces: ChainPiece[];
  /** 链上全部节点（含两端），按 u 升序。 */
  readonly nodes: ChainNode[];
  /** 两端是不是因为走得太远而截断（不是真正的尽头）。 */
  readonly truncatedStart: boolean;
  readonly truncatedEnd: boolean;
}

/** 节点处主线的下一段（行车方向）：延续节点上起点在这里的另一段，分流、合流节点上的下游路段。 */
function nextMain(view: NetworkView, seg: ReadonlyRoadSegment): ReadonlyRoadSegment | null {
  const nid = seg.end;
  const node = view.getNode(nid);
  if (!node) return null;
  const j = rampJunction(view, nid);
  if (j) return j.upstream === seg.id ? view.getSegment(j.downstream)! : null;
  if (node.segments.length !== 2 || nodeType(view, nid)?.kind !== 'continuation') return null;
  const other = view.getSegment(node.segments[0] === seg.id ? node.segments[1]! : node.segments[0]!);
  return other && other.start === nid && other.id !== seg.id ? other : null;
}

function prevMain(view: NetworkView, seg: ReadonlyRoadSegment): ReadonlyRoadSegment | null {
  const nid = seg.start;
  const node = view.getNode(nid);
  if (!node) return null;
  const j = rampJunction(view, nid);
  if (j) return j.downstream === seg.id ? view.getSegment(j.upstream)! : null;
  if (node.segments.length !== 2 || nodeType(view, nid)?.kind !== 'continuation') return null;
  const other = view.getSegment(node.segments[0] === seg.id ? node.segments[1]! : node.segments[0]!);
  return other && other.end === nid && other.id !== seg.id ? other : null;
}

/** 从路段 sid 出发向上下游各走 reach 米得到的主线链；sid 的起点在 u = 0。 */
export function walkChain(view: NetworkView, sid: SegmentId, reach = CHAIN_REACH): MainChain {
  const first = view.getSegment(sid)!;
  const len = (s: ReadonlyRoadSegment) => view.getCurve(s.id)!.length;
  const seen = new Set<SegmentId>([sid]);
  const down: ChainPiece[] = [{ seg: first, length: len(first), u0: 0 }];
  let truncatedEnd = false;
  for (let cur = first, u = len(first); ; ) {
    const nx = nextMain(view, cur);
    if (!nx || seen.has(nx.id)) break;
    if (u > reach) {
      truncatedEnd = true;
      break;
    }
    seen.add(nx.id);
    down.push({ seg: nx, length: len(nx), u0: u });
    u += len(nx);
    cur = nx;
  }
  const up: ChainPiece[] = [];
  let truncatedStart = false;
  for (let cur = first, u = 0; ; ) {
    const pv = prevMain(view, cur);
    if (!pv || seen.has(pv.id)) break;
    if (-u > reach) {
      truncatedStart = true;
      break;
    }
    seen.add(pv.id);
    u -= len(pv);
    up.push({ seg: pv, length: len(pv), u0: u });
    cur = pv;
  }
  const pieces = [...up.reverse(), ...down];
  const nodes: ChainNode[] = [{ id: pieces[0]!.seg.start, u: pieces[0]!.u0, kind: 'end' }];
  for (let i = 0; i + 1 < pieces.length; i++) {
    const nid = pieces[i]!.seg.end;
    const j = rampJunction(view, nid);
    nodes.push({ id: nid, u: pieces[i + 1]!.u0, kind: j ? j.kind : 'continuation' });
  }
  const last = pieces[pieces.length - 1]!;
  nodes.push({ id: last.seg.end, u: last.u0 + last.length, kind: 'end' });
  return { pieces, nodes, truncatedStart, truncatedEnd };
}

/** 主线链上一段连续的附加车道（每条路段 1 或 2 条，同宽、同渐变）。 */
export interface AuxRun {
  /** 链上的路段序号范围（含两端）。 */
  readonly first: number;
  readonly last: number;
  readonly u0: number;
  readonly u1: number;
  readonly width: number;
  /** 附加车道条数。 */
  readonly count: number;
  /** 起点：渐变到 0、接合流节点的匝道、在变宽点接基本车道（主线车道数增减）、都不是（数据不完整或链被截断）。 */
  readonly startKind: 'taper' | 'ramp' | 'basic' | 'open';
  readonly endKind: 'taper' | 'ramp' | 'basic' | 'open';
  readonly startTaper: number;
  readonly endTaper: number;
  /** 在左侧（左侧出入口）。 */
  readonly left: boolean;
}

export function auxRuns(view: NetworkView, chain: MainChain): AuxRun[] {
  const out: AuxRun[] = [];
  const p = chain.pieces;
  let i = 0;
  while (i < p.length) {
    const a = p[i]!.seg.auxLanes?.[0];
    if (!a) {
      i++;
      continue;
    }
    let k = i;
    while (k + 1 < p.length) {
      const cur = p[k]!.seg.auxLanes![0]!;
      const nx = p[k + 1]!.seg.auxLanes?.[0];
      if (!nx || auxTaperAt(cur, 'end') > 0 || auxTaperAt(nx, 'start') > 0 || nx.width !== cur.width || nx.left !== cur.left) break;
      if (p[k]!.seg.auxLanes!.length !== p[k + 1]!.seg.auxLanes!.length) break;
      k++;
    }
    const firstSeg = p[i]!.seg;
    const lastSeg = p[k]!.seg;
    const startTaper = auxTaperAt(a, 'start');
    const endTaper = auxTaperAt(lastSeg.auxLanes![0]!, 'end');
    const js = rampJunction(view, firstSeg.start);
    const je = rampJunction(view, lastSeg.end);
    const atChainStart = i === 0 && chain.truncatedStart;
    const atChainEnd = k === p.length - 1 && chain.truncatedEnd;
    const basic = (nid: NodeId) => nodeType(view, nid)?.kind === 'transition';
    out.push({
      first: i,
      last: k,
      u0: p[i]!.u0,
      u1: p[k]!.u0 + p[k]!.length,
      width: a.width,
      count: firstSeg.auxLanes!.length,
      startKind:
        startTaper > 0 ? 'taper' : js && js.kind === 'merge' && js.auxSide === firstSeg.id && !atChainStart ? 'ramp' : basic(firstSeg.start) ? 'basic' : 'open',
      endKind: endTaper > 0 ? 'taper' : je && je.kind === 'diverge' && je.auxSide === lastSeg.id && !atChainEnd ? 'ramp' : basic(lastSeg.end) ? 'basic' : 'open',
      startTaper,
      endTaper,
      left: a.left === true,
    });
    i = k + 1;
  }
  return out;
}

/**
 * 链上已有分合流节点的三角区范围 [u0, u1]：分流在节点下游，合流在节点上游。
 * 给了 side 时量到这条臂上 side 一侧鼻端后路肩加宽的过渡段末端（新三角区和已有三角区比较用，见 goreReach；side 是新分合流点在行车方向的一侧）。
 */
export function goreIntervals(view: NetworkView, chain: MainChain, side: 'left' | 'right' | null = null): { node: NodeId; u0: number; u1: number }[] {
  const out: { node: NodeId; u0: number; u1: number }[] = [];
  for (const n of chain.nodes) {
    if (n.kind !== 'merge' && n.kind !== 'diverge') continue;
    const layout = computeJunctionLayout(view, n.id);
    const clip = layout?.gore ? (side ? goreReach(layout, layout.gore.mainArm, layout.gore.mainClip, side) : layout.gore.mainClip) : 0;
    out.push(n.kind === 'diverge' ? { node: n.id, u0: n.u, u1: n.u + clip } : { node: n.id, u0: n.u - clip, u1: n.u });
  }
  // 链是一条匝道时，两端可能是它接主线（或父匝道）的分合流节点：那里的三角区沿这条匝道伸进链里（rampClip）
  const first = chain.pieces[0]!;
  const last = chain.pieces[chain.pieces.length - 1]!;
  const js = chain.truncatedStart ? null : rampJunction(view, first.seg.start);
  if (js && js.ramp === first.seg.id) out.push({ node: js.node, u0: first.u0, u1: first.u0 + rampReach(view, js.node, side) });
  const je = chain.truncatedEnd ? null : rampJunction(view, last.seg.end);
  if (je && je.ramp === last.seg.id) {
    const end = last.u0 + last.length;
    out.push({ node: je.node, u0: end - rampReach(view, je.node, side), u1: end });
  }
  // 链是匝道分岔节点的一条分支时，三角区沿这条分支伸进链里：左分支是 mainClip，右分支是 rampClip
  const fs = chain.truncatedStart ? null : rampFork(view, first.seg.start);
  if (fs && fs.trunk !== first.seg.id) out.push({ node: fs.node, u0: first.u0, u1: first.u0 + forkClip(view, fs, first.seg.id, side) });
  const fe = chain.truncatedEnd ? null : rampFork(view, last.seg.end);
  if (fe && fe.trunk !== last.seg.id) {
    const end = last.u0 + last.length;
    out.push({ node: fe.node, u0: end - forkClip(view, fe, last.seg.id, side), u1: end });
  }
  return out.sort((a, b) => a.u0 - b.u0);
}

/**
 * 三角区沿 arm 臂占用的长度：裁剪长度 clip 与这条臂上 side 一侧（路段方向）路肩加宽（保持段 + 过渡段）中较长的一个。三角区按未加宽的路面边缘求，
 * 另一处三角区伸进这段就和加宽的路肩重叠；过渡段是鼻端构造的一部分（JTG/T D21 第 10.9.1 条第 5 款、第 10.2.2 条第 3 款）。
 * 附加车道铺在加宽段上不重叠，所以附加车道、切点只按裁剪长度挡。
 */
export function goreReach(layout: JunctionLayout, arm: number, clip: number, side: 'left' | 'right'): number {
  let reach = clip;
  for (const s of layout.gore!.shoulders) if (s.arm === arm && s.widening.side === side) reach = Math.max(reach, s.widening.hold + s.widening.taper);
  return reach;
}

function rampReach(view: NetworkView, node: NodeId, side: 'left' | 'right' | null): number {
  const layout = computeJunctionLayout(view, node);
  if (!layout?.gore) return 0;
  return side ? goreReach(layout, layout.gore.rampArm, layout.gore.rampClip, side) : layout.gore.rampClip;
}

function forkClip(view: NetworkView, f: RampFork, branch: SegmentId, side: 'left' | 'right' | null): number {
  const layout = computeJunctionLayout(view, f.node);
  const gore = layout?.gore;
  if (!gore) return 0;
  const clip = branch === f.left ? gore.mainClip : gore.rampClip;
  return side ? goreReach(layout, layout.arms.findIndex((a) => a.segmentId === branch), clip, side) : clip;
}

/**
 * 能接匝道的"主线"横断面：单幅快速路，或单向匝道（匝道之间的分合流，M5-P30；下文把被接的匝道叫父匝道）。
 */
export function isRampMain(cs: CrossSection): boolean {
  if (isSingleCarriageway(cs)) return true;
  if (cs.roadClass !== 'ramp') return false;
  const lanes = laneInfos(cs);
  return lanes.length > 0 && lanes.every((l) => l.direction === 'forward');
}

/** 父匝道是匝道（不是单幅快速路）。 */
export function isRampClass(view: NetworkView, seg: ReadonlyRoadSegment): boolean {
  return view.getCrossSection(seg.crossSectionId)?.roadClass === 'ramp';
}

/**
 * 已修匝道的设计速度（M5-P144）：各路段生效限速的最大值，不算出口的逐级限速段（M5-P160）。双车道匝道近主线一段换成单车道
 * 横断面，没选过设计速度时那一段是单车道预设的 40 km/h，取最大才等于修路时用的速度。逐级限速段从分流节点起往远端逐段递减，
 * 从这一端去掉限速比下一段高的各段；入口一端比相邻段高的限速是玩家设的，保留。segmentIds 按行车方向排。
 */
export function rampDesignSpeed(view: NetworkView, segmentIds: readonly SegmentId[]): number {
  const segs = segmentIds.map((id) => view.getSegment(id)!);
  const speeds = segs.map((s) => speedOf(view, s));
  const j = rampJunction(view, segs[0]!.start);
  let a = 0;
  if (j?.kind === 'diverge' && j.ramp === segs[0]!.id) while (a < speeds.length - 1 && speeds[a]! > speeds[a + 1]!) a++;
  return Math.max(...speeds.slice(a));
}

/**
 * 路段 sid 所在出口匝道的逐级限速段和它们降到的那一段（按行车方向，M5-P183）：从接分流节点的一段起，沿延续节点逐段限速下降的
 * 各段，加上降到的第一段。sid 不在其中、或匝道没有逐级限速段时返回 null。判断方式与 rampDesignSpeed 相同。
 */
export function speedStepGroup(view: NetworkView, sid: SegmentId): SegmentId[] | null {
  const { pieces, nodes } = walkChain(view, sid);
  const i = pieces.findIndex((p) => p.seg.id === sid);
  let first = i;
  while (first > 0 && nodes[first]!.kind === 'continuation') first--;
  const j = rampJunction(view, pieces[first]!.seg.start);
  if (j?.kind !== 'diverge' || j.ramp !== pieces[first]!.seg.id) return null;
  let last = first;
  while (last + 1 < pieces.length && nodes[last + 1]!.kind === 'continuation' && speedOf(view, pieces[last]!.seg) > speedOf(view, pieces[last + 1]!.seg)) last++;
  if (last === first || i > last) return null;
  return pieces.slice(first, last + 1).map((p) => p.seg.id);
}

export function curveLength(b: CubicBezier): number {
  return buildSampledCurve(b).length;
}

/** 两条主线路段在链上的先后（同一条链）。 */
export function orderOnChain(view: NetworkView, a: SegmentId, b: SegmentId): number {
  if (a === b) return 0;
  let cur = view.getSegment(a)!;
  for (let k = 0; k < 10000; k++) {
    const nx = nextMain(view, cur);
    if (!nx) break;
    if (nx.id === b) return -1;
    cur = nx;
  }
  return 1;
}

/** 主线链上弧长 u 处的中心线点、行车方向和路面高程；伸出链两端时沿端点切线外推。 */
export function chainPoint(base: PlanBase, chain: MainChain, u: number): { position: Vec2; tangent: Vec2; elevation: number } {
  const first = chain.pieces[0]!;
  const last = chain.pieces[chain.pieces.length - 1]!;
  const at = (p: ChainPiece, s: number) => {
    const c = base.getCurve(p.seg.id)!;
    const t = tAtLength(c.table, Math.min(p.length, Math.max(0, s)));
    return {
      position: bezierPoint(c.bezier, t),
      tangent: normalize(bezierDerivative(c.bezier, t)),
      elevation: segmentElevationAt(base, p.seg, Math.min(p.length, Math.max(0, s)), c.length),
    };
  };
  if (u < first.u0) {
    const e = at(first, 0);
    return { ...e, position: addScaled(e.position, e.tangent, u - first.u0) };
  }
  const end = last.u0 + last.length;
  if (u > end) {
    const e = at(last, last.length);
    return { ...e, position: addScaled(e.position, e.tangent, u - end) };
  }
  for (const p of chain.pieces) if (u <= p.u0 + p.length + U_EPS) return at(p, u - p.u0);
  return at(last, last.length);
}
