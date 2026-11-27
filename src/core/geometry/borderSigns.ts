import { type MapSide, mapSideAt } from '../mapBounds';
import { isMotorUse, laneInfos } from '../network/crossSections';
import type { NodeId, RoadClass, SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';

// 对外出入口的指路牌（docs/modules/junction-signs.md"对外出入口指路牌"）：地图边界上的断头前，
// 驶向边界的车道一侧路边立一块，写去往的方向（"往北"等）。这里只算立在哪条路段的哪个弧长、朝哪个方向行驶。

/** 指路牌离边界的距离（米）；路段不够长时取路段中点。 */
export const BORDER_SIGN_DISTANCE = 100;

export interface BorderSign {
  readonly side: MapSide;
  readonly roadClass: RoadClass;
  readonly segmentId: SegmentId;
  /** 在路段曲线上的弧长（从 start 节点算起）。 */
  readonly station: number;
  /** 车辆经过这里的行驶方向（沿路段方向为 forward）。 */
  readonly direction: 'forward' | 'backward';
}

export function borderSigns(view: NetworkView, nodeIds: readonly NodeId[]): BorderSign[] {
  const out: BorderSign[] = [];
  for (const id of nodeIds) {
    const node = view.getNode(id)!;
    if (node.segments.length !== 1) continue;
    const side = mapSideAt(node.position);
    if (!side) continue;
    const seg = view.getSegment(node.segments[0]!)!;
    const cs = view.getCrossSection(seg.crossSectionId)!;
    // 驶向这个节点的方向：节点是终点时沿路段方向
    const direction = seg.end === id ? 'forward' : 'backward';
    if (!laneInfos(cs).some((l) => l.direction === direction && isMotorUse(l.use))) continue;
    const length = view.getCurve(seg.id)!.length;
    const d = Math.min(BORDER_SIGN_DISTANCE, length / 2);
    out.push({ side, roadClass: cs.roadClass, segmentId: seg.id, station: direction === 'forward' ? length - d : d, direction });
  }
  return out;
}
