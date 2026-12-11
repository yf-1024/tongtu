import {
  CONFLICT_CROSSING,
  CONFLICT_MERGE,
  EDGE_CONNECTION,
  EDGE_LANE,
  type LaneGraph,
  RULE_FALLBACK,
  RULE_RIGHT_SIDE,
  RULE_ROAD_CLASS,
  RULE_SIGN,
  RULE_TURN,
  TURN_UTURN,
} from '../../graph/types';
import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import type { EngineState } from '../state';
import { FLAG_HOLD, FLAG_JUNCTION_FORCED, FLAG_STOPPED } from '../vehicles';
import { type AlternateTurns, SIDE_A, SIDE_B } from './alternate';
import type { ArrivalTimes } from './arrival';
import type { ConflictReach } from './bodyWidth';
import type { ConnectionClaims, EdgeCounter } from './claims';

// 无信号路口的放行条件（docs/modules/junction-yield.md"放行条件"）：冲突点的时间窗口、出口车道的空位。
// 到达和离开冲突点的时间用简单的运动学估计：最早按最大加速度加速到连接边的期望速度，
// 最晚按较小的加速度；两者之间的误差由 junctionTimeMargin 吸收。

/** 车辆相对路口的状态（store.junctionState）。 */
export const J_NONE = 0;
/** 已登记、还没到申请距离：其他进口按"将要到达"考虑它。 */
export const J_APPROACH = 1;
/** 已获准进入，还能在停止线前停下，每步重新判定。 */
export const J_GO = 2;
/** 已承诺：已驶入连接边，或来不及在停止线前停下。所有冲突方都要避让它，不论优先权。 */
export const J_COMMIT = 3;
/** 在停止线前等待：有冲突。 */
export const J_WAIT_CONFLICT = 4;
/** 在停止线前等待：出口车道没有空位。 */
export const J_WAIT_EXIT = 5;
/** 在停止线前等待：同一车道上前面的车在等。 */
export const J_WAIT_QUEUE = 6;
/** 在停止线前等待：信号灯是红灯或黄灯，或停车让行的进口还没在停止线前停住（signalRules.ts）。防死锁兜底不选这种车。 */
export const J_WAIT_CONTROL = 7;
/** 在停止线前等人行横道上的人走过（crosswalkYield.ts）。不计入 junctionWait，不参与防死锁兜底。 */
export const J_WAIT_PED = 8;

/**
 * 先到先走时，优先方由这几条规则决定的冲突才按到达先后；其他规则（例如掉头让所有方向）决定的冲突一直按优先权。
 */
function ordersByArrival(rule: number): boolean {
  return rule === RULE_ROAD_CLASS || rule === RULE_TURN || rule === RULE_RIGHT_SIDE || rule === RULE_FALLBACK;
}

/** conflictsClear 的结果：可以进入。 */
export const CLEAR = 0;
/**
 * 只被应当让本车的车挡住：先到先走时比本车后到、但已承诺或来不及舒适地停下的车；让行标志决定的冲突按交替轮到本车时，
 * 对方已承诺或来不及舒适地停下的车。对方还能停下的车要让本车。
 */
export const BLOCKED_BY_LATER = 1;
/** 被先到的车（含已承诺的车）挡住；主干路优先时除让行标志的交替轮到本车以外，不能进入的情况都是这个结果。 */
export const BLOCKED = 2;

/** 出口车道最后一辆车的加速度低于 −此值（m/s²）时视为在减速，可能就要停下。 */
const BRAKING_ACCEL = 0.5;

export function isWaiting(state: number): boolean {
  return state >= J_WAIT_CONFLICT;
}

/** 从速度 v 起以加速度 a 加速到 vmax（v ≥ vmax 时保持 v）走完距离 d 的时间。 */
export function travelTime(d: number, v: number, vmax: number, a: number): number {
  if (d <= 0) return 0;
  if (v >= vmax) return d / Math.max(v, 0.1);
  const dAcc = (vmax * vmax - v * v) / (2 * a);
  if (d <= dAcc) return (Math.sqrt(v * v + 2 * a * d) - v) / a;
  return (vmax - v) / a + (d - dAcc) / vmax;
}

/** 车辆 slot 沿连接边 conn 再走 d 米的最早时间。 */
export function earliestTime(st: EngineState, slot: number, conn: number, d: number): number {
  const v = st.store.v[slot]!;
  const vmax = st.store.desiredSpeedOn(st.g, slot, conn);
  return travelTime(d, v, Math.max(v, vmax), st.store.accel[slot]!);
}

/** 车辆 slot 沿连接边 conn 再走 d 米的最晚时间（估计）：加速度按 a × slowAccel。 */
export function latestTime(st: EngineState, slot: number, conn: number, d: number, slowAccel = st.config.junctionSlowAccel): number {
  const v = st.store.v[slot]!;
  const vmax = st.store.desiredSpeedOn(st.g, slot, conn);
  return travelTime(d, Math.min(v, vmax), vmax, st.store.accel[slot]! * slowAccel);
}

/** 车辆在本步开始时停着且没有加速：被前车或停车点挡住，不会自己开动。 */
export function isBlocked(st: EngineState, slot: number): boolean {
  return (st.store.flags[slot]! & FLAG_STOPPED) !== 0;
}

/** 登记 k 的车是否已承诺（含防死锁兜底选中的车）。 */
export function claimCommitted(st: EngineState, claims: ConnectionClaims, k: number): boolean {
  if (claims.committed[k] === 1) return true;
  const y = claims.vehicle[k]!;
  return st.store.junctionState[y] === J_COMMIT || (st.store.flags[y]! & FLAG_JUNCTION_FORCED) !== 0;
}

/**
 * 出口车道是否有空位（不堵路口；合流时还要有跟车间隙）。
 * 空位 = 出口车道上最后一辆车的车尾位置，加上它在本车到达前还会前进的距离：没有在减速时按当前车速前进，
 * 在减速时最多按舒适减速度停下的距离。已获准或已承诺、还没驶上出口车道的车每辆占"车长 + s0"。
 * 参与合流冲突的连接再多留半个车头时距，汇入后不必急刹。
 * 已获准的车（granted）只检查按当前车速前进的空位、不留合流间隙：出口车道最后一辆车加减速的变化
 * 会让严格条件来回翻转，已获准的车被反复收回放行、在停止线前急刹。
 * reserved：先给别的进口登记得更早的车留出的位置数（先到先走，arrival.ts）。
 */
export function exitHasRoom(
  st: EngineState,
  outClaims: EdgeCounter,
  hasMerge: Uint8Array,
  slot: number,
  conn: number,
  pos: number,
  granted: boolean,
  reserved: number,
): boolean {
  const { g, store, lists, config: c } = st;
  const out = g.edgeOutLane[conn]!;
  const r = lists.rear[out]!;
  let space = Infinity;
  let vRear = 0;
  let braking = false;
  // 最后一辆车的前车慢下来时，最后一辆车最多前进到跟上它（排队压缩），不按当前车速一直前进：否则放行后出口排队停下，
  // 本车停在出口横道上（实施条例第五十三条：前方路口阻塞时停在路口以外）。已获准的车不看，免得放行来回翻转
  let closeUp = Infinity;
  if (r !== -1) {
    space = store.s[r]! - store.length[r]!;
    vRear = store.v[r]!;
    braking = !granted && store.acc[r]! < -BRAKING_ACCEL;
    const a = store.ahead[r]!;
    if (!granted && a !== -1 && store.v[a]! < c.junctionSlowSpeed) closeUp = Math.max(0, store.s[a]! - store.length[a]! - c.idmMinGap - store.s[r]!);
  }
  if (st.edgeStop[out]! < space) {
    space = st.edgeStop[out]!;
    vRear = 0;
  }
  if (space === Infinity) return true;
  const d = g.edgeLength[conn]! - pos;
  const tReach = earliestTime(st, slot, conn, d);
  const v = store.v[slot]!;
  const vReach = Math.min(store.desiredSpeedOn(g, slot, conn), Math.sqrt(v * v + 2 * store.accel[slot]! * d));
  const advance = Math.min(closeUp, braking ? Math.min(vRear * tReach, (vRear * vRear) / (2 * c.idmDecel)) : vRear * tReach);
  const unit = store.length[slot]! + c.idmMinGap;
  const need = (outClaims.value[out]! + 1 + reserved) * unit + (hasMerge[conn] === 1 && !granted ? 0.5 * vReach * store.headway[slot]! : 0);
  return space + advance >= need;
}

/** conflictsClear 的可选输出（车辆详情用）：挡住本车的第一辆车的槽位；没有为 -1，调用前置 -1。 */
export interface ConflictProbe {
  blocker: number;
}

/** 等待 wait 秒的车放行条件里的时间余量：等待超过 junctionMarginShrinkStart 后线性减小，最小 junctionMarginMin。 */
export function timeMargin(st: EngineState, wait: number): number {
  const c = st.config;
  return shrinkMargin(c.junctionTimeMargin, wait, c.junctionMarginShrinkStart, c.junctionMarginShrinkEnd, c.junctionMarginMin);
}

/** 让行标志决定的冲突里，让行一方等待 wait 秒时的时间余量（junctionSignShrinkStart … junctionSignShrinkEnd 秒之间减到 junctionSignMarginMin）。 */
export function signMargin(st: EngineState, wait: number): number {
  const c = st.config;
  return shrinkMargin(c.junctionTimeMargin, wait, c.junctionSignShrinkStart, c.junctionSignShrinkEnd, c.junctionSignMarginMin);
}

function shrinkMargin(margin: number, wait: number, start: number, end: number, min: number): number {
  const t = (wait - start) / (end - start);
  if (t <= 0) return margin;
  return margin + (min - margin) * Math.min(1, t);
}

/** 还没承诺的车 y（车头在连接边起点前 -yPos 米）按舒适减速度 b 能否停在停止线前。 */
function canStopComfortably(st: EngineState, y: number, yPos: number): boolean {
  const v = st.store.v[y]!;
  return yPos < 0 && (v * v) / (2 * st.config.idmDecel) <= -yPos;
}

/**
 * 冲突点的时间窗口是否都空着。对每个冲突，本车的窗口是 [最早到达 − 余量, 最晚离开 + 余量]；
 * 交叉冲突点按车身宽度加宽（reach，两条路径各自的冲突点前、后）：从冲突点前 before 处算到达，到车尾离开冲突点后 after 处算离开。
 * 余量：对方车流畅通（claims.isQueued 为假）、对方车辆车速不低于 junctionSlowSpeed 时，随本车的等待时间减小，否则固定为
 * junctionTimeMargin。让行标志决定的冲突里本车是让行一方时按 signMargin 减小（两种 junctionRule 都是）；其余冲突主干路优先时按
 * timeMargin 减小，先到先走时不减小（等待的车靠先后轮到）。
 * 冲突边上会计入的车：已承诺的车（不论优先权），以及：
 * - 主干路优先（junctionRule 为 'priority'）：对方优先时已获准或将要到达的车；在停止线前等待的车不会到达，不计。
 * - 先到先走（'firstCome'，arrival.ts）：对方先到时，已获准或将要到达的车计入；在停止线前等待冲突的车只在
 *   结果为 BLOCKED_BY_LATER 时计入（它只等后到的车，后到的车让它才能走），因出口没有空位或前车在等而等待的车不计。
 *   本车先到时，只计入对方按舒适减速度停不下的车。优先方不是由道路等级、转向、右方来车或兜底规则决定的冲突
 *   （掉头让所有方向、让行标志）不按先后，按主干路优先的方式让行。
 * - 启用的信号路口里的冲突（JunctionControl.atSignal）：按信号路口的优先方（winner，按转向）让行，不按先后；
 *   对方是红灯或黄灯时，还没承诺的车不计。
 * 合流冲突、以及优先一方慢行或排队时让行标志决定的冲突，按依次交替通行（alternate.ts）轮到本车时，对方按舒适减速度停不下的车
 * 也要避让；交替通行时不按先到先走。以下冲突按交替轮到对方时，对方在停止线前等冲突、结果为 BLOCKED_BY_LATER 的车也计入
 * （它只等本侧已承诺的车，本侧还能停下的车不让它，本侧车流连续时它一直等不到空档），即严格按轮次走：让行标志决定的冲突；
 * 按右侧来车分主次的合流（如车道减少处，实施条例第五十三条）；没有任何进口装让行标志的路口里按转向分主次的合流
 * （道路交通安全法第四十五条）。按道路等级分主次的合流、有让行标志的路口里按转向分主次的合流不严格交替
 * （实施条例第五十二条第一项），见决策记录"无信号路口的让行规则"。
 * forced 的车（防死锁兜底）只避让已承诺的车。无信号路口里机动车为冲突等待满 junctionBikeWait 秒后，对还没承诺的自行车同样只避让已承诺的。
 * 在路口里的等待点前等着的车（holds.ts 的 holdsShort）不会到达它等待点之后的冲突点，不计。
 * 本车是在路口里等对向空档的许可左转机动车（带 FLAG_HOLD、连接边有许可左转等待点；待行区里的车放行时 FLAG_ZONE 已清，
 * 要按连接边判断）时，与机动车的交叉冲突余量一律取 permissiveHoldMargin，最晚离开时间按正常加速度估；合流冲突（出口与对向右转）
 * 和与自行车的冲突不变。它停在冲突点前、起步就进冲突区，按 2 s 余量和 0.7 倍加速度要约 7.5 s 的对向间隙才走，远长于可插车间隙理论
 * 的临界间隙 4.5 s（M5.7-P18）。
 * limit：本车只驶到连接边上弧长 limit 处的等待点（holds.ts）：之后的冲突点不看，车身停下后仍压着的冲突点按一直占着算。
 */
export function conflictsClear(
  st: EngineState,
  claims: ConnectionClaims,
  turns: AlternateTurns,
  reach: ConflictReach,
  arrival: ArrivalTimes,
  slot: number,
  conn: number,
  pos: number,
  forced: boolean,
  limit = Infinity,
  probe?: ConflictProbe,
): number {
  const { g, store, signals, config: c } = st;
  const { winner, atSignal, holds } = st.junctions;
  st.junctions.conflictChecks++;
  let later = false;
  const firstCome = c.junctionRule === 'firstCome';
  const wait = store.junctionWait[slot]!;
  const shrunk = firstCome ? c.junctionTimeMargin : timeMargin(st, wait);
  let signShrunk = -1;
  const len = store.length[slot]!;
  const holder = (store.flags[slot]! & FLAG_HOLD) !== 0 && conn < g.bikeEdgeStart && holds.permissive[conn]! >= 0;
  // 开口处要求强插的掉头车：开口直行连接上还没获准、能舒适停下的车会被拦在开口外（control.ts 的 uturnForced），不用等它们
  const forcing = g.edgeTurn[conn] === TURN_UTURN && st.junctions.uturnForcing(conn);
  // 机动车等自行车等久了：不再避让还没承诺的自行车（见函数注释）
  const bikeYield = carYieldsBikes(st, slot);
  // 只遍历对方边上有登记的冲突
  const subset = claims.occupiedConflicts;
  const first = g.edgeConflictStart[conn]!;
  const count = claims.fillOccupied(conn);
  for (let j = 0; j < count; j++) {
    const k = subset.conflict[first + j]!;
    const other = subset.other[first + j]!;
    const isA = g.conflictA[k] === conn;
    const pc = isA ? g.conflictSA[k]! : g.conflictSB[k]!;
    const po = isA ? g.conflictSB[k]! : g.conflictSA[k]!;
    if (pos >= pc) continue;
    const relaxed = holder && g.conflictKind[k] === CONFLICT_CROSSING && other < g.bikeEdgeStart;
    const queued = claims.isQueued(other);
    const turn = forced ? -1 : turns.turn(st, claims, k);
    const wins = turn === -1 ? (winner[k] === 0) === isA : turn === (isA ? SIDE_A : SIDE_B);
    // 轮到本车时，对方来不及舒适地停下的车也要避让
    const strict = turn !== -1 && wins;
    const sign = g.conflictRule[k] === RULE_SIGN;
    // 交替轮到哪一侧就严格按哪一侧走的冲突，见函数注释
    const rule = g.conflictRule[k];
    const fullTurn = turn !== -1 && (sign || rule === RULE_RIGHT_SIDE || (rule === RULE_TURN && turns.signedJunction[k] === 0));
    const theirTurn = fullTurn && !wins;
    let base = shrunk;
    if (sign && !wins) {
      if (signShrunk < 0) signShrunk = signMargin(st, wait);
      base = signShrunk;
    }
    // 信号路口里同时放行的冲突只按转向让行，不按先后
    const signal = atSignal[k] === 1;
    const byOrder = firstCome && turn === -1 && !forced && !signal && ordersByArrival(g.conflictRule[k]!);
    // 对方是红灯或黄灯：还没承诺的车会停在停止线前，不用等
    const otherHeld = signal && signals.held(other);
    // 本车优先或被兜底放行时只看已承诺的车
    const bike = store.type[slot] === VEHICLE_BIKE && !signal && !forced;
    if (!byOrder && (wins || forced) && !strict && claims.committedOn[other] === 0 && !(bike && longWaitingCar(st, claims, other))) continue;
    // 冲突点的加宽量按本车与对方各自的车型取（bodyWidth.ts）；窗口时间按对方车型缓存
    const selfType = store.type[slot]!;
    let tType = -1;
    let tIn = -1;
    let tOut = -1;
    for (let q = claims.head[other]!; q !== -1; q = claims.next[q]!) {
      const y = claims.vehicle[q]!;
      if (y === slot) continue;
      const yType = store.type[y]!;
      const r = reach.enter(k, isA, selfType, yType);
      if (pc - r >= limit) continue;
      const rOut = reach.leave(k, isA, selfType, yType);
      const oIn = reach.enter(k, !isA, yType, selfType);
      const oOut = reach.leave(k, !isA, yType, selfType);
      const yPos = claims.pos[q]!;
      const yLen = store.length[y]!;
      if (yPos - yLen >= po + oOut) continue;
      const committed = claimCommitted(st, claims, q);
      if (otherHeld && !committed) continue;
      if (holds.any && holds.holdsShort(y, other, po - oIn)) continue;
      // 已承诺的车也排先后：本车先到、被后到却已承诺的车挡住时，结果仍是 BLOCKED_BY_LATER
      // 自行车：停止线前等冲突满 junctionBikeWait 秒的机动车，按它先到处理（不看先后和优先权），自行车在它前面停下
      const yLong = bike && isLongWaitingCar(st, y);
      // 还没驶入路口的自行车一律停下，不按时间窗口：窗口足够时放行的自行车要几秒后才到冲突点，连续的车流里机动车的窗口始终被它们占着
      if (yLong && pos < 0) return BLOCKED;
      const xFirst = byOrder && !yLong && arrival.first(slot, conn, pc - r, y, other, po - oIn, wins);
      if (!committed && !yLong) {
        if (bikeYield && store.type[y] === VEHICLE_BIKE && !signal) continue;
        if (forcing && st.junctions.openingThrough[other] === 1 && store.junctionState[y] !== J_GO && canStopComfortably(st, y, yPos)) continue;
        if (byOrder) {
          if (xFirst) {
            if (canStopComfortably(st, y, yPos)) continue;
          } else {
            const ys = store.junctionState[y]!;
            if (ys === J_WAIT_EXIT || ys === J_WAIT_QUEUE || ys === J_WAIT_CONTROL || ys === J_WAIT_PED || (ys === J_WAIT_CONFLICT && !arrival.isReady(y))) continue;
          }
        } else if (wins || forced) {
          if (!strict || canStopComfortably(st, y, yPos)) continue;
        } else {
          const ys = store.junctionState[y]!;
          if (isWaiting(ys) && !(theirTurn && ys === J_WAIT_CONFLICT && arrival.isReady(y))) continue;
        }
      }
      if (tType !== yType) {
        tType = yType;
        tIn = earliestTime(st, slot, conn, pc - r - pos);
        tOut = pc + rOut + len > limit ? Infinity : latestTime(st, slot, conn, pc + rOut + len - pos, relaxed ? 1 : c.junctionSlowAccel);
      }
      // 对缓慢的车也减小余量时，更多车在间隔很小时驶入，路口里几辆已承诺的车会互相挡住冲突点、都停下
      const margin = relaxed ? c.permissiveHoldMargin : queued || store.v[y]! < c.junctionSlowSpeed ? c.junctionTimeMargin : base;
      const xIn = tIn - margin;
      const xOut = tOut + margin;
      const yIn = yPos >= po - oIn ? 0 : earliestTime(st, y, other, po - oIn - yPos);
      if (yIn >= xOut) continue;
      const stuck = committed && store.edge[y] === other && store.v[y]! < c.waitSpeed;
      const yOut = stuck ? Infinity : latestTime(st, y, other, po + oOut + yLen - yPos);
      if (yOut <= xIn) continue;
      if (!xFirst && !(fullTurn && wins)) {
        if (probe) probe.blocker = y;
        return BLOCKED;
      }
      if (probe && probe.blocker < 0) probe.blocker = y;
      later = true;
    }
  }
  return later ? BLOCKED_BY_LATER : CLEAR;
}

/**
 * 机动车 y 是否要求自行车让它（无信号路口）：连续为冲突等待满 junctionBikeWait 秒，或它的进口车道在 junctionBikeHold 秒内有车满足过这一条
 * （等满的车通过后，后面排着的车趁自行车还停着一起过，不必每辆都再等一遍）。
 */
function carYieldsBikes(st: EngineState, y: number): boolean {
  const { store, g, config: c } = st;
  if (store.type[y] === VEHICLE_BIKE) return false;
  const conn = store.junctionEdge[y]!;
  if (conn === -1) return false;
  const lane = g.edgeInLane[conn]!;
  const marks = st.junctions.bikeYieldAt;
  if (store.conflictWait[y]! >= c.junctionBikeWait) {
    marks[lane] = st.time;
    return true;
  }
  return st.time - marks[lane]! <= c.junctionBikeHold;
}

/** 机动车 y 在停止线前等冲突（或已获准、还没承诺）并要求自行车让它（carYieldsBikes）：自行车在它前面停下，见 conflictsClear。 */
function isLongWaitingCar(st: EngineState, y: number): boolean {
  const state = st.store.junctionState[y];
  return (state === J_WAIT_CONFLICT || state === J_GO) && carYieldsBikes(st, y);
}

function longWaitingCar(st: EngineState, claims: ConnectionClaims, conn: number): boolean {
  for (let q = claims.head[conn]!; q !== -1; q = claims.next[q]!) if (isLongWaitingCar(st, claims.vehicle[q]!)) return true;
  return false;
}

/** 每条连接边是否参与合流冲突：合流时出口车道上还要留出跟车间隙。 */
export function mergeFlags(g: LaneGraph): Uint8Array {
  const out = new Uint8Array(g.edgeCount);
  for (let k = 0; k < g.conflictCount; k++) {
    if (g.conflictKind[k] !== CONFLICT_MERGE) continue;
    out[g.conflictA[k]!] = 1;
    out[g.conflictB[k]!] = 1;
  }
  return out;
}

/**
 * 每条车道边（含非机动车道边）是否有连接边作为后继，即车辆可能在它的末端进入路口；进口车道接着掉头段车道边的前一段也算（车在它上面就登记）。
 * 混行车道接出的补充自行车连接不在后继表里（graph/pack.ts），但混行车道总有机动车连接，同样算。
 */
export function feedsJunction(g: LaneGraph): Uint8Array {
  const out = new Uint8Array(g.edgeCount);
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.edgeKind[e] !== EDGE_LANE) continue;
    for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
      const n = g.succ[k]!;
      if (g.edgeKind[n] === EDGE_CONNECTION || g.edgeUturnZone[n] === 1) out[e] = 1;
    }
  }
  return out;
}

/** 掉头段车道边 z 之前的那一段进口车道（唯一的前驱）。 */
export function zoneUpstream(g: LaneGraph, z: number): number {
  return g.pred[g.predStart[z]!]!;
}

/**
 * 车头在边 e 的弧长 s 处、登记在连接边 conn 上的车相对 conn 起点的位置（米，还没驶入时为负）：在 conn 上是 s；
 * 在进口车道上是 s 减去到 conn 起点的距离，在掉头段车道边之前的那一段上还要减去掉头段车道边的长度。
 */
export function approachPos(g: LaneGraph, e: number, s: number, conn: number): number {
  if (e === conn) return s;
  const lane = g.edgeInLane[conn]!;
  return e === lane ? s - g.edgeLength[e]! : s - g.edgeLength[e]! - g.edgeLength[lane]!;
}

/** 边 e 是连接边 conn 的进口车道，或是它的进口车道（掉头段车道边）之前的那一段。 */
export function approachesFrom(g: LaneGraph, e: number, conn: number): boolean {
  const lane = g.edgeInLane[conn]!;
  return e === lane || (g.edgeUturnZone[lane] === 1 && zoneUpstream(g, lane) === e);
}
