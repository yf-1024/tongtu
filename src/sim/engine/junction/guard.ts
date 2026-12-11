import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import { CONFLICT_CROSSING, EDGE_CONNECTION } from '../../graph/types';
import type { EngineState } from '../state';
import { reachSide } from './bodyWidth';
import type { ConnectionClaims } from './claims';
import { crosswalkStopGap } from './crosswalkYield';
import { guardHoldStop } from './holds';
import { LIGHT_NONE } from '../signals/controller';
import { FLAG_HOLD } from '../vehicles';
import { J_COMMIT, J_GO, approachPos, claimCommitted, earliestTime, isBlocked, latestTime } from './rules';

// 已获准或已承诺的车对已承诺的车的避让：放行时的时间估计有误差，车辆也可能在路口里被出口的排队挡住，
// 所以每步再按实际位置检查一次，保证两辆车不同时占着同一个交叉冲突点。
// - 交叉冲突：对方先到（已在冲突点前 junctionGuardBuffer 以内、或估计先到且时间重叠）时，在冲突点前停车。
//   冲突点按车身宽度加宽（JunctionControl.reach，两条路径各自的冲突点前、后）：车头到冲突点前 before 处算进入，车尾过了冲突点后 after 处算离开。
// - 合流冲突：两车到达合流点的时间相差较大且后到的车还能停下时，先到的车当作前车；否则离共同的出口车道更近的车当作前车跟随。
// - 分流：同一条进口车道接出的另一条连接边上、在本车前面的车，车尾还没到两条路径分开的位置时当作前车跟随（diverge.ts）。
// - 人行横道：横道带前还停得下、横道上要经过的位置有人或马上有人时，在横道带前停车（crosswalkYield.ts）。
// 车辆的约束写在 gap / speed 上，按"前车"的形式交给 IDM；横道的停车点单独写在 crosswalkGap 上，由 movement.ts 另算一次 IDM 取小：
// 与真实前车合成一个最近间隙时，更近、同速行驶的前车会盖掉更远的静止停车点，车会跟着前车驶过有人的横道。

/** 两车估计的占用时间相隔不到这个值（秒）就算重叠。 */
const OVERLAP_MARGIN = 0.5;

export class JunctionGuard {
  /** 车头到需要停车或跟随的位置的距离；没有约束时为 Infinity。 */
  gap = Infinity;
  speed = 0;
  /** gap 来自哪辆车（车辆槽位）；没有约束时为 -1。防死锁兜底沿它找车在等谁（stuck.ts）。 */
  blocker = -1;
  /** 车头到横道前静止停车点的间隙（交给 IDM 的静止前车间隙）；没有约束时为 Infinity。 */
  crosswalkGap = Infinity;
  /** 这辆车是驶过停止线后停在横道前等人（统计 pedestrianJunctionStops 用，由 movement.ts 每步计一次）。 */
  crosswalkStop = false;

  constructor(
    private readonly st: EngineState,
    private readonly claims: ConnectionClaims,
  ) {}

  compute(slot: number): void {
    if (!this.computeVehicles(slot) || !this.st.pedestrians) return;
    const { g, store, config: c } = this.st;
    const conn = store.junctionEdge[slot]!;
    const e = store.edge[slot]!;
    const pos = approachPos(g, e, store.s[slot]!, conn);
    const d = crosswalkStopGap(this.st, slot, conn, pos);
    this.crosswalkGap = d;
    // 在许可左转等待点、待转区里等着的车本来就停在那里，不算
    const parked = (store.flags[slot]! & FLAG_HOLD) !== 0;
    this.crosswalkStop = d < Infinity && d <= this.gap && !parked && g.edgeKind[e] === EDGE_CONNECTION && store.v[slot]! < c.waitSpeed;
  }

  /**
   * compute 里对车辆的避让部分（不含人行横道，不改任何模拟状态）；车辆详情用它找挡住本车的车（blocker）。
   * 返回车辆是否在接近或通过路口（J_GO、J_COMMIT）；不是时没有约束。
   */
  computeVehicles(slot: number): boolean {
    this.gap = Infinity;
    this.speed = 0;
    this.blocker = -1;
    this.crosswalkGap = Infinity;
    this.crosswalkStop = false;
    const { g, store, config: c } = this.st;
    const conn = store.junctionEdge[slot]!;
    if (conn === -1) return false;
    const state = store.junctionState[slot]!;
    if (state !== J_GO && state !== J_COMMIT) return false;
    const e = store.edge[slot]!;
    const pos = approachPos(g, e, store.s[slot]!, conn);
    const buffer = c.junctionGuardBuffer;
    const claims = this.claims;
    const reach = this.st.junctions.reach;
    const released = this.st.junctions.stuck.isReleased(slot);
    const holds = this.st.junctions.holds;
    this.followDiverging(slot, conn, pos);
    // 下面只避让已承诺的车：只遍历对方边上有已承诺的车的冲突
    const subset = claims.committedConflicts;
    const base = g.edgeConflictStart[conn]!;
    const count = claims.fillCommitted(conn);
    for (let j = 0; j < count; j++) {
      const k = subset.conflict[base + j]!;
      const other = subset.other[base + j]!;
      const isA = g.conflictA[k] === conn;
      const pc = isA ? g.conflictSA[k]! : g.conflictSB[k]!;
      const po = isA ? g.conflictSB[k]! : g.conflictSA[k]!;
      const wins = (this.st.junctions.winner[k] === 0) === isA;
      const crossing = g.conflictKind[k] === CONFLICT_CROSSING;
      if (crossing && pos >= pc) continue;
      // 本车进入冲突区的位置；对方进入、离开冲突区的位置。
      // 用按车身矩形逐位置检查得到的范围（beforeRaw）：按夹角封顶的 before 在浅角相交时比实际会碰到对方车身的范围短，
      // 停在按它算出的停车点上时车身压在对方路径里（信号路口里没有等待点的一次左转自行车等对向左转机动车）
      // 加宽量按本车与对方各自的车型取（bodyWidth.ts）；自行车和等待点按小客车
      const selfType = store.type[slot]!;
      // 在等待点前等着的自行车（二次过街待行区、出口横道前）不会到达等待点之后的冲突点：按这些冲突点停车，
      // 停车点会落在已停好的车身后面，原地算出极大的减速度。只对自行车：机动车的等待点与冲突点的关系见 holds.ts 的 permissivePoint
      if (conn >= g.bikeEdgeStart && holds.any && holds.holdsShort(slot, conn, pc - reach.beforeRaw[reachSide(k, isA)]!)) continue;
      let tIn = -1;
      for (let q = claims.head[other]!; q !== -1; q = claims.next[q]!) {
        const y = claims.vehicle[q]!;
        if (y === slot) continue;
        // 还能停下的车由放行判定约束，这里只避让已承诺的车
        if (!claimCommitted(this.st, claims, q)) continue;
        const yType = store.type[y]!;
        const r = reach.enterRaw(k, isA, selfType, yType);
        const oIn = reach.enterRaw(k, !isA, yType, selfType);
        const oOut = reach.leave(k, !isA, yType, selfType);
        const inZone = pos >= pc - r - buffer;
        // 在路口里等待、不会到达这个冲突点的车（holds.ts）
        if (holds.any && holds.holdsShort(y, other, po - oIn)) continue;
        const yPos = claims.pos[q]!;
        const yLen = store.length[y]!;
        // 信号路口里不受灯控的自行车流向（机动车禁止左转等）让受灯控的机动车流（junction-conflicts.md）：
        // 已经停住、还没压到冲突点的这类自行车按在让本车处理，机动车不再等它。两车在宽路口里交错两次时
        // （示例城市斜角路口、主辅路路口），按冲突点位置分别避让对方会让两辆车各停在另一个冲突点上互相等成环；
        // 行驶中的自行车仍照常避让，否则机动车会抢在自行车前面切进它的路径。
        // 停住的原因不一定是让行（也可能是被出口排队挡住），这时机动车会越过它，两车车身可能短暂重叠；
        // 示例城市和测试场景里没出现，出现时由车身相交的不变量统计发现。
        if (other >= g.bikeEdgeStart && this.st.signals.atSignal(conn) && this.st.signals.edgeLight(other) === LIGHT_NONE && store.v[y]! < c.waitSpeed && yPos < po) continue;
        if (!crossing) {
          // 合流：离出口车道起点更近的车在前；车尾还在路口里的车也算
          const dy = g.edgeLength[other]! - yPos;
          const dx = g.edgeLength[conn]! - pos;
          // 两车最早到达合流点的时间相差超过 junctionTimeMargin 时，先到的车在前（与放行判定 rules.ts 的 conflictsClear 一致），
          // 但要后到的车还能在冲突区（两条路径靠近到 2.5 m 以内的起点 pc、po）前停下；否则按位置，离出口车道近的在前。
          // 只按位置时，放行时判定"本车先过"的快车，会因为慢车（刚起步的车、右转车）离出口车道更近而被当成后车，在路口中间急停，
          // 压在相向左转车的路径上
          const tx = isBlocked(this.st, slot) ? Infinity : earliestTime(this.st, slot, conn, dx);
          const ty = isBlocked(this.st, y) ? Infinity : earliestTime(this.st, y, other, dy);
          const byPosition = dy < dx || (dy === dx && !wins);
          const apart = Math.abs(tx - ty) > c.junctionTimeMargin;
          const byTime = apart && (tx > ty ? this.canStopBefore(pc - pos, store.v[slot]!) : this.canStopBefore(po - yPos, store.v[y]!));
          const yAhead = byTime ? ty < tx : byPosition;
          if (yAhead) {
            const gapY = dx - dy - yLen;
            // 按时间让行时先到的车可能离出口车道更远（间隙为负）：把冲突区起点当静止前车，本车停在它前面 idmMinGap 处；
            // 负间隙交给 IDM 会算出极大的减速度
            if (byTime && gapY < 0) this.consider(Math.max(0.01, pc - pos), 0, y);
            else this.consider(gapY, store.v[y]!, y);
          }
          continue;
        }
        if (yPos - yLen >= po + oOut) continue;
        // 同一条进口车道分出的另一条连接上、在本车后面的车正按分流规则（followDiverging）跟着本车，本车不再让它：
        // 前面的掉头车让后面的左转车，后面的左转车跟着掉头车，两辆车互相等
        if (this.followsMe(conn, other, pos, yPos, store.length[slot]!)) continue;
        const yZone = yPos >= po - oIn - buffer;
        let yFirst: boolean;
        if (yZone || inZone) {
          if (yZone !== inZone) yFirst = yZone;
          else yFirst = yPos - po > pos - pc || (yPos - po === pos - pc && !wins);
        } else {
          if (tIn < 0) tIn = isBlocked(this.st, slot) ? Infinity : earliestTime(this.st, slot, conn, pc - r - pos);
          const yIn = isBlocked(this.st, y) ? Infinity : earliestTime(this.st, y, other, po - oIn - yPos);
          // 两车都停着时按车辆编号定先后：按优先权可能形成环（右方规则），按编号不会，总有一辆能先走
          if (yIn === Infinity && tIn === Infinity) yFirst = store.id[y]! < store.id[slot]!;
          else yFirst = yIn < tIn || (yIn === tIn && !wins);
          if (yFirst) {
            const yOut = latestTime(this.st, y, other, po + oOut + yLen - yPos);
            // 对方先到、但在本车到达前就已离开：不用停
            if (yOut + OVERLAP_MARGIN < tIn) yFirst = false;
          }
        }
        // 防死锁兜底选中的车只避让车头已过冲突点、车身还没离开冲突区（上面已跳过车尾过了 po + oOut 的车）的车
        if (yFirst && released && yPos < po) yFirst = false;
        if (yFirst) {
          // 防死锁兜底选中的车与自行车互相避让时，一直挪到冲突区边上（补上 IDM 的最小间距）：
          // 自行车车身短，停在冲突区前 buffer + idmMinGap 处时，车尾常差一两米没离开另一辆车的冲突区，三辆车互相挡住
          const creep = released && (store.type[slot] === VEHICLE_BIKE || store.type[y] === VEHICLE_BIKE);
          // 许可左转等待点之后的冲突：车头停在等待点（holds.ts 的 guardHoldStop），补上 IDM 的最小间距。
          // 按 beforeRaw 传给 guardHoldStop，与等待点用同一个进入范围（holds.ts 的 permissivePoint）：
          // 用封顶的 r 会算出比等待点更靠前的位置，等待的车有一步没有静态停车点时会被带进对向车道
          const hold = inZone || creep || !holds.any ? -1 : guardHoldStop(this.st, holds, conn, pc - reach.beforeRaw[reachSide(k, isA)]!);
          if (hold >= 0) this.consider(Math.max(0.01, hold - pos + c.idmMinGap), 0, y);
          else {
            const stop = inZone || creep ? pc - r - 0.1 : pc - r - buffer;
            this.consider(Math.max(0.01, stop - pos + (creep ? c.idmMinGap : 0)), 0, y);
          }
        }
      }
    }
    return true;
  }

  /** 车头离停止位置 d 米、车速 v 时，能否按舒适减速度 idmDecel 停在它前面 idmMinGap 处。 */
  private canStopBefore(d: number, v: number): boolean {
    const c = this.st.config;
    return d >= c.idmMinGap + (v * v) / (2 * c.idmDecel);
  }

  /** 同一条进口车道分出的连接边 other 上位置 yPos 的车，是否因为分流正跟在连接边 conn 上位置 pos、车长 len 的车后面（对应 followDiverging）。 */
  private followsMe(conn: number, other: number, pos: number, yPos: number, len: number): boolean {
    const d = this.st.junctions.diverge;
    for (let i = d.start[conn]!; i < d.start[conn + 1]!; i++) {
      if (d.edge[i] === other) return yPos < d.apartOther[i]! && yPos < pos && pos - len < d.apart[i]!;
    }
    return false;
  }

  /** 分流：前车驶上同一进口车道接出的另一条连接边后，按自己的路线找前车时看不到它。 */
  private followDiverging(slot: number, conn: number, pos: number): void {
    const { store } = this.st;
    const d = this.st.junctions.diverge;
    const claims = this.claims;
    for (let i = d.start[conn]!; i < d.start[conn + 1]!; i++) {
      const other = d.edge[i]!;
      if (pos >= d.apart[i]!) continue;
      for (let q = claims.head[other]!; q !== -1; q = claims.next[q]!) {
        const y = claims.vehicle[q]!;
        const yPos = claims.pos[q]!;
        if (y === slot || yPos <= pos) continue;
        const yTail = yPos - store.length[y]!;
        if (yTail < d.apartOther[i]!) this.consider(Math.max(0.01, yTail - pos), store.v[y]!, y);
      }
    }
  }

  private consider(gap: number, speed: number, vehicle: number): void {
    if (gap < this.gap) {
      this.gap = gap;
      this.speed = speed;
      this.blocker = vehicle;
    }
  }
}
