import { BUILTIN_CROSS_SECTIONS, type ElementSpan, isMainSection, isMotorUse, isSingleCarriageway, laneInfos, mirroredElements, totalWidth } from './crossSections';
import type { CrossSection, CrossSectionElement, RoadClass } from './types';

// 组合横断面：一组平行路（主辅路）在路口前后合成一条路段时用的横断面（合并路口决策记录"数据：组合横断面和合幅点"）。
// 每条车道在组合路段上的横向位置与原路段相同，合幅点上不需要横移。

/** 组里的一条路：横断面 id，以及它的方向是否与组合路段相反（相反时元素镜像）。 */
export interface CombinedPart {
  readonly crossSectionId: string;
  readonly reversed: boolean;
}

/** 组合横断面 id 的前缀。 */
const PREFIX = 'combo:';

/** 能合进组合横断面的等级，从低到高。高速公路、匝道不合幅。 */
const CLASS_RANK: Partial<Record<RoadClass, number>> = { local: 0, collector: 1, arterial: 2, expressway: 3 };

/**
 * 合成主辅路时主路换成的主路横断面：两者车道位置相同，只是外侧的人行道、非机动车道、机非分隔带换成绿化带，
 * 主辅之间只剩绿化带。其余横断面不在表里，保持原样。
 */
const MAIN_SECTION_OF: ReadonlyMap<string, string> = new Map([
  ['collector-4', 'collector-main-4'],
  ['collector-3board-4', 'collector-main-4'],
  ['arterial-3board-6-barrier', 'arterial-main-6-barrier'],
  ['arterial-4board-6', 'arterial-main-6'],
  ['arterial-4board-8', 'arterial-main-8'],
]);

/**
 * 组里有单向辅路时，各幅里带非机动车道、人行道的主路换成对应主路横断面；没有辅路的组（如两条平行的双向路）不换。
 */
export function mainOnlyParts(lookup: (id: string) => CrossSection | undefined, parts: readonly CombinedPart[]): CombinedPart[] {
  const hasSide = parts.some((p) => {
    const lanes = laneInfos(lookup(p.crossSectionId)!);
    return lanes.length > 0 && lanes.every((l) => l.direction === 'forward');
  });
  if (!hasSide) return [...parts];
  return parts.map((p) => ({ ...p, crossSectionId: MAIN_SECTION_OF.get(p.crossSectionId) ?? p.crossSectionId }));
}

/** 主辅路预设的辅路：单行 2 车道支路，外侧是非机动车道和人行道，里侧的人行道合幅后并入主辅之间的绿化带。 */
const SIDE_SECTION_ID = 'local-oneway-2';

/** 加辅路、去辅路用的辅路横断面 id。 */
export const SIDE_PART_SECTION_ID = SIDE_SECTION_ID;

/** 派生主幅横断面 id 的前缀：给已有的路在一侧加辅路时，主幅用原横断面派生出来的、加辅路那一侧换成主路横断面边缘的横断面。 */
const ONE_SIDE_PREFIX = 'oneside:';

/** 加辅路的一侧：'l' 左侧、'r' 右侧（面向原路段 start → end）。 */
export type SidePartSide = 'left' | 'right';

/** 派生主幅横断面的 id：原横断面 id + 加辅路的一侧。同样的输入总是同一个 id，不另注册。 */
export function oneSideMainSectionId(plainId: string, side: SidePartSide): string {
  return `${ONE_SIDE_PREFIX}${plainId}:${side === 'left' ? 'l' : 'r'}`;
}

/** 是不是派生主幅横断面的 id（不读内容、不生成）。 */
export function isOneSideMainSectionId(id: string): boolean {
  return parseOneSideMainSectionId(id) !== null;
}

/** 从派生主幅横断面的 id 读回原横断面 id 和加辅路的一侧；不是这种 id 时返回 null。 */
export function parseOneSideMainSectionId(id: string): { plainId: string; side: SidePartSide } | null {
  if (!id.startsWith(ONE_SIDE_PREFIX)) return null;
  const rest = id.slice(ONE_SIDE_PREFIX.length);
  const at = rest.lastIndexOf(':');
  if (at <= 0) return null;
  const tag = rest.slice(at + 1);
  if (tag !== 'l' && tag !== 'r') return null;
  return { plainId: rest.slice(0, at), side: tag === 'l' ? 'left' : 'right' };
}

/** 一条横断面上最靠外侧的机动车道元素序号；没有机动车道时返回 null。 */
function outerMotorLane(elements: readonly CrossSectionElement[], side: SidePartSide): number | null {
  let found: number | null = null;
  elements.forEach((e, i) => {
    if (e.kind !== 'lane' || !isMotorUse(e.use)) return;
    if (found === null || (side === 'right' ? i > found : i < found)) found = i;
  });
  return found;
}

/** 主路横断面边缘的半条两侧分隔带：有对应主路预设时取它的（面向该预设的右侧），没有时用路缘带 + 绿化带。 */
function mainEdgeElements(lookup: (id: string) => CrossSection | undefined, plain: CrossSection, side: SidePartSide): CrossSectionElement[] {
  const main = MAIN_SECTION_OF.get(plain.id);
  const target = main ? lookup(main) : undefined;
  if (target) {
    const at = outerMotorLane(target.elements, 'right');
    if (at !== null) {
      const edge = target.elements.slice(at + 1);
      if (edge.length > 0) return side === 'right' ? edge : mirroredElements(edge);
    }
  }
  const edge: CrossSectionElement[] = [
    { kind: 'median', style: 'paint', width: 0.5 },
    { kind: 'median', style: 'green', width: 2.5 },
  ];
  return side === 'right' ? edge : mirroredElements(edge);
}

/**
 * 派生主幅横断面里与原横断面共同的元素：原横断面的一段元素连续对应到主幅的一段元素（下标、个数）。
 * 加辅路那一侧最外侧机动车道以外的元素（机非分隔带、非机动车道、人行道）不在共同段里。
 */
export function oneSideMainCommon(plain: CrossSection, main: CrossSection, side: SidePartSide): { plainStart: number; mainStart: number; count: number } {
  const at = outerMotorLane(plain.elements, side)!;
  if (side === 'right') return { plainStart: 0, mainStart: 0, count: at + 1 };
  const count = plain.elements.length - at;
  return { plainStart: at, mainStart: main.elements.length - count, count };
}

/**
 * 派生主幅横断面：原横断面在加辅路那一侧、最外侧机动车道以外的元素（机非分隔带、非机动车道、人行道）换成主路横断面的半条两侧分隔带，
 * 另一侧和所有车道不动。主辅之间因此只剩绿化带，另一侧的人行道保留；主路的机动车道位置不变（由变宽点的横向偏移对上）。
 * 没有机动车道、不是城市道路、或整组不能合进组合横断面时返回 null。
 */
export function oneSideMainSection(lookup: (id: string) => CrossSection | undefined, plain: CrossSection, side: SidePartSide): CrossSection | null {
  if (isCombinedSectionId(plain.id) || CLASS_RANK[plain.roadClass] === undefined) return null;
  const at = outerMotorLane(plain.elements, side);
  if (at === null) return null;
  const edge = mainEdgeElements(lookup, plain, side);
  const elements: CrossSectionElement[] = side === 'right' ? [...plain.elements.slice(0, at + 1), ...edge] : [...edge, ...plain.elements.slice(at)];
  const built: CrossSection = {
    id: oneSideMainSectionId(plain.id, side),
    name: plain.name,
    roadClass: plain.roadClass,
    elements,
    speedLimitKmh: plain.speedLimitKmh,
  };
  return canCombine(built) ? built : null;
}

/** 修路面板的一张主辅路卡片：组合横断面 id、卡片上的变体名和主路限速（组合横断面的限速取各幅最低，是辅路的）。 */
export interface MainSidePreset {
  readonly id: string;
  readonly name: string;
  readonly speedLimitKmh: number;
}

/**
 * 主辅路预设：每种主路横断面一张，主路居中、两侧单向辅路红线贴合，左侧辅路与组合路段反向。
 * 一笔修出一条组合路段，是修主辅路的唯一方式（平行开关只修独立的平行路）。
 */
export const MAIN_SIDE_PRESETS: readonly MainSidePreset[] = BUILTIN_CROSS_SECTIONS.filter((cs) => isMainSection(cs.id)).map((cs) => ({
  id: combinedSectionId(
    [
      { crossSectionId: SIDE_SECTION_ID, reversed: true },
      { crossSectionId: cs.id, reversed: false },
      { crossSectionId: SIDE_SECTION_ID, reversed: false },
    ],
    [0, 0],
  ),
  name: cs.name.replace('主路', '主辅路'),
  speedLimitKmh: cs.speedLimitKmh,
}));

/** 横断面的幅数：组合横断面按幅数，普通横断面是 1。判断幅数增减点（加辅路、去辅路）用。 */
export function combinedPartCount(cs: CrossSection): number {
  const parsed = parseCombinedSectionId(cs.id);
  return parsed ? parsed.parts.length : 1;
}

export function isCombinedSectionId(id: string): boolean {
  return id.startsWith(PREFIX);
}

/** 边缘元素：人行道、绿化分隔带合成相邻两幅之间的绿化带；护栏保持护栏。画线分隔带（路肩）不能当边缘。 */
function isMergeEdge(e: CrossSectionElement | undefined): boolean {
  return e?.kind === 'sidewalk' || (e?.kind === 'median' && e.style === 'green');
}

function isBarrierEdge(e: CrossSectionElement | undefined): boolean {
  return e?.kind === 'median' && e.style === 'barrier';
}

/**
 * 这条路能不能合进组合横断面：支路、次干路、主干路、快速路，两侧最外是人行道、绿化分隔带或护栏，本身不是组合横断面。
 * 快速路只收单幅（护栏边缘）和两侧是绿化分隔带的主路横断面；旧的双向快速路（护栏边缘、双向车道）不收。
 */
export function canCombine(cs: CrossSection): boolean {
  if (CLASS_RANK[cs.roadClass] === undefined || isCombinedSectionId(cs.id)) return false;
  const first = cs.elements[0];
  const last = cs.elements[cs.elements.length - 1];
  const edgeOk = (e: CrossSectionElement | undefined) => isMergeEdge(e) || isBarrierEdge(e);
  if (!edgeOk(first) || !edgeOk(last)) return false;
  if (cs.roadClass === 'expressway' && !isSingleCarriageway(cs) && (isBarrierEdge(first) || isBarrierEdge(last))) return false;
  return true;
}

/** 一组横断面能不能合在一起：都能合（canCombine），且不全是单幅快速路（没有辅路的双幅快速路各自接匝道，不合）。 */
export function canCombineAll(sections: readonly CrossSection[]): boolean {
  return sections.every(canCombine) && !sections.every((cs) => cs.roadClass === 'expressway' && isSingleCarriageway(cs));
}

/** 路口前后的自动合幅用：快速路不自动合进去（合幅要玩家手动做，快速路平交只给建议）。 */
export function canAutoCombine(cs: CrossSection): boolean {
  return canCombine(cs) && cs.roadClass !== 'expressway';
}

/**
 * 组合横断面的 id：各路横断面 id（反向的加 `~r`）与相邻两条之间的红线间距（米）交替，用 `|` 连接。
 * 同样的组合总是得到同一个 id，横断面只注册一次。
 */
export function combinedSectionId(parts: readonly CombinedPart[], gaps: readonly number[]): string {
  const tokens: string[] = [];
  parts.forEach((p, i) => {
    if (i > 0) tokens.push(String(gaps[i - 1]!));
    tokens.push(p.reversed ? `${p.crossSectionId}~r` : p.crossSectionId);
  });
  return PREFIX + tokens.join('|');
}

/** 从 id 读回各路和间距；格式不对或不是 combinedSectionId 的写法（如间距写成 3.0）时返回 null，同一组合只认一个 id。 */
export function parseCombinedSectionId(id: string): { parts: CombinedPart[]; gaps: number[] } | null {
  if (!isCombinedSectionId(id)) return null;
  const tokens = id.slice(PREFIX.length).split('|');
  if (tokens.length % 2 === 0) return null;
  const parts: CombinedPart[] = [];
  const gaps: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (i % 2 === 1) {
      const g = Number(t);
      if (t === '' || !Number.isFinite(g) || g < 0) return null;
      gaps.push(g);
    } else {
      const reversed = t.endsWith('~r');
      const crossSectionId = reversed ? t.slice(0, -2) : t;
      if (crossSectionId === '') return null;
      parts.push({ crossSectionId, reversed });
    }
  }
  return parts.length >= 2 && combinedSectionId(parts, gaps) === id ? { parts, gaps } : null;
}

/**
 * 组合横断面里每个元素属于哪一幅、哪些是相邻两幅之间合出来的分隔带：
 * 各幅的内部元素连续（`owners` 是幅序），幅间分隔带（`separators`）没有归属。
 * 变宽点判断两段组合横断面哪几幅不同、哪几幅直通时用它，与拼横断面是同一份规则。
 */
export interface CombinedElementLayout {
  readonly elements: readonly CrossSectionElement[];
  readonly spans: readonly ElementSpan[];
  /** 第 i 个元素属于哪一幅（0 起，从左到右）；分隔带元素为 null。 */
  readonly owners: readonly (number | null)[];
  /** 第 b 道分隔带（b 幅与 b+1 幅之间）的元素序号。 */
  readonly separators: readonly (readonly number[])[];
}

/**
 * 按组内各路从左到右（面向组合路段 start → end）拼出组合横断面的元素和归属。反向的那条元素镜像；
 * 相邻两条之间，左边那条最右、右边那条最左的边缘元素加上红线间距合成分隔带：人行道和绿化并入绿化带，
 * 护栏保持原宽度、贴在各自那一幅一侧（快速路一侧），中间是绿化带。
 * 有一条找不到、不能合或整组不能合（canCombineAll）时返回 null。
 */
export function combinedElementLayout(
  lookup: (id: string) => CrossSection | undefined,
  parts: readonly CombinedPart[],
  gaps: readonly number[],
): CombinedElementLayout | null {
  if (parts.length < 2 || gaps.length !== parts.length - 1) return null;
  const sections: CrossSection[] = [];
  for (const p of parts) {
    const cs = lookup(p.crossSectionId);
    if (!cs || !canCombine(cs)) return null;
    sections.push(cs);
  }
  if (!canCombineAll(sections)) return null;
  const elements: CrossSectionElement[] = [];
  const owners: (number | null)[] = [];
  const separators: number[][] = [];
  let carry: CrossSectionElement | undefined;
  sections.forEach((cs, i) => {
    const own = parts[i]!.reversed ? mirroredElements(cs.elements) : [...cs.elements];
    if (i > 0) {
      const sep = separator(carry!, own.shift()!, gaps[i - 1]!);
      const at = elements.length;
      separators.push(sep.map((_, k) => at + k));
      for (const e of sep) {
        elements.push(e);
        owners.push(null);
      }
    }
    if (i < sections.length - 1) carry = own.pop()!;
    for (const e of own) {
      elements.push(e);
      owners.push(i);
    }
  });
  return { elements, spans: spansOf(elements), owners, separators };
}

/** 组合横断面的元素按从左到右排位置（与 `elementSpans` 相同：以中心线为 0，最后一个元素的右边缘取 +总宽/2）。 */
function spansOf(elements: readonly CrossSectionElement[]): ElementSpan[] {
  const half = elements.reduce((a, e) => a + e.width, 0) / 2;
  const out: ElementSpan[] = [];
  let x = -half;
  elements.forEach((element, elementIndex) => {
    const right = elementIndex === elements.length - 1 ? half : x + element.width;
    out.push({ elementIndex, element, left: x, right });
    x = right;
  });
  return out;
}

/**
 * 按组内各路从左到右（面向组合路段 start → end）拼出组合横断面。元素见 `combinedElementLayout`。
 * 道路等级取组内最高，限速取组内最低。有一条找不到、不能合或整组不能合（canCombineAll）时返回 null。
 */
export function combineSections(
  lookup: (id: string) => CrossSection | undefined,
  parts: readonly CombinedPart[],
  gaps: readonly number[],
): CrossSection | null {
  const layout = combinedElementLayout(lookup, parts, gaps);
  if (!layout) return null;
  const sections = parts.map((p) => lookup(p.crossSectionId)!);
  const roadClass = sections.reduce((a, cs) => (CLASS_RANK[cs.roadClass]! > CLASS_RANK[a]! ? cs.roadClass : a), sections[0]!.roadClass);
  return {
    id: combinedSectionId(parts, gaps),
    name: `组合 ${parts.length} 条`,
    roadClass,
    elements: layout.elements,
    speedLimitKmh: Math.min(...sections.map((cs) => cs.speedLimitKmh)),
  };
}

/** 相邻两幅之间的分隔带元素：护栏在各自一侧，其余宽度（人行道、绿化边缘、红线间距）合成绿化带。 */
function separator(left: CrossSectionElement, right: CrossSectionElement, gap: number): CrossSectionElement[] {
  const out: CrossSectionElement[] = [];
  if (isBarrierEdge(left)) out.push(left);
  const green = gap + (isBarrierEdge(left) ? 0 : left.width) + (isBarrierEdge(right) ? 0 : right.width);
  if (green > 0) out.push({ kind: 'median', style: 'green', width: green });
  if (isBarrierEdge(right)) out.push(right);
  return out;
}

/**
 * 组里每条路的中线在组合路段上的横向位置（向右为正，面向组合路段 start → end）。
 * 合幅点上这条路的端点偏移：与组合路段同向时等于它，反向时取相反数（偏移按本路段自己的切向量）。
 */
export function partOffsets(lookup: (id: string) => CrossSection | undefined, parts: readonly CombinedPart[], gaps: readonly number[]): number[] {
  const widths = parts.map((p) => totalWidth(lookup(p.crossSectionId)!));
  const total = widths.reduce((a, w) => a + w, 0) + gaps.reduce((a, g) => a + g, 0);
  const out: number[] = [];
  let x = -total / 2;
  widths.forEach((w, i) => {
    out.push(x + w / 2);
    x += w + (gaps[i] ?? 0);
  });
  return out;
}

/** 端点偏移反向（路段与组合路段方向相反时）：0 仍是 0，不变成 -0（存档写成 0，读回后与原值不再逐位相同）。 */
export function oppositeShift(shift: number): number {
  return shift === 0 ? 0 : -shift;
}

/** 横向位置相差不到它（米）算同一处：合幅点上对幅、判断离中线一样近。 */
export const SAME_LATERAL = 0.5;

/**
 * 组合横断面各幅是不是主幅：道路等级最高的一幅里离中线最近的（一样近的都是主幅）；不是组合横断面时为空数组。
 * 主辅路的路口连接按它和单向的辅幅分两侧（docs/design/lanes.md"路口"）。
 */
export function mainPartFlags(lookup: (id: string) => CrossSection | undefined, crossSectionId: string): boolean[] {
  const parsed = parseCombinedSectionId(crossSectionId);
  if (!parsed) return [];
  const offsets = partOffsets(lookup, parsed.parts, parsed.gaps);
  const ranks = parsed.parts.map((p) => CLASS_RANK[lookup(p.crossSectionId)!.roadClass] ?? 0);
  const top = Math.max(...ranks);
  const center = (offsets[0]! + offsets[offsets.length - 1]!) / 2;
  const near = Math.min(...offsets.filter((_, i) => ranks[i] === top).map((o) => Math.abs(o - center)));
  return offsets.map((o, i) => ranks[i] === top && Math.abs(Math.abs(o - center) - near) < SAME_LATERAL);
}
