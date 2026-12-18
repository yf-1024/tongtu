import { edgeIndexByKey } from '../graph/query';
import { VEHICLE_BIKE } from '../../core/vehicleTypes';
import { EDGE_LANE, type LaneGraph } from '../graph/types';
import { type GatewayMoves, gatewayMoves } from './demand/gatewayMoves';
import { J_COMMIT, J_NONE } from './junction/rules';
import { RouteRemap } from './routeRemap';
import type { Rerouter } from './routing/rerouter';
import { type SplitRecord, composeSplits, placeOnSuccessors, renamedConnection } from './segmentSplits';
import { EngineState } from './state';
import { FLAG_HOLD, FLAG_JUNCTION_FORCED, FLAG_JUNCTION_REQUEST, FLAG_ROUTE_INVALID, FLAG_SIGN_STOPPED, FLAG_STOPPED, FLAG_ZONE } from './vehicles';

// 路网修改后把模拟搬到新的车道图上（docs/modules/graph-change.md）。边、有向路段、出入口的编号只在一次编译内有效，
// 跨图只按稳定键（边）、路段 id 和方向（有向路段）、节点 id（出入口）对应；路段被切分或合并时按切分记录（segmentSplits.ts）对应。
// - 所在边仍在的车辆按弧长比例放到同键的边上。连接边的键里的路段被切分或合并时，换上接替的路段再对应。
// - 所在路段被切分或合并的车辆按车头的平面位置投影到接替路段的同一条车道上；落进新路口范围的车移除。
//   其余所在边已不存在的车辆移除。槽位、编号不变。
// - 路线按 routeRemap.ts 改写；从游标起任何一段对不上、相邻两段之间已没有转向、或终点已不是原出入口的驶入路段时，
//   路线作废并排进"尽快重新寻路"。
// - 路口状态只保留已承诺、且连接边仍接着所在车道的车，其余清掉，下一步按新图重新登记和判定；停车点、找间隙的减速同样重新判定。
//   变道冷却和横向偏移保留：两者与所在的图无关，清零会让显示位置跳一个车道宽。
// - 每条边的统计按稳定键迁移，切分出来的车道沿用原车道的统计；边上的障碍按稳定键迁移。
// - 出入口、需求按新图重建；排队的出行和终点按 demand/gatewayMoves.ts 搬到对应的出入口。
// - 门按平面位置在接替的路段上重新找位置（doors/doors.ts 的 inherit），门 id、门内排队和终点是门的车跟着门走。
// - 自行车的位置与机动车同样对应；终点按边的稳定键和弧长比例对应，对应不上的移除，对应上的从新位置重新寻路（biking/biking.ts）。

export function moveToGraph(old: EngineState, g: LaneGraph, rerouter: Rerouter, splits: readonly SplitRecord[] = []): EngineState {
  const segMap = composeSplits(splits);
  const st = new EngineState(g, old.config, old.rng, old.demand.rng, old.store, old.pool, old.pedestrianRng, old.pedestrians, old.walkRng, old.walking, segMap, old.biking.rng, old.pathMemo);
  const newIndex = edgeIndexByKey(g);
  const fromOld = new Int32Array(g.edgeCount).fill(-1);
  const toNew = new Int32Array(old.g.edgeCount).fill(-1);
  old.g.keys.forEach((k, e) => {
    const n = newIndex.get(k) ?? (segMap.size > 0 ? renamedConnection(k, segMap, newIndex) : -1);
    if (n < 0) return;
    toNew[e] = n;
    fromOld[n] = e;
  });

  copyCounters(old, st);
  st.signals.inherit(old.signals, st.time);
  st.signals.update(st.time);
  st.laneChanger.inherit(old.laneChanger);
  st.edgeStats.inherit(old.edgeStats, statsSource(old.g, g, fromOld, segMap));
  for (let e = 0; e < g.edgeCount; e++) if (fromOld[e]! >= 0) st.edgeStop[e] = old.edgeStop[fromOld[e]!]!;

  const moves = gatewayMoves(old.g, old.gateways, g, st.rg, st.gateways, segMap);
  st.doors.inherit(old.doors, segMap, moves.map);
  moveQueues(old, st, moves.map);
  for (let i = 0; i < old.gateways.count; i++) {
    const j = moves.map[i]!;
    // 只累加对外出入口之间的对应：内部断头续修到边界成为对外出入口时从零开始计
    if (j < 0 || old.gateways.side[i]! < 0 || st.gateways.side[j]! < 0) continue;
    st.gatewayDeparted[j]! += old.gatewayDeparted[i]!;
    st.gatewayArrived[j]! += old.gatewayArrived[i]!;
  }
  st.demand.copyMix(old.demand);
  st.demand.setRate(old.demand.rate, st.time);
  st.biking.inherit(old.biking, toNew);
  const routes = new RouteRemap(old.rg, st.rg, segMap);
  moveVehicles(old, st, { toNew, newIndex, segMap, moves, routes }, rerouter);
  rerouter.rebind(st);
  return st;
}

interface EdgeMapping {
  readonly toNew: Int32Array;
  readonly newIndex: ReadonlyMap<string, number>;
  readonly segMap: ReadonlyMap<number, readonly number[]>;
  readonly moves: GatewayMoves;
  readonly routes: RouteRemap;
}

/** 每条新边的统计从哪条旧边迁移：同键（或改了路段 id 的连接边）的边；切分、合并出来的车道取原车道同一车道号的边。 */
function statsSource(oldG: LaneGraph, g: LaneGraph, fromOld: Int32Array, segMap: ReadonlyMap<number, readonly number[]>): Int32Array {
  if (segMap.size === 0) return fromOld;
  const out = fromOld.slice();
  const origin = new Map<number, number>();
  for (const [o, list] of segMap) for (const s of list) if (!origin.has(s)) origin.set(s, o);
  const oldIndex = edgeIndexByKey(oldG);
  for (let e = 0; e < g.laneEdgeCount; e++) {
    const o = origin.get(g.edgeSegment[e]!);
    if (out[e]! >= 0 || o === undefined) continue;
    out[e] = oldIndex.get(`s${o}:${g.edgeLane[e]!}`) ?? -1;
  }
  return out;
}

function copyCounters(old: EngineState, st: EngineState): void {
  st.time = old.time;
  st.steps = old.steps;
  st.completedTrips = old.completedTrips;
  st.carCompletedByOrigin = old.carCompletedByOrigin;
  st.uturnTrips = old.uturnTrips;
  st.uturnPasses = old.uturnPasses;
  st.tripTimeSum = old.tripTimeSum;
  st.antiOverlap = old.antiOverlap;
  st.antiOverlapBikes = old.antiOverlapBikes;
  st.wrongLaneReroutes = old.wrongLaneReroutes;
  st.reroutes = old.reroutes;
  st.rerouteChanges = old.rerouteChanges;
  st.rerouteKeeps = old.rerouteKeeps;
  st.unroutable = old.unroutable;
  st.lostVehicles = old.lostVehicles;
  st.laneEndRuns = old.laneEndRuns;
  st.editRemovedVehicles = old.editRemovedVehicles;
  st.editDroppedTrips = old.editDroppedTrips;
  st.junctions.deadlockBreaks = old.junctions.deadlockBreaks;
  st.junctions.deadlockBreaksPedestrians = old.junctions.deadlockBreaksPedestrians;
  st.junctions.deadlockBreaksBikes = old.junctions.deadlockBreaksBikes;
  st.junctions.deadlockBreaksVehicles = old.junctions.deadlockBreaksVehicles;
  st.junctions.deadlockBreaksAtSignal = old.junctions.deadlockBreaksAtSignal;
  st.junctions.deadlockBreaksNoSignal = old.junctions.deadlockBreaksNoSignal;
  st.junctions.gridlockRemovals = old.junctions.gridlockRemovals;
  st.junctions.redLightEntries = old.junctions.redLightEntries;
  st.junctions.stopSignSkips = old.junctions.stopSignSkips;
  st.junctions.pedestrianWaits = old.junctions.pedestrianWaits;
  st.junctions.pedestrianJunctionStops = old.junctions.pedestrianJunctionStops;
  st.junctions.crosswalkOverlaps = old.junctions.crosswalkOverlaps;
  st.junctions.crosswalkOverlapsBikes = old.junctions.crosswalkOverlapsBikes;
  st.junctions.rideEncounters = old.junctions.rideEncounters;
  st.junctions.delaySum.set(old.junctions.delaySum);
  st.junctions.passes.set(old.junctions.passes);
  st.laneChanger.changes = old.laneChanger.changes;
  st.laneChanger.mandatoryChanges = old.laneChanger.mandatoryChanges;
  st.queues.dropped = old.queues.dropped;
}

/** 排队的出行按 gwMap 搬到对应的出入口；起点出入口没有对应的丢弃，终点没有对应的换一个。 */
function moveQueues(old: EngineState, st: EngineState, gwMap: Int32Array): void {
  for (let i = 0; i < old.gateways.count; i++) {
    const n = old.queues.length[i]!;
    const origin = gwMap[i]!;
    for (let k = 0; k < n; k++) {
      // 终点是门的出行：门 id 跨图不变，门找不到位置时出发后按终点不可达处理
      const door = old.queues.doorAt(i, k);
      if (door >= 0) {
        if (origin < 0 || st.gateways.outDs[origin]! < 0) st.editDroppedTrips++;
        else st.queues.push(origin, -1, old.queues.typeAt(i, k), -1, door, old.queues.originAt(i, k));
        continue;
      }
      let dest = gwMap[old.queues.at(i, k)]!;
      if (origin >= 0 && (dest < 0 || st.gateways.inDs[dest]! < 0)) dest = st.demand.pickDest(origin, -1, st.rng);
      if (origin < 0 || dest < 0 || st.gateways.outDs[origin]! < 0) st.editDroppedTrips++;
      else st.queues.push(origin, dest, old.queues.typeAt(i, k), old.queues.viaAt(i, k), -1, old.queues.originAt(i, k));
    }
  }
}

function moveVehicles(old: EngineState, st: EngineState, m: EdgeMapping, rerouter: Rerouter): void {
  const { g, store, pool } = st;
  const gwMap = m.moves.map;
  const placed = { edge: -1, s: 0 };
  for (let v = 0; v < store.highWater; v++) {
    if (store.alive[v] !== 1) continue;
    // 掉头对按旧图的有向路段编号记录，换图后清除：还没掉头的车按普通出行走
    store.viaFrom[v] = -1;
    store.viaTo[v] = -1;
    const oe = store.edge[v]!;
    let e = m.toNew[oe]!;
    let s = e >= 0 ? (store.s[v]! * g.edgeLength[e]!) / old.g.edgeLength[oe]! : 0;
    if (old.g.edgeKind[oe] === EDGE_LANE && placeOnLane(old.g, oe, store.s[v]!, g, m.toNew, placed)) {
      e = placed.edge;
      s = placed.s;
    }
    if (e < 0 && m.segMap.size > 0) {
      placeOnSuccessors(old.g, oe, store.s[v]!, g, m.newIndex, m.segMap, placed);
      e = placed.edge;
      s = placed.s;
      // 原来整车都在车道上、现在车尾落进了新路口：放不下。掉头段车道边之前接着同一车道的前一段，车尾落在那一段上
      const len = store.length[v]!;
      if (e >= 0 && old.g.edgeKind[oe] === EDGE_LANE && s < len && store.s[v]! >= len && g.edgeUturnZone[e] !== 1) e = -1;
    }
    if (store.type[v] === VEHICLE_BIKE) {
      if (e < 0 || !st.biking.moveBike(old, v, e, s, m.toNew)) {
        if (e < 0) st.biking.countEditRemoved();
        st.biking.dropRider(store.s[v]!, old.biking.routes.mixed[oe] === 1);
        pool.release(store, v);
        store.remove(v);
        continue;
      }
      placeVehicle(st, v, e, s, m.toNew);
      st.lists.insert(store, v, e);
      continue;
    }
    const oldDest = store.dest[v]!;
    const origin = store.origin[v]! >= 0 ? gwMap[store.origin[v]!]! : -1;
    // 终点是门：门 id 跨图不变；门在新图上找不到位置时改去随机的出入口
    const door = store.destDoor[v]!;
    let dest = door >= 0 || oldDest < 0 ? -1 : gwMap[oldDest]!;
    let routeOk = door >= 0 ? st.doors.ds(door) >= 0 : dest >= 0 && st.gateways.inDs[dest]! >= 0;
    if (!routeOk && e >= 0) {
      store.destDoor[v] = -1;
      dest = st.demand.pickDest(origin, -1, st.rng);
    }
    if (e < 0 || (dest < 0 && store.destDoor[v]! < 0)) {
      pool.release(store, v);
      store.remove(v);
      st.editRemovedVehicles++;
      continue;
    }
    store.origin[v] = origin;
    store.dest[v] = dest;
    placeVehicle(st, v, e, s, m.toNew);

    if (routeOk) {
      const lane = g.edgeKind[e] === EDGE_LANE ? e : g.edgeOutLane[e]!;
      const valid = (store.flags[v]! & FLAG_ROUTE_INVALID) === 0;
      routeOk = m.routes.apply(st, v, st.rg.edgeDs[lane]!, door >= 0 ? null : (m.moves.extension[oldDest] ?? null), valid);
    } else {
      invalidateRoute(st, v);
    }
    if (!routeOk) {
      store.flags[v]! |= FLAG_ROUTE_INVALID;
      rerouter.requestUrgent(v);
    }
    st.lists.insert(store, v, e);
  }
  settleOverlaps(st);
}

/** 车辆 v 放到新图的边 e、弧长 s 处（还没放进边的列表）：车速不超过新边的期望速度，按新图保留或清掉路口状态。 */
function placeVehicle(st: EngineState, v: number, e: number, s: number, toNew: Int32Array): void {
  const { g, store } = st;
  store.s[v] = s;
  store.v[v] = Math.min(store.v[v]!, store.desiredSpeedOn(g, v, e));

  // 只有连接边仍接着所在车道（或就是所在的边）时才保留路口状态和车尾所在的连接边
  const je = store.junctionEdge[v]!;
  const nje = je >= 0 ? toNew[je]! : -1;
  if (store.junctionState[v] === J_COMMIT && nje >= 0 && (nje === e || g.edgeInLane[nje] === e)) {
    store.junctionEdge[v] = nje;
  } else {
    store.junctionEdge[v] = -1;
    store.junctionState[v] = J_NONE;
    // 冲突等待按连续计，换图后重新开始（junctionWait 是累计延误语义，保留）
    store.conflictWait[v] = 0;
  }
  store.stopEdge[v] = -1;
  const tail = store.tailEdge[v]!;
  const nt = tail >= 0 ? toNew[tail]! : -1;
  store.tailEdge[v] = nt >= 0 && g.edgeOutLane[nt] === e ? nt : -1;
  // 停车让行要在新图上重新停住；FLAG_SIGNAL_CLEARED 跟着保留下来的已承诺状态保留。
  // 路口里的等待点按新图的方案重新算，停车点已经清掉：等着的车按普通的已承诺车驶出路口
  store.flags[v]! &= ~(FLAG_JUNCTION_REQUEST | FLAG_STOPPED | FLAG_JUNCTION_FORCED | FLAG_SIGN_STOPPED | FLAG_HOLD | FLAG_ZONE);
  store.mergeGap[v] = Infinity;
  // 新图里待行区的错开情况可能不同，偏移和所在侧重新分配
  store.zoneOffset[v] = 0;
  store.zoneSide[v] = 0;
}

/** 车道边 e 所在车道的前一段（掉头段车道边取它唯一的前驱，其余就是 e）和掉头段车道边（没有为 -1）。 */
function lanePieces(g: LaneGraph, e: number): [number, number] {
  if (g.edgeUturnZone[e] === 1) return [g.pred[g.predStart[e]!]!, e];
  for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) if (g.edgeUturnZone[g.succ[k]!] === 1) return [e, g.succ[k]!];
  return [e, -1];
}

/**
 * 掉头段出现、消失或换了位置时，车道边的前一段在新旧两张图里长度差一截掉头段：按整条车道（前一段加掉头段车道边）的弧长比例换算，
 * 再按新图落到前一段或掉头段车道边上，车不会被挤向上游。前后两张图都没有掉头段、或前一段不在新图里时返回 false。
 */
function placeOnLane(oldG: LaneGraph, oe: number, s: number, g: LaneGraph, toNew: Int32Array, out: { edge: number; s: number }): boolean {
  const [ou, oz] = lanePieces(oldG, oe);
  const nu = toNew[ou]!;
  if (nu < 0) return false;
  const [, nz] = lanePieces(g, nu);
  if (oz < 0 && nz < 0) return false;
  const upLen = g.edgeLength[nu]!;
  const oldLen = oldG.edgeLength[ou]! + (oz >= 0 ? oldG.edgeLength[oz]! : 0);
  const newLen = upLen + (nz >= 0 ? g.edgeLength[nz]! : 0);
  const x = (((oe === oz ? oldG.edgeLength[ou]! : 0) + s) * newLen) / oldLen;
  if (nz >= 0 && x > upLen) {
    out.edge = nz;
    out.s = Math.min(x - upLen, g.edgeLength[nz]!);
  } else {
    out.edge = nu;
    out.s = Math.min(x, upLen);
  }
  return true;
}

function invalidateRoute(st: EngineState, v: number): void {
  const { store, pool } = st;
  const start = store.routeStart[v]!;
  for (let i = 0; i < store.routeLength[v]!; i++) pool.set(start, i, -1);
}

/** 换图后把重叠的车放到前车车尾之后留出的间距（米）。 */
const SETTLE_GAP = 0.01;


/**
 * 按比例换算弧长后，边长变短的边上车距也随之缩小，个别情况下可能重叠。从前往后把重叠的车放到前车车尾之后 SETTLE_GAP 处，
 * 不计入防重叠计数：这是换图带来的位置调整，不是跟车模型的数值问题。
 * 间距不能为 0：两车同速、车头紧贴车尾时，IDM 给出的减速度极大但不完全相同，停下前各自还会前进约 1e-7 m，
 * 后车减速度略小时就会压进前车，下一步被防重叠计数。
 * 放下后车尾会落到边起点之前的车放不下，移除并计入修路时移除（机动车 editRemovedVehicles，自行车另计）；夹在弧长 0 处会叠在一起。
 */
function settleOverlaps(st: EngineState): void {
  const { g, store } = st;
  for (let e = 0; e < g.edgeCount; e++) {
    let ahead = settleFront(st, e);
    if (ahead === -1) continue;
    for (let v = store.behind[ahead]!; v !== -1; ) {
      const next = store.behind[v]!;
      const limit = store.s[ahead]! - store.length[ahead]! - SETTLE_GAP;
      if (store.s[v]! > limit) {
        if (limit - store.length[v]! < 0) {
          removeOnEdit(st, v);
          v = next;
          continue;
        }
        store.s[v] = limit;
        if (store.v[v]! > store.v[ahead]!) store.v[v] = store.v[ahead]!;
      }
      ahead = v;
      v = next;
    }
  }
}

/**
 * 边 e 最前面的车与它将驶入的下一条边上最后一辆车：后者车尾还伸在 e 上时（车道变短后按比例换算的位置挤到了边的末端），
 * 把前者放到后者车尾之后 SETTLE_GAP 处，放不下的移除，直到不重叠。返回 e 上最前面的车，没有为 -1。
 */
function settleFront(st: EngineState, e: number): number {
  const { g, store, lists, nav } = st;
  for (let v = lists.front[e]!; v !== -1; v = lists.front[e]!) {
    const next = nav.next(v, e, store.cursor[v]!);
    const r = next >= 0 ? lists.rear[next]! : -1;
    if (r === -1) return v;
    const limit = g.edgeLength[e]! - g.edgeEntryS[e]! + store.s[r]! - store.length[r]! - SETTLE_GAP;
    if (store.s[v]! <= limit) return v;
    if (limit - store.length[v]! >= 0) {
      store.s[v] = limit;
      if (store.v[v]! > store.v[r]!) store.v[v] = store.v[r]!;
      return v;
    }
    removeOnEdit(st, v);
  }
  return -1;
}

/** 换图后放不下而移除车辆 v，计入机动车或自行车的"修路时移除"。 */
function removeOnEdit(st: EngineState, v: number): void {
  if (st.store.type[v] === VEHICLE_BIKE) {
    st.biking.countEditRemoved();
    st.biking.dropRider(st.store.s[v]!, st.biking.routes.mixed[st.store.edge[v]!] === 1);
  } else st.editRemovedVehicles++;
  st.removeVehicle(v);
}
