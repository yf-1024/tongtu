import type { SegmentId } from '../core/network/types';
import { type Direction, directionAggregates, round } from './laneStats';
import { got } from './simBackend';
import type { ApiWorld } from './types';

export interface SegmentDirectionStats {
  readonly direction: Direction;
  readonly lanes: number;
  /** 流量（辆/小时，滑动平均）：各车道流量之和。 */
  readonly flowPerHour: number;
  /** 平均车速（m/s，滑动平均）和车速比（÷ 限速）；没有观测为 null。 */
  readonly speedMps: number | null;
  readonly speedRatio: number | null;
  /** 现在在这个方向车道上的车数，和其中车速低于 1 m/s 的车数。 */
  readonly vehicles: number;
  readonly queued: number;
  /** 剩余路线经过这个方向的机动车数（不一定已在这条路上）。 */
  readonly routedVehicles: number;
  /** 这些车按起终点（出入口或门）分组，前 5 组。 */
  readonly groups: readonly {
    /** 出入口节点 id；那一端是门时为 -1。 */
    readonly originNode: number;
    readonly destNode: number;
    /** 门 id；那一端不是门时为 -1。 */
    readonly originDoor: number;
    readonly destDoor: number;
    readonly count: number;
    /** 组里一辆车的整条路线（含已走过的部分）。 */
    readonly route: readonly { readonly segment: SegmentId; readonly direction: Direction }[];
  }[];
}

export interface SegmentRunStats {
  readonly time: number;
  /** 当前路网上的机动车总数，算占比用。 */
  readonly totalVehicles: number;
  readonly directions: readonly SegmentDirectionStats[];
}

export async function segmentRunStats(world: ApiWorld, id: SegmentId, time: number): Promise<SegmentRunStats> {
  const sim = world.sim!;
  const [data, use] = [got(await sim.lanes(), '车道'), got(await sim.roadUse(id), '路段用车')];
  return {
    time,
    totalVehicles: use.totalVehicles,
    directions: directionAggregates(data, id).map((d) => {
      const code = d.direction === 'forward' ? 0 : 1;
      const used = use.directions.find((u) => u.direction === code);
      return {
        direction: d.direction,
        lanes: d.lanes,
        flowPerHour: round(d.flow, 1),
        speedMps: d.speed === null ? null : round(d.speed),
        speedRatio: d.speedRatio === null ? null : round(d.speedRatio, 3),
        vehicles: d.vehicles,
        queued: d.queued,
        routedVehicles: used?.count ?? 0,
        groups: (used?.groups ?? []).map((g) => ({
          originNode: g.originNode,
          destNode: g.destNode,
          originDoor: g.originDoor,
          destDoor: g.destDoor,
          count: g.count,
          route: g.route.map((r) => ({ segment: r.segment, direction: r.direction === 0 ? ('forward' as const) : ('backward' as const) })),
        })),
      };
    }),
  };
}
