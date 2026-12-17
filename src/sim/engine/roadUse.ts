import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import type { EngineState } from './state';

// 一条路段被哪些车使用（docs/modules/sim-engine.md"路段用车与路口统计"）。只读引擎状态，不改变模拟。

/** 每个方向最多返回的起终点组数。 */
export const ROAD_USE_GROUPS = 5;

/** 路线经过该路段的一组车：同起点、同终点（出入口或门）。 */
export interface RoadUseGroup {
  /** 起点、终点出入口的节点 id；那一端是门、或起点出入口已被删掉时为 -1。 */
  readonly originNode: number;
  readonly destNode: number;
  /** 起点、终点门的 id；那一端不是门时为 -1。 */
  readonly originDoor: number;
  readonly destDoor: number;
  readonly count: number;
  /** 组里一辆车的整条路线（含已走过的部分），按行驶顺序的路段 id 和方向（0 从 start 到 end，1 反向）。 */
  readonly route: readonly { readonly segment: number; readonly direction: number }[];
}

export interface RoadUseDirection {
  /** 0 从 start 到 end，1 反向。 */
  readonly direction: number;
  /** 剩余路线经过该方向的机动车数。 */
  readonly count: number;
  /** 按车数从多到少，最多 ROAD_USE_GROUPS 组。 */
  readonly groups: readonly RoadUseGroup[];
}

export interface RoadUse {
  readonly segment: number;
  /** 当前路网上的机动车总数，用来算占比。 */
  readonly totalVehicles: number;
  readonly directions: readonly RoadUseDirection[];
}

export function roadUse(st: EngineState, segment: number): RoadUse {
  const { store, pool, rg, gateways } = st;
  const total = [0, 0];
  const groups = [new Map<string, { count: number; slot: number }>(), new Map<string, { count: number; slot: number }>()];
  let vehicles = 0;
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1 || store.type[v] === VEHICLE_BIKE) continue;
    vehicles++;
    const start = store.routeStart[v]!;
    let seen = 0;
    for (let i = store.cursor[v]!; i < store.routeLength[v]!; i++) {
      const d = pool.get(start, i);
      if (rg.dsSegment[d] !== segment) continue;
      const dir = rg.dsDirection[d]!;
      if (seen & (1 << dir)) continue;
      seen |= 1 << dir;
      total[dir]!++;
      const key = `${store.origin[v]!},${store.dest[v]!},${store.originDoor[v]!},${store.destDoor[v]!}`;
      const g = groups[dir]!.get(key);
      if (g) g.count++;
      else groups[dir]!.set(key, { count: 1, slot: v });
    }
  }
  const directions: RoadUseDirection[] = [];
  for (let dir = 0; dir < 2; dir++) {
    if (total[dir] === 0) continue;
    const top = [...groups[dir]!.values()].sort((a, b) => b.count - a.count || a.slot - b.slot).slice(0, ROAD_USE_GROUPS);
    directions.push({
      direction: dir,
      count: total[dir]!,
      groups: top.map(({ count, slot }) => {
        const origin = store.origin[slot]!;
        const route: { segment: number; direction: number }[] = [];
        const start = store.routeStart[slot]!;
        for (let i = 0; i < store.routeLength[slot]!; i++) {
          const d = pool.get(start, i);
          route.push({ segment: rg.dsSegment[d]!, direction: rg.dsDirection[d]! });
        }
        return {
          originNode: origin >= 0 ? gateways.node[origin]! : -1,
          destNode: store.dest[slot]! >= 0 ? gateways.node[store.dest[slot]!]! : -1,
          originDoor: store.originDoor[slot]!,
          destDoor: store.destDoor[slot]!,
          count,
          route,
        };
      }),
    });
  }
  return { segment, totalVehicles: vehicles, directions };
}
