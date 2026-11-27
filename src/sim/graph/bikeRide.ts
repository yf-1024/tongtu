import { EDGE_CONNECTION, type LaneGraph, TURN_UTURN } from './types';

// 自行车掉头：沿本路段的人行横道带骑到对向的非机动车道（docs/modules/bikes.md"横道掉头"）。
// 车道图里它是一条自行车连接边：转向为掉头，进口车道和出口车道在同一路段。机动车的掉头连接边在 bikeEdgeStart 之前，不会混淆。

/** 骑车过横道的速度（m/s）：连接边的限速按它定。慢骑，介于步行和正常骑行之间。 */
export const BIKE_RIDE_SPEED = 3;

/** 连接边 e 是不是自行车沿横道掉头的连接边。 */
export function isBikeRide(g: LaneGraph, e: number): boolean {
  return (
    e >= g.bikeEdgeStart &&
    g.edgeKind[e] === EDGE_CONNECTION &&
    g.edgeTurn[e] === TURN_UTURN &&
    g.edgeSegment[g.edgeInLane[e]!] === g.edgeSegment[g.edgeOutLane[e]!]
  );
}
