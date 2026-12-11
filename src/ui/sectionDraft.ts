import { CELL_SIZE } from '../core/units';
import { isMotorUse, isWholeCells, laneInfos, totalWidth } from '../core/network/crossSections';
import type { CrossSection, CrossSectionElement, LaneDirection, MedianStyle, RoadClass } from '../core/network/types';

// 横断面编辑器里正在编辑的草稿和对它的操作（docs/modules/cross-sections.md"自定义横断面"）。都是纯函数，不改传入的草稿。

export interface SectionDraft {
  readonly name: string;
  readonly roadClass: RoadClass;
  readonly speedLimitKmh: number;
  readonly elements: readonly CrossSectionElement[];
}

/** 元件库里的元件。 */
export type PartKind = 'car' | 'bus' | 'bike' | 'sidewalk' | MedianStyle;

export interface PartInfo {
  readonly kind: PartKind;
  readonly label: string;
  readonly title: string;
  /** 新加元件的默认宽度（米）。 */
  readonly width: number;
}

export const PARTS: readonly PartInfo[] = [
  { kind: 'car', label: '机动车道', title: '机动车道，默认 3.5 m', width: 3.5 },
  { kind: 'bus', label: '公交专用道', title: '公交专用道，默认 3.5 m。暂不限行：模拟里和机动车道一样，只是路面画成红色', width: 3.5 },
  { kind: 'bike', label: '非机动车道', title: '自行车道，默认 2.5 m', width: 2.5 },
  { kind: 'sidewalk', label: '人行道', title: '人行道，只能放在最外侧，默认 2 m', width: 2 },
  { kind: 'green', label: '绿化带', title: '绿化分隔带，默认 1.5 m', width: 1.5 },
  { kind: 'barrier', label: '护栏', title: '护栏分隔，默认 0.5 m', width: 0.5 },
  { kind: 'paint', label: '路缘带', title: '路缘带（标线隔离的铺装），默认 0.25 m', width: 0.25 },
];

/** 宽度调整一次的步长（米）、最小和最大值。 */
export const WIDTH_STEP = 0.25;
export const MIN_ELEMENT_WIDTH = 0.25;
export const MAX_ELEMENT_WIDTH = 24;

const round = (x: number) => Math.round(x * 100) / 100;

/** 元素的种类名，用在属性区标题和检查列表里。 */
export function elementName(e: CrossSectionElement): string {
  if (e.kind === 'sidewalk') return '人行道';
  if (e.kind === 'median') return e.style === 'green' ? '绿化带' : e.style === 'barrier' ? '护栏' : '路缘带';
  return e.use === 'bike' ? '非机动车道' : e.use === 'bus' ? '公交专用道' : '机动车道';
}

export function partKindOf(e: CrossSectionElement): PartKind {
  if (e.kind === 'sidewalk') return 'sidewalk';
  if (e.kind === 'median') return e.style;
  return e.use;
}

/** 新元件。车道的方向由调用方给。 */
export function makeElement(kind: PartKind, direction: LaneDirection): CrossSectionElement {
  const width = partWidth(kind);
  if (kind === 'sidewalk') return { kind: 'sidewalk', width };
  if (kind === 'car' || kind === 'bus' || kind === 'bike') return { kind: 'lane', direction, use: kind, width };
  return { kind: 'median', style: kind, width };
}

function partWidth(kind: PartKind): number {
  return PARTS.find((p) => p.kind === kind)!.width;
}

/**
 * 在 index 位置插入新元件（原来 index 及之后的右移）。新车道的方向取它左边最近一条车道的方向，
 * 左边没有车道时为正向；调用方给了 direction 时用它。
 */
export function insertPart(draft: SectionDraft, index: number, kind: PartKind, direction?: LaneDirection): SectionDraft {
  const left = direction === undefined ? draft.elements.slice(0, index).reverse().find((e) => e.kind === 'lane') : undefined;
  const laneDirection = direction ?? (left?.kind === 'lane' ? left.direction : 'forward');
  const elements = [...draft.elements];
  elements.splice(index, 0, makeElement(kind, laneDirection));
  return { ...draft, elements };
}

/** 没选中元素时可按类型插入的元件；人行道要和已有的人行道合并，单独处理。 */
export type InsertableKind = Exclude<PartKind, 'sidewalk'>;

/** 新元件插入的位置；只有车道用得着方向。 */
export interface InsertSpot {
  readonly index: number;
  readonly direction?: LaneDirection;
}

function trailingSidewalkStart(els: readonly CrossSectionElement[]): number {
  return els.findLastIndex((e) => e.kind !== 'sidewalk') + 1;
}

/**
 * 没选中元素时车道和分隔带插在哪里。车道放在同向车道的最外侧（正向在右、反向在左）；
 * 同向没有同类车道时，机动车道贴内侧、非机动车道贴外侧。分隔带双向时放在两向车道之间，单向时放在车道外侧。
 */
export function insertSpot(draft: SectionDraft, kind: InsertableKind): InsertSpot {
  const els = draft.elements;
  if (kind === 'car' || kind === 'bus' || kind === 'bike') {
    const lanes = laneInfos(toCrossSection(draft, 'draft'));
    const direction: LaneDirection = lanes.some((l) => l.direction === 'forward') ? 'forward' : 'backward';
    const inDir = lanes.filter((l) => l.direction === direction);
    if (inDir.length === 0) return { index: trailingSidewalkStart(els) };
    const inGroup = inDir.filter((l) => (kind === 'bike' ? l.use === 'bike' : isMotorUse(l.use)));
    if (inGroup.length > 0) {
      const outer = direction === 'forward' ? inGroup.at(-1)! : inGroup[0]!;
      return { index: direction === 'forward' ? outer.elementIndex + 1 : outer.elementIndex, direction };
    }
    const outer = direction === 'forward' ? inDir.at(-1)! : inDir[0]!;
    const inner = direction === 'forward' ? inDir[0]! : inDir.at(-1)!;
    if (kind === 'bike') return { index: direction === 'forward' ? outer.elementIndex + 1 : outer.elementIndex, direction };
    return { index: direction === 'forward' ? inner.elementIndex : inner.elementIndex + 1, direction };
  }

  const hasForward = els.some((e) => e.kind === 'lane' && e.direction === 'forward');
  const hasBackward = els.some((e) => e.kind === 'lane' && e.direction === 'backward');
  if (hasForward && hasBackward) return { index: els.findIndex((e) => e.kind === 'lane' && e.direction === 'forward') };
  if (hasForward) return { index: els.findLastIndex((e) => e.kind === 'lane' && e.direction === 'forward') + 1 };
  if (hasBackward) return { index: els.findIndex((e) => e.kind === 'lane' && e.direction === 'backward') };
  return { index: trailingSidewalkStart(els) };
}

/**
 * 没选中元素时加一个元件。人行道加到最右侧；右端已经有人行道时加宽那一段：
 * 路口、弯道和行人图都只认最外侧的一段人行道，相邻两段会被当成整条的一部分而算错位置。
 */
export function insertNewPart(draft: SectionDraft, kind: PartKind): { draft: SectionDraft; index: number } {
  if (kind === 'sidewalk') {
    const last = draft.elements.length - 1;
    const edge = draft.elements[last];
    if (edge?.kind === 'sidewalk') {
      const width = Math.min(MAX_ELEMENT_WIDTH, round(edge.width + partWidth('sidewalk')));
      return { draft: patchElement(draft, last, { width }), index: last };
    }
    return { draft: insertPart(draft, draft.elements.length, 'sidewalk'), index: draft.elements.length };
  }
  const spot = insertSpot(draft, kind);
  return { draft: insertPart(draft, spot.index, kind, spot.direction), index: spot.index };
}

export function removeElement(draft: SectionDraft, index: number): SectionDraft {
  return { ...draft, elements: draft.elements.filter((_, i) => i !== index) };
}

/** 把 index 处的元素向左（-1）或向右（1）挪一格；已在边上时不动。 */
export function moveElement(draft: SectionDraft, index: number, step: -1 | 1): SectionDraft {
  const to = index + step;
  if (to < 0 || to >= draft.elements.length) return draft;
  const elements = [...draft.elements];
  [elements[index], elements[to]] = [elements[to]!, elements[index]!];
  return { ...draft, elements };
}

export function patchElement(draft: SectionDraft, index: number, patch: Partial<CrossSectionElement>): SectionDraft {
  return { ...draft, elements: draft.elements.map((e, i) => (i === index ? ({ ...e, ...patch } as CrossSectionElement) : e)) };
}

/** 宽度加减一步，限制在 [MIN_ELEMENT_WIDTH, MAX_ELEMENT_WIDTH]。 */
export function stepWidth(draft: SectionDraft, index: number, sign: -1 | 1): SectionDraft {
  const e = draft.elements[index]!;
  const width = Math.min(MAX_ELEMENT_WIDTH, Math.max(MIN_ELEMENT_WIDTH, round(e.width + sign * WIDTH_STEP)));
  return patchElement(draft, index, { width });
}

/** 红线宽度补到下一个整格：加宽 index 处的元素。已经是整格时不动。 */
export function padToWholeCell(draft: SectionDraft, index: number): SectionDraft {
  const cs = toCrossSection(draft, 'draft');
  if (isWholeCells(totalWidth(cs))) return draft;
  const up = Math.ceil(totalWidth(cs) / CELL_SIZE - 1e-9) * CELL_SIZE;
  const e = draft.elements[index]!;
  return patchElement(draft, index, { width: round(e.width + (up - totalWidth(cs))) });
}

/** 补到整格时默认加宽的元素：最宽的非车道元素，没有时最宽的元素。 */
export function padTarget(draft: SectionDraft): number {
  let best = -1;
  draft.elements.forEach((e, i) => {
    if (e.kind === 'lane') return;
    if (best < 0 || e.width > draft.elements[best]!.width) best = i;
  });
  if (best >= 0) return best;
  return draft.elements.reduce((b, e, i) => (e.width > draft.elements[b]!.width ? i : b), 0);
}

export function toCrossSection(draft: SectionDraft, id: string): CrossSection {
  return { id, name: draft.name.trim() || '未命名预设', roadClass: draft.roadClass, speedLimitKmh: draft.speedLimitKmh, elements: draft.elements };
}
