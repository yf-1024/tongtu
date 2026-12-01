import { isCombinedSectionId, parseCombinedSectionId } from './combinedSection';
import { laneInfos } from './crossSections';
import type { NetworkView, ReadonlyRoadSegment } from './view';

/**
 * 组合路段各幅生效的限速（km/h，从左到右）：partSpeedsKmh，没有时取路段单独设的限速，再没有取这一幅自己横断面预设的限速。
 * 不是组合路段时返回 null。
 */
export function partSpeedsOf(view: NetworkView, seg: ReadonlyRoadSegment): number[] | null {
  if (!isCombinedSectionId(seg.crossSectionId)) return null;
  const parsed = parseCombinedSectionId(seg.crossSectionId);
  if (!parsed) return null;
  return parsed.parts.map((p, i) => seg.partSpeedsKmh?.[i] ?? seg.speedLimitKmh ?? view.getCrossSection(p.crossSectionId)!.speedLimitKmh);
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

/** 路段生效的限速（km/h）：路段单独设的限速，没有时取横断面预设的；组合路段取各幅里最低的。 */
export function speedOf(view: NetworkView, seg: ReadonlyRoadSegment): number {
  const parts = partSpeedsOf(view, seg);
  if (parts) return Math.min(...parts);
  return seg.speedLimitKmh ?? view.getCrossSection(seg.crossSectionId)!.speedLimitKmh;
}
