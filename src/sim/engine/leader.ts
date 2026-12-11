import { EDGE_CONNECTION, type LaneGraph } from '../graph/types';
import type { EdgeLists } from './edgeLists';
import type { Navigator } from './navigator';
import type { VehicleStore } from './vehicles';
import { staggerRelief } from './biking/zoneStagger';
import { J_WAIT_EXIT } from './junction/rules';

// 找前车（docs/modules/vehicles.md"找前车"）：先在本边上找；本边没有时沿车辆自己的路线向下游查找，连接边上的车也算。
// 停车点（边上的障碍、加速车道的车道尽头、车辆自己的停车点）当作车尾在该弧长处的一辆静止前车。
// 结果写在 gap / leaderSpeed / leader 上，不返回对象。

/** leader 的取值：前方是停车点而不是车辆。 */
export const LEADER_STOP = -2;

/** 掉头连接汇入驶出车道前的让行点：路径上离驶出车道中线不到这个距离的第一点（米）。车身压不到驶出车道上的车，车头停在它之前，过了它就不再让行。 */
const MERGE_CLEAR_DISTANCE = 3;
/** 汇入点之前的来车：车头到汇入点的距离小于 MERGE_BACK + 车速 × MERGE_HEADWAY 时，掉头车等它先过（米、秒）。 */
const MERGE_BACK = 6;
const MERGE_HEADWAY = 4;
/** 汇入点之后车尾离汇入点不到这个距离的车（米）挡着掉头车：留出掉头车自己的车长。 */
const MERGE_FRONT = 7;
/**
 * 让出掉头横穿区时，按这个减速度来得及停在横穿区之前才让，按这个停车点减速也不超过它（m/s²）：IDM 停到一个点时实际减速度比匀减速大得多，
 * 不封顶会多出大量急刹；掉头段驶出车道从端口到汇入点只有 21.2 m，按舒适减速度判断多数车都来不及。
 */
export const KEEP_CLEAR_DECEL = 4;
/** 掉头车在让行点之前车速低于这个值时算作在等（m/s）：正常驶过让行点的掉头车不让排队车停下。 */
const KEEP_CLEAR_WAITING = 1;
/**
 * 驶出车道在汇入点处的车慢于这个速度算排着队（米/秒）：起步中的队（红灯放行后车速 1～2 m/s 逐辆传开）也算，否则掉头车在队起步的一刻驶上连接，
 * 队随即又停住，它就困在连接上。
 */
const MERGE_QUEUE_SPEED = 3;

export class LeaderFinder {
  /** 车头到前车车尾（或停车点）的距离（米）；查找距离内没有时为 Infinity。 */
  gap = Infinity;
  leaderSpeed = 0;
  /** 前车槽位；LEADER_STOP 表示停车点；-1 表示没有。 */
  leader = -1;
  /** gap 来自让出掉头横穿区的停车点（keepClear）：按它减速时不超过 KEEP_CLEAR_DECEL（movement.ts），停不住、越过横穿区起点后照常跟车。 */
  keepClearStop = false;
  /**
   * 车辆自己的停车点（路口停止线前等待）的间距，不论前车是否更近；没有为 Infinity。前车车尾还在停车点之前时 gap 取前车，
   * 后车不会对停车点减速，等前车越过停车点才发现停不住（movement.ts 按它另算一次加速度取较小值）。
   */
  ownStopGap = Infinity;
  private ownStop = true;
  /** 正在找前车的车辆：待行区里错开停放时前车少算一段车长（zoneStagger.ts）。 */
  private self = -1;
  /** 车道图里有没有车道尽头（加速车道）；没有时找前车不用查 edgeLaneEnd。 */
  private readonly anyLaneEnd: boolean;
  /**
   * 分流处另一条后继上的车，车尾弧长小于这个值时还挡着走这条后继的车（米）：一般是 0（车尾离开分流点）；
   * 掉头段车道边和从它之前那一段接出的掉头连接互相挡得更久（uturnZoneClearance）。
   */
  private readonly clearArc: Float64Array;
  /** 掉头段车道边、掉头段里的掉头连接：两者共同的分流点所在的车道边（掉头段车道边的前一段）；其余边为 -1。 */
  private readonly splitFrom: Int32Array;
  /** 驶出车道 → 横跨或汇入它的全部掉头连接（edgeEntryS > 0 的连接边，一条臂可有几条）；没有的车道不在表里。 */
  private readonly feeders = new Map<number, number[]>();
  /** 驶出车道是否在 feeders 里（找前车每辆车每步都查，不用 Map）。 */
  private readonly hasFeeder: Uint8Array;
  /** 边 e 本身有掉头相关的特殊处理（分流并行、有 feeders、掉头连接汇入）：为 0 时 findLeader 不用逐项检查。 */
  private readonly special: Uint8Array;
  /** 边 e 的某个后继在 feeders 里：为 0 时 find 不用查路线下一条边。 */
  private readonly succHasFeeder: Uint8Array;
  /** 汇入驶出车道的掉头连接 → 它横跨或汇入的驶出车道（目标车道，和路径离中线不到 MERGE_CLEAR_DISTANCE 的同向车道）。 */
  private readonly crossed = new Map<number, number[]>();
  /** 掉头连接 c 汇入时路径压到的驶出车道（含目标车道）。 */
  crossedLanes(c: number): readonly number[] {
    return this.crossed.get(c)!;
  }

  /** 汇入驶出车道的掉头连接：让行点的弧长（MERGE_CLEAR_DISTANCE）。 */
  readonly mergeStop: Float64Array;

  constructor(
    private readonly g: LaneGraph,
    private readonly store: VehicleStore,
    private readonly lists: EdgeLists,
    private readonly nav: Navigator,
    /** 边上的静止障碍：车尾在这个弧长处；没有为 Infinity。 */
    private readonly edgeStop: Float64Array,
    /** 停车时与前车的最小间距（米，IDM 的参数）：让出掉头横穿区时判断前方空间够不够本车整辆驶过。 */
    private readonly minGap: number,
  ) {
    this.anyLaneEnd = g.edgeLaneEnd.some((x) => x !== Infinity);
    this.clearArc = uturnZoneClearance(g);
    this.splitFrom = new Int32Array(g.edgeCount).fill(-1);
    this.hasFeeder = new Uint8Array(g.edgeCount);
    this.mergeStop = new Float64Array(g.edgeCount);
    for (let e = g.laneEdgeCount; e < g.edgeCount; e++) {
      if (g.edgeEntryS[e]! <= 0) continue;
      // 掉头路径从内侧横跨到半径最大的驶出车道，路上经过的同向车道都要让
      const lanes = [g.edgeOutLane[e]!];
      for (let i = 0; i < lanes.length; i++) {
        for (const n of [g.edgeLeft[lanes[i]!]!, g.edgeRight[lanes[i]!]!]) if (n !== -1 && !lanes.includes(n)) lanes.push(n);
      }
      if (lanes.length === 1) {
        // 路段禁止变道时相邻车道没有左右关系，按同一有向路段的同向车道找
        const o = lanes[0]!;
        for (let n = 0; n < g.laneEdgeCount; n++) {
          if (n !== o && g.edgeUturnZone[n] !== 1 && g.edgeSegment[n] === g.edgeSegment[o] && g.edgeFromNode[n] === g.edgeFromNode[o] && g.edgeToNode[n] === g.edgeToNode[o]) lanes.push(n);
        }
      }
      // 同向车道里只有掉头路径真压到的才让：路径止于目标车道，目标车道外侧的车道离路径一个车道宽以上，那里的车不挡掉头车
      const target = lanes[0]!;
      const crossed = lanes.filter((l) => l === target || pathReaches(g, e, l));
      this.crossed.set(e, crossed);
      for (const l of crossed) {
        const list = this.feeders.get(l);
        if (list) list.push(e);
        else this.feeders.set(l, [e]);
        this.hasFeeder[l] = 1;
      }
      this.mergeStop[e] = clearPoint(g, e, crossed);
    }
    for (let z = 0; z < g.laneEdgeCount; z++) {
      if (g.edgeUturnZone[z] !== 1) continue;
      const up = g.pred[g.predStart[z]!]!;
      for (let k = g.succStart[up]!; k < g.succStart[up + 1]!; k++) this.splitFrom[g.succ[k]!] = up;
    }
    this.special = new Uint8Array(g.edgeCount);
    this.succHasFeeder = new Uint8Array(g.edgeCount);
    for (let e = 0; e < g.edgeCount; e++) {
      if (this.splitFrom[e] !== -1 || this.hasFeeder[e] === 1 || g.edgeEntryS[e]! > 0) this.special[e] = 1;
      // 路线下一条边：连接边是它接的驶出车道，车道边是它的某个后继
      if (g.edgeKind[e] === EDGE_CONNECTION) {
        if (this.hasFeeder[g.edgeOutLane[e]!] === 1) this.succHasFeeder[e] = 1;
      } else {
        for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) if (this.hasFeeder[g.succ[k]!] === 1) this.succHasFeeder[e] = 1;
      }
    }
  }

  /**
   * 车辆 slot 的车头在边 e 的弧长 s 处、路线游标为 cursor 时的前车。
   * firstAhead 是本边上第一辆在它前面的车（已在列表里的车传 store.ahead[slot]）。
   * ownStop 为 false 时不看车辆自己的停车点（变道判定比较的是两条车道上的车流，不是本车在路口的等待）。
   */
  find(slot: number, e: number, s: number, cursor: number, range: number, firstAhead: number, ownStop = true): void {
    this.ownStop = ownStop;
    this.self = slot;
    this.keepClearStop = false;
    this.ownStopGap = Infinity;
    this.findLeader(slot, e, s, cursor, range, firstAhead);
    if (!ownStop) return;
    const leader = this.leader;
    const gap = this.gap;
    if (this.hasFeeder[e] === 1) {
      for (const c of this.feeders.get(e)!) this.keepClear(slot, c, s, leader, gap);
      return;
    }
    // 还在路线下一条车道之前（多是路口里的连接边）：按换算到那条车道上的位置判断，车速高时在驶入之前就要开始减速
    if (this.g.edgeEntryS[e]! > 0 || this.succHasFeeder[e] === 0) return;
    const next = this.nav.next(slot, e, cursor);
    if (next === -1 || this.hasFeeder[next] !== 1) return;
    const before = s - this.g.edgeLength[e]!;
    for (const c of this.feeders.get(next)!) this.keepClear(slot, c, before, leader, gap);
  }

  private findLeader(slot: number, e: number, s: number, cursor: number, range: number, firstAhead: number): void {
    const st = this.store;
    this.gap = Infinity;
    this.leaderSpeed = 0;
    this.leader = -1;
    if (firstAhead !== -1) this.consider(st.s[firstAhead]! - st.length[firstAhead]! - s, firstAhead);
    if (this.special[e] === 1) {
      if (this.splitFrom[e] !== -1) this.considerSibling(this.splitFrom[e]!, e, s);
      if (this.hasFeeder[e] === 1) for (const c of this.feeders.get(e)!) this.considerFeeder(c, e, s);
      if (this.g.edgeEntryS[e]! > 0) this.considerMerge(slot, e, s);
    }
    this.considerStops(slot, e, s, 0);
    const g = this.g;
    let dist = g.edgeLength[e]! - s;
    // 路口的停车点在停止线之后（junction/control.ts），刚驶入路口的前车车尾可能还在它之前：找到的不比边的终点近时继续向下游找
    if (this.leader !== -1 && this.gap <= dist) return;

    // 沿路线向下游，dist 是车头到当前查找边起点的距离
    let cur = e;
    let curCursor = cursor;
    while (dist < range) {
      const next = this.nav.next(slot, cur, curCursor);
      if (next === -1) return;
      const nextCursor = this.nav.nextCursor;
      // 分流处：走另一条后继的车，车尾还没离开分流点时也挡在前面
      for (let k = g.succStart[cur]!; k < g.succStart[cur + 1]!; k++) {
        const other = g.succ[k]!;
        if (other === next) continue;
        const r = this.lists.rear[other]!;
        if (r !== -1 && st.s[r]! - st.length[r]! < this.clearArc[other]!) this.consider(dist + st.s[r]! - st.length[r]!, r);
      }
      // 掉头连接汇入驶出车道中间：汇入点之前的车在它后面，不是前车，驶出车道上弧长从汇入点算
      const entry = g.edgeEntryS[cur]!;
      if (entry > 0) {
        const r = this.lists.firstBeyond(st, next, entry);
        dist -= entry;
        if (r !== -1) {
          const ownS = g.edgeLength[cur]! - dist - entry;
          const gap = this.mergeGap(cur, ownS, r);
          // 前车车尾还压着汇入点：本车要停在让行点等，按速度为 0 的停车点处理，不按前车的车速跟车
          if (this.mergeHeld(cur, ownS, r)) this.considerStop(gap);
          else this.consider(gap, r);
        }
      } else {
        const r = this.lists.rear[next]!;
        if (r !== -1) this.consider(dist + st.s[r]! - st.length[r]!, r);
      }
      this.considerStops(slot, next, 0, dist);
      dist += g.edgeLength[next]!;
      if (this.leader !== -1 && this.gap <= dist) return;
      cur = next;
      curCursor = nextCursor;
    }
  }

  /**
   * 掉头连接 c 上车头弧长 ownS（在 c 上游时为负）的车，到驶出车道上车头已过汇入点的前车 r 车尾的间距：按 r 在驶出车道上的
   * 弧长换算。还没过让行点、r 的车尾还没过汇入点时，间距不小于到让行点的距离：让行点之前车身压不到驶出车道，
   * 长车车头刚过汇入点时车尾的换算位置可能在让行点的换算位置之后，按换算算出的负间距并不是两车相交。
   */
  mergeGap(c: number, ownS: number, r: number): number {
    const { g, store: st } = this;
    const entry = g.edgeEntryS[c]!;
    const tail = st.s[r]! - st.length[r]!;
    const gap = g.edgeLength[c]! - ownS - entry + tail;
    return this.mergeHeld(c, ownS, r) ? Math.max(gap, this.mergeStop[c]! - ownS) : gap;
  }

  /** 掉头连接 c 上车头弧长 ownS 的车还没过让行点，驶出车道上前车 r 的车尾还没过汇入点。 */
  private mergeHeld(c: number, ownS: number, r: number): boolean {
    const st = this.store;
    return st.s[r]! - st.length[r]! < this.g.edgeEntryS[c]! && ownS <= this.mergeStop[c]!;
  }

  /**
   * 驶过分流点以后：掉头段车道边和掉头连接在分流点之后还并排走一段（uturnZoneClearance），
   * 另一条上车头在本车之前、车尾还在这一段里的车挡在前面，间距按两条边的弧长直接相减。
   */
  private considerSibling(up: number, e: number, s: number): void {
    const { g, store: st } = this;
    for (let k = g.succStart[up]!; k < g.succStart[up + 1]!; k++) {
      const o = g.succ[k]!;
      if (o === e) continue;
      const clear = this.clearArc[o]!;
      for (let x = this.lists.rear[o]!; x !== -1 && st.s[x]! - st.length[x]! < clear; x = st.ahead[x]!) {
        if (st.s[x]! <= s) continue;
        this.consider(st.s[x]! - st.length[x]! - s, x);
        break;
      }
    }
  }

  /**
   * 掉头连接汇入驶出车道前的让行：驶出车道上有车在汇入点前后挡着（汇入点之后车尾不到 MERGE_FRONT、或之前来车 MERGE_HEADWAY 秒内到达），
   * 掉头车停在让行点（mergeStop）之前；过了让行点就不再让行。
   */
  private considerMerge(slot: number, e: number, s: number): void {
    const stop = this.mergeStop[e]!;
    if (s >= stop || !this.mergeBlocked(slot, e, s)) return;
    if (stop - s < this.gap) {
      this.gap = stop - s;
      this.leader = LEADER_STOP;
      this.leaderSpeed = 0;
    }
  }

  private mergeBlocked(slot: number, e: number, s: number): boolean {
    const { g, store: st, lists } = this;
    const entry = g.edgeEntryS[e]!;
    // 本车车头到自己汇入点的距离
    const own = g.edgeLength[e]! - s;
    for (const out of this.crossed.get(e)!) {
      for (let x = lists.rear[out]!; x !== -1; x = st.ahead[x]!) {
        if (st.s[x]! - st.length[x]! >= entry + MERGE_FRONT) break;
        if (st.s[x]! > entry - MERGE_BACK - st.v[x]! * MERGE_HEADWAY) return true;
      }
      // 还在别的连接边上、要驶入同一条驶出车道的车：车头到本车汇入点的距离 toEntry = 它到自己汇入点的距离 + 两个汇入点的弧长差
      // （掉头连接汇入点在驶出车道中间，普通连接在起点）。掉头连接上的车只让比本车先到汇入点的车（距离相同时按车辆编号），
      // 两辆车互相让行会一起停住
      for (let k = g.predStart[out]!; k < g.predStart[out + 1]!; k++) {
        const c = g.pred[k]!;
        if (c === e || g.edgeKind[c] !== EDGE_CONNECTION) continue;
        for (let y = lists.front[c]!; y !== -1; y = st.behind[y]!) {
          const toEntry = g.edgeLength[c]! - st.s[y]! + entry - g.edgeEntryS[c]!;
          if (toEntry >= MERGE_BACK + 40) break;
          // 只有同样要让行的掉头连接（edgeEntryS > 0）才会互相让；普通连接上的车不让本车，必须一直让它
          if (g.edgeEntryS[c]! > 0 && (toEntry > own || (toEntry === own && st.id[y]! > st.id[slot]!))) break;
          // 车头已过本车汇入点：车尾离汇入点不到 MERGE_FRONT 时仍挡着
          if (toEntry < 0 && -toEntry - st.length[y]! >= MERGE_FRONT) continue;
          if (toEntry < MERGE_BACK + st.v[y]! * MERGE_HEADWAY) return true;
        }
      }
    }
    return false;
  }

  /**
   * 掉头连接 c 汇入或横跨的驶出车道上，有排队的车（车速低于 MERGE_QUEUE_SPEED）压着汇入点附近（车头过了汇入点 − MERGE_BACK、车尾离汇入点不到 MERGE_FRONT）：
   * 驶出车道在汇入点处排着静止的队，掉头车驶进去也汇不进，只会停在连接上挡住横穿区。路口控制（junction/control.ts 的 decide）据此让它停在停止线前。
   */
  mergeQueued(c: number): boolean {
    const { g, store: st, lists } = this;
    const entry = g.edgeEntryS[c]!;
    for (const out of this.crossed.get(c)!) {
      for (let x = lists.rear[out]!; x !== -1; x = st.ahead[x]!) {
        if (st.s[x]! - st.length[x]! >= entry + MERGE_FRONT) break;
        if (st.s[x]! > entry - MERGE_BACK && st.v[x]! < MERGE_QUEUE_SPEED) return true;
      }
    }
    return false;
  }

  /**
   * 让出掉头横穿区：车道被掉头连接 c 横穿或汇入，本车（车头在这条车道的弧长 s 处，还没驶入时为负）还在横穿区之前（汇入点 − MERGE_BACK，mergeBlocked 不再算它挡路）时，
   * 下面几种情况停在这一点：
   * - c 上的掉头车已过让行点、正在横穿或汇入，换算到本车道上的车头还在本车之后（considerFeeder 看不到它）；
   * - 本车因前车（leader，车尾在这条车道的弧长 s + gap 处）停不出横穿区（车尾越过汇入点 + MERGE_FRONT），并且 c 上的掉头车停在让行点之前等着
   *   （车速低于 KEEP_CLEAR_WAITING）或在进口车道停止线前等着（mergeQueued 让它等出口，waitingAtLine），或者前车自己是要停在让行点前等着汇入的掉头车（leaderWillWait）。
   * 排队车停进横穿区会挡住掉头车，掉头车又挡着自己身后的车：两端掉头段挨得近时，对向两辆掉头车和各自身后的排队车会互相等死。
   * 前车是要等着的掉头车这一条让紧跟掉头车驶来的车不必等对向掉头车停稳就让开。按 KEEP_CLEAR_DECEL 来不及停下的车不受影响。
   */
  private keepClear(slot: number, c: number, s: number, leader: number, gap: number): void {
    const { g, store: st } = this;
    const entry = g.edgeEntryS[c]!;
    const start = entry - MERGE_BACK;
    if (s > start) return;
    const v = st.v[slot]!;
    if (start - s < (v * v) / (2 * KEEP_CLEAR_DECEL)) return;
    const y = this.lists.front[c]!;
    if (y !== -1 && st.s[y]! >= this.mergeStop[c]!) {
      // 换算车头已在本车之前：considerFeeder 已把它当前车
      if (entry + st.s[y]! - g.edgeLength[c]! > s) return;
    } else {
      if (leader === -1 || s + gap >= entry + MERGE_FRONT + st.length[slot]! + this.minGap) return;
      const waiting = y !== -1 ? st.v[y]! < KEEP_CLEAR_WAITING : this.waitingAtLine(c);
      if (!waiting && !this.leaderWillWait(leader)) return;
    }
    if (start - s < this.gap) {
      this.considerStop(start - s);
      this.keepClearStop = true;
    }
  }

  /**
   * 掉头连接 c 的进口车道上最前面的车在停止线前等着驶入 c：汇入点处排着静止的队（mergeQueued）时它在线前等出口。
   * 排队车不给它让横穿区时汇入点一直有慢车，它一直汇不进，等出口超过 gridlockWait 后被兜底移除（M5.7-P10）。
   */
  private waitingAtLine(c: number): boolean {
    const st = this.store;
    const x = this.lists.front[this.g.edgeInLane[c]!]!;
    return x !== -1 && st.junctionEdge[x] === c && st.junctionState[x] === J_WAIT_EXIT;
  }

  /** 车辆 x 是要驶入掉头段里的掉头连接（在进口车道上、路线下一条是它，或已在它上面）、还没过让行点、汇入此刻被挡住的掉头车。 */
  private leaderWillWait(x: number): boolean {
    if (x < 0) return false;
    const { g, store: st } = this;
    const e = st.edge[x]!;
    let c = e;
    let sc = st.s[x]!;
    if (e < g.laneEdgeCount) {
      c = this.nav.next(x, e, st.cursor[x]!);
      if (c === -1) return false;
      sc -= g.edgeLength[e]!;
    }
    if (g.edgeEntryS[c]! <= 0 || sc >= this.mergeStop[c]!) return false;
    return this.mergeBlocked(x, c, sc);
  }

  /**
   * 驶出车道上的车 e（车头在弧长 s）把已过让行点、还在掉头连接 c 上的掉头车当前车：它的车头在驶出车道上的位置是汇入点加上
   * 它在连接边上超出终点的距离（超出为负时在汇入点之前）。
   */
  private considerFeeder(c: number, e: number, s: number): void {
    const { g, store: st } = this;
    const y = this.lists.front[c]!;
    if (y === -1 || st.s[y]! < this.mergeStop[c]!) return;
    const head = g.edgeEntryS[c]! + st.s[y]! - g.edgeLength[c]!;
    if (head > s) this.consider(head - st.length[y]! - s, y);
  }

  private considerStop(gap: number): void {
    if (gap < this.gap) {
      this.gap = gap;
      this.leader = LEADER_STOP;
      this.leaderSpeed = 0;
    }
  }

  private consider(gap: number, leader: number): void {
    gap += staggerRelief(this.store.zoneOffset, this.store.length, this.self, leader);
    if (gap < this.gap) {
      this.gap = gap;
      this.leader = leader;
      this.leaderSpeed = this.store.v[leader]!;
    }
  }

  /** 边 e 上弧长 ≥ fromS 的停车点；offset 是车头到边 e 起点的距离。 */
  private considerStops(slot: number, e: number, fromS: number, offset: number): void {
    const stop = this.edgeStop[e]!;
    if (stop >= fromS && offset + stop - fromS < this.gap) {
      this.gap = offset + stop - fromS;
      this.leader = LEADER_STOP;
      this.leaderSpeed = 0;
    }
    // 加速车道的车道尽头：车道变短（换图）后车头已在它之后时间距为负，车按最大程度制动停住，不驶过车道尽头
    if (this.anyLaneEnd) {
      const end = this.g.edgeLaneEnd[e]!;
      if (end !== Infinity && offset + end - fromS < this.gap) {
        this.gap = offset + end - fromS;
        this.leader = LEADER_STOP;
        this.leaderSpeed = 0;
      }
    }
    const st = this.store;
    if (this.ownStop && st.stopEdge[slot] === e) {
      const ss = st.stopS[slot]!;
      if (ss >= fromS && offset + ss - fromS < this.ownStopGap) this.ownStopGap = offset + ss - fromS;
      if (ss >= fromS && offset + ss - fromS < this.gap) {
        this.gap = offset + ss - fromS;
        this.leader = LEADER_STOP;
        this.leaderSpeed = 0;
      }
    }
  }
}

/** 汇入驶出车道的连接边 c 上，从终点往回数第一个离驶出车道路径不到 MERGE_CLEAR_DISTANCE 的点之后的那个点的弧长；路径从头到尾都在范围外时为终点弧长。 */
function clearPoint(g: LaneGraph, c: number, lanes: readonly number[]): number {
  const p0 = g.pointStart[c]!;
  for (let i = g.pointStart[c + 1]! - 1; i >= p0; i--) {
    const x = g.points[i * 3]!;
    const y = g.points[i * 3 + 1]!;
    if (lanes.every((l) => distanceToLane(g, x, y, l) >= MERGE_CLEAR_DISTANCE)) return g.pointS[i]!;
  }
  return 0;
}

/** 点 (x, y) 到车道边 lane 中线折线的最短距离。 */
function distanceToLane(g: LaneGraph, x: number, y: number, lane: number): number {
  let best = Infinity;
  for (let k = g.pointStart[lane]!; k < g.pointStart[lane + 1]! - 1; k++) {
    const ax = g.points[k * 3]!;
    const ay = g.points[k * 3 + 1]!;
    const dx = g.points[k * 3 + 3]! - ax;
    const dy = g.points[k * 3 + 4]! - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - dx * t, y - ay - dy * t));
  }
  return best;
}

/** 掉头连接 c 的路径上有点离车道 lane 中线不到 MERGE_CLEAR_DISTANCE：车身压到这条车道。 */
function pathReaches(g: LaneGraph, c: number, lane: number): boolean {
  for (let i = g.pointStart[c]!; i < g.pointStart[c + 1]!; i++) {
    if (distanceToLane(g, g.points[i * 3]!, g.points[i * 3 + 1]!, lane) < MERGE_CLEAR_DISTANCE) return true;
  }
  return false;
}

/** 掉头路径离进口车道中线的横向距离小于这个值时，车身还压在进口车道上（米）：半个车道宽加半个车宽。 */
const ZONE_LANE_HALF_BAND = 2.75;

/**
 * 掉头段里的掉头与同一车道的掉头段车道边从同一点分开，掉头路径还要沿进口车道往前（直行一段、灯泡形先向右）才离开这条车道：
 * - 掉头段车道边：上面最后一辆车车尾离起点不到掉头路径压在进口车道上的最远距离时，挡着要掉头的车；
 * - 掉头连接：上面最后一辆车车尾的弧长不到路径离开进口车道的弧长时，挡着驶入掉头段车道边的车。
 * 其余边为 0。
 */
function uturnZoneClearance(g: LaneGraph): Float64Array {
  const out = new Float64Array(g.edgeCount);
  for (let z = 0; z < g.laneEdgeCount; z++) {
    if (g.edgeUturnZone[z] !== 1) continue;
    const up = g.pred[g.predStart[z]!]!;
    const p0 = g.pointStart[z]!;
    const x0 = g.points[p0 * 3]!;
    const y0 = g.points[p0 * 3 + 1]!;
    const dl = Math.hypot(g.points[p0 * 3 + 3]! - x0, g.points[p0 * 3 + 4]! - y0);
    const dx = (g.points[p0 * 3 + 3]! - x0) / dl;
    const dy = (g.points[p0 * 3 + 4]! - y0) / dl;
    for (let k = g.succStart[up]!; k < g.succStart[up + 1]!; k++) {
      const u = g.succ[k]!;
      if (u === z) continue;
      let reach = 0;
      let leave = 0;
      for (let i = g.pointStart[u]!; i < g.pointStart[u + 1]!; i++) {
        const rx = g.points[i * 3]! - x0;
        const ry = g.points[i * 3 + 1]! - y0;
        if (Math.abs(rx * dy - ry * dx) > ZONE_LANE_HALF_BAND) {
          leave = g.pointS[i]!;
          break;
        }
        reach = Math.max(reach, rx * dx + ry * dy);
      }
      out[z] = Math.max(out[z]!, reach);
      out[u] = leave;
    }
  }
  return out;
}
