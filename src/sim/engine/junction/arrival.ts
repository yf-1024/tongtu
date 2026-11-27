import type { EngineState } from '../state';
import { J_GO, J_WAIT_CONFLICT, J_WAIT_EXIT, earliestTime } from './rules';

// 先到先走（docs/modules/junction-yield.md"先到先走"）：每辆车登记预计到达停止线的时间，交叉冲突按到达冲突点的先后决定谁先过。
// - 登记：车辆被判定过（获准，或作为车道最前面的车在停止线前等待）之后，登记的时间不再变；
//   之前（还没到申请距离、在同一车道上排在等待的车后面）每步按当前位置重新估计。
//   所以停在停止线前等了很久的车，比后来驶近的车先到。
// - 到达冲突点的时间 = 到达停止线的时间 + 从停止线到冲突点（加宽后的起点）按连接边期望速度行驶的时间。
// - 先后：两车到达冲突点的时间相差不到 junctionTieTime 时按让行规则，优先的一方先；否则先到的先。
//   两车都停在停止线前时只按到达停止线的先后（相同时按车辆编号）：按让行规则可能形成环（右方来车），
//   几辆都在等的车会互相等下去；只按时间不会。
// - 出口空位也按先后：几个进口的车都在等同一条出口车道的空位时，空出的位置先给登记时间最早的车，
//   其他车要多留出一辆车的位置才能进入。否则空位总被先判定的车道抢走（判定顺序是固定的），别的进口一直等。
// junctionRule 为 'priority' 时不登记，exitReserved 总是 0，按优先权通行。

export class ArrivalTimes {
  /** 每个槽位：登记的到达停止线的时间（模拟秒）。 */
  private stamp = new Float64Array(0);
  /** 每个槽位：本步开始时是否停在停止线前等待（上一步判定为等待冲突或等待出口空位）。 */
  private held = new Uint8Array(0);
  /** 每个槽位：最近一次判定是否只被应当让它的车挡住（rules.ts 的 BLOCKED_BY_LATER）。两种 junctionRule 都记录：让行标志的交替也读它。 */
  private ready = new Uint8Array(0);
  /** 每个槽位：登记时的车辆编号。槽位换了车、或换图后新建了本对象时，按没有登记处理。 */
  private owner = new Int32Array(0);

  /** 每条出口车道：本步开始时在等它空出位置的车里登记时间最早的一辆；没有为 -1。 */
  private readonly exitWaiter: Int32Array;
  private readonly touched: Int32Array;
  private touchedCount = 0;
  private readonly on: boolean;

  constructor(private readonly st: EngineState) {
    this.on = st.config.junctionRule === 'firstCome';
    this.exitWaiter = new Int32Array(st.g.edgeCount).fill(-1);
    this.touched = new Int32Array(st.g.edgeCount);
  }

  /** 每步登记之前调用。 */
  clear(): void {
    for (let i = 0; i < this.touchedCount; i++) this.exitWaiter[this.touched[i]!] = -1;
    this.touchedCount = 0;
  }

  /**
   * 登记时调用：车辆 v 正在接近连接边 conn、还没承诺，车头在连接边起点前 -pos 米。
   * prev、prevConn 是上一步的路口状态和连接边。
   */
  note(v: number, conn: number, pos: number, prev: number, prevConn: number): void {
    const cap = this.st.store.capacity;
    if (this.stamp.length < cap) this.grow(cap);
    if (!this.on) return;
    const same = prevConn === conn;
    const waiting = same && (prev === J_WAIT_CONFLICT || prev === J_WAIT_EXIT);
    this.held[v] = waiting ? 1 : 0;
    const id = this.st.store.id[v]!;
    if (this.owner[v] !== id || !(waiting || (same && prev === J_GO))) {
      this.owner[v] = id;
      this.stamp[v] = this.st.time + earliestTime(this.st, v, conn, -pos);
    }
    if (same && prev === J_WAIT_EXIT) this.noteExitWait(v, this.st.g.edgeOutLane[conn]!);
  }

  /** 判定之后调用：车辆 v 是否只被应当让它的车挡住（后到的车，或让行标志的交替轮到它时对方的车）。 */
  setReady(v: number, ready: boolean): void {
    this.ready[v] = ready ? 1 : 0;
  }

  /** 在停止线前等待冲突的车 v 是否只在等应当让它的车：这些车里还能停下的要让它，否则它一直等不到空档。 */
  isReady(v: number): boolean {
    return this.ready[v] === 1;
  }

  /** 车辆 v 进入出口车道 out 之前，要先给别的车留出的位置数：有比它登记得早的车在等这条出口车道时为 1。 */
  exitReserved(v: number, out: number): number {
    if (!this.on) return 0;
    const w = this.exitWaiter[out]!;
    return w !== -1 && w !== v && this.before(w, v) ? 1 : 0;
  }

  /**
   * 车辆 x（连接边 xConn，冲突点加宽后的起点在 xAt 处）是否比车辆 y（yConn、yAt）先过这个冲突点。
   * xWins：按让行规则 x 优先。两车调用的结果互补。
   */
  first(x: number, xConn: number, xAt: number, y: number, yConn: number, yAt: number, xWins: boolean): boolean {
    if (this.held[x] === 1 && this.held[y] === 1) return this.before(x, y);
    const d = this.timeAt(x, xConn, xAt) - this.timeAt(y, yConn, yAt);
    const tie = this.st.config.junctionTieTime;
    return xWins ? d <= tie : d < -tie;
  }

  /** 车辆 v 沿连接边 conn 到达弧长 at 处的时间。 */
  private timeAt(v: number, conn: number, at: number): number {
    const speed = this.st.store.desiredSpeedOn(this.st.g, v, conn);
    return this.stamp[v]! + Math.max(0, at) / Math.max(speed, 1);
  }

  /** 车辆 v 上一步在等出口车道 out 空出位置。 */
  private noteExitWait(v: number, out: number): void {
    const w = this.exitWaiter[out]!;
    if (w === -1) this.touched[this.touchedCount++] = out;
    if (w === -1 || this.before(v, w)) this.exitWaiter[out] = v;
  }

  /** 按登记的到达停止线时间，x 是否在 y 之前（相同时按车辆编号）。 */
  private before(x: number, y: number): boolean {
    const sx = this.stamp[x]!;
    const sy = this.stamp[y]!;
    if (sx !== sy) return sx < sy;
    return this.st.store.id[x]! < this.st.store.id[y]!;
  }

  private grow(cap: number): void {
    const stamp = new Float64Array(cap);
    const held = new Uint8Array(cap);
    const ready = new Uint8Array(cap);
    const owner = new Int32Array(cap).fill(-1);
    stamp.set(this.stamp);
    held.set(this.held);
    ready.set(this.ready);
    owner.set(this.owner);
    this.stamp = stamp;
    this.held = held;
    this.ready = ready;
    this.owner = owner;
  }
}
