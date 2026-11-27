import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import { CONFLICT_CROSSING, EDGE_LANE } from '../graph/types';
import type { EngineState } from './state';
import { FLAG_ROUTE_INVALID } from './vehicles';
import { staggerRelief } from './biking/zoneStagger';

// 不变量检查（docs/modules/vehicles.md"调试不变量"）：同一条边上不重叠、交叉冲突点不同时被两辆车占用、
// 车速合法、所在边与路线一致、不越过车道尽头。只计数不抛错，测试断言计数为 0；config.debugInvariants 打开时每步检查。

export interface InvariantReport {
  /** 同一条边上车头越过前车车尾的次数。 */
  overlaps: number;
  /** 两辆车同时占着同一个交叉冲突点的次数（车身 [车头 − 车长, 车头] 覆盖冲突点）。 */
  conflictOccupied: number;
  /** 车速超过期望速度（边限速 × 个体系数）的次数。 */
  overSpeed: number;
  /** 车速为负或不是有限数的次数。 */
  negativeSpeed: number;
  /** 所在车道边不属于路线游标指向的有向路段的次数（路线作废的车不检查）。 */
  offRoute: number;
  /** 车头越过所在边的车道尽头（edgeLaneEnd）的次数。 */
  laneEndCrossed: number;
  /** 观测到的最大车速与所在边限速之比。 */
  maxSpeedRatio: number;
  /** 车速超过期望速度的最大值（m/s）。 */
  maxOverSpeed: number;
}

export function newReport(): InvariantReport {
  return { overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0, laneEndCrossed: 0, maxSpeedRatio: 0, maxOverSpeed: 0 };
}

export function violationCount(r: InvariantReport): number {
  return r.overlaps + r.conflictOccupied + r.overSpeed + r.negativeSpeed + r.offRoute + r.laneEndCrossed;
}

export function checkInvariants(st: EngineState, report: InvariantReport): void {
  const { g, rg, store, lists, pool } = st;
  for (let e = 0; e < g.edgeCount; e++) {
    let prev = -1;
    for (let v = lists.rear[e]!; v !== -1; v = store.ahead[v]!) {
      if (store.edge[v] !== e) throw new Error(`车辆 ${v} 在边 ${e} 的列表里，但记录的边是 ${store.edge[v]}`);
      if (prev !== -1) {
        if (store.s[prev]! > store.s[v]!) throw new Error(`边 ${e} 的列表没有按弧长排序`);
        if (store.s[prev]! > store.s[v]! - store.length[v]! + staggerRelief(store.zoneOffset, store.length, prev, v) + 1e-9) report.overlaps++;
      }
      prev = v;
    }
  }
  for (let k = 0; k < g.conflictCount; k++) {
    if (g.conflictKind[k] !== CONFLICT_CROSSING) continue;
    const a = g.conflictA[k]!;
    const b = g.conflictB[k]!;
    if (covered(st, a, g.conflictSA[k]!) && covered(st, b, g.conflictSB[k]!)) report.conflictOccupied++;
  }
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1) continue;
    const e = store.edge[v]!;
    const speed = store.v[v]!;
    if (!(speed >= 0) || !Number.isFinite(speed)) report.negativeSpeed++;
    if (store.s[v]! > g.edgeLaneEnd[e]! + 1e-9) report.laneEndCrossed++;
    const over = speed - store.desiredSpeedOn(g, v, e);
    if (over > 1e-9) report.overSpeed++;
    report.maxOverSpeed = Math.max(report.maxOverSpeed, over);
    report.maxSpeedRatio = Math.max(report.maxSpeedRatio, speed / g.edgeSpeed[e]!);
    if ((store.flags[v]! & FLAG_ROUTE_INVALID) === 0) {
      const lane = g.edgeKind[e] === EDGE_LANE ? e : g.edgeOutLane[e]!;
      // 自行车的路线是车道边的序列（biking/bikeRoutes.ts），机动车的是有向路段的序列
      const want = store.type[v] === VEHICLE_BIKE ? g.edgeFirstColumn[lane] : rg.edgeDs[lane];
      if (pool.get(store.routeStart[v]!, store.cursor[v]!) !== want) report.offRoute++;
    }
  }
}

/** 连接边 e 上弧长 p 处是否有车身覆盖：在 e 上的车，或车尾还在 e 末端、车头已驶上出口车道的车。 */
function covered(st: EngineState, e: number, p: number): boolean {
  const { g, store, lists } = st;
  for (let v = lists.rear[e]!; v !== -1; v = store.ahead[v]!) {
    const s = store.s[v]!;
    if (s >= p && s - store.length[v]! <= p) return true;
  }
  const out = g.edgeOutLane[e]!;
  for (let v = lists.rear[out]!; v !== -1; v = store.ahead[v]!) {
    const s = store.s[v]!;
    if (store.tailEdge[v] === e && g.edgeLength[e]! + s - g.edgeEntryS[e]! - store.length[v]! <= p) return true;
  }
  return false;
}
