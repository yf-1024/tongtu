import type { LaneGraph } from '../../graph/types';
import { isBikeRide } from '../../graph/bikeRide';
import type { EngineState } from '../state';
import { earliestTime, latestTime } from './rules';

// 转弯车让行人（docs/modules/pedestrians.md"车辆让行"）：车辆驶过连接边穿过的人行横道前，查横道上它要经过的横向区间在它驶过的时段里有没有人。

/**
 * 车辆 slot 沿连接边 conn、车头在 pos（停止线前为负），驶过前方还没到达的横道时会不会碰到人。
 * 时间窗口：车头到横道带起点的最早时刻 − margin，到车尾离开横道带的最晚时刻 + margin（与冲突点的时间窗口同一套估计）。
 * 车头已进入横道带的横道不看：已经停不下来。
 * limit：只驶到连接边上弧长 limit 处的等待点（holds.ts）时，之后的横道不看，停下后车身仍压着的横道按一直占着算。
 * zebraWalkingOnly：斑马线只看已经在走的人（驶过停止线的车，同 crosswalkStopGap）。
 */
export function crosswalkBlocked(
  st: EngineState,
  slot: number,
  conn: number,
  pos: number,
  margin: number,
  limit = Infinity,
  zebraWalkingOnly = false,
): boolean {
  return crosswalkBlocker(st, slot, conn, pos, margin, limit, zebraWalkingOnly) >= 0;
}

/** 同 crosswalkBlocked，返回挡住车的第一条横道（连接边穿过横道的下标 crossing*）；没有为 -1。 */
export function crosswalkBlocker(
  st: EngineState,
  slot: number,
  conn: number,
  pos: number,
  margin: number,
  limit = Infinity,
  zebraWalkingOnly = false,
): number {
  const ped = st.pedestrians;
  if (!ped) return -1;
  const { g, store, config: c } = st;
  // 沿横道掉头的自行车和行人在同一条横道上同向或对向走，按行人灯起步后穿行，不等横道上的人走空（否则人流不断时永远走不了）
  if (isBikeRide(g, conn)) return -1;
  const len = store.length[slot]!;
  for (let i = g.edgeCrossingStart[conn]!; i < g.edgeCrossingStart[conn + 1]!; i++) {
    const sIn = g.crossingSIn[i]!;
    if (pos >= sIn || sIn >= limit) continue;
    const tIn = st.time + earliestTime(st, slot, conn, sIn - pos) - margin;
    const sOut = g.crossingSOut[i]! + len;
    const tOut = sOut > limit ? Infinity : st.time + latestTime(st, slot, conn, sOut - pos) + margin;
    const now = zebraWalkingOnly && st.signals.crosswalkZebra[g.crossingWalk[i]!] === 1 ? Infinity : st.time;
    if (ped.occupied(i, tIn, tOut, c.pedestrianClearance, now)) return i;
  }
  return -1;
}

/** 车辆 slot 在连接边 conn 上、车头在 pos，因横道上的人静止时，报给斑马线的车人轮流放行（Pedestrians.noteVehicleWait）。 */
export function noteWaitForPedestrians(st: EngineState, slot: number, conn: number, pos: number, i: number): void {
  const { store } = st;
  if (store.v[slot]! >= st.config.waitSpeed) return;
  st.pedestrians?.noteVehicleWait(st.g.crossingWalk[i]!, store.id[slot]!, store.waitTime[slot]!, st.time, conn, pos - store.length[slot]!);
}

/** 横道上有人、车来不及按 junctionCommitDecel 停下时，仍按这个减速度（m/s²）急停让行：约 0.6 g，轿车紧急制动的常见下限。 */
export const PEDESTRIAN_STOP_DECEL = 6;

/** 让行人时车头停在横道带前的距离（m）。 */
const STOP_BEFORE_CROSSWALK = 0.5;

/**
 * 车头离横道带起点 d 米、车速 v 时，能否按 junctionCommitDecel 停在横道带前。
 * 不用舒适减速度：IDM 在间隙接近期望间隙时才开始减速，按舒适减速度判断会在车开始减速后不久判成停不下而放开。
 * 已经慢到 waitSpeed 以下、车头还没进横道带的车算停得下：停在停车点前时车速不会正好为 0。
 */
export function canStopBeforeCrosswalk(st: EngineState, d: number, v: number): boolean {
  if (d <= 0) return false;
  return v < st.config.waitSpeed || d - STOP_BEFORE_CROSSWALK >= (v * v) / (2 * st.config.junctionCommitDecel);
}

/** 车速不高于它（m/s）的车才用 mustKeepStopping 的宽判断：正常速度驶近的车仍按 canStopBeforeCrosswalk，人等它先过。 */
const SLOW_SPEED = 2;

/**
 * 路口里车是否继续为横道上的人让：车头在横道带前（d > 0），且慢于 waitSpeed，或按 PEDESTRIAN_STOP_DECEL 能停住。
 * 人是在车「停得下」（canStopBeforeCrosswalk）时起步的，车随后按 IDM 减速，减速不够强、车头离横道带只剩一两米时，
 * 若仍用同一个判断，车会判成停不下而放开加速，冲进刚起步的人里（M5-P242）。只对慢车（SLOW_SPEED）放宽，快车保持原判断。
 */
export function mustKeepStopping(st: EngineState, d: number, v: number): boolean {
  if (v > SLOW_SPEED) return canStopBeforeCrosswalk(st, d, v);
  if (d <= 0) return false;
  return v < st.config.waitSpeed || d >= (v * v) / (2 * PEDESTRIAN_STOP_DECEL);
}

/**
 * 路口里按实际位置让行：车头在横道带前、还停得下（mustKeepStopping）、横道上它要经过的位置有人或马上有人（窗口不加余量）时，
 * 返回交给 IDM 的静止前车间隙（车头停在横道带前 STOP_BEFORE_CROSSWALK 处）；没有约束时为 Infinity。
 * 车在停止线前起步、或在路口里排队慢慢挪到横道前时，离横道带只有一两米，停车点不能按 idmMinGap 留在横道带前更远处。
 */
export function crosswalkStopGap(st: EngineState, slot: number, conn: number, pos: number): number {
  const i = crosswalkStopCrossing(st, slot, conn, pos);
  if (i < 0) return Infinity;
  noteWaitForPedestrians(st, slot, conn, pos, i);
  return st.g.crossingSIn[i]! - pos - STOP_BEFORE_CROSSWALK + st.config.idmMinGap;
}

/** crosswalkStopGap 的判断部分，只读：返回要在它前面停车的第一条横道（crossing* 的下标）；没有为 -1。 */
export function crosswalkStopCrossing(st: EngineState, slot: number, conn: number, pos: number): number {
  const ped = st.pedestrians;
  if (!ped) return -1;
  const { g, store, config: c } = st;
  if (isBikeRide(g, conn)) return -1;
  const v = store.v[slot]!;
  const len = store.length[slot]!;
  for (let i = g.edgeCrossingStart[conn]!; i < g.edgeCrossingStart[conn + 1]!; i++) {
    const d = g.crossingSIn[i]! - pos;
    if (!mustKeepStopping(st, d, v)) continue;
    const tIn = st.time + earliestTime(st, slot, conn, d);
    const tOut = st.time + latestTime(st, slot, conn, g.crossingSOut[i]! + len - pos);
    // 驶过停止线的车在斑马线前只让已经在走的人：在等的人和还没到的人等它过去（Pedestrians.vehicleBlocks）
    const now = pos >= 0 && st.signals.crosswalkZebra[g.crossingWalk[i]!] === 1 ? Infinity : st.time;
    if (ped.occupied(i, tIn, tOut, c.pedestrianClearance, now)) return i;
  }
  return -1;
}

/** 连接边 conn 上的本进口横道（起点在连接边前半段、出口端最远的一条，crossing* 的下标）；没有为 -1。 */
export function entryCrossing(g: LaneGraph, conn: number): number {
  let best = -1;
  for (let i = g.edgeCrossingStart[conn]!; i < g.edgeCrossingStart[conn + 1]!; i++) {
    if (g.crossingSIn[i]! < g.edgeLength[conn]! / 2 && (best < 0 || g.crossingSOut[i]! > g.crossingSOut[best]!)) best = i;
  }
  return best;
}
