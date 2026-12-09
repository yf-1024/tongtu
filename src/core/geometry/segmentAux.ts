import type { ElementSpan } from '../network/crossSections';
import {
  DECEL_ENTRY_FROM,
  END_STOP_FRACTION,
  ENTRY_SOLID_FRACTION,
  RAMP_DASH,
  RAMP_DASH_GAP,
  RAMP_SOLID_MIN,
  SIDE_LANE_ENTRY_SOLID,
  laneDropMarkingLength,
} from '../network/rampConstants';
import { auxTaperAt, rampJunction } from '../network/rampRules';
import { auxWidthAt, segmentProfileLenient } from '../network/segmentProfile';
import type { AuxLane, SegmentId } from '../network/types';
import { speedOf } from '../network/segmentSpeed';
import type { NetworkView, ReadonlyRoadSegment } from '../network/view';
import { nodeType } from './nodeType';
import type { AuxLaneRole, SegmentEnd } from './types';

// 附加车道的路段几何（docs/modules/ramp-geometry.md"附加车道的路段几何"）：渐变段内的横向位置、出入口纵向标线的分段、变道窗口和车道尽头。
// 弧长都是路段曲线上的弧长（从 start 节点算起），换算到车道路径上的弧长由 segment.ts 做。

/** 弧长区间 [a, b]。 */
export type Range = [number, number];

/** 附加车道在路段一端接什么：渐变到 0、满宽接匝道（端口的 auxLink）、满宽与相邻路段的附加车道贯通。 */
export type AuxEndKind = 'taper' | 'link' | 'through';

export function auxEndKind(aux: AuxLane, end: SegmentEnd, auxLink: boolean | undefined): AuxEndKind {
  if (auxTaperAt(aux, end) > 0) return 'taper';
  return auxLink ? 'link' : 'through';
}

/** 路段的附加车道在横断面里的位置：segmentProfile 的 spans 加上各条附加车道的渐变。 */
export interface AuxShape {
  readonly lanes: readonly AuxLane[];
  /** 整条曲线的弧长（渐变按它量）。 */
  readonly length: number;
  /** 附加车道这一块在 spans 里的第一个序号（右侧时是最内侧一条，左侧时是最外侧一条）。 */
  readonly insertAt: number;
  /** 附加车道在左侧（左侧出入口）。 */
  readonly left: boolean;
  /** 附加车道占用分隔带时，被占用的分隔带在 spans 里的序号（SegmentProfile.medianAt）；向外加宽的附加车道没有值。 */
  readonly medianAt?: number;
  /** 满宽时的元素位置（segmentProfile 的 spans）。 */
  readonly spans: readonly ElementSpan[];
  /** 基本横断面的元素位置（elementSpans(base)）。 */
  readonly baseSpans: readonly ElementSpan[];
}

/** spans 里第 e 个元素是第几条附加车道（从内到外）；不是附加车道时为 -1。 */
export function auxLaneOfElement(shape: AuxShape, e: number): number {
  const j = e - shape.insertAt;
  if (j < 0 || j >= shape.lanes.length) return -1;
  return shape.left ? shape.lanes.length - 1 - j : j;
}

/**
 * 元素 e（spans 里的序号）在弧长 s 处的左或右边缘偏移。
 * 附加车道在右侧时：它左侧的元素不动；附加车道从基本车行道右缘起依次排开、各取 s 处的宽度；右侧的元素右移附加车道在 s 处的总宽。
 * 在左侧时左右镜像：右侧的元素不动，附加车道从基本车行道左缘起向左排开，左侧的元素左移总宽。
 * 外移的元素按"基本横断面的位置 ± 总宽"算：渐变到 0 的一端与没有附加车道的相邻路段逐位相同，
 * 最外一条附加车道的外缘与外侧第一个元素的内缘也逐位相同（两者都是 基本车行道边缘 ± 同一个总宽）。
 */
export function auxSpanEdge(shape: AuxShape, e: number, side: 'left' | 'right', s: number): number {
  const { lanes, insertAt, length } = shape;
  const n = lanes.length;
  const med = shape.medianAt;
  if (shape.left) {
    if (e >= insertAt + n) {
      const b = shape.baseSpans[e - n]!;
      return side === 'left' ? b.left : b.right;
    }
    const k = auxLaneOfElement(shape, e);
    if (k >= 0) {
      let before = 0;
      for (let j = 0; j < k; j++) before += auxWidthAt(lanes[j]!, s, length);
      const edge = shape.baseSpans[insertAt]!.left;
      if (side === 'right') return k === 0 ? edge : edge - before;
      return edge - (before + auxWidthAt(lanes[k]!, s, length));
    }
    let total = 0;
    for (const a of lanes) total += auxWidthAt(a, s, length);
    const b = shape.baseSpans[e]!;
    // 占用分隔带：分隔带以外一侧的边不动，分隔带以外的元素（在分隔带更外侧）不动
    if (med !== undefined && (e < med || (e === med && side === 'left'))) return side === 'left' ? b.left : b.right;
    return (side === 'left' ? b.left : b.right) - total;
  }
  if (e < insertAt) {
    const sp = shape.spans[e]!;
    return side === 'left' ? sp.left : sp.right;
  }
  const k = e - insertAt;
  if (k < n) {
    let before = 0;
    for (let j = 0; j < k; j++) before += auxWidthAt(lanes[j]!, s, length);
    const edge = shape.baseSpans[insertAt - 1]!.right;
    if (side === 'left') return k === 0 ? edge : edge + before;
    return edge + (before + auxWidthAt(lanes[k]!, s, length));
  }
  let total = 0;
  for (const a of lanes) total += auxWidthAt(a, s, length);
  const b = shape.baseSpans[e - n]!;
  if (med !== undefined && (e > med || (e === med && side === 'right'))) return side === 'left' ? b.left : b.right;
  return (side === 'left' ? b.left : b.right) + total;
}

/** 附加车道一端的出入口标线和变道窗口所需的输入。 */
export interface AuxMarkingInput {
  readonly aux: AuxLane;
  /** 整条曲线的弧长。 */
  readonly length: number;
  /** 裁剪后路面的弧长区间。 */
  readonly s0: number;
  readonly s1: number;
  readonly startKind: AuxEndKind;
  readonly endKind: AuxEndKind;
  /** 起点接匝道（入口）时三角区的长度（米）；没有值按 0。 */
  readonly startGoreLength?: number;
  /**
   * 占用分隔带的变速车道（主辅路进出口）接开口时的三角区长度（米）：出入口段总长按本路段裁剪后的长度加它算，
   * 三角地带 + 粗实线 = 总长的 1/3。没有值（匝道）时按原来的匝道规则。
   */
  readonly partGoreLength?: number;
  /** 这条附加车道的内侧还有另一条附加车道（双车道变速车道的外侧一条）：它先并入内侧那条，不直接接主线。 */
  readonly outer?: boolean;
  /** 整条车道一端在变宽点接基本车道（主线车道数增减，auxBasicLink）；没有值时是普通的变速车道或辅助车道。 */
  readonly basic?: AuxBasicLink;
  /** 辅路一侧的新增车道（主辅路进出口）：开口在路段的哪一端；满宽接开口，另一端渐变并入或分出原辅路车道。 */
  readonly sideOpening?: SegmentEnd;
  /** 车道里的车从终点驶向起点（主辅路反向一侧）：按路段弧长镜像后用同一套规则算，结果再镜像回来；变道窗口、车道尽头仍是路段弧长，按行驶顺序给。 */
  readonly reverse?: boolean;
}

/** 附加车道与主线车道之间的出入口纵向标线（粗实线、粗虚线），以及与之一致的变道窗口、车道尽头（都是路段弧长）。 */
export interface AuxLayoutOnSegment {
  readonly solids: readonly Range[];
  readonly dashes: readonly Range[];
  /** 改画同向车行道分界线（普通车道虚线）的范围：主线车道数增减时附加车道与主线之间的标线。 */
  readonly plain: readonly Range[];
  /** 普通宽度的白实线（辅路新增车道的渐变段、开口前的实线段）。 */
  readonly plainSolid: readonly Range[];
  /** 减速让行线（辅路新增车道并入原辅路车道的渐变段）。 */
  readonly yieldLines: readonly Range[];
  readonly changeFrom: number;
  readonly changeTo: number;
  readonly endStop: number | null;
}

/**
 * 出入口纵向标线（GB 5768.3-2025 第 6.12 条、图 94；GB 51038-2015 第 12.11.2、12.11.3 条）：
 * - 起点接匝道（入口，鼻端在节点上游）：节点起先画粗实线，长度取"三角区长 + 实线长 = 出入口段总长 × ENTRY_SOLID_FRACTION"，不短于 RAMP_SOLID_MIN；
 *   出入口段总长 = 三角区长 + 本路段长。实线之后隔一个间隔起画 3 m/3 m 粗虚线。
 * - 终点接匝道（出口，鼻端在节点下游）：节点前 RAMP_SOLID_MIN 画粗实线，虚线按实线对齐（实线前恰好是一个间隔）。
 * - 占用分隔带的变速车道接主辅路进出口（partGoreLength 给了）时，出口也按同样的 1/3 规则，总长取裁剪后的路段长加三角区；
 *   匝道出口仍是 RAMP_SOLID_MIN。
 * - 渐变端、贯通端：虚线一直画到端口。
 * 变道窗口：起点是渐变时从 DECEL_ENTRY_FROM 处起（渐变段前半太窄；主辅路进出口的变速车道从渐变段起点起，与粗虚线一致），起点接匝道时从实线末端起；终点接匝道时到实线起点为止，
 * 否则到端口为止。终点渐变时车道尽头在渐变段起点 + END_STOP_FRACTION × 渐变段长；
 * 外侧一条（outer）的车道尽头在渐变段起点，让它在内侧那条收窄之前并入。
 * 主线车道数增减（basic，GB 51038-2015 第 12.11.4 条）：入口的附加车道延伸成新增车道时，粗实线之后改画同向车行道分界线；
 * 收掉的车道延续成减速车道时，只在出口前 laneDropMarkingLength 米内画粗虚线，之外是同向车行道分界线。变道窗口不变。
 */
export function auxLayoutOnSegment(o: AuxMarkingInput): AuxLayoutOnSegment {
  if (o.reverse) return mirrorLayout(o, auxLayoutForward({ ...mirrorInput(o), reverse: false }));
  return auxLayoutForward(o);
}

/** 镜像输入：弧长 s 变成 length − s，起点、终点对调。 */
function mirrorInput(o: AuxMarkingInput): AuxMarkingInput {
  const swap = (e: SegmentEnd | undefined): SegmentEnd | undefined => (e === undefined ? undefined : e === 'start' ? 'end' : 'start');
  return {
    ...o,
    aux: { ...o.aux, startTaper: o.aux.endTaper, endTaper: o.aux.startTaper },
    s0: o.length - o.s1,
    s1: o.length - o.s0,
    startKind: o.endKind,
    endKind: o.startKind,
    sideOpening: swap(o.sideOpening),
  };
}

/** 镜像结果回到路段弧长：范围首尾对调；变道窗口、车道尽头按行驶顺序（从终点到起点）。 */
function mirrorLayout(o: AuxMarkingInput, m: AuxLayoutOnSegment): AuxLayoutOnSegment {
  const flip = (s: number) => o.length - s;
  const ranges = (r: readonly Range[]): Range[] => r.map(([a, b]) => [flip(b), flip(a)] as Range).reverse();
  return {
    solids: ranges(m.solids),
    dashes: ranges(m.dashes),
    plain: ranges(m.plain),
    plainSolid: ranges(m.plainSolid),
    yieldLines: ranges(m.yieldLines),
    changeFrom: flip(m.changeFrom),
    changeTo: flip(m.changeTo),
    endStop: m.endStop === null ? null : flip(m.endStop),
  };
}

function auxLayoutForward(o: AuxMarkingInput): AuxLayoutOnSegment {
  if (o.sideOpening !== undefined) return sideLaneLayout(o);
  const { s0, s1, length, aux } = o;
  const period = RAMP_DASH + RAMP_DASH_GAP;
  // 三角区长度和出入口段总长：占用分隔带的变速车道按裁剪后的路段长算，匝道按整条曲线长算
  const gore = Math.max(0, o.partGoreLength ?? o.startGoreLength ?? 0);
  const total = gore + (o.partGoreLength === undefined ? length : s1 - s0);
  const solids: Range[] = [];
  let dashFrom = s0;
  let dashTo = s1;
  let phase = s0;
  let entrySolidEnd: number | null = null;
  let exitSolidStart: number | null = null;
  if (o.startKind === 'link') {
    const solid = Math.max(RAMP_SOLID_MIN, ENTRY_SOLID_FRACTION * total - gore);
    entrySolidEnd = Math.min(s1, s0 + solid);
    dashFrom = entrySolidEnd;
    phase = entrySolidEnd + RAMP_DASH_GAP;
  }
  if (o.endKind === 'link') {
    const solid = o.partGoreLength === undefined ? RAMP_SOLID_MIN : Math.max(RAMP_SOLID_MIN, ENTRY_SOLID_FRACTION * total - gore);
    exitSolidStart = Math.max(entrySolidEnd ?? s0, s1 - solid);
    dashTo = exitSolidStart;
    if (o.startKind !== 'link') {
      // 最后一段虚线结束后恰好隔一个间隔接实线
      const last = exitSolidStart - RAMP_DASH_GAP - RAMP_DASH;
      phase = last - Math.max(0, Math.ceil((last - dashFrom) / period)) * period;
    }
  }
  const plain: Range[] = [];
  if (o.basic?.kind === 'add') {
    if (dashTo > dashFrom) plain.push([dashFrom, dashTo]);
    dashFrom = dashTo;
  } else if (o.basic?.kind === 'drop') {
    // 分流节点在本路段弧长 length + downstream 处
    const zone = length + o.basic.downstream - o.basic.marking;
    if (zone > dashFrom) {
      plain.push([dashFrom, Math.min(zone, dashTo)]);
      dashFrom = Math.min(zone, dashTo);
    }
  }
  const dashes = dashRanges(phase, period, dashFrom, dashTo);
  // 两端都接匝道时虚线按入口对齐，最后一段虚线可能贴着出口实线：并进实线，窗口终点随之前移
  if (exitSolidStart !== null && dashes.length > 0 && dashes[dashes.length - 1]![1] >= exitSolidStart - 1e-9) {
    exitSolidStart = dashes.pop()![0];
  }
  if (entrySolidEnd !== null && entrySolidEnd > s0) solids.push([s0, entrySolidEnd]);
  if (exitSolidStart !== null && exitSolidStart < s1) solids.push([exitSolidStart, s1]);

  let changeFrom = s0;
  // 主辅路进出口的变速车道：变道窗口与粗虚线一致，从渐变段起点起（粗虚线从渐变段起点开始，GB 5768.3-2025 图 C.5）
  if (o.startKind === 'taper') changeFrom = o.partGoreLength !== undefined ? s0 : Math.max(s0, Math.min(s1, auxTaperAt(aux, 'start') * DECEL_ENTRY_FROM));
  else if (entrySolidEnd !== null) changeFrom = entrySolidEnd;
  let changeTo = exitSolidStart ?? s1;
  if (changeTo < changeFrom) changeTo = changeFrom;
  let endStop: number | null = null;
  if (o.endKind === 'taper') {
    const t = auxTaperAt(aux, 'end');
    endStop = Math.max(s0, Math.min(s1, length - t + (o.outer ? 0 : END_STOP_FRACTION) * t));
  }
  return { solids, dashes, plain, plainSolid: [], yieldLines: [], changeFrom, changeTo, endStop };
}

/**
 * 辅路一侧新增车道的标线（#352）：它与原辅路车道之间的分界。开口在路段起点（出口）时，车道从开口起满宽、末端渐变并入
 * 原辅路车道，并入段画减速让行线、变道窗口到并入段起点为止、车道尽头在并入段里；开口在路段终点（入口）时，起点渐变分出，
 * 中间是可跨越虚线，开口前 SIDE_LANE_ENTRY_SOLID 米是普通白实线。
 */
function sideLaneLayout(o: AuxMarkingInput): AuxLayoutOnSegment {
  const { aux, s0, s1 } = o;
  const empty: AuxLayoutOnSegment = { solids: [], dashes: [], plain: [], plainSolid: [], yieldLines: [], changeFrom: s0, changeTo: s1, endStop: null };
  if (s1 - s0 <= 1e-6) return empty;
  if (o.sideOpening === 'start') {
    const t = Math.min(s1 - s0, auxTaperAt(aux, 'end'));
    const from = Math.max(s0, s1 - t);
    return {
      ...empty,
      dashes: from > s0 + 0.5 ? [[s0, from]] : [],
      yieldLines: t > 0 ? [[from, s1]] : [],
      changeFrom: s0,
      changeTo: from,
      endStop: t > 0 ? from + END_STOP_FRACTION * t : null,
    };
  }
  const t = Math.min(s1 - s0, auxTaperAt(aux, 'start'));
  const taperEnd = Math.min(s1, s0 + t);
  const solidStart = Math.max(taperEnd, s1 - SIDE_LANE_ENTRY_SOLID);
  const plainSolid: Range[] = [];
  if (t > 0) plainSolid.push([s0, taperEnd]);
  if (s1 - solidStart > 1e-6) plainSolid.push([solidStart, s1]);
  return {
    ...empty,
    plainSolid,
    dashes: solidStart - taperEnd > 0.5 ? [[taperEnd, solidStart]] : [],
    changeFrom: taperEnd,
    changeTo: solidStart,
  };
}


/** 从 phase 起按 线段 RAMP_DASH、周期 period 排列的虚线，裁到 [lo, hi]；不足 0.5 m 的碎段不画。 */
function dashRanges(phase: number, period: number, lo: number, hi: number): Range[] {
  const out: Range[] = [];
  for (let a = phase; a < hi; a += period) {
    const x = Math.max(a, lo);
    const y = Math.min(a + RAMP_DASH, hi);
    if (y - x > 0.5) out.push([x, y]);
  }
  return out;
}

/**
 * 没有整条车道信息时按路段两端推断角色：起点接匝道、终点不接是加速车道；终点接匝道、起点不接是减速车道；
 * 两端都接匝道是辅助车道；都不接时，起点渐变按减速车道、终点渐变按加速车道，其余按辅助车道。
 */
export function localAuxRole(startKind: AuxEndKind, endKind: AuxEndKind): AuxLaneRole {
  if (startKind === 'link') return endKind === 'link' ? 'auxiliary' : 'accel';
  if (endKind === 'link') return 'decel';
  if (startKind === 'taper' && endKind !== 'taper') return 'decel';
  if (endKind === 'taper' && startKind !== 'taper') return 'accel';
  return 'auxiliary';
}

// ---- 整条附加车道：可能被切成几段路段，角色取决于整条车道两头接什么 ----

/** 附加车道一端：渐变、接匝道、在变宽点接较宽一条的基本车道（主线车道数增减）、断开。 */
type ChainStop = 'taper' | 'ramp' | 'basic' | 'open';

/** 附加车道 k 在路段这一端接什么：渐变、匝道、断开（数据不合法或没有相邻路段），或者同一条车道的相邻路段。 */
function chainNext(view: NetworkView, seg: ReadonlyRoadSegment, k: number, end: SegmentEnd): ChainStop | ReadonlyRoadSegment {
  const a = seg.auxLanes?.[k];
  if (!a) return 'open';
  if (auxTaperAt(a, end) > 0) return 'taper';
  const nid = end === 'start' ? seg.start : seg.end;
  const j = rampJunction(view, nid);
  if (j) return j.auxSide === seg.id ? 'ramp' : 'open';
  const node = view.getNode(nid);
  if (!node || node.segments.length !== 2) return 'open';
  // 主辅路进出口：占用分隔带的变速车道满宽接在开口节点上，由开口接到另一幅，和接匝道一样是车流的来去处
  if (a.part !== undefined) return node.sideOpening ? 'ramp' : 'open';
  // 满宽到变宽点：几何层只在附加车道接得上较宽一条的基本车道时才判成变宽点（transition.ts 的 transitionRoles）
  if (nodeType(view, nid)?.kind === 'transition') return 'basic';
  const oid = node.segments[0] === seg.id ? node.segments[1]! : node.segments[0]!;
  const other = view.getSegment(oid);
  if (!other || oid === seg.id) return 'open';
  const otherEnd: SegmentEnd = end === 'end' ? 'start' : 'end';
  if ((otherEnd === 'start' ? other.start : other.end) !== nid) return 'open';
  const oa = other.auxLanes?.[k];
  if (!oa || oa.width !== a.width || auxTaperAt(oa, otherEnd) > 0) return 'open';
  return other;
}

/** 沿附加车道 k 往一个方向走，返回经过的路段（不含起点路段）和车道在那一头接什么。 */
function walkChain(view: NetworkView, seg: ReadonlyRoadSegment, k: number, end: SegmentEnd): { segs: SegmentId[]; stop: ChainStop } {
  const segs: SegmentId[] = [];
  const seen = new Set<SegmentId>([seg.id]);
  let cur = seg;
  for (;;) {
    const next = chainNext(view, cur, k, end);
    if (typeof next === 'string') return { segs, stop: next };
    // 环形的附加车道（数据不合法）在回到走过的路段时停下
    if (seen.has(next.id)) return { segs, stop: 'open' };
    seen.add(next.id);
    segs.push(next.id);
    cur = next;
  }
}

/** 路段上每条附加车道按整条车道（跨路段贯通的部分算在一起）的角色，与 auxLanes 一一对应。 */
export function auxLaneRoles(view: NetworkView, seg: ReadonlyRoadSegment): AuxLaneRole[] {
  const profile = seg.auxLanes?.length ? segmentProfileLenient(view, seg) : null;
  return (seg.auxLanes ?? []).map((_, k) => {
    // 反向车道（主辅路反向一侧）的车从终点驶向起点：上下游对调
    const reverse = profile?.lanes[profile.firstAuxLane + k]?.direction === 'backward';
    const up = walkChain(view, seg, k, reverse ? 'end' : 'start').stop;
    const down = walkChain(view, seg, k, reverse ? 'start' : 'end').stop;
    // 接基本车道与接匝道一样是车流的来去处：一端接匝道、一端接基本车道的车道按辅助车道（两个方向都能变道）
    const kind = (stop: ChainStop): AuxEndKind => (stop === 'ramp' || stop === 'basic' ? 'link' : stop === 'taper' ? 'taper' : 'through');
    return localAuxRole(kind(up), kind(down));
  });
}

/**
 * 内侧一条附加车道是不是主线车道数增减的一部分：add 是入口的加速车道满宽延伸到变宽点、成为较宽路段新增的车道；
 * drop 是变宽点上游收掉的车道满宽延续到出口，downstream 是本路段终点沿车道到分流节点的距离，marking 是出口前画粗虚线的长度。
 */
export type AuxBasicLink = { readonly kind: 'add' } | { readonly kind: 'drop'; readonly downstream: number; readonly marking: number };

export function auxBasicLink(view: NetworkView, seg: ReadonlyRoadSegment): AuxBasicLink | null {
  if (!seg.auxLanes?.length) return null;
  const up = walkChain(view, seg, 0, 'start');
  const down = walkChain(view, seg, 0, 'end');
  if (up.stop === 'ramp' && down.stop === 'basic') return { kind: 'add' };
  if (up.stop !== 'basic' || down.stop !== 'ramp') return null;
  let downstream = 0;
  for (const id of down.segs) downstream += view.getCurve(id)?.length ?? 0;
  const speed = speedOf(view, seg);
  return { kind: 'drop', downstream, marking: laneDropMarkingLength(speed) };
}

/** 与这条路段共用某条附加车道（经满宽的延续节点贯通）的其他路段：它们的角色互相依赖，几何要一起重算。 */
export function auxChainSegments(view: NetworkView, sid: SegmentId): SegmentId[] {
  const seg = view.getSegment(sid);
  if (!seg?.auxLanes) return [];
  const out = new Set<SegmentId>();
  seg.auxLanes.forEach((_, k) => {
    for (const end of ['start', 'end'] as const) for (const id of walkChain(view, seg, k, end).segs) out.add(id);
  });
  return [...out];
}

// ---- 变宽点的渐变段（docs/modules/ramp-geometry.md"变宽点"）：较宽路段紧挨变宽点的一段，元素边缘从节点处的位置线性过渡到满宽位置 ----

/** 较宽路段一端的渐变段。 */
export interface TaperEnd {
  readonly length: number;
  /** 节点处每个元素的左、右边缘（TransitionCap.nodeEdges）。 */
  readonly nodeEdges: readonly (readonly [number, number])[];
  /** 离节点 hold 以内保持 nodeEdges，渐变段从 hold 起算：进口道展宽是退让 + 展宽段长度；变宽点没有（从节点起算）。 */
  readonly hold?: number;
}

/** 较宽路段两端的渐变段：没有的一端为 null。 */
export interface TaperShape {
  readonly start: TaperEnd | null;
  readonly end: TaperEnd | null;
  /** 整条曲线的弧长。 */
  readonly length: number;
  /** 满宽时的元素位置（elementSpans(横断面)）。 */
  readonly spans: readonly ElementSpan[];
}

/**
 * 元素 e 在弧长 s 处的左或右边缘偏移。离节点 hold 以内取节点处的位置，渐变段内按离 hold 的弧长线性插值：
 * 渐变段起点逐位等于节点处的位置（变宽点是较窄一条的元素边缘）；渐变段以外直接取满宽位置，不经插值，与没有渐变段时逐位相同。
 */
export function taperSpanEdge(shape: TaperShape, e: number, side: 'left' | 'right', s: number): number {
  const sp = shape.spans[e]!;
  const full = side === 'left' ? sp.left : sp.right;
  const k = side === 'left' ? 0 : 1;
  const a = shape.start;
  if (a && a.length > 0 && s < (a.hold ?? 0) + a.length) {
    const node = a.nodeEdges[e]![k];
    return a.hold === undefined ? node + (full - node) * (Math.max(0, s) / a.length) : node + (full - node) * (Math.max(0, s - a.hold) / a.length);
  }
  const b = shape.end;
  const d = shape.length - s;
  if (b && b.length > 0 && d < (b.hold ?? 0) + b.length) {
    const node = b.nodeEdges[e]![k];
    return b.hold === undefined ? node + (full - node) * (Math.max(0, d) / b.length) : node + (full - node) * (Math.max(0, d - b.hold) / b.length);
  }
  return full;
}
