import { type ElementSpan, elementSpans, isMotorUse, isSingleCarriageway, laneInfos, sameElements, totalWidth } from '../network/crossSections';
import {
  isCombinedSectionId,
  parseCombinedSectionId,
  combinedElementLayout,
  oneSideMainCommon,
  parseOneSideMainSectionId,
  partOffsets,
  type CombinedPart,
  type SidePartSide,
} from '../network/combinedSection';
import type { CrossSection, CrossSectionElement, LaneDirection, LaneUse } from '../network/types';
import type { DashPattern } from './constants';
import type { ArmContext } from './junctionArms';
import type { TransitionLane } from './types';

// 变宽点（docs/modules/ramp-geometry.md"变宽点"）：两条横断面不同的路段相接处，较宽一条在紧挨节点处按 GB 5768.3-2025 第 7.1.2 条
// 渐变到较窄一条的横断面。这里是纯数据：节点类型判定、元素对应、渐变段长度、哪些车道收掉或新增。
// 横向位置一律在较宽路段自身的坐标系里（面向它的 start → end，向右为正），较窄一条按它在节点处的朝向换算过来。

/** 较窄一条在节点处与较宽一条怎样对齐：中心线对齐，或左、右红线对齐（较宽路段坐标系的左右）。 */
export type TransitionAlign = 'center' | 'left' | 'right';

/** 换道线（1-1 线）：线段 1 m、间隔 1 m（GB 5768.3-2025 第 5.7.2 条）。 */
export const CHANGE_LINE_DASH: DashPattern = { length: 1, gap: 1 };

/** 偏移与"两条路总宽之差的一半"比较的容差（米）。 */
export const TRANSITION_SHIFT_TOLERANCE = 1e-6;

/**
 * 渐变段长度最小值：GB 5768.3-2025 表 4（设计速度 km/h → 米）。表中没有的速度取不低于它的那一行（偏长、偏安全），
 * 超过 80 km/h 取 100 m。没有设计速度，按较宽路段的限速取（第 7.1.2 条允许用运行速度代替设计速度）。
 */
const MIN_TAPER_TABLE: readonly (readonly [number, number])[] = [
  [20, 20],
  [30, 25],
  [40, 30],
  [50, 35],
  [60, 40],
  [70, 70],
  [80, 85],
];
const MIN_TAPER_ABOVE_80 = 100;

export function minTaperLength(speedKmh: number): number {
  for (const [v, l] of MIN_TAPER_TABLE) if (speedKmh <= v) return l;
  return MIN_TAPER_ABOVE_80;
}

/** GB 5768.3-2025 公式（1）：路面宽度缩减或车道数减少的渐变段长度，V ≤ 60 km/h 时 V²W/155，否则 0.625VW。 */
export function taperFormula(speedKmh: number, width: number): number {
  return speedKmh <= 60 ? (speedKmh * speedKmh * width) / 155 : 0.625 * speedKmh * width;
}

/**
 * 单幅快速路基本车道数减少的渐变率上限 1/50（JTG/T D21-2014 第 10.6.4 条，公路规范，城市快速路参照）：渐变段不短于
 * 横向变化量的 50 倍。限速 ≥ 80 km/h 时 GB 5768.3 公式（0.625VW）本来就不短于它。
 */
export const LANE_REDUCTION_TAPER_RATE = 50;

/** 缩减渐变段的实际长度：公式结果与表 4 最小值取大。 */
export function narrowingTaperLength(speedKmh: number, width: number): number {
  return Math.max(taperFormula(speedKmh, width), minTaperLength(speedKmh));
}

/** 路面宽度增加的渐变段：GB 5768.3-2025 第 7.1.2 条"可取 20 m～30 m"，取上限。只用于单向路驶离窄路一侧（全程加宽）。 */
export const WIDENING_TAPER = 30;

/** 匝道横断面的单向加宽（出口单车道过渡为双车道）：JTG/T D21 第 10.2.7 条过渡段 ≥ 70 m，不用 GB 5768.3 的 20～30 m。 */
export const RAMP_WIDENING_TAPER = 70;

/** 缩减侧渐变段终点标线延长距离 D：设计速度 ≥ 60 km/h 宜延长 40 m，其他 20 m（GB 5768.3-2025 第 7.1.2 条）。 */
export function endExtension(speedKmh: number): number {
  return speedKmh >= 60 ? 40 : 20;
}

/**
 * "注意车道数变少"标志在渐变段起点前的前置距离 M（换道线的起点跟着变）。GB 5768.3-2025 图 95～97 只标了 M，没给数值；
 * GB 51038-2015 第 8.18.2 条：设在车道变化点上游 50 m～100 m。按 D 的分档取两端：限速 ≥ 60 km/h 取 100 m，其他 50 m
 * （理由见决策记录"变宽相接"）。
 */
export function laneReductionSignDistance(speedKmh: number): number {
  return speedKmh >= 60 ? 100 : 50;
}

/** 一条臂的元素放到较宽路段坐标系里的位置。 */
interface Placed {
  readonly element: CrossSectionElement;
  readonly left: number;
  readonly right: number;
}

/** 变宽点各臂的角色和渐变段的全部数据（不含可用长度：那取决于较宽路段另一端的节点类型，由 junctionLayout.ts 的 transitionAvailable 给出）。 */
export interface TransitionRoles {
  /** 较宽、较窄一条在 arms 里的序号。 */
  readonly wide: number;
  readonly narrow: number;
  /** 较窄一条的中心线在节点处相对较宽一条中心线的横向位置（较宽路段坐标系）。 */
  readonly offset: number;
  readonly align: TransitionAlign;
  /** 较窄一条与较宽一条朝向相同（一条的终点接另一条的起点）。 */
  readonly sameDirection: boolean;
  /** 较宽路段每个元素对应较窄一条的第几个元素（按较宽路段的方向从左到右数），对应不上为 -1。 */
  readonly match: readonly number[];
  /** 节点处较宽路段每个元素的左、右边缘（较宽路段坐标系）。 */
  readonly nodeEdges: readonly (readonly [number, number])[];
  /** 较宽路段收掉、新增的车道。 */
  readonly lanes: readonly TransitionLane[];
  /** 按公式和表 4 需要的渐变段长度。 */
  readonly required: number;
  /** 渐变段画在哪一侧要加缩减侧边缘线（较宽路段坐标系）。 */
  readonly reducing: readonly ('left' | 'right')[];
  /** 较宽路段的限速（km/h）：渐变段长度、D、M 都按它取。 */
  readonly speedKmh: number;
  /**
   * 组合路段幅数增减点（加辅路、去辅路）上新的一幅与另一臂主幅之间的出口、入口车道连接：
   * 一条从主幅最外侧同向车道到辅路最内侧同向车道（或反过来），方向由这一幅的行车方向定。
   */
  readonly partLink?: {
    readonly from: { readonly wide: boolean; readonly lane: number };
    readonly to: { readonly wide: boolean; readonly lane: number };
  };
}

function laneGroup(use: LaneUse, direction: LaneDirection): string {
  return `lane:${isMotorUse(use) ? 'motor' : 'bike'}:${direction}`;
}

/**
 * 元素的种类（对应只在同种类之间做）：车道按机动 / 非机动和行驶方向，分隔带分路缘带和实体分隔带，人行道。
 * 绿化带和护栏同种：中央护栏主干路要能接中央绿化带主干路。
 */
function typeKey(e: CrossSectionElement): string {
  if (e.kind === 'lane') return laneGroup(e.use, e.direction);
  if (e.kind === 'median') return e.style === 'paint' ? 'median:paint' : 'median:solid';
  return 'sidewalk';
}

/** 按 end 端的朝向翻转元素：方向互换、顺序反转，横向位置 x → offset − x。 */
function placeNarrow(spans: readonly ElementSpan[], sameDirection: boolean, offset: number): Placed[] {
  if (sameDirection) return spans.map((s) => ({ element: s.element, left: s.left + offset, right: s.right + offset }));
  const out: Placed[] = [];
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = spans[i]!;
    const e = s.element;
    const element: CrossSectionElement = e.kind === 'lane' ? { ...e, direction: e.direction === 'forward' ? 'backward' : 'forward' } : e;
    out.push({ element, left: offset - s.right, right: offset - s.left });
  }
  return out;
}

/** 组合横断面之间的一处变宽点：较宽一条每个元素对应较窄一条的哪个元素，以及变宽那一幅的限速。 */
interface CombinedMatch {
  /** 较窄一条的元素位置，面向较宽一条的方向。 */
  readonly narrow: readonly Placed[];
  /** 较宽一条每个元素 → `narrow` 的序号，对应不上为 -1。 */
  readonly match: number[];
  /** 变宽那一幅的限速（km/h）：渐变段长度、D、M 按这一幅取。 */
  readonly speedKmh: number;
}

/** 两幅组合横断面在节点处的幅序是否对得上：反向时幅序、间距反过来，各幅的 reversed 标记也反过来。 */
function facingParts(parts: readonly CombinedPart[], gaps: readonly number[], sameDirection: boolean) {
  if (sameDirection) return { parts: [...parts], gaps: [...gaps] };
  return { parts: parts.map((p) => ({ ...p, reversed: !p.reversed })).reverse(), gaps: [...gaps].reverse() };
}

/** 组合横断面幅数增减点（加辅路、去辅路）：较宽一条比另一条多一幅，公共的幅逐元素直通，多出来的那一幅从节点处的 0 宽渐变到满宽。 */
interface PartChange {
  /** 加辅路的那一侧（面向较宽一条 start → end）。 */
  readonly side: SidePartSide;
  readonly match: number[];
  /** 节点处较宽一条每个元素的左右边缘：公共的元素取另一臂的位置，辅路的机动车道为 0 宽。 */
  readonly nodeEdges: (readonly [number, number])[];
  /** 新的一幅的限速（km/h）：渐变段长度、D、M 按它取。 */
  readonly speedKmh: number;
  /** 这一幅的车流从较窄一条流向较宽一条（这一幅在行车方向的下游出现）：全程加宽。 */
  readonly widening: boolean;
  /** 较宽一条里与另一臂主幅相连的那条车道（辅路最内侧的同向机动车道，车道号）。 */
  readonly linkLane: number;
  readonly partLink: NonNullable<TransitionRoles['partLink']>;
}

/**
 * 幅数增减点（加辅路、去辅路）：一条臂是普通路，另一条是两幅的组合路段，其中主幅是这条普通路派生的主幅横断面
 * （`oneside:<横断面>:<侧>`），另一幅是加上的辅路。公共的元素逐元素直通（主幅的机动车道不横移），
 * 辅路那一侧从主幅往外按种类和顺序对应：主幅外侧的半分隔带对原横断面的机非分隔带，辅路外侧的
 * 非机动车道、人行道对原横断面的非机动车道、人行道，对不上的（辅路的机动车道、原横断面多出来的路缘带）
 * 宽度并到相邻元素上或渐变到 0。不是这种搭配时返回 null，节点按 2 条臂的路口处理。
 */
function partChangeRoles(W: ArmContext, N: ArmContext, sameDirection: boolean, placedOffset: number): PartChange | null {
  if (!sameDirection || isCombinedSectionId(N.crossSection.id)) return null;
  // 两臂在这一端都按基本横断面比较：附加车道、进口道展宽会让元素序号对不上
  if (W.segment.auxLanes?.length || N.segment.auxLanes?.length) return null;
  if (N.spans.length !== N.crossSection.elements.length) return null;
  const lookup = W.lookup;
  const parsed = parseCombinedSectionId(W.crossSection.id);
  if (!parsed || parsed.parts.length !== 2) return null;
  const hits = parsed.parts.flatMap((p, i) => {
    const one = parseOneSideMainSectionId(p.crossSectionId);
    return one && one.plainId === N.crossSection.id ? [{ i, side: one.side }] : [];
  });
  if (hits.length !== 1) return null;
  const m = hits[0]!.i;
  const side = hits[0]!.side;
  // 主幅在带辅路那一侧的内侧：右侧加辅路时主幅是第 0 幅，左侧时是第 1 幅
  if ((m === 0) !== (side === 'right')) return null;
  const M = lookup(parsed.parts[m]!.crossSectionId);
  const S = lookup(parsed.parts[1 - m]!.crossSectionId);
  if (!M || !S) return null;
  const layout = combinedElementLayout(lookup, parsed.parts, parsed.gaps);
  if (!layout || !sameElements(layout.elements, W.crossSection.elements)) return null;
  const wEls = W.crossSection.elements;
  const nEls = N.crossSection.elements;
  const nPlaced = placeNarrow(N.spans, sameDirection, placedOffset);
  const match: number[] = new Array<number>(wEls.length).fill(-1);
  const nodeEdges: ([number, number] | null)[] = new Array(wEls.length).fill(null);
  const owner = layout.owners;
  const mainIndices = owner.flatMap((o, e) => (o === m ? [e] : []));
  if (mainIndices.length !== M.elements.length - 1) return null;
  const common = oneSideMainCommon(N.crossSection, M, side);
  const mainIndexInWide = (b: number): number | null => {
    // 主幅横断面第 b 个元素对应的较宽一条元素序号；并进幅间分隔带的那个边缘元素没有
    if (m === 0) return b < M.elements.length - 1 ? b : null;
    return b >= 1 ? mainIndices[0]! + (b - 1) : null;
  };
  // 公共的元素逐元素对应
  for (let k = 0; k < common.count; k++) {
    const a = common.plainStart + k;
    const e = mainIndexInWide(common.mainStart + k);
    if (e === null || typeKey(wEls[e]!) !== typeKey(nEls[a]!)) return null;
    match[e] = a;
    nodeEdges[e] = [nPlaced[a]!.left, nPlaced[a]!.right];
  }
  // 加辅路那一侧：从主幅往外依次对应；对不上的原横断面元素并到前一个对应上的较宽一条元素上（节点处这一段连成一片）
  const step = side === 'right' ? 1 : -1;
  const narrowStart = side === 'right' ? common.plainStart + common.count : common.plainStart - 1;
  const commonEdgeMain = side === 'right' ? common.mainStart + common.count - 1 : common.mainStart;
  const commonEdgeWide = mainIndexInWide(commonEdgeMain);
  if (commonEdgeWide === null) return null;
  const wideStart = commonEdgeWide + step;
  let cursor = wideStart;
  let lastMatched = -1;
  for (let a = narrowStart; a >= 0 && a < nEls.length; a += step) {
    let found = -1;
    for (let e = cursor; e >= 0 && e < wEls.length; e += step) {
      if (typeKey(wEls[e]!) !== typeKey(nEls[a]!)) continue;
      found = e;
      break;
    }
    if (found >= 0) {
      match[found] = a;
      nodeEdges[found] = [nPlaced[a]!.left, nPlaced[a]!.right];
      lastMatched = found;
      cursor = found + step;
      continue;
    }
    // 原横断面多出来的元素（例如机非分隔带外侧的路缘带）：并到前一个对应上的元素上，节点处宽度连成一片
    if (lastMatched < 0) return null;
    const [left, right] = nodeEdges[lastMatched]!;
    nodeEdges[lastMatched] = [Math.min(left, nPlaced[a]!.left), Math.max(right, nPlaced[a]!.right)];
    match[lastMatched] = match[lastMatched]!; // 保持对应关系不变
  }
  // 辅路最内侧的同向机动车道：与主幅相连的那一条（另一臂主幅的最外侧车道接它）
  const infos = laneInfos(W.crossSection);
  const sideLanes = infos.filter((l) => owner[l.elementIndex] === 1 - m && isMotorUse(l.use));
  if (sideLanes.length === 0) return null;
  const link = m === 0 ? sideLanes[0]! : sideLanes[sideLanes.length - 1]!;
  const dir = link.direction;
  const nLanes = laneInfos(N.crossSection);
  const nSide = nLanes.filter((l) => l.direction === dir && isMotorUse(l.use));
  if (nSide.length === 0) return null;
  const mainLane = nSide.reduce((a, b) => ((side === 'right') === (b.offset > a.offset) ? b : a));
  // 这一幅的车流从较宽一条流向较窄一条：节点是入口（并入主幅），否则是出口（从主幅驶出）
  const fromWide = (dir === 'forward') === (W.end === 'end');
  const partLink = fromWide
    ? { from: { wide: true, lane: link.laneIndex }, to: { wide: false, lane: mainLane.laneIndex } }
    : { from: { wide: false, lane: mainLane.laneIndex }, to: { wide: true, lane: link.laneIndex } };
  const speedKmh = W.segment.partSpeedsKmh?.[1 - m] ?? S.speedLimitKmh;
  // 没有对应上的较宽一条元素从内到外接在前一个元素的右缘（节点处宽度为 0）
  const edges: [number, number][] = [];
  let x = nPlaced[0]!.left;
  for (let e = 0; e < wEls.length; e++) {
    const span = nodeEdges[e];
    if (span) {
      edges.push([span[0], span[1]]);
      x = span[1];
    } else {
      edges.push([x, x]);
    }
  }
  return { side, match, nodeEdges: edges, speedKmh, widening: !fromWide, linkLane: link.laneIndex, partLink };
}

/**
 * 两段组合横断面之间的变宽点（分段换幅）：幅数相同、幅序对应，只有一幅的横断面不同；
 * 断面相同的幅逐元素直通，变宽的那一幅在它自己的幅内按变宽点的规则对应（两段的幅中线在组合横断面里重合，中心对齐），
 * 幅间分隔带按种类和顺序对应。其余情况（不只一幅不同、幅数不同、一边的幅反而更窄、横断面结构对不上）返回 null，
 * 节点仍按 2 条臂的路口处理。
 */
function combinedMatch(W: ArmContext, N: ArmContext, sameDirection: boolean): CombinedMatch | null {
  const lookup = W.lookup;
  const wp = parseCombinedSectionId(W.crossSection.id);
  const np = parseCombinedSectionId(N.crossSection.id);
  if (!wp || !np || wp.parts.length !== np.parts.length) return null;
  const facing = facingParts(np.parts, np.gaps, sameDirection);
  const wl = combinedElementLayout(lookup, wp.parts, wp.gaps);
  const nl = combinedElementLayout(lookup, facing.parts, facing.gaps);
  const narrowPlaced = placeNarrow(N.spans, sameDirection, 0);
  if (!wl || !nl) return null;
  // 拼出来的元素要跟实际横断面一致：旧存档、改过预设时结构对不上，退回 2 条臂路口
  if (!sameElements(wl.elements, W.crossSection.elements)) return null;
  if (!sameElements(nl.elements, narrowPlaced.map((p) => p.element))) return null;
  // 只有一幅不同：其余幅的横断面和朝向都相同；朝向不同不是变宽，按路口处理
  const changed: number[] = [];
  for (let i = 0; i < wp.parts.length; i++) {
    const a = wp.parts[i]!;
    const b = facing.parts[i]!;
    if (a.reversed !== b.reversed) return null;
    if (a.crossSectionId !== b.crossSectionId) changed.push(i);
  }
  if (changed.length !== 1) return null;
  const k = changed[0]!;
  const widePart = lookup(wp.parts[k]!.crossSectionId)!;
  const narrowPart = lookup(facing.parts[k]!.crossSectionId)!;
  // 变宽的那一幅在较宽一条里不能反而更窄（只有一幅不同时总宽之差就是这一幅之差，同宽时按元素对应判断）
  if (totalWidth(widePart) < totalWidth(narrowPart) - TRANSITION_SHIFT_TOLERANCE) return null;

  const wSpans = wl.spans;
  const nSpans = nl.spans;
  const match: number[] = new Array<number>(wSpans.length).fill(-1);
  const pair = (wi: number, ni: number): boolean => {
    if (typeKey(wSpans[wi]!.element) !== typeKey(nSpans[ni]!.element)) return false;
    match[wi] = ni;
    return true;
  };
  // 组合横断面最外两个元素是第一幅、最后一幅的外侧边缘元素
  if (!pair(0, 0) || !pair(wSpans.length - 1, nSpans.length - 1)) return null;
  // 幅间分隔带：两幅的边缘元素都并在这里，宽度随幅宽变；按种类和顺序对应
  for (let b = 0; b < wl.separators.length; b++) {
    const ws = wl.separators[b]!;
    const ns = nl.separators[b]!;
    const wBase = wSpans[ws[0]!]!.left;
    const nBase = nSpans[ns[0]!]!.left;
    const wLocal = ws.map((e) => ({ ...wSpans[e]!, left: wSpans[e]!.left - wBase, right: wSpans[e]!.right - wBase }));
    const nLocal = ns.map((e) => ({ element: nSpans[e]!.element, left: nSpans[e]!.left - nBase, right: nSpans[e]!.right - nBase }));
    const pairs = matchGap(wLocal, nLocal, ws.map((_, j) => j), ns.map((_, j) => j));
    if (!pairs) return null;
    for (const [i, j] of pairs) if (!pair(ws[i]!, ns[j]!)) return null;
  }
  // 各幅内部：断面相同的幅逐元素直通；变宽的那一幅按变宽点的元素对应（幅中线重合，中心对齐）
  const wOffsets = partOffsets(lookup, wp.parts, wp.gaps);
  const nOffsets = partOffsets(lookup, facing.parts, facing.gaps);
  for (let i = 0; i < wp.parts.length; i++) {
    // 幅的边缘元素已经被分隔带或最外侧的两个元素配掉了，这里只配内部元素
    const wInner = wl.owners.flatMap((owner, e) => (owner === i && e !== 0 && e !== wSpans.length - 1 ? [e] : []));
    const nInner = nl.owners.flatMap((owner, e) => (owner === i && e !== 0 && e !== nSpans.length - 1 ? [e] : []));
    if (i !== k) {
      if (wInner.length !== nInner.length) return null;
      for (let j = 0; j < wInner.length; j++) if (!pair(wInner[j]!, nInner[j]!)) return null;
      continue;
    }
    const wLocal = wInner.map((e) => ({ ...wSpans[e]!, left: wSpans[e]!.left - wOffsets[i]!, right: wSpans[e]!.right - wOffsets[i]! }));
    const nLocal = nInner.map((e) => ({ element: nSpans[e]!.element, left: nSpans[e]!.left - nOffsets[i]!, right: nSpans[e]!.right - nOffsets[i]! }));
    const inner = matchElements(wLocal, nLocal, 'center');
    if (!inner) return null;
    for (let e = 0; e < inner.length; e++) {
      const j = inner[e]!;
      if (j >= 0 && !pair(wInner[e]!, nInner[j]!)) return null;
    }
  }
  const speedKmh = W.segment.partSpeedsKmh?.[k] ?? W.segment.speedLimitKmh ?? widePart.speedLimitKmh;
  return { narrow: nSpans.map((s) => ({ element: s.element, left: s.left, right: s.right })), match, speedKmh };
}

/**
 * 两条臂是不是变宽点，是的话给出角色和渐变段数据；不是（对应不上、偏移不对、附加车道不合要求、朝向不对）时返回 null，
 * 节点按原来的规则当作 2 条臂的路口。调用方已经确认：恰好 2 条臂、不是延续节点、折角 < 10°。
 */
export function transitionRoles(arms: readonly ArmContext[]): TransitionRoles | null {
  if (arms.length !== 2) return null;
  const [a, b] = arms as [ArmContext, ArmContext];
  if (a.segmentId === b.segmentId) return null;
  const wa = totalWidth(a.crossSection);
  const wb = totalWidth(b.crossSection);
  // 较宽的一条；一样宽时车道多的一条，再相同取 arms 里靠前的
  const lanesOf = (x: ArmContext) => laneInfos(x.crossSection).length;
  let wide = 0;
  if (wb > wa + 1e-9 || (Math.abs(wb - wa) <= 1e-9 && lanesOf(b) > lanesOf(a))) wide = 1;
  const narrow = 1 - wide;
  const W = arms[wide]!;
  const N = arms[narrow]!;
  // 一条从节点出发、另一条驶向节点：两条路朝向相同
  const sameDirection = W.end !== N.end;
  // 两臂在节点处的相对横向位置（较宽一条坐标系）：一条驶离、一条驶入时右侧法向相同，否则相反
  const nShift = N.shift ?? 0;
  const wShift = W.shift ?? 0;
  const offset = sameDirection ? nShift - wShift : -(nShift + wShift);
  // 幅数增减点（加辅路、去辅路）：两臂幅数不同，横向偏移由主幅对齐定，不是三种边缘对齐之一
  const part = partChangeRoles(W, N, sameDirection, offset);
  if (!part && W.shift !== undefined && W.shift !== 0) return null;
  // 附加车道只能在较窄一条上，并且这一端至少有一条满宽、满宽的在内侧（主线车道数增减：附加车道在这里接较宽一条的基本车道）
  if (W.segment.auxLanes?.length) return null;
  const nAux = N.segment.auxLanes ?? [];
  const nFull = N.endElements.length - N.crossSection.elements.length;
  if (nAux.length > 0) {
    if (nFull === 0) return null;
    for (let k = 0; k < nAux.length; k++) {
      const t = N.end === 'start' ? nAux[k]!.startTaper : nAux[k]!.endTaper;
      if ((t !== undefined && t > 0) !== k >= nFull) return null;
    }
  }
  const half = (totalWidth(W.crossSection) - totalWidth(N.crossSection)) / 2;
  let align: TransitionAlign;
  let placedOffset: number;
  if (part) {
    align = 'center';
    placedOffset = offset;
  } else {
    if (Math.abs(offset) <= TRANSITION_SHIFT_TOLERANCE) align = 'center';
    else if (half > TRANSITION_SHIFT_TOLERANCE && Math.abs(offset - half) <= TRANSITION_SHIFT_TOLERANCE) align = 'right';
    else if (half > TRANSITION_SHIFT_TOLERANCE && Math.abs(offset + half) <= TRANSITION_SHIFT_TOLERANCE) align = 'left';
    else return null;
    // 偏移只取三个值之一；中心对齐时按 0 放，避免存档里写了 ±0 之类的值带来浮点差
    placedOffset = align === 'center' ? 0 : offset;
  }

  const wSpans = elementSpans(W.crossSection);
  let nPlaced: readonly Placed[];
  let match: readonly number[];
  let speedKmh: number;
  if (part) {
    // 幅数增减点：对应关系按幅的派生关系给，主幅的公共元素逐元素直通，辅路那一侧从外向内对应
    nPlaced = placeNarrow(N.spans, sameDirection, placedOffset);
    match = part.match;
    speedKmh = part.speedKmh;
  } else if (isCombinedSectionId(W.crossSection.id) || isCombinedSectionId(N.crossSection.id)) {
    // 组合横断面之间只有中心对齐、没有附加车道时按幅对应：变的那一幅是变宽点，其余幅直通（combinedMatch）
    if (align !== 'center' || placedOffset !== 0 || W.segment.auxLanes?.length || N.segment.auxLanes?.length) return null;
    const r = combinedMatch(W, N, sameDirection);
    if (!r) return null;
    nPlaced = r.narrow;
    match = r.match;
    speedKmh = r.speedKmh;
  } else {
    // 较窄一条用这一端的有效元素（满宽的附加车道算车道，渐变到 0 的不算）；没有附加车道时就是 elementSpans(横断面)
    nPlaced = placeNarrow(N.spans, sameDirection, placedOffset);
    const m = matchElements(wSpans, nPlaced, align);
    if (!m) return null;
    match = m;
    speedKmh = W.segment.speedLimitKmh ?? W.crossSection.speedLimitKmh;
  }

  // 节点处的边缘：对应上的元素取较窄一条的位置（逐位相同），对应不上的宽度为 0、贴在左侧已排好的元素右缘上
  let nodeEdges: [number, number][];
  if (part) {
    nodeEdges = part.nodeEdges.map((e) => [e[0], e[1]]);
  } else {
    nodeEdges = [];
    let x = nPlaced[0]!.left;
    for (let e = 0; e < wSpans.length; e++) {
      const j = match[e]!;
      if (j >= 0) {
        nodeEdges.push([nPlaced[j]!.left, nPlaced[j]!.right]);
        x = nPlaced[j]!.right;
      } else {
        nodeEdges.push([x, x]);
      }
    }
  }

  // 幅数增减点：公共的幅在节点处必须和满宽逐位相同（主路的机动车道不横移），否则数据里的横向偏移不对，按路口处理
  if (part) {
    for (const l of laneInfos(W.crossSection)) {
      if (!isMotorUse(l.use) || match[l.elementIndex]! < 0) continue;
      const [left, right] = nodeEdges[l.elementIndex]!;
      const span = wSpans[l.elementIndex]!;
      if (Math.abs(left - span.left) > TRANSITION_SHIFT_TOLERANCE || Math.abs(right - span.right) > TRANSITION_SHIFT_TOLERANCE) return null;
    }
  }

  // 收掉、新增的车道：较宽路段里对应不上的车道。驶向节点的收掉，驶离节点的新增
  const infos = laneInfos(W.crossSection);
  const lanes: TransitionLane[] = [];
  for (const l of infos) {
    if (match[l.elementIndex]! >= 0) continue;
    // 与主幅相连的那一条车道（出口、入口）不当成新增或收掉的车道，它走连接
    if (part && l.laneIndex === part.linkLane) continue;
    const forward = l.direction === 'forward';
    const inbound = forward === (W.end === 'end');
    const group = laneGroup(l.use, l.direction);
    if (part) {
      // 幅数增减点：辅路这一侧没有同组的车道可参照，按幅的位置定。单行幅同向、与路段同向时在路段坐标系的内侧，
      // 反向时在外侧；toward 一律按路段坐标系（见下面注释）
      lanes.push({ laneIndex: l.laneIndex, kind: inbound ? 'drop' : 'add', toward: part.side === 'right' ? 'left' : 'right' });
      continue;
    }
    // 留下的同组车道在哪一侧（较宽路段坐标系）：toward 存的是路段坐标系里的左右，不按车道的行驶方向换算
    // （收掉的车道换道线、变宽点车道的并入一侧都按它取，见 segment.ts 的 changeLineElements）
    let nearest = Infinity;
    let leftSide = true;
    for (const o of infos) {
      if (match[o.elementIndex]! < 0) continue;
      if (laneGroup(o.use, o.direction) !== group) continue;
      const d = Math.abs(o.elementIndex - l.elementIndex);
      if (d < nearest) {
        nearest = d;
        leftSide = o.elementIndex < l.elementIndex;
      }
    }
    lanes.push({ laneIndex: l.laneIndex, kind: inbound ? 'drop' : 'add', toward: leftSide ? 'left' : 'right' });
  }

  // 较窄一条的附加车道接较宽一条的基本车道：只接受同向、左红线对齐、两边车道一一对应（新增或收掉的那条车道由附加车道承接）
  if (!part && nFull > 0 && (!sameDirection || align !== 'left' || lanes.length > 0)) return null;

  // 渐变段长度：W 取每一侧车行道外缘（最外一条车道的外边缘）的横向变化量，两侧取大
  const laneIdx = wSpans.filter((s) => s.element.kind === 'lane').map((s) => s.elementIndex);
  const nodeLanes = laneIdx.filter((e) => nodeEdges[e]![1] > nodeEdges[e]![0]);
  const shiftL = Math.abs(nodeEdges[nodeLanes[0]!]![0] - wSpans[laneIdx[0]!]!.left);
  const shiftR = Math.abs(nodeEdges[nodeLanes[nodeLanes.length - 1]!]![1] - wSpans[laneIdx[laneIdx.length - 1]!]!.right);
  const motor = infos.filter((l) => isMotorUse(l.use));
  const oneWay = motor.length > 0 && motor.every((l) => l.direction === motor[0]!.direction);
  // 单向路、车流从窄路驶向宽路：全程是加宽；幅数增减点按新的一幅自己的行车方向定
  const widening = part ? part.widening : oneWay && (motor[0]!.direction === 'forward') === (W.end === 'start');
  const shiftW = Math.max(shiftL, shiftR);
  let required = widening ? (W.crossSection.roadClass === 'ramp' ? RAMP_WIDENING_TAPER : WIDENING_TAPER) : narrowingTaperLength(speedKmh, shiftW);
  // 单幅快速路收掉基本车道：渐变率不大于 1/50
  const dropsLane = lanes.some((l) => l.kind === 'drop');
  if (!widening && dropsLane && isSingleCarriageway(W.crossSection) && isSingleCarriageway(N.crossSection)) {
    required = Math.max(required, LANE_REDUCTION_TAPER_RATE * shiftW);
  }

  // 缩减侧：机动车道外缘在节点处向里收的一侧（单向加宽没有缩减侧）
  const reducing: ('left' | 'right')[] = [];
  if (!widening) {
    const motorIdx = infos.filter((l) => isMotorUse(l.use)).map((l) => l.elementIndex);
    const nodeMotor = motorIdx.filter((e) => nodeEdges[e]![1] > nodeEdges[e]![0]);
    if (nodeMotor.length > 0) {
      if (nodeEdges[nodeMotor[0]!]![0] > wSpans[motorIdx[0]!]!.left + 1e-6) reducing.push('left');
      if (nodeEdges[nodeMotor[nodeMotor.length - 1]!]![1] < wSpans[motorIdx[motorIdx.length - 1]!]!.right - 1e-6) reducing.push('right');
    }
  }
  return { wide, narrow, offset: placedOffset, align, sameDirection, match, nodeEdges, lanes, required, reducing, speedKmh, ...(part ? { partLink: part.partLink } : {}) };
}

/**
 * 较窄一条按 align（较宽路段坐标系）接到较宽一条上时元素能不能对应上（transitionRoles 的元素对应部分）。
 * 修路工具的吸附据此决定路端给不给左、右红线对齐点；sameDirection 的含义与 TransitionRoles 相同。
 */
export function transitionMatches(wide: CrossSection, narrow: CrossSection, sameDirection: boolean, align: TransitionAlign): boolean {
  const half = (totalWidth(wide) - totalWidth(narrow)) / 2;
  if (!(half > TRANSITION_SHIFT_TOLERANCE) && align !== 'center') return false;
  const offset = align === 'center' ? 0 : align === 'right' ? half : -half;
  return matchElements(elementSpans(wide), placeNarrow(elementSpans(narrow), sameDirection, offset), align) !== null;
}

/**
 * 元素对应（较宽路段的元素 → 较窄一条的元素序号），对应不上返回 null。
 * 1. 车道按"机动 / 非机动 × 行驶方向"分组，较窄一条每组的车道数不能多于较宽一条；较宽一条有机动车道的方向，较窄一条也要有。
 *    留下哪几条：双向路每个方向留最里侧的（收掉最外侧，图 95）；单向路左、右红线对齐时留靠对齐一侧的（图 97），中心对齐时
 *    收掉行驶方向右侧的（与双向路"收掉最外侧"一致）。留下的车道按顺序一一对应，作为锚点。
 * 2. 锚点之间的其他元素（分隔带、人行道）按种类和顺序对应：较窄一条的每个元素都要对应上，有多种对应时取横向位置差之和最小的。
 *    较宽一条多出的元素宽度渐变到 0。
 */
function matchElements(wide: readonly ElementSpan[], narrow: readonly Placed[], align: TransitionAlign): number[] | null {
  const match = new Array<number>(wide.length).fill(-1);
  const groupsW = new Map<string, number[]>();
  const groupsN = new Map<string, number[]>();
  wide.forEach((s, i) => {
    if (s.element.kind !== 'lane') return;
    const k = typeKey(s.element);
    groupsW.set(k, [...(groupsW.get(k) ?? []), i]);
  });
  narrow.forEach((s, j) => {
    if (s.element.kind !== 'lane') return;
    const k = typeKey(s.element);
    groupsN.set(k, [...(groupsN.get(k) ?? []), j]);
  });
  const motorDirs = new Set([...groupsW.keys()].filter((k) => k.startsWith('lane:motor:')));
  const oneWay = motorDirs.size === 1;
  for (const [k, ns] of groupsN) {
    const ws = groupsW.get(k) ?? [];
    if (ns.length > ws.length) return null;
  }
  for (const k of motorDirs) if (!groupsN.has(k)) return null;
  const anchors: [number, number][] = [];
  for (const [k, ws] of groupsW) {
    const ns = groupsN.get(k) ?? [];
    const n = ns.length;
    if (n === 0) continue;
    const forward = k.endsWith(':forward');
    // 较宽路段坐标系里留左侧（前 n 条）还是右侧（后 n 条）
    let keepLeft: boolean;
    if (oneWay && align !== 'center') keepLeft = align === 'left';
    else keepLeft = forward;
    const kept = keepLeft ? ws.slice(0, n) : ws.slice(ws.length - n);
    kept.forEach((w, i) => anchors.push([w, ns[i]!]));
  }
  anchors.sort((p, q) => p[0] - q[0]);
  for (let i = 1; i < anchors.length; i++) if (anchors[i]![1] <= anchors[i - 1]![1]) return null;
  for (const [w, n] of anchors) match[w] = n;

  // 锚点之间（含两头）的非车道元素
  const bounds: [number, number][] = [[-1, -1], ...anchors, [wide.length, narrow.length]];
  for (let g = 0; g + 1 < bounds.length; g++) {
    const [w0, n0] = bounds[g]!;
    const [w1, n1] = bounds[g + 1]!;
    const ws: number[] = [];
    for (let i = w0 + 1; i < w1; i++) if (wide[i]!.element.kind !== 'lane') ws.push(i);
    const ns: number[] = [];
    for (let j = n0 + 1; j < n1; j++) ns.push(j);
    if (ns.some((j) => narrow[j]!.element.kind === 'lane')) return null;
    const pairs = matchGap(wide, narrow, ws, ns);
    if (!pairs) return null;
    for (const [i, j] of pairs) match[i] = j;
  }
  return match;
}

/** 一段间隙里的保序对应：较窄一条的元素全部对应上，横向位置（中点）差之和最小。做不到返回 null。 */
function matchGap(wide: readonly ElementSpan[], narrow: readonly Placed[], ws: readonly number[], ns: readonly number[]): [number, number][] | null {
  const m = ws.length;
  const n = ns.length;
  if (n === 0) return [];
  if (n > m) return null;
  // f[i][j]：前 i 个较宽元素容纳前 j 个较窄元素的最小代价
  const f: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(Infinity));
  for (let i = 0; i <= m; i++) f[i]![0] = 0;
  const mid = (l: number, r: number) => (l + r) / 2;
  for (let i = 1; i <= m; i++) {
    const w = wide[ws[i - 1]!]!;
    for (let j = 1; j <= Math.min(i, n); j++) {
      const p = narrow[ns[j - 1]!]!;
      let best = f[i - 1]![j]!;
      if (typeKey(w.element) === typeKey(p.element)) {
        const c = f[i - 1]![j - 1]! + Math.abs(mid(w.left, w.right) - mid(p.left, p.right));
        if (c < best) best = c;
      }
      f[i]![j] = best;
    }
  }
  if (f[m]![n] === Infinity) return null;
  const out: [number, number][] = [];
  let i = m;
  let j = n;
  while (j > 0) {
    if (f[i]![j] === f[i - 1]![j]) {
      i--;
      continue;
    }
    out.push([ws[i - 1]!, ns[j - 1]!]);
    i--;
    j--;
  }
  return out.reverse();
}
