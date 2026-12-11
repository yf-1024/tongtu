// 路口的登记表：每条连接边上有哪些车（正在接近、正在通过、车尾还在路口里），每步开始时重建。
// 放行判定和路口里的避让只看登记表，不用每次沿三条边（进口车道、连接边、出口车道）分别查找。
// 一辆车可以同时出现在两条连接边的登记里：车尾还在上一个路口、车头已经在接近下一个路口。

import type { LaneGraph } from '../../graph/types';

/** 一条连接边上筛出的冲突：只留对方边上有登记（或有已承诺的车）的冲突，顺序与 edgeConflicts 相同。 */
export class ConflictSubset {
  /** 第 conn 条边的筛选结果存在 conflict[edgeConflictStart[conn] …] 里，个数是 count[conn]。 */
  readonly conflict: Int32Array;
  readonly other: Int32Array;
  readonly count: Int32Array;
  private readonly version: Int32Array;

  constructor(
    g: LaneGraph,
    /** true：留对方边上有已承诺的车的冲突（committedOn）；false：留对方边上有登记的冲突（head）。 */
    private readonly byCommitted: boolean,
    private readonly committedOn: Uint8Array,
    private readonly head: Int32Array,
  ) {
    this.conflict = new Int32Array(g.edgeConflicts.length);
    this.other = new Int32Array(g.edgeConflicts.length);
    this.count = new Int32Array(g.edgeCount);
    this.version = new Int32Array(g.edgeCount).fill(-1);
  }

  /** 连接边 conn 的筛选结果个数；登记表的版本变了才重新筛。 */
  fill(g: LaneGraph, conn: number, claimsVersion: number): number {
    if (this.version[conn] === claimsVersion) return this.count[conn]!;
    const start = g.edgeConflictStart[conn]!;
    let n = 0;
    for (let i = start; i < g.edgeConflictStart[conn + 1]!; i++) {
      const k = g.edgeConflicts[i]!;
      const other = g.conflictA[k] === conn ? g.conflictB[k]! : g.conflictA[k]!;
      if (this.byCommitted ? this.committedOn[other] === 0 : this.head[other] === -1) continue;
      this.conflict[start + n] = k;
      this.other[start + n] = other;
      n++;
    }
    this.version[conn] = claimsVersion;
    this.count[conn] = n;
    return n;
  }
}

export class ConnectionClaims {
  /** 登记表每变一次加一：按版本缓存的筛选结果（ConflictSubset）据此失效。 */
  version = 0;
  /** 对方边上有已承诺的车的冲突（避让已承诺的车时只看这些）。 */
  readonly committedConflicts: ConflictSubset;
  /** 对方边上有登记的冲突。 */
  readonly occupiedConflicts: ConflictSubset;
  /** 每条边的第一条登记；没有为 -1。 */
  readonly head: Int32Array;
  /**
   * 每条边上是否可能有已承诺的车（已承诺的登记，或防死锁兜底选中的车）。为 0 时只看已承诺车辆的判断可以跳过这条边，
   * 结果不变；为 1 时仍要逐条用 claimCommitted 判断。
   */
  readonly committedOn: Uint8Array;
  /** 每条边上是否有车速低于 junctionSlowSpeed 的车（在等或缓慢通过），用于依次交替通行。 */
  readonly slow: Uint8Array;
  /** 每条边上还没驶过停止线的车里最靠前的一辆的位置（没有为 -Infinity）、它是否低于 junctionSlowSpeed。 */
  readonly nextPos: Float64Array;
  readonly nextSlow: Uint8Array;
  /** 每条边上还没承诺的车里最长的等待时间（秒）。 */
  readonly maxWait: Float64Array;
  /** 登记：车辆槽位、车头相对连接边起点的弧长（进口车道上为负）、是否已承诺、下一条登记。 */
  vehicle: Int32Array;
  pos: Float64Array;
  committed: Uint8Array;
  next: Int32Array;
  count = 0;
  private readonly touched: Int32Array;
  private touchedCount = 0;

  constructor(private readonly g: LaneGraph) {
    const edgeCount = g.edgeCount;
    this.head = new Int32Array(edgeCount).fill(-1);
    this.committedOn = new Uint8Array(edgeCount);
    this.committedConflicts = new ConflictSubset(g, true, this.committedOn, this.head);
    this.occupiedConflicts = new ConflictSubset(g, false, this.committedOn, this.head);
    this.slow = new Uint8Array(edgeCount);
    this.nextPos = new Float64Array(edgeCount).fill(-Infinity);
    this.nextSlow = new Uint8Array(edgeCount);
    this.maxWait = new Float64Array(edgeCount);
    this.touched = new Int32Array(edgeCount);
    this.vehicle = new Int32Array(256);
    this.pos = new Float64Array(256);
    this.committed = new Uint8Array(256);
    this.next = new Int32Array(256);
  }

  /** 连接边 conn 上对方边有已承诺的车的冲突个数；冲突编号在 committedConflicts.conflict[edgeConflictStart[conn] + j]。 */
  fillCommitted(conn: number): number {
    return this.committedConflicts.fill(this.g, conn, this.version);
  }

  /** 连接边 conn 上对方边有登记的冲突个数；个数写在返回值里，存放方式同 fillCommitted。 */
  fillOccupied(conn: number): number {
    return this.occupiedConflicts.fill(this.g, conn, this.version);
  }

  clear(): void {
    this.version++;
    for (let i = 0; i < this.touchedCount; i++) {
      this.head[this.touched[i]!] = -1;
      this.committedOn[this.touched[i]!] = 0;
      this.slow[this.touched[i]!] = 0;
      this.nextPos[this.touched[i]!] = -Infinity;
      this.maxWait[this.touched[i]!] = 0;
    }
    this.touchedCount = 0;
    this.count = 0;
  }

  add(edge: number, slot: number, pos: number, committed: boolean): void {
    this.version++;
    if (this.count === this.vehicle.length) this.grow();
    const k = this.count++;
    this.vehicle[k] = slot;
    this.pos[k] = pos;
    this.committed[k] = committed ? 1 : 0;
    if (this.head[edge] === -1) this.touched[this.touchedCount++] = edge;
    if (committed) this.committedOn[edge] = 1;
    this.next[k] = this.head[edge]!;
    this.head[edge] = k;
  }

  /** 记下刚登记在 edge 上的车：是否低于 junctionSlowSpeed、位置（同 pos）、等待时间（已承诺的车记 0）。 */
  note(edge: number, slow: boolean, pos: number, wait: number): void {
    if (slow) this.slow[edge] = 1;
    if (pos < 0 && pos > this.nextPos[edge]!) {
      this.nextPos[edge] = pos;
      this.nextSlow[edge] = slow ? 1 : 0;
    }
    if (wait > this.maxWait[edge]!) this.maxWait[edge] = wait;
  }

  /** 这条连接边上有车速低于 junctionSlowSpeed 的车（在等或缓慢通过）。 */
  hasSlow(edge: number): boolean {
    return this.slow[edge] === 1;
  }

  /**
   * 这条连接边的车流在排队或缓慢通过：有车速低于 junctionSlowSpeed 的车，并且下一辆要驶过停止线的车（如果有）也低于这个车速。
   * 下一辆车正以较高车速驶来时，车流仍算畅通。
   */
  isQueued(edge: number): boolean {
    return this.slow[edge] === 1 && (this.nextPos[edge] === -Infinity || this.nextSlow[edge] === 1);
  }

  /** 边上已有登记的车被防死锁兜底选中，视为已承诺。 */
  markCommitted(edge: number): void {
    this.version++;
    this.committedOn[edge] = 1;
  }

  private grow(): void {
    const n = this.vehicle.length * 2;
    const vehicle = new Int32Array(n);
    const pos = new Float64Array(n);
    const committed = new Uint8Array(n);
    const next = new Int32Array(n);
    vehicle.set(this.vehicle);
    pos.set(this.pos);
    committed.set(this.committed);
    next.set(this.next);
    this.vehicle = vehicle;
    this.pos = pos;
    this.committed = committed;
    this.next = next;
  }
}

/** 按边计数、只清零用过的项。用于每条出口车道上已被占用的位置数。 */
export class EdgeCounter {
  readonly value: Int32Array;
  private readonly isTouched: Uint8Array;
  private readonly touched: Int32Array;
  private touchedCount = 0;

  constructor(edgeCount: number) {
    this.value = new Int32Array(edgeCount);
    this.isTouched = new Uint8Array(edgeCount);
    this.touched = new Int32Array(edgeCount);
  }

  add(edge: number, delta: number): void {
    if (this.isTouched[edge] === 0) {
      this.isTouched[edge] = 1;
      this.touched[this.touchedCount++] = edge;
    }
    this.value[edge]! += delta;
  }

  clear(): void {
    for (let i = 0; i < this.touchedCount; i++) {
      const e = this.touched[i]!;
      this.value[e] = 0;
      this.isTouched[e] = 0;
    }
    this.touchedCount = 0;
  }
}
