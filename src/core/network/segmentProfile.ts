import type { SegmentEnd } from '../geometry/types';
import { parseCombinedSectionId, partOffsets } from './combinedSection';
import { type WideningLayout, type WideningMethod, chooseWidening, fixedLaneWidths } from './approachLayout';
import { type ElementSpan, type LaneInfo, elementSpans, isMotorUse, laneInfos, mirroredElements, totalWidth } from './crossSections';
import type { ApproachWidening, AuxLane, CrossSection, CrossSectionElement } from './types';
import type { NetworkView, ReadonlyRoadSegment } from './view';

// 有效横断面：路段的基本横断面加上附加车道（docs/modules/ramp-data.md"有效横断面"）。
// 按路段取车道、条带、宽度都应当用这里；laneInfos(cs)、elementSpans(cs)、totalWidth(cs) 只描述横断面本身，不含附加车道。
// 没有附加车道时，elements、spans、lanes 与 cs.elements、elementSpans(cs)、laneInfos(cs) 逐位相同。
// 进口道展宽（docs/modules/approach-widening.md）的新车道作为宽度为 0 的车道元素插在 elements 里，两端的布置见 approaches。

export interface SegmentProfile {
  readonly base: CrossSection;
  /** 满宽时的元素，从左到右：附加车道插在最右侧机动车道之后、右路肩之前；在左侧时插在最左侧机动车道之前（外侧的在左）。 */
  readonly elements: readonly CrossSectionElement[];
  /**
   * 满宽时每个元素的横向位置，elementIndex 是在 elements 里的序号。
   * 基本横断面的元素位置不变：附加车道在右侧时，它左侧的元素与 elementSpans(base) 相同、右侧的元素整体右移附加车道总宽；
   * 在左侧时，它右侧的元素与 elementSpans(base) 相同、左侧的元素整体左移附加车道总宽。
   */
  readonly spans: readonly ElementSpan[];
  /** 按 laneIndex 排列：先是基本车道（编号与 laneInfos(base) 相同），再是附加车道。 */
  readonly lanes: readonly LaneInfo[];
  /**
   * 附加车道占用分隔带（AuxLane.part）时：被占用的分隔带在 elements 里的序号。满宽时它的宽度已减去附加车道总宽；
   * 附加车道一侧的路肩、护栏等元素随附加车道外移，分隔带另一侧的元素不动。没有值是向外加宽的附加车道。
   */
  readonly medianAt?: number;
  /** 第一条附加车道的 laneIndex（= 基本车道数）；没有附加车道时等于 lanes.length。 */
  readonly firstAuxLane: number;
  /** 两端生效的进口道展宽；没有设置或按横断面放不下（validateNetwork 报错的数据）时为 null。 */
  readonly approaches: { readonly start: ApproachEnd | null; readonly end: ApproachEnd | null };
}

/**
 * 路段一端的进口道展宽。elements 里新车道在路段中段宽度为 0；这一端端口处每个元素的宽度是 layout.widths
 * （与 elements 一一对应，路段坐标从左到右），从端口往上游 widening.length 内保持，再经 widening.taper 过渡到中段布置。
 */
export interface ApproachEnd {
  readonly widening: ApproachWidening;
  readonly layout: WideningLayout;
  /**
   * 新车道的 laneIndex，从左到右（行驶方向）：编号排在基本车道之后，先起点一端（新车道、出口道展宽），再终点一端。
   * 一条新车道、没有出口道展宽时，起点一端是基本车道数，终点一端再加起点一端的条数。
   */
  readonly newLanes: readonly number[];
  /** 出口道展宽车道的 laneIndex（路段坐标从左到右的顺序）；没有为空。 */
  readonly exitLanes: readonly number[];
  /** 中线偏移减掉的出口车道的 laneIndex；没有为 -1。 */
  readonly droppedLane: number;
}

const NO_APPROACH = { start: null, end: null } as const;

/** 没有附加车道的路段直接共用按横断面算好的结果（只读，可以共用）。 */
const plainProfiles = new WeakMap<CrossSection, SegmentProfile>();

function plainProfile(cs: CrossSection): SegmentProfile {
  let p = plainProfiles.get(cs);
  if (!p) {
    const lanes = laneInfos(cs);
    p = { base: cs, elements: cs.elements, spans: elementSpans(cs), lanes, firstAuxLane: lanes.length, approaches: NO_APPROACH };
    plainProfiles.set(cs, p);
  }
  return p;
}

function auxElement(aux: AuxLane, direction: 'forward' | 'backward'): CrossSectionElement {
  return { kind: 'lane', direction, use: 'car', width: aux.width };
}

/** 最后一条机动车道的元素序号；没有机动车道时为 -1。右侧附加车道加在它的右边。 */
function lastMotorLane(cs: CrossSection): number {
  let last = -1;
  for (let i = 0; i < cs.elements.length; i++) {
    const e = cs.elements[i]!;
    if (e.kind === 'lane' && isMotorUse(e.use)) last = i;
  }
  return last;
}

/** 第一条机动车道的元素序号；没有机动车道时为 -1。左侧附加车道加在它的左边。 */
function firstMotorLane(cs: CrossSection): number {
  return cs.elements.findIndex((e) => e.kind === 'lane' && isMotorUse(e.use));
}

/** 分隔带被占用后至少要剩的宽度（米）：CJJ 193-2012 表 5.3.4 的最小分隔带宽度。 */
export const MEDIAN_MIN_WIDTH = 1.5;

/** 占用分隔带的变速车道在基本横断面里的位置：插入点（右侧为被占用分隔带之前、左侧为它之后，即贴着分隔带，主线车道与路缘带不动）和被占用的分隔带序号。 */
export interface PartAuxAnchor {
  readonly insertAt: number;
  readonly medianAt: number;
  /** 占用分隔带的变速车道：贴着的最外侧机动车道是否与路段同向（变速车道与它同向）。 */
  readonly forward?: boolean;
}

/**
 * 组合横断面 cs 第 part 幅 left 一侧的变速车道位置；幅序越界、这一幅没有机动车道、这一侧没有绿化分隔带时为 null。
 * 车道属于哪一幅按车道中线落在哪一幅的红线范围里判断。
 */
export function partAuxAnchor(lookup: (id: string) => CrossSection | undefined, cs: CrossSection, part: number, left: boolean): PartAuxAnchor | null {
  const parsed = parseCombinedSectionId(cs.id);
  if (!parsed || part < 0 || part >= parsed.parts.length) return null;
  const sections = parsed.parts.map((p) => lookup(p.crossSectionId));
  if (sections.some((s) => !s)) return null;
  const centers = partOffsets(lookup, parsed.parts, parsed.gaps);
  const half = totalWidth(sections[part]!) / 2;
  const spans = elementSpans(cs);
  let first = -1;
  let last = -1;
  let firstForward = true;
  let lastForward = true;
  for (const sp of spans) {
    const e = sp.element;
    const mid = (sp.left + sp.right) / 2;
    if (e.kind !== 'lane' || !isMotorUse(e.use) || mid <= centers[part]! - half || mid >= centers[part]! + half) continue;
    if (first < 0) {
      first = sp.elementIndex;
      firstForward = e.direction === 'forward';
    }
    last = sp.elementIndex;
    lastForward = e.direction === 'forward';
  }
  if (first < 0) return null;
  const isGreen = (e: CrossSectionElement) => e.kind === 'median' && e.style === 'green';
  if (left) {
    for (let i = first - 1; i >= 0 && cs.elements[i]!.kind !== 'lane'; i--) if (isGreen(cs.elements[i]!)) return { insertAt: i + 1, medianAt: i, forward: firstForward };
    return null;
  }
  for (let i = last + 1; i < cs.elements.length && cs.elements[i]!.kind !== 'lane'; i++) if (isGreen(cs.elements[i]!)) return { insertAt: i, medianAt: i, forward: lastForward };
  return null;
}

/** 路段的附加车道在左侧（一条路段的附加车道都在同一侧，按第一条认定）。 */
export function auxOnLeft(seg: { readonly auxLanes?: readonly AuxLane[] }): boolean {
  return seg.auxLanes?.[0]?.left === true;
}

/**
 * 与 segmentProfile 相同，但横断面没有机动车道而路段带了附加车道时（validateNetwork 报错的数据）
 * 只取基本横断面，不抛错。校验和几何推导在数据不合法时也要能跑完，用它。
 */
export function segmentProfileLenient(view: NetworkView, seg: ReadonlyRoadSegment): SegmentProfile {
  const cs = view.getCrossSection(seg.crossSectionId);
  if (cs && seg.auxLanes && seg.auxLanes.length > 0 && auxAnchor(view, cs, seg) === null) return plainProfile(cs);
  return segmentProfile(view, seg);
}

/** 路段的附加车道在基本横断面里的位置；没有机动车道、或占用分隔带的变速车道找不到位置时为 null。 */
function auxAnchor(view: NetworkView, cs: CrossSection, seg: ReadonlyRoadSegment): PartAuxAnchor | null {
  const first = seg.auxLanes![0]!;
  const onLeft = first.left === true;
  if (first.part !== undefined) return partAuxAnchor((id) => view.getCrossSection(id), cs, first.part, onLeft);
  const motor = onLeft ? firstMotorLane(cs) : lastMotorLane(cs);
  if (motor < 0) return null;
  return { insertAt: onLeft ? motor : motor + 1, medianAt: onLeft ? -1 : Number.POSITIVE_INFINITY };
}

export function segmentProfile(view: NetworkView, seg: ReadonlyRoadSegment): SegmentProfile {
  const cs = view.getCrossSection(seg.crossSectionId);
  if (!cs) throw new Error(`路段 ${seg.id} 的横断面 ${seg.crossSectionId} 不存在`);
  const aux = seg.auxLanes;
  if (!aux || aux.length === 0) return seg.startApproach || seg.endApproach ? approachProfile(cs, seg) : plainProfile(cs);

  const baseSpans = elementSpans(cs);
  const baseLanes = laneInfos(cs);
  const onLeft = auxOnLeft(seg);
  const anchor = auxAnchor(view, cs, seg);
  if (!anchor) throw new Error(`路段 ${seg.id} 没有机动车道（或这一幅这一侧没有分隔带），不能加附加车道`);
  const { insertAt, medianAt } = anchor;
  const inMedian = aux[0]!.part !== undefined;
  // 占用分隔带的变速车道与它贴着的最外侧机动车道同向：贴着反向车道（路段方向相反的一幅）时车辆从终点驶向起点
  const auxDirection = inMedian && anchor.forward === false ? 'backward' : 'forward';
  let auxTotal = 0;
  for (const a of aux) auxTotal += a.width;
  // 附加车道 k（从内到外）在 elements 里的序号：右侧从左往右排，左侧从右往左排
  const auxElementAt = (k: number) => (onLeft ? insertAt + aux.length - 1 - k : insertAt + k);

  const elements: CrossSectionElement[] = [];
  const spans: ElementSpan[] = [];
  // 占用分隔带时：被占用的分隔带靠附加车道的一边收窄，它与附加车道之间的元素外移，分隔带另一侧的元素不动
  const narrowed = (b: ElementSpan, elementIndex: number, left: number, right: number): ElementSpan => ({
    elementIndex,
    element: inMedian && elementIndex === medianAt + (onLeft ? 0 : aux.length) ? { ...b.element, width: b.element.width - auxTotal } : b.element,
    left,
    right,
  });
  for (let i = 0; i < insertAt; i++) {
    const b = baseSpans[i]!;
    if (onLeft) {
      const sp = narrowed(b, i, i > medianAt ? b.left - auxTotal : b.left, i >= medianAt ? b.right - auxTotal : b.right);
      spans.push(sp);
      elements.push(sp.element);
    } else {
      spans.push(b);
      elements.push(b.element);
    }
  }
  let x = onLeft ? baseSpans[insertAt]!.left - auxTotal : baseSpans[insertAt - 1]!.right;
  for (let j = 0; j < aux.length; j++) {
    const a = aux[onLeft ? aux.length - 1 - j : j]!;
    const element = auxElement(a, auxDirection);
    spans.push({ elementIndex: elements.length, element, left: x, right: x + a.width });
    elements.push(element);
    x += a.width;
  }
  for (let i = insertAt; i < cs.elements.length; i++) {
    const b = baseSpans[i]!;
    if (onLeft) {
      spans.push({ elementIndex: elements.length, element: b.element, left: b.left, right: b.right });
      elements.push(b.element);
    } else {
      const sp = narrowed(b, elements.length, i <= medianAt ? b.left + auxTotal : b.left, i < medianAt ? b.right + auxTotal : b.right);
      spans.push(sp);
      elements.push(sp.element);
    }
  }

  // 基本车道：elementIndex 换成在 elements 里的序号，横向位置随所在元素
  const lanes: LaneInfo[] = baseLanes.map((l) => {
    const elementIndex = l.elementIndex < insertAt ? l.elementIndex : l.elementIndex + aux.length;
    const sp = spans[elementIndex]!;
    return { ...l, elementIndex, offset: (sp.left + sp.right) / 2, left: sp.left, right: sp.right };
  });
  aux.forEach((a, k) => {
    const sp = spans[auxElementAt(k)]!;
    lanes.push({
      laneIndex: baseLanes.length + k,
      elementIndex: auxElementAt(k),
      direction: auxDirection,
      use: 'car',
      width: a.width,
      offset: (sp.left + sp.right) / 2,
      left: sp.left,
      right: sp.right,
    });
  });
  return {
    base: cs,
    elements,
    spans,
    lanes,
    firstAuxLane: baseLanes.length,
    approaches: NO_APPROACH,
    ...(inMedian ? { medianAt: medianAt + (onLeft ? 0 : aux.length) } : {}),
  };
}

const isMotorLane = (e: CrossSectionElement, dir: 'forward' | 'backward') => e.kind === 'lane' && isMotorUse(e.use) && e.direction === dir;

/** 新车道插在 elements 里的位置：起点一端紧挨最后一条 backward 机动车道右侧，终点一端紧挨第一条 forward 机动车道左侧。 */
function insertAt(cs: CrossSection, end: SegmentEnd): number {
  if (end === 'end') return cs.elements.findIndex((e) => isMotorLane(e, 'forward'));
  return afterLastBackward(cs.elements);
}

function afterLastBackward(elements: readonly CrossSectionElement[]): number {
  let last = -1;
  elements.forEach((e, i) => {
    if (isMotorLane(e, 'backward')) last = i;
  });
  return last < 0 ? -1 : last + 1;
}

/** 一端的新车道条数和出口道展宽条数。 */
const newCount = (w: ApproachWidening) => w.lanes ?? 1;
const exitCount = (w: ApproachWidening) => w.exitLanes ?? 0;

/** 一端插入的车道在 elements 里的序号：新车道（驶向这一端的节点）和出口道展宽（驶离这一端的节点）。 */
interface Inserted {
  readonly lanes: number[];
  readonly exits: number[];
}

/**
 * 在 elements 里插入宽度为 0 的新车道和出口道展宽车道。终点一端：新车道在第一条 forward 机动车道左侧，出口道展宽在最后一条
 * backward 机动车道右侧；起点一端镜像。中央分隔带左侧依次是 backward 车道、起点一端的新车道、终点一端的出口道展宽，
 * 右侧依次是起点一端的出口道展宽、终点一端的新车道、forward 车道。
 */
function withNewLanes(cs: CrossSection, set: { readonly start?: ApproachWidening; readonly end?: ApproachWidening }): { elements: CrossSectionElement[]; at: Map<SegmentEnd, Inserted> } {
  const lane = (direction: 'forward' | 'backward'): CrossSectionElement => ({ kind: 'lane', direction, use: 'car', width: 0 });
  const left: { end: SegmentEnd; kind: 'lanes' | 'exits'; n: number; dir: 'forward' | 'backward' }[] = [];
  const right: typeof left = [];
  if (set.start) left.push({ end: 'start', kind: 'lanes', n: newCount(set.start), dir: 'backward' });
  if (set.end && exitCount(set.end) > 0) left.push({ end: 'end', kind: 'exits', n: exitCount(set.end), dir: 'backward' });
  if (set.start && exitCount(set.start) > 0) right.push({ end: 'start', kind: 'exits', n: exitCount(set.start), dir: 'forward' });
  if (set.end) right.push({ end: 'end', kind: 'lanes', n: newCount(set.end), dir: 'forward' });
  const at = new Map<SegmentEnd, Inserted>();
  const slot = (end: SegmentEnd) => {
    let x = at.get(end);
    if (!x) at.set(end, (x = { lanes: [], exits: [] }));
    return x;
  };
  const elements = [...cs.elements];
  const leftAt = afterLastBackward(elements);
  const rightAt = elements.findIndex((e) => isMotorLane(e, 'forward'));
  // 先插右侧（序号大的一侧），左侧的序号不受影响
  let i = rightAt;
  for (const g of right) {
    for (let j = 0; j < g.n; j++) elements.splice(i++, 0, lane(g.dir));
  }
  i = leftAt;
  for (const g of left) {
    for (let j = 0; j < g.n; j++) elements.splice(i++, 0, lane(g.dir));
  }
  // 按插入后的位置记序号
  let k = leftAt;
  for (const g of left) for (let j = 0; j < g.n; j++) slot(g.end)[g.kind].push(k++);
  const leftTotal = left.reduce((a, g) => a + g.n, 0);
  k = rightAt + leftTotal;
  for (const g of right) for (let j = 0; j < g.n; j++) slot(g.end)[g.kind].push(k++);
  return { elements, at };
}

/** 一端的布置：起点一端镜像成终点一端来算，结果再倒回来。 */
function layoutAt(elements: readonly CrossSectionElement[], end: SegmentEnd, ins: Inserted, method?: WideningMethod, w?: Pick<ApproachWidening, 'newLaneWidth' | 'exitLaneWidth'>) {
  const fixed = w && fixedLaneWidths(w);
  if (end === 'end') return chooseWidening(elements, ins.lanes, method, ins.exits, fixed);
  const flip = (i: number) => elements.length - 1 - i;
  const r = chooseWidening(mirroredElements(elements), ins.lanes.map(flip).reverse(), method, ins.exits.map(flip).reverse(), fixed);
  if (!r.ok) return r;
  const l = r.layout;
  return {
    ok: true as const,
    layout: { ...l, widths: [...l.widths].reverse(), droppedExit: l.droppedExit < 0 ? -1 : flip(l.droppedExit) },
  };
}

/** 路段这一端的进口道展宽按横断面放不放得下（不看路口和长度）。w 只读条数和固定宽度（没有时按 1 条新车道、没有出口道展宽）。 */
export function approachFits(cs: CrossSection, end: SegmentEnd, method?: WideningMethod, w?: Pick<ApproachWidening, 'lanes' | 'exitLanes' | 'newLaneWidth' | 'exitLaneWidth'>) {
  const i = insertAt(cs, end);
  if (i < 0) return { ok: false as const, reasons: ['这一端没有驶入路口的机动车道'] };
  const one: ApproachWidening = { turn: 'left', length: 0, taper: 0, ...w };
  const { elements, at } = withNewLanes(cs, { [end]: one });
  return layoutAt(elements, end, at.get(end)!, method, one);
}

function approachProfile(cs: CrossSection, seg: ReadonlyRoadSegment): SegmentProfile {
  const all = { start: seg.startApproach, end: seg.endApproach };
  const set: { start?: ApproachWidening; end?: ApproachWidening } = {};
  for (const e of ['start', 'end'] as const) if (all[e] && approachFits(cs, e, all[e]!.method, all[e]).ok) set[e] = all[e]!;
  if (!set.start && !set.end) return plainProfile(cs);
  const { elements, at } = withNewLanes(cs, set);
  const spans: ElementSpan[] = [];
  let x = -totalWidth(cs) / 2;
  elements.forEach((element, elementIndex) => {
    spans.push({ elementIndex, element, left: x, right: x + element.width });
    x += element.width;
  });
  // 新加的车道编号排在基本车道之后：起点一端（新车道、出口道展宽），再终点一端
  const baseCount = laneInfos(cs).length;
  const indexOf = new Map<number, number>();
  let next = baseCount;
  for (const e of ['start', 'end'] as const) {
    const ins = at.get(e);
    if (!ins) continue;
    for (const i of [...ins.lanes, ...ins.exits]) indexOf.set(i, next++);
  }
  const lanes: LaneInfo[] = [];
  let k = 0;
  for (const sp of spans) {
    const e = sp.element;
    if (e.kind !== 'lane') continue;
    const laneIndex = indexOf.get(sp.elementIndex) ?? k++;
    lanes.push({ laneIndex, elementIndex: sp.elementIndex, direction: e.direction, use: e.use, width: e.width, offset: (sp.left + sp.right) / 2, left: sp.left, right: sp.right });
  }
  lanes.sort((a, b) => a.laneIndex - b.laneIndex);
  const laneOf = (elementIndex: number) => lanes.find((l) => l.elementIndex === elementIndex)!.laneIndex;
  const approachEnd = (end: SegmentEnd): ApproachEnd | null => {
    const ins = at.get(end);
    if (!ins) return null;
    const r = layoutAt(elements, end, ins, set[end]!.method, set[end]!);
    if (!r.ok) return null;
    return {
      widening: set[end]!,
      layout: r.layout,
      newLanes: ins.lanes.map(laneOf),
      exitLanes: ins.exits.map(laneOf),
      droppedLane: r.layout.droppedExit < 0 ? -1 : laneOf(r.layout.droppedExit),
    };
  };
  return { base: cs, elements, spans, lanes, firstAuxLane: lanes.length, approaches: { start: approachEnd('start'), end: approachEnd('end') } };
}

/** 路段两端加出来的车道条数（新车道和出口道展宽），基本车道数 = lanes.length − 它。 */
export function addedLaneCount(p: SegmentProfile): number {
  let n = 0;
  for (const a of [p.approaches.start, p.approaches.end]) if (a) n += a.newLanes.length + a.exitLanes.length;
  return n;
}

const EDGE_EPS = 1e-9;

/** 这一端端口处每个元素的宽度（与 p.elements 对应）：有进口道展宽时是进口道布置，否则是中段布置。 */
export function endWidths(p: SegmentProfile, end: SegmentEnd): readonly number[] {
  return p.approaches[end]?.layout.widths ?? p.elements.map((e) => e.width);
}

/** 这一端端口处每个元素的位置（与 p.elements 对应）。没有进口道展宽时就是 p.spans。 */
export function endSpans(p: SegmentProfile, end: SegmentEnd): readonly ElementSpan[] {
  const a = p.approaches[end];
  if (!a) return p.spans;
  const out: ElementSpan[] = [];
  let x = p.spans[0]!.left;
  p.elements.forEach((element, elementIndex) => {
    const w = a.layout.widths[elementIndex]!;
    out.push({ elementIndex, element, left: x, right: x + w });
    x += w;
  });
  return out;
}

/**
 * 这一端端口处在节点上进出的车道，按元素从左到右排（路段坐标）：位置取端部布置；
 * 去掉在这一端渐变到 0 的附加车道，以及在这一端宽度为 0 的车道（另一端进口道展宽的新车道、中线偏移减掉的出口车道）。
 */
export function endLanes(p: SegmentProfile, seg: { readonly auxLanes?: readonly AuxLane[] }, end: SegmentEnd): LaneInfo[] {
  const aux = seg.auxLanes ?? [];
  const spans = endSpans(p, end);
  const out: LaneInfo[] = [];
  for (const l of p.lanes) {
    if (l.laneIndex >= p.firstAuxLane) {
      const t = end === 'start' ? aux[l.laneIndex - p.firstAuxLane]?.startTaper : aux[l.laneIndex - p.firstAuxLane]?.endTaper;
      if (t !== undefined && t > 0) continue;
    }
    const sp = spans[l.elementIndex]!;
    if (sp.right - sp.left <= EDGE_EPS) continue;
    out.push(spans === p.spans ? l : { ...l, width: sp.right - sp.left, offset: (sp.left + sp.right) / 2, left: sp.left, right: sp.right });
  }
  return out.sort((a, b) => a.elementIndex - b.elementIndex);
}

/** 附加车道在弧长 s 处的宽度（s 截到 [0, length]）。渐变段按路段弧长线性变化，两端渐变重叠时取较小值。 */
export function auxWidthAt(aux: AuxLane, s: number, length: number): number {
  const u = Math.min(length, Math.max(0, s));
  let w = aux.width;
  if (aux.startTaper !== undefined && aux.startTaper > 0 && u < aux.startTaper) w = Math.min(w, (aux.width * u) / aux.startTaper);
  if (aux.endTaper !== undefined && aux.endTaper > 0 && length - u < aux.endTaper) {
    w = Math.min(w, (aux.width * (length - u)) / aux.endTaper);
  }
  return w;
}

/**
 * 弧长 s 处路面左右外缘到中心线的距离（都 ≥ 0），规划重叠检查、空间索引用。
 * 基本总宽的一半，附加车道所在的一侧再加上各条附加车道在 s 处的宽度。
 * 距离相对路段曲线（端点偏移已经在曲线里），不含 startShift / endShift。
 */
export function sideExtentsAt(
  p: SegmentProfile,
  seg: ReadonlyRoadSegment,
  s: number,
  length: number,
): { left: number; right: number } {
  const half = totalWidth(p.base) / 2;
  if (p.medianAt !== undefined) return { left: half, right: half };
  let extra = 0;
  for (const a of seg.auxLanes ?? []) extra += auxWidthAt(a, s, length);
  return auxOnLeft(seg) ? { left: half + extra, right: half } : { left: half, right: half + extra };
}

/**
 * 这一端的元素序列（面向 start → end，从左到右），宽度为 0 的附加车道去掉。
 * 延续判定用：渐变到 0 的一端与没有附加车道的相邻路段元素相同。
 * 渐变到 0 只看这一端有没有渐变段，不需要路段长度。
 */
export function endElements(p: SegmentProfile, seg: ReadonlyRoadSegment, end: SegmentEnd): CrossSectionElement[] {
  const aux = seg.auxLanes ?? [];
  if (p.approaches.start || p.approaches.end) {
    const ws = endWidths(p, end);
    return p.elements.flatMap((e, i) => (ws[i]! <= EDGE_EPS ? [] : [ws[i] === e.width ? e : { ...e, width: ws[i]! }]));
  }
  if (aux.length === 0) return [...p.elements];
  const tapered = new Set<number>();
  aux.forEach((a, k) => {
    const taper = end === 'start' ? a.startTaper : a.endTaper;
    if (taper !== undefined && taper > 0) tapered.add(p.lanes[p.firstAuxLane + k]!.elementIndex);
  });
  if (p.medianAt !== undefined && tapered.size > 0) {
    // 占用分隔带的变速车道在这一端渐变到 0：分隔带恢复基本横断面的宽度，与没有变速车道的相邻路段逐位相同
    const baseAt = auxOnLeft(seg) ? p.medianAt : p.medianAt - aux.length;
    return p.elements.flatMap((e, i) => (tapered.has(i) ? [] : [i === p.medianAt ? p.base.elements[baseAt]! : e]));
  }
  return p.elements.filter((_, i) => !tapered.has(i));
}
