import { BIKE_RIDE_SPEED, isBikeRide } from '../../graph/bikeRide';
import { type LaneGraph, SIGN_STOP } from '../../graph/types';
import { STEP_SECONDS } from '../config';
import { LIGHT_RED, type SignalController } from '../signals/controller';
import type { EngineState } from '../state';
import { FLAG_SIGN_STOPPED } from '../vehicles';

// 信号灯和让行标志在路口规则里的部分（docs/modules/junction-signals.md"信号路口的放行规则"、docs/modules/junction-yield.md"让行标志"）。其余放行条件（冲突、出口空位）与无信号路口相同。
// - 红灯、黄灯：还没获准的车不能获准，停在停止线前；已获准、按舒适减速度停不下的车已承诺，继续通过（control.ts 的登记）。
// - 二次过街的自行车左转：停止线前总是不放行，只能经待转区的机制驶入待行区。
// - 自行车沿横道掉头（graph/bikeRide.ts）：跟这条横道的行人灯，行人灯不是绿灯、或剩下的绿灯来不及骑过去时不能进入；斑马线不限。
// - 停车让行：车在停止线前停住（车速 < waitSpeed、车头离停止线不到 STOP_SIGN_REACH）之后才能申请进入。

/** 停车让行：车头离停止线不到此值（米）、车速低于 waitSpeed 时算在停止线前停住。等待的车车头停在停止线前约 0.5 m。 */
export const STOP_SIGN_REACH = 3;

/**
 * 每个冲突的生效优先方和是否在启用的信号路口里。不在启用的信号路口时就是车道图的 conflictWinner（含让行标志），
 * 所以 autoSignals 为 false、没有玩家设的信号灯时，路口规则与 M4 之前逐位相同。
 * fixed：不按依次交替通行的冲突（信号路口里不同进口之间的）。信号路口里同一进口道的合流（车道减少）照常交替；
 * 让行标志决定的冲突按 AlternateTurns.signTurn 交替。
 */
export function conflictControl(g: LaneGraph, signals: SignalController): { winner: Uint8Array; atSignal: Uint8Array; fixed: Uint8Array } {
  const winner = g.conflictWinner.slice();
  const atSignal = new Uint8Array(g.conflictCount);
  const fixed = new Uint8Array(g.conflictCount);
  for (let k = 0; k < g.conflictCount; k++) {
    const a = g.conflictA[k]!;
    const b = g.conflictB[k]!;
    if (!signals.atSignal(a)) continue;
    atSignal[k] = 1;
    winner[k] = g.conflictSignalWinner[k]!;
    if (g.edgeSegment[a] !== g.edgeSegment[b]) fixed[k] = 1;
  }
  return { winner, atSignal, fixed };
}

/**
 * 登记时调用：车辆 v 接近连接边 conn，车头离停止线 d 米。停车让行的进口在停止线前停住时记下（FLAG_SIGN_STOPPED）。
 * 返回这辆车现在是否不能获准进入：信号灯是红灯或黄灯，或停车让行还没停住。
 */
export function entryHeld(st: EngineState, v: number, conn: number, d: number): boolean {
  if (st.signals.held(conn) || twoStage(st, conn) || rideHeld(st, conn)) return true;
  if (st.g.edgeSign[conn] !== SIGN_STOP) return false;
  const store = st.store;
  if ((store.flags[v]! & FLAG_SIGN_STOPPED) !== 0) return false;
  if (store.v[v]! < st.config.waitSpeed && d <= STOP_SIGN_REACH) {
    store.flags[v]! |= FLAG_SIGN_STOPPED;
    return false;
  }
  return true;
}

/** 判定时调用（不改状态）：车辆 v 是否因为信号灯或停车让行不能获准进入 conn。 */
export function isEntryHeld(st: EngineState, v: number, conn: number): boolean {
  if (st.signals.held(conn) || twoStage(st, conn) || rideHeld(st, conn)) return true;
  return st.g.edgeSign[conn] === SIGN_STOP && (st.store.flags[v]! & FLAG_SIGN_STOPPED) === 0;
}

/**
 * 二次过街的自行车左转（启用的信号路口里）：在停止线前只能在本进口直行绿灯时驶入待行区（holds.ts 的 tryZone），
 * 横向直行绿灯时也不能从停止线直接驶入，所以对停止线前的车总是不放行。
 */
function twoStage(st: EngineState, conn: number): boolean {
  return st.g.edgeFirstMovement[conn]! >= 0 && st.signals.atSignal(conn);
}

/** 沿横道掉头的连接边：它骑的那条横道此刻不能起步（行人灯不是绿灯，或剩下的绿灯不够按 BIKE_RIDE_SPEED 骑过去）。 */
function rideHeld(st: EngineState, conn: number): boolean {
  const g = st.g;
  if (!isBikeRide(g, conn)) return false;
  const i = g.edgeCrossingStart[conn]!;
  if (i >= g.edgeCrossingStart[conn + 1]!) return false;
  return !st.signals.rideOpen(g.crossingWalk[i]!, BIKE_RIDE_SPEED, STEP_SECONDS);
}

/** 连接边 conn 现在是红灯（不受灯控、不在启用的信号路口时为否）。 */
export function isRed(st: EngineState, conn: number): boolean {
  return st.signals.edgeLight(conn) === LIGHT_RED;
}
