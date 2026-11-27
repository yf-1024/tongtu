import type { NetworkView, ReadonlyRoadSegment } from './view';

/** 路段生效的限速（km/h）：路段单独设的限速，没有时取横断面预设的。 */
export function speedOf(view: NetworkView, seg: ReadonlyRoadSegment): number {
  return seg.speedLimitKmh ?? view.getCrossSection(seg.crossSectionId)!.speedLimitKmh;
}
