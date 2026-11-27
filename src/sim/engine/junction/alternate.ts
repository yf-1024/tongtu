import { CONFLICT_MERGE, type LaneGraph, RULE_ROAD_CLASS, RULE_SIGN, SIGN_NONE } from '../../graph/types';
import type { EngineState } from '../state';
import type { ConnectionClaims } from './claims';

// 合流冲突的依次交替通行（docs/modules/junction-yield.md"依次交替通行"，《道路交通安全法》第四十五条、实施条例第五十三条）。交叉冲突不交替：
// 默认按先到先走（arrival.ts）；主干路优先（junctionRule 为 'priority'）时一直按优先权，让行方向只靠放行条件里
// 随等待时间减小的余量（rules.ts 的 timeMargin）。见决策记录"无信号路口的让行规则"。
// 每个合流冲突记下最近一辆承诺通过的车来自哪一侧。两侧都有车速低于 junctionSlowSpeed 的车，或者不是按道路等级分主次的合流
// （按转向、右侧来车分主次，例如转弯汇入直行车流、车道减少处）一侧的车已等待超过 junctionTurnWait 时，轮到"上一辆不是从这一侧走的"
// 那一侧；还没有记录时，等得久的一侧先走。两侧的车按同一份登记表和同一份记录判断，结论一致。轮到的一侧不让对方还能按舒适减速度
// 停在停止线前的车；没轮到的一侧怎样计入对方停止线前等待的车见 rules.ts 的 conflictsClear。
// 让行标志决定的冲突（交叉和合流）另按 signTurn 交替：模拟真人驾驶里主路车流慢下来时让支路车插进去，不是法规条文。

/** 冲突两侧：A 侧（conflictA）为 0，B 侧为 1。 */
export const SIDE_A = 0;
export const SIDE_B = 1;
const NO_SIDE = -1;

export class AlternateTurns {
  /** 每个冲突最近一辆承诺通过的车来自哪一侧；没有为 -1。 */
  private readonly lastSide: Int8Array;
  /** 每条有让行标志的进口车道：最近一辆承诺通过路口的车的时刻（模拟秒）；没有为 -Infinity。 */
  private readonly laneTime: Float64Array;
  /** 冲突 k 所在路口有进口装了让行标志为 1：这种路口按转向分主次的合流不严格交替（rules.ts 的 conflictsClear）。 */
  readonly signedJunction: Uint8Array;

  /**
   * fixed[k] = 1：冲突 k 不交替，一直按优先权（信号路口里不同进口之间的冲突，见 JunctionControl）。
   */
  constructor(
    private readonly g: LaneGraph,
    private readonly fixed: Uint8Array,
  ) {
    this.lastSide = new Int8Array(g.conflictCount).fill(NO_SIDE);
    this.laneTime = new Float64Array(g.edgeCount).fill(-Infinity);
    const nodes = new Set<number>();
    for (let e = 0; e < g.edgeCount; e++) if (g.edgeSign[e] !== SIGN_NONE) nodes.add(g.edgeFromNode[e]!);
    this.signedJunction = new Uint8Array(g.conflictCount);
    for (let k = 0; k < g.conflictCount; k++) if (nodes.has(g.edgeFromNode[g.conflictA[k]!]!)) this.signedJunction[k] = 1;
  }

  /** 一辆车在时刻 time 刚承诺通过连接边 conn（已驶入，或来不及停下）：它参与的每个冲突都记下这一侧。 */
  onCommit(conn: number, time: number): void {
    const g = this.g;
    if (g.edgeSign[conn] !== SIGN_NONE) this.laneTime[g.edgeInLane[conn]!] = time;
    for (let i = g.edgeConflictStart[conn]!; i < g.edgeConflictStart[conn + 1]!; i++) {
      const k = g.edgeConflicts[i]!;
      this.lastSide[k] = g.conflictA[k] === conn ? SIDE_A : SIDE_B;
    }
  }

  /** 冲突 k 这一步按交替通行轮到哪一侧；不按交替通行（按优先权，包括所有交叉冲突）时为 -1。 */
  turn(st: EngineState, claims: ConnectionClaims, k: number): number {
    const g = this.g;
    if (this.fixed[k] === 1) return NO_SIDE;
    if (g.conflictRule[k] === RULE_SIGN) return this.signTurn(st, claims, k);
    if (g.conflictKind[k] !== CONFLICT_MERGE) return NO_SIDE;
    const a = g.conflictA[k]!;
    const b = g.conflictB[k]!;
    const bothSlow = claims.hasSlow(a) && claims.hasSlow(b);
    const wait = st.config.junctionTurnWait;
    const queued = g.conflictRule[k] !== RULE_ROAD_CLASS && (claims.maxWait[a]! > wait || claims.maxWait[b]! > wait);
    if (!bothSlow && !queued) return NO_SIDE;
    const last = this.lastSide[k]!;
    if (last !== NO_SIDE) return 1 - last;
    const wa = claims.maxWait[a]!;
    const wb = claims.maxWait[b]!;
    if (wa === wb) return g.conflictWinner[k] === 0 ? SIDE_A : SIDE_B;
    return wa > wb ? SIDE_A : SIDE_B;
  }

  /**
   * 让行标志决定的冲突 k：优先一方在冲突点上游有车速低于 junctionSlowSpeed 的车（慢行或排队），并且让行一方已连续等了
   * junctionSignTurnWait 以上时交替：上一辆承诺通过的车来自优先一方（或还没有记录）时轮到让行一方，否则轮到优先一方。
   * 让行一方的等待从它的车开始等待、或同一条进口车道上一辆车承诺通过之后算起，取较晚的：排在后面的车已经等了很久，
   * 也要在前一辆通过之后再等这么久，所以一条进口车道在主路慢行时最多每 junctionSignTurnWait 秒插入一辆。
   * 优先一方车流畅通时不交替，让行一方只靠随等待减小的余量（rules.ts 的 signMargin）找空档；等待超过 junctionSignMaxWait
   * 时不看优先一方是否慢行，也交替。
   */
  private signTurn(st: EngineState, claims: ConnectionClaims, k: number): number {
    const g = this.g;
    const yieldSide = g.conflictWinner[k] === 0 ? SIDE_B : SIDE_A;
    const yieldConn = yieldSide === SIDE_A ? g.conflictA[k]! : g.conflictB[k]!;
    const waited = Math.min(claims.maxWait[yieldConn]!, st.time - this.laneTime[g.edgeInLane[yieldConn]!]!);
    if (waited <= st.config.junctionSignTurnWait) return NO_SIDE;
    if (waited > st.config.junctionSignMaxWait) return this.lastSide[k] === yieldSide ? 1 - yieldSide : yieldSide;
    const mainConn = yieldSide === SIDE_A ? g.conflictB[k]! : g.conflictA[k]!;
    const at = yieldSide === SIDE_A ? g.conflictSB[k]! : g.conflictSA[k]!;
    const store = st.store;
    let slow = false;
    for (let q = claims.head[mainConn]!; q !== -1 && !slow; q = claims.next[q]!) {
      slow = claims.pos[q]! < at && store.v[claims.vehicle[q]!]! < st.config.junctionSlowSpeed;
    }
    if (!slow) return NO_SIDE;
    return this.lastSide[k] === yieldSide ? 1 - yieldSide : yieldSide;
  }
}
