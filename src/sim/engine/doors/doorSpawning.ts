import { VEHICLE_BIKE, VEHICLE_SPECS } from '../../../core/vehicleTypes';
import { idmFor } from '../laneChange/neighbors';
import { initVehicle, setEntrySpeed } from '../spawning';
import type { EngineState } from '../state';

// 从门放车（docs/modules/doors.md"出发"）：门内排在最前面的出行等门所在车道有空隙才汇入。
// 先看空隙再寻路：车道固定，空隙与路线无关，没有空隙时不占寻路额度、不抽随机数。

/** 出行在门内等超过这么久（模拟秒）就放弃，计入 Doors.gaveUp。 */
export const DOOR_WAIT_MAX = 600;

/** 每个有排队的门每步最多放一辆车，直到寻路额度用完；起始的门每步轮换，额度不会总被 id 小的门用光。 */
export function spawnFromDoors(st: EngineState): void {
  const doors = st.doors;
  if (doors.queued === 0) return;
  const ids = doors.ids();
  for (const id of ids) {
    // 放弃的是排在最前面等得最久的出行；后面的出行进来得更晚，下一步再看
    while (doors.queueLength(id) > 0 && st.time - doors.frontSince(id) > DOOR_WAIT_MAX) {
      doors.giveUp(id);
    }
  }
  if (doors.queued === 0) return;
  // 路网里的机动车到了上限：出行留在门内
  let room = st.config.vehicleLimit - motorVehicles(st);
  const start = doors.spawnTurn++ % ids.length;
  for (let k = 0; k < ids.length; k++) {
    if (st.routeBudget <= 0 || room <= 0) return;
    const id = ids[(start + k) % ids.length]!;
    if (doors.queueLength(id) > 0 && doors.lane(id) >= 0 && trySpawn(st, id)) room--;
  }
}

function motorVehicles(st: EngineState): number {
  const store = st.store;
  let n = 0;
  for (let v = 0; v < store.highWater; v++) if (store.alive[v] === 1 && store.type[v] !== VEHICLE_BIKE) n++;
  return n;
}

/** 放出了一辆车返回 true。 */
function trySpawn(st: EngineState, id: number): boolean {
  const { g, store, doors, search, config: c } = st;
  const lane = doors.lane(id);
  const type = doors.frontType(id);
  const len = VEHICLE_SPECS[type]!.length;
  if ((g.edgeVehicleTypes[lane]! & (1 << type)) === 0) {
    // 门所在路段限行这种车型：与终点不可达一样不放车
    doors.pop(id);
    st.unroutable++;
    return false;
  }
  const s = Math.max(doors.s(id), len);
  if (!hasRoom(st, lane, s, len)) return false;

  const dest = doors.frontDest(id);
  const destDoor = doors.frontDestDoor(id);
  const originParcel = doors.frontOrigin(id);
  const goal = destDoor >= 0 ? doors.ds(destDoor) : st.gateways.inDs[dest]!;
  const slot = store.add();
  initVehicle(st, slot, -1, dest, type);
  store.originDoor[slot] = id;
  store.destDoor[slot] = destDoor;
  store.originParcel[slot] = originParcel;
  st.routeBudget--;
  // 门在实线区里时只能沿门所在车道驶出
  const from = s >= g.edgeSolidStart[lane]! ? lane : -1;
  let found = goal >= 0 && search.search(doors.ds(id), goal, st.edgeStats, store.routeSeed[slot]!, from, type);
  if (!found && destDoor < 0) {
    // 门所在路段只能驶向少数出入口（例如右转进断头路）：终点换成能到的出入口之一，与出入口放车时终点不可达换终点一致
    const reach = doors.reachableGateways(id).filter((i) => i !== dest);
    if (reach.length > 0) {
      const next = reach[st.rng.int(reach.length)]!;
      st.routeBudget--;
      found = search.search(doors.ds(id), st.gateways.inDs[next]!, st.edgeStats, store.routeSeed[slot]!, from, type);
      if (found) store.dest[slot] = next;
    }
  }
  if (!found) {
    store.remove(slot);
    doors.pop(id);
    st.unroutable++;
    return false;
  }
  st.pool.assign(store, slot, search.path, search.pathLength);
  store.s[slot] = s;
  st.lists.insert(store, slot, lane);
  setEntrySpeed(st, slot);
  store.v[slot] = Math.min(store.v[slot]!, c.doorExitSpeed);
  const wait = st.time - doors.frontSince(id);
  doors.pop(id);
  doors.countDeparted(id, wait);
  return true;
}

/**
 * 车长 len 的车以 doorExitSpeed 在车道 lane 的弧长 s 处（车头）汇入是否安全：与前车（或停车点）的间距不小于
 * 最小间距 + 车头时距 × min(汇入车速, 前车车速)；后车（本边上没有时取前驱边上最靠前的车）按 IDM 跟上新车的减速度
 * 不超过舒适减速度 idmDecel；两侧相邻车道上刚从 lane 换出、画面上还压着 lane 的车不挡住落点（LaneChanger.ghostIn）。
 */
function hasRoom(st: EngineState, lane: number, s: number, len: number): boolean {
  const { g, store, lists, config: c, laneChanger } = st;
  const exit = c.doorExitSpeed;
  const nb = laneChanger.neighbors;
  nb.find(lane, s, len);
  const stop = st.edgeStop[lane]!;
  if (stop < s) return false;
  const a = nb.ahead;
  let rear = a === -1 ? Infinity : store.s[a]! - store.length[a]!;
  let leadSpeed = a === -1 || stop < rear ? 0 : store.v[a]!;
  if (a === -1) {
    // 门所在车道边很短（断头路接出的 8 m 小段）时，前车已驶入后继边：按后继边最靠后的车算前车
    const laneLength = g.edgeLength[lane]!;
    for (let k = g.succStart[lane]!; k < g.succStart[lane + 1]!; k++) {
      const r = lists.rear[g.succ[k]!]!;
      if (r === -1) continue;
      const pos = laneLength + store.s[r]! - store.length[r]!;
      if (pos < rear) {
        rear = pos;
        leadSpeed = store.v[r]!;
      }
    }
  }
  if (Math.min(rear, stop) - s < c.idmMinGap + Math.min(exit, leadSpeed) * c.idmHeadway) return false;
  const f = nb.follower;
  if (f !== -1 && (nb.followerGap < c.idmMinGap || idmFor(st, f, store.edge[f]!, nb.followerGap, exit) < -c.idmDecel)) return false;
  const left = g.edgeLeft[lane]!;
  const right = g.edgeRight[lane]!;
  if (left !== -1 && laneChanger.ghostIn(lane, left, s, len, c.idmMinGap, -1, 0)) return false;
  if (right !== -1 && laneChanger.ghostIn(lane, right, s, len, c.idmMinGap, -1, 0)) return false;
  return true;
}
