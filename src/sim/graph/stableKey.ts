import type { LaneRef, NodeId } from '../../core/network/types';

// 稳定键：路网修改后按它把车辆映射回新图，所以只能由 id 和车道号组成，不能含边编号。

export function laneKey(lane: LaneRef): string {
  return `s${lane.segment}:${lane.laneIndex}`;
}

export function connectionKey(node: NodeId, from: LaneRef, to: LaneRef): string {
  return `j${node}:${from.segment}:${from.laneIndex}>${to.segment}:${to.laneIndex}`;
}
