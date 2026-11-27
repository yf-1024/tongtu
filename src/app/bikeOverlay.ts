import type { Vec3 } from '../core/math/types';
import { BIKE_TYPES } from '../core/vehicleTypes';
import type { DebugCurve } from '../render/DebugCurveOverlay';
import { EDGE_LANE, type LaneGraph } from '../sim/graph/types';

// ?overlay=bikes：画出车道图里自行车能走的边（docs/modules/sim-graph.md"自行车边"）。

/** 非机动车道边：绿；自行车连接边：橙；混行车道和混行车道之间的连接边：品红。 */
export const BIKE_OVERLAY_COLORS = { lane: 0x2ecc71, connection: 0xff9f1c, mixed: 0xff4fd8 } as const;

/** 车道图里自行车能走的边，换成调试叠加层的曲线。要在车道图转移给 Worker 之前调用。 */
export function bikeOverlayCurves(g: LaneGraph): DebugCurve[] {
  const out: DebugCurve[] = [];
  for (let e = 0; e < g.edgeCount; e++) {
    if ((g.edgeVehicleTypes[e]! & BIKE_TYPES) === 0) continue;
    const color = e < g.bikeEdgeStart ? BIKE_OVERLAY_COLORS.mixed : g.edgeKind[e] === EDGE_LANE ? BIKE_OVERLAY_COLORS.lane : BIKE_OVERLAY_COLORS.connection;
    const points: Vec3[] = [];
    for (let p = g.pointStart[e]!; p < g.pointStart[e + 1]!; p++) points.push({ x: g.points[p * 3]!, y: g.points[p * 3 + 1]!, z: g.points[p * 3 + 2]! });
    out.push({ points, color });
  }
  return out;
}
