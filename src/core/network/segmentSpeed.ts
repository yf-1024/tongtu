import { isCombinedSectionId, parseCombinedSectionId } from './combinedSection';
import { laneInfos } from './crossSections';
import type { CrossSection, CrossSectionElement, RoadClass, RoadSegment } from './types';
import type { NetworkView, ReadonlyRoadSegment } from './view';

/**
 * 组合路段各幅生效的限速（km/h，从左到右）：partSpeedsKmh，没有时取路段单独设的限速，再没有取这一幅自己横断面预设的限速。
 * 不是组合路段时返回 null。
 */
export function partSpeedsOf(view: NetworkView, seg: ReadonlyRoadSegment): number[] | null {
  if (!isCombinedSectionId(seg.crossSectionId)) return null;
  const parsed = parseCombinedSectionId(seg.crossSectionId);
  if (!parsed) return null;
  return parsed.parts.map((p, i) => {
    if (seg.partSpeedsKmh?.[i] !== undefined) return seg.partSpeedsKmh[i]!;
    if (seg.speedLimitKmh !== undefined) return seg.speedLimitKmh;
    return classSpeedOf(view, p.crossSectionId) ?? view.getCrossSection(p.crossSectionId)!.speedLimitKmh;
  });
}

/** 批量规则里这个道路等级的默认限速；没设时为 undefined（按横断面预设）。 */
function classSpeedOf(view: NetworkView, crossSectionId: string): number | undefined {
  const cls = view.getCrossSection(crossSectionId)?.roadClass;
  return cls === undefined ? undefined : view.rules.classSpeedsKmh?.[cls];
}

/** 组合路段每条车道属于第几幅（车道号 → 幅序）。 */
export function partOfLane(view: NetworkView, seg: ReadonlyRoadSegment): number[] | null {
  const parsed = parseCombinedSectionId(seg.crossSectionId);
  if (!parsed) return null;
  const out: number[] = [];
  parsed.parts.forEach((p, i) => {
    for (let k = laneInfos(view.getCrossSection(p.crossSectionId)!).length; k > 0; k--) out.push(i);
  });
  return out;
}

/** 组合路段每条基本车道所在幅的道路等级（车道号 → 等级）。不是组合路段时返回 null；附加车道、展宽车道的号超出范围，取不到时用 laneRoadClass 回退。 */
export function laneRoadClassesOf(view: NetworkView, seg: ReadonlyRoadSegment): RoadClass[] | null {
  const parsed = parseCombinedSectionId(seg.crossSectionId);
  if (!parsed) return null;
  const out: RoadClass[] = [];
  for (const p of parsed.parts) {
    const cs = view.getCrossSection(p.crossSectionId)!;
    for (let k = laneInfos(cs).length; k > 0; k--) out.push(cs.roadClass);
  }
  return out;
}

/** 一条车道的道路等级：组合路段取它所在幅的，别处（含超出基本车道的附加车道）取横断面的。 */
export function laneRoadClass(classes: readonly RoadClass[] | null, cs: CrossSection, laneIndex: number): RoadClass {
  return classes?.[laneIndex] ?? cs.roadClass;
}

/** 路段生效的限速（km/h）：路段单独设的限速，没有时取这一等级在批量规则里的默认限速，再没有取横断面预设的；组合路段取各幅里最低的。 */
export function speedOf(view: NetworkView, seg: ReadonlyRoadSegment): number {
  const parts = partSpeedsOf(view, seg);
  if (parts) return Math.min(...parts);
  return seg.speedLimitKmh ?? classSpeedOf(view, seg.crossSectionId) ?? view.getCrossSection(seg.crossSectionId)!.speedLimitKmh;
}

/** 组合路段各幅的限行掩码（从左到右）：partBannedVehicleTypes，没有时每幅取 bannedVehicleTypes（没有为 0）。不是组合路段时返回 null。 */
export function partBansOf(seg: ReadonlyRoadSegment): number[] | null {
  const parsed = parseCombinedSectionId(seg.crossSectionId);
  if (!parsed) return null;
  return parsed.parts.map((_, i) => seg.partBannedVehicleTypes?.[i] ?? seg.bannedVehicleTypes ?? 0);
}

/** 组合路段各幅是否整段禁止变道（从左到右）：partNoLaneChange，没有时每幅取 noLaneChange。不是组合路段时返回 null。 */
export function partNoLaneChangeOf(seg: ReadonlyRoadSegment): boolean[] | null {
  const parsed = parseCombinedSectionId(seg.crossSectionId);
  if (!parsed) return null;
  return parsed.parts.map((_, i) => seg.partNoLaneChange?.[i] ?? seg.noLaneChange === true);
}

/** 把各幅限行 bans 存进组合路段 seg：各幅相同时存成 bannedVehicleTypes（0 不存），不同时存 partBannedVehicleTypes。 */
export function storePartBans(seg: RoadSegment, bans: readonly number[]): void {
  delete seg.bannedVehicleTypes;
  delete seg.partBannedVehicleTypes;
  if (bans.every((b) => b === bans[0])) {
    if (bans[0] !== 0) seg.bannedVehicleTypes = bans[0]!;
  } else seg.partBannedVehicleTypes = [...bans];
}

/** 把各幅禁止变道 flags 存进组合路段 seg：各幅相同时存成 noLaneChange（false 不存），不同时存 partNoLaneChange。 */
export function storePartNoLaneChange(seg: RoadSegment, flags: readonly boolean[]): void {
  delete seg.noLaneChange;
  delete seg.partNoLaneChange;
  if (flags.every((f) => f === flags[0])) {
    if (flags[0]) seg.noLaneChange = true;
  } else seg.partNoLaneChange = [...flags];
}

/**
 * 组合横断面 crossSectionId 的每个元素属于第几幅（元素序号 → 幅序）；两幅之间合成的分隔带为 -1。
 * 相邻两幅的边缘元素合成了分隔带：中间的幅两侧各少一个元素，两头的幅只少靠里的一个。
 */
export function partOfElement(view: NetworkView, crossSectionId: string): number[] | null {
  const parsed = parseCombinedSectionId(crossSectionId);
  if (!parsed) return null;
  const out: number[] = [];
  parsed.parts.forEach((part, i) => {
    if (i > 0) out.push(-1);
    const n = view.getCrossSection(part.crossSectionId)!.elements.length - (i > 0 ? 1 : 0) - (i < parsed.parts.length - 1 ? 1 : 0);
    for (let k = 0; k < n; k++) out.push(i);
  });
  return out;
}

/** 组合横断面 crossSectionId 里 flags 为 true 的各幅的元素对象。 */
export function partElements(view: NetworkView, crossSectionId: string, flags: readonly boolean[]): Set<CrossSectionElement> {
  const owner = partOfElement(view, crossSectionId)!;
  const elements = view.getCrossSection(crossSectionId)!.elements;
  return new Set(elements.filter((_, i) => owner[i]! >= 0 && flags[owner[i]!]));
}
