import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import type { EngineState } from '../state';
import type { JunctionGuard } from './guard';
import { crosswalkBlocked } from './crosswalkYield';

// 防死锁兜底的第二部分：已驶入路口的车互相避让、停在路口里（例如三辆车各自停在另一辆的冲突点前）。
// 放行判定的时间估计有误差，余量减小、冲突点加宽后，这种循环避让偶尔出现；
// 选中停在连接边上等待避让的车里停得最久的一辆，让它不再避让还没压到冲突点的车（guard.ts）。
// 只在路口的连接边上没有车在动、这辆车已连续低速超过 deadlockWait 时触发，计入防死锁次数。
// 驶入路口后停在横道前等行人的车，以及（经过避让或排队）在等它的车，都是正常等待：行人走过后就能走，不选（M5-P204）。

/** 沿"在等谁"往前找的最多车数；更长的链按死锁处理。 */
const MAX_CHAIN = 8;

export class StuckRelease {
  /** 每个路口本步是否有连接边上的车在动。 */
  private readonly moving: Uint8Array;
  /** 每个路口停在连接边上、连续低速最久的车在 candidates 里的序号；没有为 -1。 */
  private readonly stuck: Int32Array;
  private readonly touched: Int32Array;
  private readonly mark: Uint8Array;
  private touchedCount = 0;
  /** 本步停在连接边上、没被选中过的车和它所在的路口，按登记顺序。 */
  private readonly candidates: number[] = [];
  private readonly candidateJunction: number[] = [];
  /** 被选中、不再避让还没压到冲突点的车（车辆编号）；驶离连接边后移除。 */
  readonly released = new Set<number>();

  constructor(
    private readonly st: EngineState,
    junctionCount: number,
  ) {
    this.moving = new Uint8Array(junctionCount);
    this.stuck = new Int32Array(junctionCount).fill(-1);
    this.touched = new Int32Array(junctionCount);
    this.mark = new Uint8Array(junctionCount);
  }

  clear(): void {
    for (let i = 0; i < this.touchedCount; i++) {
      const j = this.touched[i]!;
      this.moving[j] = 0;
      this.stuck[j] = -1;
      this.mark[j] = 0;
    }
    this.touchedCount = 0;
    this.candidates.length = 0;
    this.candidateJunction.length = 0;
  }

  /** 登记时调用：车辆 v 在路口 j 的连接边上（含车尾还在连接边上的车）。 */
  note(j: number, v: number): void {
    const store = this.st.store;
    if (this.mark[j] === 0) {
      this.mark[j] = 1;
      this.touched[this.touchedCount++] = j;
    }
    if (store.v[v]! >= this.st.config.waitSpeed) {
      this.moving[j] = 1;
      return;
    }
    const w = this.stuck[j]!;
    if (this.released.has(store.id[v]!)) return;
    if (w === -1 || store.waitTime[v]! > store.waitTime[this.candidates[w]!]!) this.stuck[j] = this.candidates.length;
    this.candidates.push(v);
    this.candidateJunction.push(j);
  }

  /** 车辆 v 不在连接边上：不再是被选中的车。 */
  forget(v: number): void {
    if (this.released.size > 0) this.released.delete(this.st.store.id[v]!);
  }

  /** 选中的车逐辆交给 onBreak（车辆槽位、等待链里是否有自行车）。 */
  breakStuck(guard: JunctionGuard, onBreak: (v: number, chainBike: boolean) => void): void {
    const store = this.st.store;
    const wait = this.st.config.deadlockWait;
    for (let i = 0; i < this.touchedCount; i++) {
      const j = this.touched[i]!;
      let k = this.stuck[j]!;
      if (this.moving[j] === 1 || k === -1) continue;
      // 停得最久的车在等行人时换下一辆：同一个路口里别的车仍可能互相避让住
      while (k !== -1) {
        const v = this.candidates[k]!;
        if (store.waitTime[v]! < wait) break;
        // 只选被路口里的避让挡住的车；被前车或出口排队挡住的车放开避让也走不了
        guard.compute(v);
        // 挡住它的车还在动（例如刚驶入路口、本步登记时还没在连接边上的快车）：它很快驶过，不是互相等待
        if (guard.gap === Infinity || store.v[guard.blocker]! >= this.st.config.waitSpeed) {
          // 停得最久的车不被避让挡住时不兜底；跳过等行人的车之后，接着看下一辆
          if (k === this.stuck[j]) break;
          k = this.nextCandidate(j, k);
          continue;
        }
        if (!this.waitsForPedestrians(guard, v) && !this.waitsOutsideJunction(guard, v)) {
          // 先查等待链：放行后 guard 不再把还没过冲突点的车当避让对象，链会变
          const chainBike = this.chainHasBike(guard, v);
          this.released.add(store.id[v]!);
          onBreak(v, chainBike);
          break;
        }
        k = this.nextCandidate(j, k);
      }
    }
  }

  isReleased(v: number): boolean {
    return this.released.size > 0 && this.released.has(this.st.store.id[v]!);
  }

  /** 沿"在等谁"（同 waitsForPedestrians）往前的 MAX_CHAIN 辆车里有没有自行车。会改写 guard 的结果。 */
  private chainHasBike(guard: JunctionGuard, v: number): boolean {
    const store = this.st.store;
    const slow = this.st.config.waitSpeed;
    let x = v;
    for (let n = 0; n < MAX_CHAIN; n++) {
      guard.compute(x);
      const next = guard.gap < Infinity ? guard.blocker : store.ahead[x]!;
      if (next === -1 || next === v || store.v[next]! >= slow) return false;
      if (store.type[next] === VEHICLE_BIKE) return true;
      x = next;
    }
    return false;
  }

  /**
   * 沿"在等谁"往前（没有避让对象时看同一条边上的前车），链尾的车停着，且它的前车已不在路口连接边上（或没有前车）：它在等路口外的
   * 原因（出口车道排队），链上的车放开避让也走不了，出口排队散开后自己解开，不是互相等待。链绕回 v（循环，含经过跟车关系闭合的）、
   * 链上有车在动或链超过 MAX_CHAIN 辆时不是。会改写 guard 的结果。
   */
  private waitsOutsideJunction(guard: JunctionGuard, v: number): boolean {
    const store = this.st.store;
    const slow = this.st.config.waitSpeed;
    let x = v;
    for (let n = 0; n < MAX_CHAIN; n++) {
      guard.compute(x);
      const next = guard.gap < Infinity ? guard.blocker : store.ahead[x]!;
      if (next === v) return false;
      if (next === -1 || (guard.gap === Infinity && store.edge[next] !== store.junctionEdge[next])) return x !== v && store.v[x]! < slow;
      if (store.v[next]! >= slow) return false;
      x = next;
    }
    return false;
  }

  /**
   * 车辆 v 是否在等横道上的行人：v 自己停在横道前，或者沿"在等谁"往前找到停在横道前的车。
   * 在等谁：路口里的避让约束来自的车（guard.blocker）；没有避让约束时是同一条边上的前车。找回到 v（循环）或断开时不是。
   * 会改写 guard 的结果。
   */
  private waitsForPedestrians(guard: JunctionGuard, v: number): boolean {
    const store = this.st.store;
    const slow = this.st.config.waitSpeed;
    let x = v;
    for (let n = 0; n < MAX_CHAIN; n++) {
      if (n > 0) guard.compute(x);
      if (this.stoppedForPedestrians(guard, x)) return true;
      const next = guard.gap < Infinity ? guard.blocker : store.ahead[x]!;
      if (next === -1 || next === v || store.v[next]! >= slow) return false;
      x = next;
    }
    return false;
  }

  /**
   * 已算过 guard 的车辆 x 停在路口里的横道前等人：横道是它最近的约束，或者它没有车辆约束、前方横道在它驶过的时段里有人。
   * 后一种按停止线前等行人的判断（加 pedestrianTimeMargin 的时间窗口，斑马线只看已经在走的人）：行人之间出现短暂空档时车会往前挪，
   * 这一步的横道停车约束可能正好为空，但它仍是在等行人。
   */
  private stoppedForPedestrians(guard: JunctionGuard, x: number): boolean {
    const { store, config: c } = this.st;
    if (store.v[x]! >= c.waitSpeed) return false;
    if (guard.crosswalkGap < Infinity && guard.crosswalkGap <= guard.gap) return true;
    const conn = store.junctionEdge[x]!;
    if (guard.gap < Infinity || conn === -1 || store.edge[x] !== conn) return false;
    return crosswalkBlocked(this.st, x, conn, store.s[x]!, c.pedestrianTimeMargin, Infinity, true);
  }

  /** 路口 j 的候选里排在候选 k 之后（等待时间降序、同值按登记顺序，与 note 选车一致）的第一辆的序号；没有为 -1。 */
  private nextCandidate(j: number, k: number): number {
    const store = this.st.store;
    const wait = store.waitTime[this.candidates[k]!]!;
    let best = -1;
    for (let i = 0; i < this.candidates.length; i++) {
      if (this.candidateJunction[i] !== j || i === k) continue;
      const t = store.waitTime[this.candidates[i]!]!;
      if (t > wait || (t === wait && i < k)) continue;
      if (best === -1 || t > store.waitTime[this.candidates[best]!]!) best = i;
    }
    return best;
  }
}
