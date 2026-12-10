import { EDGE_CONNECTION, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN, type LaneGraph } from '../../graph/types';
import { STOP_LINE_SETBACK, STOP_LINE_WIDTH } from '../../../core/geometry/constants';
import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import type { EngineState } from '../state';
import {
  FLAG_HOLD,
  FLAG_JUNCTION_FORCED,
  FLAG_JUNCTION_REQUEST,
  FLAG_SIGNAL_CLEARED,
  FLAG_STOPPED,
  FLAG_ZONE,
} from '../vehicles';
import { AlternateTurns } from './alternate';
import { ArrivalTimes } from './arrival';
import { type ConflictReach, conflictReach } from './bodyWidth';
import { DIVERGE_NEAR, type DivergeTable, divergeTable } from './diverge';
import { ConnectionClaims, EdgeCounter } from './claims';
import { DeadlockWatch } from './deadlock';
import { BIKE_ZONE_GAP, Holds, minGapOf } from './holds';
import { GridlockBreaker } from './gridlock';
import { StuckRelease } from './stuck';
import {
  J_APPROACH,
  J_COMMIT,
  J_GO,
  J_NONE,
  J_WAIT_CONFLICT,
  J_WAIT_CONTROL,
  J_WAIT_EXIT,
  J_WAIT_PED,
  J_WAIT_QUEUE,
  BLOCKED_BY_LATER,
  CLEAR,
  approachPos,
  conflictsClear,
  exitHasRoom,
  isWaiting,
  mergeFlags,
  zoneUpstream,
} from './rules';
import { crosswalkBlocked, crosswalkBlocker, noteWaitForPedestrians, PEDESTRIAN_STOP_DECEL } from './crosswalkYield';
import { conflictControl, entryHeld, isEntryHeld, isRed } from './signalRules';
import { JunctionStats } from './stats';

// 无信号路口的让行（docs/modules/junction-yield.md），每步在计算加速度之前运行：
// 1. 登记：每辆车接近或正在通过哪条连接边、是否已承诺；车尾还在路口里的车登记在刚驶出的连接边上。
// 2. 判定：在申请距离内、还能停下的车，按车道从前往后判定能否进入；不能进入的在停止线前停车。
// 3. 防死锁兜底：路口里没有车在移动、有车等待超过 deadlockWait 时，让等待最久的车先走（deadlock.ts、stuck.ts）。
// 信号灯和让行标志（docs/modules/junction-signals.md）在这套机制上加约束：红灯、黄灯、停车让行还没停住的车不能获准（signalRules.ts），
// 冲突的优先方和是否按先后由 winner、atSignal 决定。许可左转在路口里等空档、待转区（holds.ts）：等待的车先于停止线前的车判定放行。
// 统计和不变量计数在父类 JunctionStats（stats.ts）。

export class JunctionControl extends JunctionStats {
  readonly claims: ConnectionClaims;
  readonly turns: AlternateTurns;
  /** 先到先走：每辆车登记的到达时间（arrival.ts）。 */
  readonly arrival: ArrivalTimes;
  /** 每个交叉冲突的占用范围在两条路径上、冲突点前后各加宽多少（米），按车身宽度、夹角和车身矩形（bodyWidth.ts）。 */
  readonly reach: ConflictReach;
  /** 同一条进口车道接出的连接边两两分开的位置（diverge.ts）。 */
  readonly diverge: DivergeTable;
  /** 每条出口车道上已获准或已承诺、还没驶上这条车道的车数。 */
  readonly outClaims: EdgeCounter;
  readonly hasMerge: Uint8Array;
  /** 掉头开口处的直通连接边：路段中间不是路口，排队车跟前车开进开口，不等出口空位（M5.7-P19a）。 */
  readonly openingThrough: Uint8Array;
  /** 开口处的掉头连接最近一次因等待太久要求强插的模拟时刻；开口直行连接在其后一小段时间内不放新车驶入。 */
  private readonly forceAt: Float64Array;
  /** 每条进口车道上最近一次有机动车为冲突等满 junctionBikeWait 的模拟时刻（rules.ts 的 carYieldsBikes）；没有为 -Infinity。 */
  readonly bikeYieldAt: Float64Array;
  /** 每个冲突生效的优先方（0 = A，1 = B）：启用的信号路口里按转向，其余同车道图的 conflictWinner（signalRules.ts）。 */
  readonly winner: Uint8Array;
  /** 每个冲突是否在启用的信号路口里：不按先到先走。 */
  readonly atSignal: Uint8Array;
  /** 连接边 → 路口编号（0 … junctionCount-1）；车道边为 -1。 */
  readonly junctionOf: Int32Array;
  readonly junctionCount: number;

  /** 本步要判定的进口车道（按登记时第一次遇到的顺序）。 */
  private readonly lanes: Int32Array;
  private laneCount = 0;
  private readonly laneMark: Uint8Array;

  /** 停止线前因冲突等待的车的兜底（deadlock.ts）。 */
  private readonly deadlock: DeadlockWatch;
  private readonly gridlock: GridlockBreaker;

  /** 停在路口里互相避让的车的兜底（stuck.ts）。 */
  readonly stuck: StuckRelease;
  /** 驶过停止线、停在连接边上的等待点前的车（holds.ts）。 */
  readonly holds: Holds;

  constructor(st: EngineState) {
    super(st);
    const g: LaneGraph = st.g;
    this.claims = new ConnectionClaims(g.edgeCount);
    const control = conflictControl(g, st.signals);
    this.winner = control.winner;
    this.atSignal = control.atSignal;
    this.turns = new AlternateTurns(g, control.fixed);
    this.arrival = new ArrivalTimes(st);
    this.reach = conflictReach(g, st.config, control.atSignal, st.pathMemo);
    this.diverge = divergeTable(g, DIVERGE_NEAR, st.pathMemo);
    this.outClaims = new EdgeCounter(g.edgeCount);
    this.hasMerge = mergeFlags(g);
    this.junctionOf = new Int32Array(g.edgeCount).fill(-1);
    const byNode = new Map<number, number>();
    for (let e = 0; e < g.edgeCount; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      const node = g.edgeFromNode[e]!;
      let j = byNode.get(node);
      if (j === undefined) byNode.set(node, (j = byNode.size));
      this.junctionOf[e] = j;
    }
    this.junctionCount = byNode.size;
    // 图里没有节点种类：开口节点是只有两条臂、有从进口线（entryS = 0）出发的掉头连接的路口（多臂路口允许掉头时同样有这种连接），
    // 或主辅路进出口：只有两条臂、同时有直行和左右转（横移）连接（普通两臂节点只有直行）
    const arms = new Map<number, Set<number>>();
    const uturnAtLine = new Set<number>();
    const hasStraight = new Set<number>();
    const hasSideMove = new Set<number>();
    for (let e = 0; e < g.edgeCount; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      const node = g.edgeFromNode[e]!;
      let set = arms.get(node);
      if (!set) arms.set(node, (set = new Set()));
      set.add(g.edgeSegment[g.edgeInLane[e]!]!);
      if (g.edgeTurn[e] === TURN_UTURN && g.edgeEntryS[e] === 0) uturnAtLine.add(node);
      if (g.edgeTurn[e] === TURN_STRAIGHT) hasStraight.add(node);
      else if (g.edgeTurn[e] === TURN_LEFT || g.edgeTurn[e] === TURN_RIGHT) hasSideMove.add(node);
    }
    const openings = new Set<number>();
    for (const node of uturnAtLine) if (arms.get(node)!.size === 2) openings.add(node);
    for (const node of hasSideMove) if (hasStraight.has(node) && arms.get(node)!.size === 2) openings.add(node);
    this.openingThrough = new Uint8Array(g.edgeCount);
    this.forceAt = new Float64Array(g.edgeCount).fill(-Infinity);
    this.bikeYieldAt = new Float64Array(g.edgeCount).fill(-Infinity);
    for (let e = 0; e < g.edgeCount; e++) {
      if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeTurn[e] === TURN_STRAIGHT && openings.has(g.edgeFromNode[e]!)) this.openingThrough[e] = 1;
    }
    this.lanes = new Int32Array(g.edgeCount);
    this.laneMark = new Uint8Array(g.edgeCount);
    this.deadlock = new DeadlockWatch(st, this.junctionCount);
    this.stuck = new StuckRelease(st, this.junctionCount);
    this.gridlock = new GridlockBreaker(st);
    this.holds = new Holds(st, this.winner, this.reach, this.diverge);
  }

  update(dt: number): void {
    this.register(dt);
    this.decideAll(dt);
    this.breakDeadlocks();
  }

  private register(dt: number): void {
    const { g, store, nav, config: c } = this.st;
    this.claims.clear();
    this.outClaims.clear();
    for (let i = 0; i < this.laneCount; i++) this.laneMark[this.lanes[i]!] = 0;
    this.laneCount = 0;
    this.deadlock.clear();
    this.stuck.clear();
    this.arrival.clear();
    const holds = this.holds;
    if (holds.any) holds.clear();

    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const e = store.edge[v]!;
      const s = store.s[v]!;
      const speed = store.v[v]!;
      store.flags[v]! &= ~(FLAG_JUNCTION_REQUEST | FLAG_STOPPED);
      // 先存下来：路口里的避让在计算加速度的循环里判断对方是否停着，那时一部分车的加速度已经是本步的新值
      if (speed < c.waitSpeed && store.acc[v]! <= 0) store.flags[v]! |= FLAG_STOPPED;
      const tail = store.tailEdge[v]!;
      const slow = speed < c.junctionSlowSpeed;
      if (tail !== -1) {
        const head = g.edgeLength[tail]! + s - g.edgeEntryS[tail]!;
        if (e === g.edgeOutLane[tail] && head - g.edgeLength[tail]! < store.length[v]!) {
          this.claims.add(tail, v, head, true);
          this.claims.note(tail, slow, head, 0);
          this.stuck.note(this.junctionOf[tail]!, v);
          // 车尾还压着连接边、正在驶离的车也算路口里有车在动：它的登记还挡着冲突方，否则冲突方在它让开的前一步被误判为
          // 停住、兜底放行（M5.7-P22，示例城市掉头开口）
          if (speed >= c.waitSpeed) this.markActive(this.junctionOf[tail]!);
        } else store.tailEdge[v] = -1;
      }
      // 在路口里的等待点前等着的车：放行判定在 decideHolders，不是兜底要放开的停在路口里的车
      const holding = (store.flags[v]! & FLAG_HOLD) !== 0;

      if (store.tailEdge[v] === -1 && g.edgeKind[e] !== EDGE_CONNECTION) this.stuck.forget(v);
      const prev = store.junctionState[v]!;
      const prevConn = store.junctionEdge[v]!;
      let conn = -1;
      let state = J_NONE;
      let pos = 0;
      if (g.edgeKind[e] === EDGE_CONNECTION) {
        conn = e;
        pos = s;
        state = J_COMMIT;
        this.claimOut(e, 1);
        if (speed >= c.waitSpeed || (this.st.pedestrians && crosswalkBlocked(this.st, v, e, s, c.pedestrianTimeMargin, Infinity, true))) this.markActive(this.junctionOf[e]!);
        if (holding) holds.note(v, e, s, true);
        else this.stuck.note(this.junctionOf[e]!, v);
      } else if (this.feeds[e] === 1) {
        const lost = 1 - speed / store.desiredSpeedOn(g, v, e);
        if (lost > 0 && store.type[v] !== VEHICLE_BIKE) this.delaySum[g.edgeClassRank[e]!]! += lost * dt;
        let d = g.edgeLength[e]! - s;
        const brake = (speed * speed) / (2 * c.idmDecel);
        const range = Math.max(brake + c.junctionRequestMargin, speed * c.junctionLookahead);
        if (d <= range) {
          let n = nav.next(v, e, store.cursor[v]!);
          // 进口车道前一段上、接着驶入掉头段车道边的车：按到停止线的距离登记在掉头段车道边接出的连接边上，停在停止线前
          if (n !== -1 && g.edgeUturnZone[n] === 1) {
            d += g.edgeLength[n]!;
            n = d <= range ? nav.next(v, n, nav.nextCursor) : -1;
          }
          if (n !== -1 && g.edgeKind[n] === EDGE_CONNECTION) {
            const lane = g.edgeInLane[n]!;
            conn = n;
            pos = -d;
            if (prevConn !== n) store.flags[v]! &= ~FLAG_SIGNAL_CLEARED;
            const held = entryHeld(this.st, v, n, d);
            const sticky = prevConn === n && (prev === J_GO || isWaiting(prev));
            // 承诺不会撤回。已获准的车按舒适减速度来不及停下就算承诺，不再收回放行；其余的车按更大的减速度判断。
            // 红灯、黄灯（或停车让行还没停住）时只有已获准的车能这样承诺：黄灯时停不下的车继续通过，其余的车急刹也要停住
            const commitDecel = sticky && prev === J_GO ? c.idmDecel : c.junctionCommitDecel;
            const mayCommit = !held || (sticky && prev === J_GO);
            const kept = prev === J_COMMIT && prevConn === n;
            let commit = kept || (mayCommit && (speed * speed) / (2 * commitDecel) > d);
            // 两个路口间的进口道很短时，车一进入范围就按舒适的停车距离算成"停不下"而承诺，不经过任何判定；
            // 此时横道上有人（或马上有人），而按行人急停减速度还停得下，就不承诺，走判定在停止线前让行
            if (commit && !kept && prev !== J_GO && this.st.pedestrians && (speed * speed) / (2 * PEDESTRIAN_STOP_DECEL) <= d) {
              if (crosswalkBlocked(this.st, v, n, -d, c.pedestrianTimeMargin)) commit = false;
            }
            if (commit) {
              state = J_COMMIT;
              if (!kept && !isRed(this.st, n)) store.flags[v]! |= FLAG_SIGNAL_CLEARED;
            } else if (sticky || d <= brake + c.junctionRequestMargin) {
              state = sticky ? prev : J_APPROACH;
              store.flags[v]! |= FLAG_JUNCTION_REQUEST;
              if (this.laneMark[lane] === 0) {
                this.laneMark[lane] = 1;
                this.lanes[this.laneCount++] = lane;
              }
            } else {
              state = J_APPROACH;
            }
            if (state === J_COMMIT || state === J_GO) {
              this.claimOut(n, 1);
              if (speed >= c.waitSpeed) this.markActive(this.junctionOf[n]!);
            }
            if (store.flags[v]! & FLAG_JUNCTION_FORCED) this.markActive(this.junctionOf[n]!);
            if (holding && prevConn === n) holds.note(v, n, pos, state === J_COMMIT);
          }
        }
      }
      if (holding && conn !== prevConn) holds.drop(v);
      if (isWaiting(prev) && !isWaiting(state)) store.stopEdge[v] = -1;
      store.junctionEdge[v] = conn;
      store.junctionState[v] = state;
      if (conn !== -1) {
        this.claims.add(conn, v, pos, state === J_COMMIT);
        this.claims.note(conn, slow, pos, state === J_COMMIT ? 0 : store.junctionWait[v]!);
        if (state === J_COMMIT && !(prev === J_COMMIT && prevConn === conn)) this.turns.onCommit(conn, this.st.time);
        if (store.flags[v]! & FLAG_JUNCTION_FORCED) this.claims.markCommitted(conn);
        if (state !== J_COMMIT) this.arrival.note(v, conn, pos, prev, prevConn);
      }
    }
  }

  /**
   * 按车道从前往后判定：前面的车在等，后面的车也只能等。掉头段车道边接着看它之前那一段上登记在它接出的连接边上的车；
   * 那一段上要在掉头段里掉头的车属于那一段自己的判定。
   */
  private decideAll(dt: number): void {
    const { g, store, lists } = this.st;
    if (this.holds.any) this.holds.decideHolders(this);
    for (let i = 0; i < this.laneCount; i++) {
      const lane = this.lanes[i]!;
      let blocked = false;
      const passes = g.edgeUturnZone[lane] === 1 ? 2 : 1;
      for (let pass = 0; pass < passes; pass++) {
        const on = pass === 0 ? lane : zoneUpstream(g, lane);
        for (let v = lists.front[on]!; v !== -1; v = store.behind[v]!) {
          const state = store.junctionState[v]!;
          const conn = store.junctionEdge[v]!;
          if (conn === -1 || state === J_COMMIT || g.edgeInLane[conn] !== lane) continue;
          if (blocked) {
            if (state === J_GO) this.claimOut(conn, -1);
            this.wait(v, lane, J_WAIT_QUEUE, dt);
            continue;
          }
          if ((store.flags[v]! & FLAG_JUNCTION_REQUEST) === 0) continue;
          this.decide(v, lane, dt);
          if (isWaiting(store.junctionState[v]!)) blocked = true;
        }
      }
    }
  }

  /**
   * 臂驶入环岛环道（LaneGraph.edgeRing 为 2）时，出口车道上已有别的车获准或承诺、还没驶上来就不进：
   * 环道每段车道边只有十几米，只容纳 2 辆车左右，入环的车和环上继续走的车同时挤进去，各段都停满、互相等出口，整圈锁死。
   * 已获准的车不再收回，免得来回翻转。
   */
  private ringEntryBusy(conn: number, out: number, granted: boolean): boolean {
    return !granted && this.st.g.edgeRing[conn] === 2 && this.outClaims.value[out]! > 0;
  }

  /**
   * 连接边 conn 的车占用出口车道起点处的空位（exitHasRoom 按它留位置）。掉头连接（edgeEntryS > 0）在出口车道中间汇入，
   * 不占起点处的空位：它们在排满的出口车道上等不到汇入的空档，一直停在路口里，若还占着名额，
   * 从起点驶入的车每次都因"空位不够"让给不受影响的掉头车，在停止线前停上几十分钟。
   */
  claimOut(conn: number, delta: number): void {
    const { g } = this.st;
    if (g.edgeEntryS[conn]! > 0) return;
    this.outClaims.add(g.edgeOutLane[conn]!, delta);
  }

  private decide(v: number, lane: number, dt: number): void {
    const { g, store, config: c } = this.st;
    let blocker = -1;
    const conn = store.junctionEdge[v]!;
    const out = g.edgeOutLane[conn]!;
    const pos = approachPos(g, store.edge[v]!, store.s[v]!, conn);
    const granted = store.junctionState[v] === J_GO;
    if (granted) this.claimOut(conn, -1);
    const holds = this.holds;
    const wasZone = (store.flags[v]! & FLAG_ZONE) !== 0;
    // 已获准驶向待行区的自行车离停止线太近、按舒适减速度加一步的行程已停不到线前时，不再收回放行：
    // 收回后它仍会越过停止线，而此时已不带 FLAG_ZONE，红灯时就成了闯红灯，并继续以已承诺的身份穿过路口。
    // 带 FLAG_ZONE 的车静止间距是 BIKE_ZONE_GAP，收回后改按 idmMinGap 留的停车点比原来靠前 idmMinGap − BIKE_ZONE_GAP，车来不及在线前停住
    if (granted && wasZone && store.type[v] === VEHICLE_BIKE && (store.v[v]! * store.v[v]!) / (2 * this.st.config.idmDecel) + store.v[v]! * dt + (this.st.config.idmMinGap - BIKE_ZONE_GAP) >= -pos) {
      this.claimOut(conn, 1);
      return;
    }
    if (holds.any) {
      // 获准驶向等待点的车每步重新判定
      if (wasZone) holds.removeZone(v, conn);
      holds.drop(v);
      if (holds.laneBlocked(conn)) {
        store.flags[v]! &= ~FLAG_JUNCTION_FORCED;
        this.arrival.setReady(v, false);
        this.wait(v, lane, J_WAIT_QUEUE, dt);
        return;
      }
    }
    // 红灯、黄灯、停车让行还没停住：不放行，防死锁兜底也不放行；待转区开放时可以驶入待转区
    if (isEntryHeld(this.st, v, conn)) {
      if (holds.any && holds.zone[conn]! >= 0 && holds.tryZone(this, v, conn, pos, wasZone)) return;
      store.flags[v]! &= ~FLAG_JUNCTION_FORCED;
      this.arrival.setReady(v, false);
      this.wait(v, lane, this.zoneExitFull(v, conn, pos, wasZone) ? J_WAIT_EXIT : J_WAIT_CONTROL, dt);
      return;
    }
    const forced = (store.flags[v]! & FLAG_JUNCTION_FORCED) !== 0;
    // 掉头段里的掉头在路口外汇入驶出车道中间，不占端口处的空位；汇入前的让行在 leader.ts。
    // 汇入点处排着静止的队时汇不进去：停在停止线前等，不驶上连接边挡住横穿区（M5.7-P8）
    const uturn = g.edgeEntryS[conn]! > 0;
    // 开口处等太久的掉头车强插：直行车仍优先，但新的直行车停在开口外，已获准的和已在开口里的照常走
    if (this.openingThrough[conn] === 1 && !granted && this.uturnForced(conn)) {
      store.flags[v]! &= ~FLAG_JUNCTION_FORCED;
      this.arrival.setReady(v, false);
      this.wait(v, lane, J_WAIT_CONFLICT, dt);
      return;
    }
    // 环道里继续走（连接边两端都在环道）：出口就是下一段环道，和本段是同一条车道，只看跟车不看"出口有没有空位"。
    // 每段环道只容得下一辆停在端口前的车，按空位拦车时四辆车各自停在四段环道端口前、都等下一段腾空，整圈谁都不动
    const ringContinue = g.edgeRing[conn] === 3;
    const room = ringContinue || (uturn ? !this.st.leader.mergeQueued(conn) : this.openingThrough[conn] === 1 || (exitHasRoom(this.st, this.outClaims, this.hasMerge, v, conn, pos, granted, this.arrival.exitReserved(v, out)) && !this.ringEntryBusy(conn, out, granted)));
    const result = room ? conflictsClear(this.st, this.claims, this.turns, this.reach, this.arrival, v, conn, pos, forced) : CLEAR;
    this.arrival.setReady(v, result === BLOCKED_BY_LATER);
    if ((!room || result !== CLEAR) && g.edgeTurn[conn] === TURN_UTURN && !uturn && store.junctionWait[v]! >= c.uturnForceWait) this.forceAt[conn] = this.st.time;
    if (!room) {
      this.wait(v, lane, J_WAIT_EXIT, dt);
    } else if (result !== CLEAR) {
      if (holds.any && holds.permissive[conn]! >= 0 && holds.tryHold(this, v, conn, pos, holds.permissive[conn]!, 0)) return;
      this.wait(v, lane, J_WAIT_CONFLICT, dt);
    } else if (this.st.pedestrians && (blocker = crosswalkBlocker(this.st, v, conn, pos, c.pedestrianTimeMargin)) >= 0) {
      noteWaitForPedestrians(this.st, v, conn, pos, blocker);
      // 横道上有人：在停止线前等，不开进路口再停；许可左转照常驶到等待点，在那里等对向空档和行人
      if (holds.any && holds.permissive[conn]! >= 0 && holds.tryHold(this, v, conn, pos, holds.permissive[conn]!, 0)) return;
      if (store.junctionState[v] !== J_WAIT_PED) this.pedestrianWaits++;
      this.wait(v, lane, J_WAIT_PED, dt);
    } else {
      if (isWaiting(store.junctionState[v]!)) store.stopEdge[v] = -1;
      store.junctionState[v] = J_GO;
      this.claimOut(conn, 1);
      if (store.v[v]! >= c.waitSpeed || store.acc[v]! > 0) this.markActive(this.junctionOf[conn]!);
      // 靠强插获准的掉头车（conflictsClear 不等会被拦下的直行车）在承诺前继续拦着开口直行车：
      // 否则 1 s 后强插失效，直行车重新获准，掉头车下一步又失去放行
      if (this.uturnForcing(conn)) this.forceAt[conn] = this.st.time;
    }
  }

  /** 开口直行连接边 conn 的某条冲突掉头连接上有车等得太久、正在要求强插（它每步重新判定，停止要求后一秒内失效）。 */
  private uturnForced(conn: number): boolean {
    const { g } = this.st;
    for (let i = g.edgeConflictStart[conn]!; i < g.edgeConflictStart[conn + 1]!; i++) {
      const k = g.edgeConflicts[i]!;
      const other = g.conflictA[k] === conn ? g.conflictB[k]! : g.conflictA[k]!;
      if (g.edgeTurn[other] === TURN_UTURN && this.uturnForcing(other)) return true;
    }
    return false;
  }

  /** 开口处的掉头连接边 conn 上等太久的车正在要求强插：冲突的开口直行连接不放新车驶入（uturnForced）。 */
  uturnForcing(conn: number): boolean {
    return this.forceAt[conn]! >= this.st.time - 1;
  }

  /**
   * 二次过街左转的自行车在停止线前进不了待行区，只因出口没空位（待行区开着、放得下）。它在停止线前总是不放行（signalRules.ts 的 twoStage），
   * 记成等灯就不计 junctionWait，出口一直满（出口车道在互等的环上）时 gridlock.ts 永远不移除它，环解不开（M5.7-P10）。
   * 机动车左转待转区不用：它有自己的绿灯，绿灯时出口满照常记等出口。
   */
  private zoneExitFull(v: number, conn: number, pos: number, wasZone: boolean): boolean {
    const holds = this.holds;
    if (this.st.g.edgeFirstMovement[conn]! < 0 || holds.zone[conn]! < 0 || !holds.zoneOpen(conn) || (!wasZone && !holds.zoneFits(conn))) return false;
    return !exitHasRoom(this.st, this.outClaims, this.hasMerge, v, conn, pos, false, 0);
  }

  /**
   * 停在停止线前：停车点放在车道末端外 s0 − 0.5 m，车头停在停止线前约 0.5 m（IDM 与静止前车保持 s0；自行车按它自己的最小间距 minGapOf）。
   * lane 是连接边的进口车道。环岛进口的让行线画在端口前 1 m，车头停在它的下游边（端口前 0.8 m），不压在线上：
   * 改前停在端口前 0.5 m，车头压住让行线、伸向环道口（docs/modules/roundabout.md"模拟适配"）。
   */
  private wait(v: number, lane: number, state: number, dt: number): void {
    const { g, store } = this.st;
    store.junctionState[v] = state;
    store.stopEdge[v] = lane;
    const setback = g.edgeRing[store.junctionEdge[v]!] === 2 ? STOP_LINE_SETBACK - STOP_LINE_WIDTH / 2 : 0.5;
    store.stopS[v] = g.edgeLength[lane]! + minGapOf(this.st, v) - setback;
    // 等红灯、等行人的时间不算：否则绿灯一亮就按等了很久减小让行余量，等过红灯的车会抢在冲突车前面
    if (state !== J_WAIT_CONTROL && state !== J_WAIT_PED) store.junctionWait[v]! += dt;
    // 因出口没有空位而等待时，兜底放行也开不进去，让出兜底名额给其他车
    if (state === J_WAIT_EXIT) store.flags[v]! &= ~FLAG_JUNCTION_FORCED;
    // 无信号路口里在停止线前等斑马线上行人的车：冲突已放行，只等行人走过，不会互相等下去。让它先走的车在等它，
    // 路口不算停住，否则等待超过 deadlockWait 的车被兜底放行，抢在它前面
    if (state === J_WAIT_PED && !this.st.signals.atSignal(store.junctionEdge[v]!)) this.markActive(this.junctionOf[store.junctionEdge[v]!]!);
    // 启用的信号路口里停止线前不兜底：同时放行的流向按转向让行，在停止线前等待的车不计，不会互相等下去；
    // 绿灯刚亮、车还没起步时"路口里没有车在动"，等了几个周期的左转车会被误选，抢在对向直行车前面
    // 因冲突等待按连续计：换成其他等待后不接着累计，否则等行人的时间会把前后两段冲突等待接成一段（#321）
    if (state !== J_WAIT_CONFLICT) {
      store.conflictWait[v] = 0;
      return;
    }
    store.conflictWait[v]! += dt;
    if (this.st.signals.atSignal(store.junctionEdge[v]!)) return;
    this.deadlock.noteWaiter(this.junctionOf[store.junctionEdge[v]!]!, v);
  }

  private breakDeadlocks(): void {
    this.stuck.breakStuck(this.st.guard, (v, chainBike) => this.countBreak(v, chainBike));
    this.deadlock.release(this.claims, (v, chainBike) => this.countBreak(v, chainBike));
    this.gridlockRemovals += this.gridlock.update();
  }

  /** 记一次兜底并分类：被放行的车要过的横道上有人 → 含行人；否则放行的车是自行车或等待关系里有自行车 → 含自行车；否则只有机动车。 */
  private countBreak(v: number, chainBike: boolean): void {
    const { store, g, pedestrians } = this.st;
    this.deadlockBreaks++;
    const conn = store.junctionEdge[v]!;
    if (conn !== -1 && this.st.signals.atSignal(conn)) this.deadlockBreaksAtSignal++;
    else this.deadlockBreaksNoSignal++;
    let people = false;
    if (pedestrians && conn !== -1) {
      for (let i = g.edgeCrossingStart[conn]!; i < g.edgeCrossingStart[conn + 1]! && !people; i++) people = pedestrians.hasPeople(g.crossingWalk[i]!);
    }
    if (people) this.deadlockBreaksPedestrians++;
    else if (chainBike || store.type[v] === VEHICLE_BIKE) this.deadlockBreaksBikes++;
    else this.deadlockBreaksVehicles++;
  }

  private markActive(j: number): void {
    this.deadlock.markActive(j);
  }
}
