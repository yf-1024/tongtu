import { VEHICLE_CAR, VEHICLE_SPECS } from '../../core/vehicleTypes';
import { EDGE_LANE } from '../graph/types';
import { NO_TARGET } from './routing/laneFit';
import type { EngineState } from './state';
import { VEHICLE_DYNAMICS } from './vehicleTypes';

// 车辆从出入口进入路网（docs/modules/demand.md"排队与放车"）。

/**
 * 出入口排在最前面的出行因"能接上路线下一个转向的车道都没有空间"而没能出发时，记下它的终点、寻路种子和路线的下一个有向路段。
 * 这次出行再试时沿用这个种子：路线由种子、起终点和有向路段的通行时间决定，通行时间没变（EdgeStats.version 相同）时路线也不变，
 * 下一步先看这几条车道有没有空间，没有就不再寻路。被挡住的出入口原来每步都要寻路一次，现在每秒最多一次。
 * 每次重试都换种子时，路线会随重试变化，跳过寻路就不再等价于重试。dest 为 -1 表示没有记录；出行离开排队时清除。
 */
export class BlockedSpawns {
  readonly dest: Int32Array;
  readonly seed: Int32Array;
  readonly nextDs: Int32Array;
  readonly version: Int32Array;

  constructor(gatewayCount: number) {
    this.dest = new Int32Array(gatewayCount).fill(-1);
    this.seed = new Int32Array(gatewayCount);
    this.nextDs = new Int32Array(gatewayCount);
    this.version = new Int32Array(gatewayCount).fill(-1);
  }
}

/** 新车的个体参数：车型（及随车型的车长、最大加速度、最高车速）、期望速度系数、车头时距、寻路种子、出发时刻和第一次定期重新寻路的时刻。 */
export function initVehicle(st: EngineState, slot: number, origin: number, dest: number, type = 0): void {
  const { store, rng, config: c } = st;
  store.type[slot] = type;
  store.length[slot] = VEHICLE_SPECS[type]!.length;
  store.accel[slot] = VEHICLE_DYNAMICS[type]!.accel;
  store.maxSpeed[slot] = VEHICLE_DYNAMICS[type]!.maxSpeed;
  store.speedFactor[slot] = rng.range(c.speedFactorMin, c.speedFactorMax);
  store.headway[slot] = c.idmHeadway * rng.range(1 - c.headwaySpread, 1 + c.headwaySpread);
  store.routeSeed[slot] = rng.nextU32();
  store.origin[slot] = origin;
  store.dest[slot] = dest;
  store.departTime[slot] = st.time;
  store.edgeEnterTime[slot] = st.time;
  store.nextReroute[slot] = st.time + c.rerouteInterval * rng.range(1 - c.rerouteJitter, 1 + c.rerouteJitter);
}

/**
 * 按出入口顺序放出排队的出行，直到没有空间或本步的寻路额度用完。起始出入口每步轮换，额度不会总被前面的出入口用光。
 * 返回因额度用完没轮到寻路的出入口数（排队不为空的；每个只算排头一辆，后面的车要先等排头放出去），状态栏用。
 */
export function spawnFromQueues(st: EngineState): number {
  const n = st.gateways.count;
  if (st.queues.total === 0 || n === 0) return 0;
  const first = st.steps % n;
  for (let k = 0; k < n; k++) {
    const i = (first + k) % n;
    while (st.queues.length[i]! > 0 && st.routeBudget > 0) {
      if (!trySpawn(st, i)) break;
    }
    if (st.routeBudget <= 0) return waitingGateways(st, first, k);
  }
  return 0;
}

/** 从第 k 个（按本步的轮换顺序）起排队不为空的出入口数。 */
function waitingGateways(st: EngineState, first: number, k: number): number {
  const n = st.gateways.count;
  let count = 0;
  for (; k < n; k++) if (st.queues.length[(first + k) % n]! > 0) count++;
  return count;
}

/**
 * 驶入条件（新车的车长为 len）：车尾在车道起点，到前车车尾的间距 ≥ s0 + min(限速, 前车车速) × 车头时距。
 * 前车静止时就是规格里的"空间 ≥ 车长 + s0"；前车在动时要求接近跟驰的间距，新车才能以前车的速度驶入，
 * 不必从静止起步，入口的通过能力才能达到车道的跟驰通行能力。满足条件时返回间距，否则返回 -1。
 */
function laneGap(st: EngineState, lane: number, len: number): number {
  const { store, lists, config: c } = st;
  const r = lists.rear[lane]!;
  const rearPos = r === -1 ? Infinity : store.s[r]! - store.length[r]!;
  const gap = Math.min(rearPos, st.edgeStop[lane]!) - len;
  const leadSpeed = r === -1 || st.edgeStop[lane]! < rearPos ? 0 : store.v[r]!;
  const need = c.idmMinGap + Math.min(st.g.edgeSpeed[lane]!, leadSpeed) * c.idmHeadway;
  if (gap < need) return -1;
  // 刚从这条车道换出去的车画面上还压在起点附近时不放车，否则它的显示位置一步移开（LaneChanger.ghostIn）
  const left = st.g.edgeLeft[lane]!;
  const right = st.g.edgeRight[lane]!;
  if (left !== -1 && st.laneChanger.ghostIn(lane, left, len, len, c.idmMinGap, -1, 0)) return -1;
  if (right !== -1 && st.laneChanger.ghostIn(lane, right, len, len, c.idmMinGap, -1, 0)) return -1;
  return gap;
}

/** 放出出入口 i 排在最前面的出行。返回 false 表示这个出入口本步不能再放车。 */
function trySpawn(st: EngineState, i: number): boolean {
  const { g, gateways: gw, store, queues, search } = st;
  const a = gw.outLaneStart[i]!;
  const b = gw.outLaneStart[i + 1]!;
  const type = queues.typeAt(i, 0);
  const len = VEHICLE_SPECS[type]!.length;
  if (a < b && (g.edgeVehicleTypes[gw.outLanes[a]!]! & (1 << type)) === 0) {
    // 起点路段限行这种车型：与终点不可达一样不放车
    queues.pop(i);
    st.blockedSpawns.dest[i] = -1;
    st.unroutable++;
    return true;
  }
  let anyRoom = false;
  for (let k = a; k < b; k++) if (laneGap(st, gw.outLanes[k]!, len) >= 0) anyRoom = true;
  if (!anyRoom) return false;

  let dest = queues.peek(i);
  // 终点是门的出行（doors/doors.ts）：不掉头、不用"被挡住的出行"的缓存，终点不可达时不换终点
  const door = queues.doorAt(i, 0);
  const blocked = st.blockedSpawns;
  // 掉头出行（只有小客车）的路线取决于掉头候选，不用"被挡住的出行"的缓存
  const viaPick = type === VEHICLE_CAR && st.viaRoute.pairCount > 0 ? queues.viaAt(i, 0) : -1;
  const useCache = viaPick < 0 && door < 0;
  if (useCache && blocked.version[i] === st.edgeStats.version && blocked.dest[i] === dest && !hasRoomToward(st, i, blocked.nextDs[i]!, len)) return false;
  const slot = store.add(type);
  initVehicle(st, slot, i, dest, type);
  store.destDoor[slot] = door;
  store.originParcel[slot] = queues.originAt(i, 0);
  if (useCache && blocked.dest[i] === dest) store.routeSeed[slot] = blocked.seed[i]!;
  const seed = store.routeSeed[slot]!;
  let path = search.path;
  let pathLength = 0;
  let ok = false;
  const via = st.viaRoute;
  if (viaPick >= 0 && via.plan(st, gw.outDs[i]!, dest, seed, type, viaPick)) {
    ok = true;
    path = via.path;
    pathLength = via.length;
    dest = via.dest;
    store.dest[slot] = dest;
    store.viaFrom[slot] = via.usedFrom;
    store.viaTo[slot] = via.usedTo;
  }
  if (!ok) {
    const goal = st.goalDs(slot);
    st.routeBudget--;
    ok = goal >= 0 && search.search(gw.outDs[i]!, goal, st.edgeStats, seed, -1, type);
    path = search.path;
    pathLength = search.pathLength;
  }
  if (!ok && door < 0) {
    dest = st.demand.pickDest(i, dest, st.rng);
    if (dest >= 0) {
      st.routeBudget--;
      ok = search.search(gw.outDs[i]!, gw.inDs[dest]!, st.edgeStats, seed, -1, type);
      path = search.path;
      pathLength = search.pathLength;
      store.dest[slot] = dest;
    }
  }
  if (!ok) {
    store.remove(slot);
    queues.pop(i);
    blocked.dest[i] = -1;
    st.unroutable++;
    return true;
  }

  // 车道：在能接上路线下一个转向、且有空间的车道里，取不变道时沿路线走得最远的（出入口所在的路段可能很短，来不及并线），
  // 再相同取间距最大的，仍相同取车道边编号小的
  st.pool.assign(store, slot, path, pathLength);
  const nextDs = pathLength > 1 ? path[1]! : -1;
  let lane = -1;
  let bestReach = -1;
  let bestGap = -1;
  for (let k = a; k < b; k++) {
    const l = gw.outLanes[k]!;
    if (!fitsNext(st, i, l, nextDs)) continue;
    const gap = laneGap(st, l, len);
    if (gap < 0) continue;
    const reach = followLength(st, slot, l);
    if (reach > bestReach || (reach === bestReach && gap > bestGap)) {
      bestReach = reach;
      bestGap = gap;
      lane = l;
    }
  }
  if (lane === -1) {
    // 能接上下一个转向的车道都没有空间：出行留在排队里，下一步再试
    if (store.viaTo[slot]! < 0) queues.setFront(i, store.dest[slot]!);
    if (useCache) {
      blocked.dest[i] = store.dest[slot]!;
      blocked.seed[i] = seed;
      blocked.nextDs[i] = nextDs;
      blocked.version[i] = st.edgeStats.version;
    }
    st.pool.release(store, slot);
    store.remove(slot);
    return false;
  }

  queues.pop(i);
  blocked.dest[i] = -1;
  st.gatewayDeparted[i]!++;
  if (store.viaTo[slot]! >= 0) st.uturnTrips++;
  store.s[slot] = Math.min(len, g.edgeLength[lane]!);
  st.lists.insert(store, slot, lane);
  setEntrySpeed(st, slot);
  return true;
}

/**
 * 出入口 i 的驶出车道 l 能否接上有向路段 nextDs（< 0 表示不限）。
 * 进口道展宽的新车道只能从旁边车道换入，不作为驶出车道；只有它能接上的转向（如加的左转专用车道）
 * 就没有驶出车道能直接接上，这时放宽为沿相邻车道换道能到达。
 */
function fitsNext(st: EngineState, i: number, l: number, nextDs: number): boolean {
  if (nextDs < 0 || st.nav.laneReaches(l, nextDs)) return true;
  const gw = st.gateways;
  for (let k = gw.outLaneStart[i]!; k < gw.outLaneStart[i + 1]!; k++) if (st.nav.laneReaches(gw.outLanes[k]!, nextDs)) return false;
  return st.nav.lanesToTarget(l, nextDs) !== NO_TARGET;
}

/** 出入口 i 的驶出车道里，能接上有向路段 nextDs（< 0 表示不限）的是否有满足驶入条件的。 */
function hasRoomToward(st: EngineState, i: number, nextDs: number, len: number): boolean {
  const gw = st.gateways;
  for (let k = gw.outLaneStart[i]!; k < gw.outLaneStart[i + 1]!; k++) {
    const l = gw.outLanes[k]!;
    if (fitsNext(st, i, l, nextDs) && laneGap(st, l, len) >= 0) return true;
  }
  return false;
}

/** 从车道 lane 起不变道、按 navigator 选连接的规则沿路线走，能在路线上走过的有向路段数。 */
function followLength(st: EngineState, slot: number, lane: number): number {
  const { g, nav, store } = st;
  let e = lane;
  let cursor = 0;
  const end = store.routeLength[slot]! - 1;
  while (cursor < end) {
    const next = nav.next(slot, e, cursor);
    if (next === -1 || nav.offRoute) break;
    cursor = nav.nextCursor;
    e = g.edgeKind[next] === EDGE_LANE ? next : g.edgeOutLane[next]!;
  }
  return cursor;
}

/** 驶入速度：不超过期望速度，且能在前车（或停车点）后方按舒适减速度停下、保持车头时距。 */
export function setEntrySpeed(st: EngineState, slot: number): void {
  const { g, store, leader, config: c } = st;
  const e = store.edge[slot]!;
  const v0 = store.desiredSpeedOn(g, slot, e);
  leader.find(slot, e, store.s[slot]!, store.cursor[slot]!, c.leaderRangeMin, store.ahead[slot]!);
  let v = v0;
  if (leader.leader !== -1) {
    const room = Math.max(0, leader.gap - c.idmMinGap);
    v = Math.min(v, room / store.headway[slot]!, leader.leaderSpeed + Math.sqrt(2 * c.idmDecel * room));
  }
  store.v[slot] = Math.max(0, v);
}
