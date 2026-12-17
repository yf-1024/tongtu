import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import { EDGE_CONNECTION, type LaneGraph, TURN_UTURN } from '../graph/types';
import { idmAcceleration } from './idm';
import { leftLeaderCap } from './laneChange/keepRight';
import { KEEP_CLEAR_DECEL } from './leader';
import { idmFor } from './laneChange/neighbors';
import type { Rerouter } from './routing/rerouter';
import type { EngineState } from './state';
import { minGapOf } from './junction/holds';
import { FLAG_ROUTE_INVALID } from './vehicles';
import { staggerRelief } from './biking/zoneStagger';

// 一步内的车辆运动（docs/modules/sim-engine.md"一步内的运动"）：先变道，再做路口的放行判定，然后用这一步开始时的位置算出所有车的加速度，
// 统一积分，然后处理驶过边终点的车，最后做防重叠检查。车辆按槽位顺序处理，结果只取决于状态和种子。

/** 快速路主线换主线的软下限在车速低于它时不再压住加速度（几乎停住的车要能重新起步）。 */
const MERGE_RESTART_SPEED = 1;

export function moveVehicles(st: EngineState, rerouter: Rerouter, dt: number): void {
  st.laneChanger.update(dt);
  st.signals.update(st.time);
  st.walking?.update(st.time);
  st.pedestrians?.update(st);
  st.junctions.update(dt);
  st.junctions.holds.updateOffsets(dt);
  computeAccelerations(st, dt);
  integrate(st, rerouter, dt);
  crossEdges(st, rerouter);
  preventOverlap(st);
}

function computeAccelerations(st: EngineState, dt: number): void {
  const { g, store, leader, config: c } = st;
  const ramp = st.laneChanger.ramp;
  const soft = ramp.softCount > 0;
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1) continue;
    const e = store.edge[v]!;
    const speed = store.v[v]!;
    leader.find(v, e, store.s[v]!, store.cursor[v]!, st.leaderRange(v), store.ahead[v]!);
    let gap = leader.gap;
    let leaderSpeed = leader.leaderSpeed;
    st.guard.compute(v);
    if (st.guard.gap < gap) {
      gap = st.guard.gap;
      leaderSpeed = st.guard.speed;
    }
    let v0 = store.desiredSpeedOn(g, v, e);
    const comfort = comfortHere(g, e, store.s[v]!);
    if (comfort < v0) v0 = comfort;
    const minGap = minGapOf(st, v);
    store.acc[v] = idmAcceleration(
      speed,
      v0,
      gap,
      speed - leaderSpeed,
      store.headway[v]!,
      store.accel[v]!,
      c.idmDecel,
      minGap,
      c.idmDelta,
    );
    // 刚从加速车道汇入的车是前车时，新后车按 rampYieldDecel 减速就来得及时不急刹（ramp/rampMerge.ts）
    if (soft && leader.leader >= 0 && gap === leader.gap) {
      const floor = ramp.softFloor(st, v, leader.leader, gap);
      if (floor > store.acc[v]!) store.acc[v] = floor;
    }
    // 让出掉头横穿区的停车点：减速不超过 KEEP_CLEAR_DECEL，停不住时越过横穿区起点后照常跟车（leader.ts 的 keepClear）
    if (leader.keepClearStop && gap === leader.gap && store.acc[v]! < -KEEP_CLEAR_DECEL) store.acc[v] = -KEEP_CLEAR_DECEL;
    // 自己的停车点比前车远时 gap 取的是前车：停车点也要单独按它减速，否则前车越过停车点时已来不及（leader.ts 的 ownStopGap）
    if (leader.ownStopGap !== Infinity && leader.ownStopGap !== gap) {
      const a = idmAcceleration(speed, v0, leader.ownStopGap, speed, store.headway[v]!, store.accel[v]!, c.idmDecel, minGap, c.idmDelta);
      if (a < store.acc[v]!) store.acc[v] = a;
    }
    // 横道的停车点放在汇入车道的下限、掉头横穿区的减速上限之后：那两条只针对前车，不能把为行人停车的减速抬高
    const walkGap = st.guard.crosswalkGap;
    if (walkGap !== Infinity) {
      const a = idmAcceleration(speed, v0, walkGap, speed, store.headway[v]!, store.accel[v]!, c.idmDecel, minGap, c.idmDelta);
      if (a < store.acc[v]!) store.acc[v] = a;
      if (st.guard.crosswalkStop) st.junctions.pedestrianJunctionStops += dt;
    }
    // 不从右侧超车
    const passCap = leftLeaderCap(st, v);
    if (passCap < store.acc[v]!) store.acc[v] = passCap;
    const cap = slowEdgeLimit(st, v, dt);
    if (cap < store.acc[v]!) store.acc[v] = cap;
    // 强制变道找不到间隙：按舒适减速度以内减速，让到目标车道上那辆车的后方。
    // 不降到 mergeFloor 以下（laneChanger.ts：快速路主线上分流前换主线车道、交织段上的强制变道），已经更慢时不再为此减速
    const mergeGap = store.mergeGap[v]!;
    if (mergeGap !== Infinity) {
      let a = Math.max(-c.idmDecel, idmFor(st, v, e, mergeGap, store.mergeSpeed[v]!));
      const floor = st.laneChanger.mergeFloor(v);
      if (floor > 0) a = Math.max(a, Math.min(0, (floor - speed) / dt));
      // 软下限（快速路主线换主线）只限制为换道减速：车已经停住时不能把加速度压到 0，否则会停在主线车道上等空档
      const soft = st.laneChanger.mergeFloorIsSoft(v);
      if (a < store.acc[v]! && !(soft && speed < MERGE_RESTART_SPEED && a >= 0)) store.acc[v] = a;
    }
  }
  // 依次交替汇入时主线车的让行、汇入后新后车的观察（ramp/rampMerge.ts）
  ramp.afterAccelerations(st);
}

/** 边 e 上弧长 s 处的舒适车速：取前后相邻两个采样点的较小值（车道图 edgeComfortStart）；没有采样点的边为 Infinity。 */
function comfortHere(g: LaneGraph, e: number, s: number): number {
  const from = g.edgeComfortStart[e]!;
  const count = g.edgeComfortStart[e + 1]! - from;
  if (count === 0) return Infinity;
  const k = Math.min(count - 2, Math.max(0, Math.floor((s * (count - 1)) / g.edgeLength[e]!)));
  return Math.min(g.comfortSpeed[from + k]!, g.comfortSpeed[from + k + 1]!);
}

/**
 * 沿边 e 往前看舒适车速的采样点：起点距离 base 米（本边为车头离本边起点的负值，后继边为车头到边起点的距离），
 * 从弧长 fromS 起，到 reach 米内的采样点里车速高于采样点舒适车速的，返回按匀减速到该点所需的最强减速度（负数）上限。
 */
function comfortAhead(g: LaneGraph, e: number, fromS: number, base: number, speed: number, reach: number, cap: number): number {
  const from = g.edgeComfortStart[e]!;
  const count = g.edgeComfortStart[e + 1]! - from;
  if (count === 0) return cap;
  const step = g.edgeLength[e]! / (count - 1);
  for (let k = Math.max(0, Math.ceil(fromS / step)); k < count; k++) {
    const dist = base + k * step;
    if (dist >= reach) break;
    const limit = g.comfortSpeed[from + k]!;
    if (limit >= speed) continue;
    const need = (speed * speed - limit * limit) / (2 * Math.max(dist, 0.1));
    if (-need < cap) cap = -need;
  }
  return cap;
}

/**
 * 前方路线上限速更低的边（主要是转弯的连接边）对加速度的上限。IDM 的期望速度只取所在边的限速，
 * 不提前减速就会以直行车速进入弯道。
 * - 车速高于该边期望速度、距离进入 v²/b 以内时，按"匀减速到该边的期望速度"所需的减速度减速：
 *   开始时所需减速度不超过 b/2，之后匀减速保持不变，到达该边起点时恰好降到期望速度。
 * - 车速还没超过（例如在停止线前停车后起步）时，加速度不超过"下一步之后仍能按 b 减到期望速度"的值，
 *   否则会带着略高于期望速度的车速驶入。
 * 没有限制时返回 Infinity。
 */
function slowEdgeLimit(st: EngineState, slot: number, dt: number): number {
  const { g, store, nav, config: c } = st;
  const speed = store.v[slot]!;
  const reach = (speed * speed) / c.idmDecel;
  let e = store.edge[slot]!;
  let cursor = store.cursor[slot]!;
  let dist = g.edgeLength[e]! - store.s[slot]!;
  let cap = comfortAhead(g, e, store.s[slot]!, -store.s[slot]!, speed, reach, Infinity);
  while (dist < reach) {
    const next = nav.next(slot, e, cursor);
    if (next === -1) break;
    const limit = store.desiredSpeedOn(g, slot, next);
    if (limit < speed) {
      const need = (speed * speed - limit * limit) / (2 * Math.max(dist, 0.1));
      if (-need < cap) cap = -need;
    } else {
      // 下一步之后离该边起点的距离按最大加速度估计，跨过起点的那一步不会多出一点车速
      const after = dist - speed * dt - 0.5 * store.accel[slot]! * dt * dt;
      const allowed = Math.sqrt(limit * limit + 2 * c.idmDecel * Math.max(0, after));
      const a = (allowed - speed) / dt;
      if (a < cap) cap = a;
    }
    cap = comfortAhead(g, next, 0, dist, speed, reach, cap);
    cursor = nav.nextCursor;
    dist += g.edgeLength[next]!;
    e = next;
  }
  return cap;
}

/** 弹道式积分；速度降到 0 的那一步只走到停下的位置，速度不为负。自行车不因等待过久或定期重新寻路（biking/biking.ts）。 */
function integrate(st: EngineState, rerouter: Rerouter, dt: number): void {
  const { store, config: c } = st;
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1) continue;
    const a = store.acc[v]!;
    const v1 = store.v[v]!;
    const v2 = v1 + a * dt;
    if (v2 < 0) {
      store.s[v]! += a < 0 ? (-v1 * v1) / (2 * a) : 0;
      store.v[v] = 0;
    } else {
      store.s[v]! += v1 * dt + 0.5 * a * dt * dt;
      store.v[v] = v2;
    }
    if (store.v[v]! < c.waitSpeed) {
      store.waitTime[v]! += dt;
      store.stopTime[v]! += dt;
      const n = store.waitReroutes[v]!;
      if (store.waitTime[v]! >= c.waitReroute * 2 ** n && store.type[v] !== VEHICLE_BIKE) {
        store.waitTime[v] = 0;
        if (n < 255) store.waitReroutes[v] = n + 1;
        rerouter.requestUrgent(v);
      }
    } else {
      store.waitTime[v] = 0;
      store.waitReroutes[v] = 0;
    }
    if (st.time >= store.nextReroute[v]!) {
      store.nextReroute[v] = st.time + c.rerouteInterval * st.rng.range(1 - c.rerouteJitter, 1 + c.rerouteJitter);
      rerouter.requestPeriodic(v);
    }
  }
}

/**
 * 车头驶过边终点的车进入路线上的下一条边；路线走完时到达终点并移除。
 * 在有车道尽头的边（加速车道）上走到头不是完成出行：车道尽头是停车点，正常不会驶过，驶过时计入 laneEndRuns 并移除。
 * 自行车的终点在车道中间：车头到达终点弧长时完成并移除（Biking.arrive），骑过的边只记进自行车的里程，不进路段通行时间。
 * 终点是门的车在门前到达（Doors.arrive），门所在的边不记通行时间。
 */
function crossEdges(st: EngineState, rerouter: Rerouter): void {
  const { g, store, lists, nav, biking } = st;
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1) continue;
    const bike = store.type[v] === VEHICLE_BIKE;
    if (bike && biking.arrive(v)) continue;
    if (store.destDoor[v]! >= 0 && st.doors.arrive(v)) continue;
    let e = store.edge[v]!;
    while (store.s[v]! >= g.edgeLength[e]!) {
      let next = nav.next(v, e, store.cursor[v]!);
      if (next === -1 && bike) {
        biking.endOfLane(v, e);
        break;
      }
      if (next === -1 && store.destDoor[v]! >= 0 && (store.flags[v]! & FLAG_ROUTE_INVALID) === 0 && g.edgeLaneEnd[e] === Infinity) {
        // 开过门所在车道末端仍没到达（没换到门所在车道）：沿本车道通过路口，再从下一条路段寻路绕回来
        st.doors.missed++;
        store.flags[v]! |= FLAG_ROUTE_INVALID;
        rerouter.requestUrgent(v);
        next = nav.next(v, e, store.cursor[v]!);
      }
      if (next === -1) {
        if (g.edgeLaneEnd[e] !== Infinity) {
          st.laneEndRuns++;
        } else if (store.flags[v]! & FLAG_ROUTE_INVALID) {
          st.lostVehicles++;
        } else {
          st.completedTrips++;
          st.gatewayArrived[store.dest[v]!]!++;
          st.tripTimeSum += st.time - store.departTime[v]!;
        }
        st.edgeStats.recordExit(e, g.edgeLength[e]!, st.time - store.edgeEnterTime[v]!);
        st.removeVehicle(v);
        break;
      }
      store.delayTime[v]! += st.time - store.edgeEnterTime[v]! - g.edgeLength[e]! / store.desiredSpeedOn(g, v, e);
      const wasValid = (store.flags[v]! & FLAG_ROUTE_INVALID) === 0;
      if (bike) biking.onExit(e);
      else st.edgeStats.recordExit(e, g.edgeLength[e]!, st.time - store.edgeEnterTime[v]!);
      if (g.edgeKind[next] === EDGE_CONNECTION) st.junctions.onEnterConnection(v, e, next);
      if (g.edgeKind[e] === EDGE_CONNECTION) store.tailEdge[v] = e;
      lists.remove(store, v);
      store.s[v]! += g.edgeEntryS[e]! - g.edgeLength[e]!;
      store.cursor[v] = nav.nextCursor;
      if (g.edgeKind[next] === EDGE_CONNECTION && g.edgeTurn[next] === TURN_UTURN) {
        if (bike) biking.onRide();
        else st.uturnPasses++;
      }
      // 驶入掉头后的对向路段：掉头出行完成掉头，之后的重新寻路按普通出行
      if (store.viaTo[v]! >= 0 && st.pool.get(store.routeStart[v]!, nav.nextCursor) === store.viaTo[v]) {
        store.viaFrom[v] = -1;
        store.viaTo[v] = -1;
      }
      // 驶入掉头段车道边时路线还在同一个有向路段上，走错车道留到进入连接边那一步判定，免得在掉头段里就改走别的方向
      if (nav.offRoute && wasValid && g.edgeUturnZone[next] !== 1) {
        // 所在车道接不上路线的下一条有向路段：沿本车道通过路口，再从新的有向路段重新寻路
        if (!bike) st.wrongLaneReroutes++;
        store.flags[v]! |= FLAG_ROUTE_INVALID;
        rerouter.requestUrgent(v);
      }
      lists.insert(store, v, next);
      store.edgeEnterTime[v] = st.time;
      e = next;
      if (bike && biking.arrive(v)) break;
    }
  }
}

/** 数值上出现重叠时，把车夹到前车车尾，速度不超过前车，并计数。正常场景下不应发生。 */
function preventOverlap(st: EngineState): void {
  const { g, store, lists, nav } = st;
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1) continue;
    const e = store.edge[v]!;
    let leader = store.ahead[v]!;
    let gap: number;
    if (leader !== -1) {
      gap = store.s[leader]! - store.length[leader]! - store.s[v]!;
    } else {
      const next = nav.next(v, e, store.cursor[v]!);
      if (next === -1) continue;
      // 掉头段里的掉头汇入驶出车道中间：汇入点之前的车在它后面，不是前车
      if (g.edgeEntryS[e]! > 0) {
        leader = lists.firstBeyond(store, next, g.edgeEntryS[e]!);
        if (leader === -1) continue;
        gap = st.leader.mergeGap(e, store.s[v]!, leader);
      } else {
        leader = lists.rear[next]!;
        if (leader === -1) continue;
        gap = g.edgeLength[e]! - store.s[v]! + store.s[leader]! - store.length[leader]!;
      }
    }
    gap += staggerRelief(store.zoneOffset, store.length, v, leader);
    if (gap >= 0) continue;
    store.s[v] = Math.max(0, store.s[v]! + gap);
    if (store.v[v]! > store.v[leader]!) store.v[v] = store.v[leader]!;
    st.antiOverlap++;
  }
}
