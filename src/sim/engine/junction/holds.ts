import { WAITING_ZONE_END_MARGIN } from '../../../core/geometry/constants';
import { CONFLICT_CROSSING, EDGE_CONNECTION, type LaneGraph, TURN_LEFT, TURN_STRAIGHT } from '../../graph/types';
import { LIGHT_GREEN, LIGHT_RED } from '../signals/controller';
import type { EngineState } from '../state';
import { type ConflictReach, reachSide } from './bodyWidth';
import type { JunctionControl } from './control';
import type { DivergeTable } from './diverge';
import { crosswalkBlocked, entryCrossing } from './crosswalkYield';
import { CLEAR, J_GO, approachPos, conflictsClear, exitHasRoom } from './rules';
import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import { FLAG_HOLD, FLAG_ZONE } from '../vehicles';
import { BIKE_ZONE_GAP, STAGGER_PITCH, STAGGER_RATE, STAGGER_CLEAR, STAGGER_RELEASE, staggerOffsetFor } from '../biking/zoneStagger';

// 驶过停止线、停在连接边上的等待点前（docs/modules/junction-signals.md"路口里等待"；两相位路口左转饿死的修正）。等待点：
// - 许可左转（与冲突的对向直行同一相位亮绿灯的左转）：绿灯时等不到空档的车驶入路口，停在与对向直行第一个冲突点
//   （按车身宽度加宽后）之前等空档，机动车每条左转连接最多 permissiveHoldMax 辆（第二辆停在第一辆后面），自行车 1 辆；黄灯、全红时对向直行停下，路口里等着的车不再等待，按已承诺的车通过（清尾）。
//   车长放不下、停好后车尾压在本进口横道上的车，只在这条横道行人绿灯时不驶入，在停止线前等（tailClear）。
// - 待转区（左转连接边有 waitStop）：同一进口道直行绿灯、左转红灯时，左转车驶入待转区停在 waitStop 前，左转绿灯亮起后再走。
// - 二次过街的自行车左转（edgeFirstMovement）：本进口直行绿灯、自己（横向直行）红灯时驶入对角的待行区，横向直行绿灯时驶出；
//   停止线前不能直接驶入（signalRules.ts）。
// - 一次左转的自行车（信号路口里不能二次过街时）：与许可左转同一套，等待点取对向直行机动车的第一个冲突点和出口横道里靠前的一个，在路口里等行人。
// - 直行待行区（直行连接边有 waitStop）：直行第一次亮绿灯的前一个相位（横向左转）绿灯、直行红灯时，直行车驶入待行区
//   停在 waitStop 前，直行绿灯亮起后再走。与待转区共用 FLAG_ZONE 和下面的全部机制，只是打开它的流向不同（zoneOpener）。
// 等待中的车（FLAG_HOLD）对别的车：越过等待点的冲突点只在它的灯不是绿灯时（清尾）算已承诺，绿灯时和在待转区里时不算，
// 对向直行不用为它停车；等待点之前的冲突点照常算已承诺。放行判定见 control.ts。
// 没有等待点的车道图（无信号、定时的普通方案之外）里 any 为假，路口规则与没有这套机制时逐位相同。

export { BIKE_ZONE_GAP };

/**
 * 车辆 v 的静止间距（米）：自行车在二次过街的待行区里（二次过街连接边上从 edgeZoneStart 到 edgeWaitStop 之后一点；等待的车可能已不带 FLAG_ZONE），
 * 或已获准驶向待行区、还在进口车道上时取 BIKE_ZONE_GAP，其余取 idmMinGap。连接边的其余部分（横穿路口、驶出）的停车点由路口避让、横道按 idmMinGap 算好，不改。
 */
export function minGapOf(st: EngineState, v: number): number {
  const { g, store, config } = st;
  if (store.type[v] !== VEHICLE_BIKE) return config.idmMinGap;
  const e = store.edge[v]!;
  if (g.edgeKind[e] === EDGE_CONNECTION) {
    if (g.edgeFirstMovement[e]! < 0) return config.idmMinGap;
    // 错开停放的车驶出待行区时还带着横向偏移，前后车只隔 1 m 左右，不能过了等待点就换成跟驰的 idmMinGap（会原地急刹）
    if (store.zoneOffset[v] !== 0) return BIKE_ZONE_GAP;
    return store.s[v]! >= g.edgeZoneStart[e]! - 1e-6 && store.s[v]! <= g.edgeWaitStop[e]! + BIKE_ZONE_GAP ? BIKE_ZONE_GAP : config.idmMinGap;
  }
  const conn = store.junctionEdge[v]!;
  if (conn === -1 || g.edgeFirstMovement[conn]! < 0) return config.idmMinGap;
  // 带横向偏移的车（获准后还没驶入待行区、偏移已经开始变化）与前车按缩短的车长跟车，最小间距也要用 BIKE_ZONE_GAP，否则停着的车原地算出急刹
  return (store.flags[v]! & FLAG_ZONE) !== 0 || store.zoneOffset[v] !== 0 ? BIKE_ZONE_GAP : config.idmMinGap;
}

/** 车头停在等待点前多远（米）：等待点按冲突点、waitStop 算出，停车点再往回留一点，车头不压到它。与几何层待行区的前余量相同。 */
const HOLD_MARGIN = WAITING_ZONE_END_MARGIN;
/** 许可左转的等待点离停止线不到这个值（米）时不设：车身大半还在进口车道上，不如在停止线前等。 */
const HOLD_MIN = 2;
/**
 * 机动车许可左转的等待点在冲突区起点前 junctionGuardBuffer + HOLD_EXTRA 处（米）。路口避让（guard.ts）把车头离冲突区起点
 * 不到 junctionGuardBuffer 的车算已在冲突区里、先走，等待的车停在这个范围之外；示例城市里停下的车最多越过停车点约 0.13 m，留 0.3 m。
 * 避让对这条连接上的机动车按同一位置停车（guardHoldStop）。
 */
export const HOLD_EXTRA = 0.3;

export class Holds {
  /** 每条边：许可左转的等待点（车头位置，沿连接边的弧长）；没有为 -1。 */
  readonly permissive: Float64Array;
  /** 每条边：待转区的等待点（车头位置）；没有为 -1。 */
  readonly zone: Float64Array;
  /**
   * 每条边：打开待行区的流向（全图流向编号）：待转区是同一进口道的直行，直行待行区是前一个相位里别的进口道的左转
   * （同一相位的左转同时亮灭，取第一个）；没有为 -1。
   */
  readonly zoneOpener: Int32Array;
  /**
   * 每条边：待转区占用记在哪条边上（zoneUsed 的下标）。同一条进口车道接出的几条左转连接（左转的额外落点）共用一块待转区，
   * 记在其中编号最小的一条上；其余边是自己。
   */
  readonly zoneSlot: Int32Array;
  /** 每条边：待行区里车左右错开的偏移（米）；不错开（列宽不够、不是二次过街待行区）为 0。 */
  readonly stagger: Float64Array;
  /** 每条边（zoneSlot）：最近一辆获准驶向待行区的车所在的一侧，下一辆取相反的一侧。 */
  private readonly lastSide: Int8Array;
  /** 车道图里有没有任何等待点。 */
  readonly any: boolean;
  /** 车道图里有没有错开停放的待行区。 */
  readonly anyStagger: boolean;

  /** 每条连接边：本步还在等待的许可左转车辆数。 */
  readonly permHeld: Uint8Array;
  /** 每条连接边：本步还在等待的车里车尾最靠后的位置（沿连接边，车尾在停止线前为负）；没有为 Infinity。 */
  readonly heldTail: Float64Array;
  /** 每条连接边：本步还在等待的车里不在待转区的（许可左转）车尾最靠后的位置；没有为 Infinity。 */
  readonly permTail: Float64Array;
  /** 每条连接边（zoneSlot）：去待转区的车（在待转区里的、已获准驶向待转区的）占的长度之和，每辆车长 + s0。 */
  readonly zoneUsed: Float64Array;
  /** 本步要做放行判定的、已承诺进入的等待车（登记时按槽位顺序收集）。 */
  readonly holders: number[] = [];
  private readonly touched: number[] = [];
  /** 不变量：待转区里的车在左转红灯时车头越过 waitStop 的车·步数，应为 0。 */
  zoneOverruns = 0;

  constructor(
    private readonly st: EngineState,
    winner: Uint8Array,
    reach: ConflictReach,
    private readonly diverge: DivergeTable,
  ) {
    const g = st.g;
    const n = g.edgeCount;
    this.permissive = new Float64Array(n).fill(-1);
    this.zone = new Float64Array(n).fill(-1);
    this.zoneOpener = new Int32Array(n).fill(-1);
    this.zoneSlot = new Int32Array(n);
    for (let e = 0; e < n; e++) this.zoneSlot[e] = e;
    this.permHeld = new Uint8Array(n);
    this.heldTail = new Float64Array(n).fill(Infinity);
    this.permTail = new Float64Array(n).fill(Infinity);
    this.zoneUsed = new Float64Array(n);
    this.stagger = new Float64Array(n);
    this.lastSide = new Int8Array(n);
    let any = false;
    let anyStagger = false;
    const signals = st.signals;
    const buffer = st.config.junctionGuardBuffer + st.config.idmMinGap;
    const near = st.config.junctionGuardBuffer + HOLD_EXTRA;
    for (let e = g.laneEdgeCount; e < n; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION || !signals.atSignal(e)) continue;
      const m = g.edgeMovement[e]!;
      if (m < 0) continue;
      // 二次过街的自行车左转：待行区由本进口直行打开，横向直行绿灯时驶出；不按许可左转在路口里等空档
      const first = g.edgeFirstMovement[e]!;
      if (first >= 0) {
        this.zone[e] = g.edgeWaitStop[e]! - HOLD_MARGIN;
        this.zoneOpener[e] = first;
        this.stagger[e] = staggerOffsetFor(g.edgeZoneColumnWidth[e]!);
        if (this.stagger[e]! > 0) anyStagger = true;
        any = true;
        continue;
      }
      // 一次左转的自行车（横向没有直行可跟，不能二次过街）：在出口横道前等行人。只在停止线前等时，自己的相位与这条横道的
      // 行人绿灯完全重合、相位又短（多路口里的单相位左转）时，行人一直在横道上，自行车每个周期都等不到空档
      if (e >= g.bikeEdgeStart && g.edgeTurn[e] === TURN_LEFT) {
        const near = permissivePoint(g, winner, reach, buffer, e);
        const cross = exitCrosswalkPoint(g, e, buffer);
        const p = near >= HOLD_MIN && cross >= HOLD_MIN ? Math.min(near, cross) : Math.max(near, cross);
        if (p >= HOLD_MIN) {
          this.permissive[e] = p;
          any = true;
        }
        continue;
      }
      if (e >= g.bikeEdgeStart) continue;
      if (g.edgeTurn[e] === TURN_STRAIGHT) {
        const w = g.edgeWaitStop[e]!;
        const opener = w > 0 ? crossLeftBefore(g, m) : -1;
        if (opener >= 0) {
          this.zone[e] = Math.min(w, g.edgeLength[e]!) - HOLD_MARGIN;
          this.zoneOpener[e] = opener;
          any = true;
        }
        continue;
      }
      if (g.edgeTurn[e] !== TURN_LEFT) continue;
      const p = permissivePoint(g, winner, reach, near, e);
      if (p >= HOLD_MIN) {
        this.permissive[e] = p;
        any = true;
      }
      const w = g.edgeWaitStop[e]!;
      const straight = w > 0 ? sameApproachStraight(g, m) : -1;
      if (straight >= 0) {
        this.zone[e] = Math.min(w, g.edgeLength[e]!) - HOLD_MARGIN;
        this.zoneOpener[e] = straight;
        any = true;
        // 连接边按编号递增遍历，同一条进口车道、同一流向的第一条左转待转区边是共用的那条
        for (let x = g.laneEdgeCount; x < e; x++) {
          if (this.zoneOpener[x] === straight && g.edgeInLane[x] === g.edgeInLane[e] && g.edgeMovement[x] === m) {
            this.zoneSlot[e] = x;
            break;
          }
        }
      }
    }
    this.any = any;
    this.anyStagger = anyStagger;
  }

  /** 车辆 v 在连接边 conn 上（或驶向它）等待时车头的停车位置。 */
  stopOf(v: number, conn: number): number {
    if ((this.st.store.flags[v]! & FLAG_ZONE) !== 0 || this.permissive[conn]! < 0) return this.zone[conn]!;
    return this.permissive[conn]!;
  }

  /**
   * 别的车判断冲突时调用：连接边 other 上的车辆 y 是在等待、不会到达弧长 at 处（冲突点加宽后的起点）的车。
   * 待转区里的车在左转绿灯亮起前不会越过 waitStop；许可左转的车在自己的灯是绿灯时不会越过等待点，黄灯、全红时清尾，算已承诺。
   */
  holdsShort(y: number, other: number, at: number): boolean {
    const store = this.st.store;
    const f = store.flags[y]!;
    if ((f & FLAG_HOLD) === 0 || store.junctionEdge[y] !== other) return false;
    if (at <= this.stopOf(y, other)) return false;
    return (f & FLAG_ZONE) !== 0 || this.st.signals.edgeLight(other) === LIGHT_GREEN;
  }

  /**
   * 待行区现在是否开放：自己红灯、打开它的流向绿灯（待转区：同一进口道直行；直行待行区：横向左转）。
   * 打开它的流向黄灯、全红时不开放，不再驶入。
   */
  zoneOpen(conn: number): boolean {
    const s = this.zoneOpener[conn]!;
    const signals = this.st.signals;
    return s >= 0 && signals.edgeLight(conn) === LIGHT_RED && signals.light[s] === LIGHT_GREEN;
  }

  /**
   * 待行区里还能不能再停一辆：已有的和已获准的车从等待点往回按各自的车长 + s0 依次排开，新来的车车头停车位置不在待行区起点
   * （人行横道远边加余量，edgeZoneStart）之前就可以驶入，与车长无关。车尾可以压在人行横道上，或者还在停止线后：
   * 车辆占用待行区的时段里，横穿本臂的行人和非机动车都是红灯。车头停不进待行区的车在停止线前等，不停在人行横道上。
   */
  zoneFits(conn: number): boolean {
    // 留 1e-6 m 的浮点余量：车头刚好停在待行区起点的车也算放得下
    return this.zone[conn]! - this.zoneUsed[this.zoneSlot[conn]!]! >= this.st.g.edgeZoneStart[conn]! - 1e-6;
  }

  /** 每步登记之前调用。 */
  clear(): void {
    for (const e of this.touched) {
      this.permHeld[e] = 0;
      this.heldTail[e] = Infinity;
      this.permTail[e] = Infinity;
      this.zoneUsed[e] = 0;
    }
    this.touched.length = 0;
    this.holders.length = 0;
  }

  /** 登记时调用：车辆 v（带 FLAG_HOLD）接近或在连接边 conn 上，车头在 pos 处；committed 是否已承诺进入。 */
  note(v: number, conn: number, pos: number, committed: boolean): void {
    const store = this.st.store;
    if ((store.flags[v]! & FLAG_ZONE) !== 0) {
      this.addZone(v, conn);
      if (store.edge[v] === conn && pos > this.zone[conn]! + HOLD_MARGIN && this.st.signals.edgeLight(conn) === LIGHT_RED) this.zoneOverruns++;
    }
    if (committed) this.holders.push(v);
  }

  /** 放行判定之后：车辆 v 仍在 conn 上（或驶向它）等待，车头在 pos 处。 */
  markHeld(v: number, conn: number, pos: number): void {
    const store = this.st.store;
    this.touch(conn);
    const tail = pos - store.length[v]!;
    if ((store.flags[v]! & FLAG_ZONE) === 0) {
      this.permHeld[conn]!++;
      if (tail < this.permTail[conn]!) this.permTail[conn] = tail;
    }
    if (tail < this.heldTail[conn]!) this.heldTail[conn] = tail;
  }

  /** 车辆 v 在待行区 conn 里占的长度（米）：错开停放的待行区是 STAGGER_PITCH，其余是车长 + 静止间距。 */
  pitchOf(v: number, conn: number): number {
    if (this.stagger[conn]! > 0) return STAGGER_PITCH;
    const store = this.st.store;
    // 换列判断时车还在进口车道上、没有 FLAG_ZONE，minGapOf 会给 idmMinGap；待行区里的自行车一律按 BIKE_ZONE_GAP 占位
    return store.length[v]! + (store.type[v] === VEHICLE_BIKE ? BIKE_ZONE_GAP : minGapOf(this.st, v));
  }

  /** 车辆 v 获准驶向待转区 conn（或已在里面），占去车长 + s0（错开停放的待行区见 pitchOf）。 */
  addZone(v: number, conn: number): void {
    const k = this.zoneSlot[conn]!;
    this.touch(k);
    this.zoneUsed[k]! += this.pitchOf(v, conn);
  }

  /** 车辆 v 不再算在待转区 conn 里（每步重新判定之前）。 */
  removeZone(v: number, conn: number): void {
    this.zoneUsed[this.zoneSlot[conn]!]! -= this.pitchOf(v, conn);
  }

  /**
   * 驶向连接边 conn 的车要不要在停止线前等前面在路口里等待的车：conn 上在等的许可左转车已有 permissiveHoldMax 辆，
   * 或者同一进口车道接出的另一条连接边上有等待的车、车尾还没到两条路径分开的位置（diverge.ts）。
   * 共用一块待转区的另一条连接边上在待转区里等的车不算：本车也去待转区时排在它后面（跟车见 guard.ts 的 followDiverging），
   * 不去时由 isEntryHeld 拦在停止线前。
   */
  laneBlocked(conn: number): boolean {
    // 自行车一次左转仍只等 1 辆（M5.7-P18 只改机动车）
    if (this.permHeld[conn]! >= (conn < this.st.g.bikeEdgeStart ? this.st.config.permissiveHoldMax : 1)) return true;
    const d = this.diverge;
    const slot = this.zoneSlot[conn]!;
    for (let i = d.start[conn]!; i < d.start[conn + 1]!; i++) {
      const o = d.edge[i]!;
      const tail = this.zone[conn]! >= 0 && this.zoneSlot[o] === slot ? this.permTail[o]! : this.heldTail[o]!;
      if (tail < d.apartOther[i]!) return true;
    }
    return false;
  }

  /** 清掉车辆 v 的等待：放行、改走别的连接、换车道时。 */
  drop(v: number): void {
    const store = this.st.store;
    if ((store.flags[v]! & FLAG_HOLD) === 0) return;
    store.flags[v]! &= ~(FLAG_HOLD | FLAG_ZONE);
    if (store.stopEdge[v] === store.junctionEdge[v]) store.stopEdge[v] = -1;
  }

  /**
   * 放行判定的第一步（JunctionControl.decideAll）：在路口里的等待点前等着、已承诺进入的车。待转区里的车左转绿灯亮起前一直等；
   * 其余绿灯时按从当前位置起的放行条件（冲突点的时间窗口）判定，可以走就放行；不是绿灯时直接放行（清尾）。放行后与普通的已承诺车一样。
   */
  decideHolders(jc: JunctionControl): void {
    const { g, store } = this.st;
    for (const v of this.holders) {
      if ((store.flags[v]! & FLAG_HOLD) === 0) continue;
      // 等待点前、待行区里等灯的时间不算停滞：放行后车起步很慢，不清零的话刚起步就按等了很久被兜底（stuck.ts）
      store.waitTime[v] = 0;
      const conn = store.junctionEdge[v]!;
      const e = store.edge[v]!;
      const pos = approachPos(g, e, store.s[v]!, conn);
      if (store.flags[v]! & FLAG_ZONE) {
        if (this.st.signals.edgeLight(conn) === LIGHT_RED) {
          this.markHeld(v, conn, pos);
          continue;
        }
        store.flags[v]! &= ~FLAG_ZONE;
        this.setStop(v, conn);
      }
      // 自己的灯不是绿灯（黄灯、全红，或已到别的相位）：清尾，不再按放行条件等空档，按已承诺的车驶离，由路口里的避让（guard.ts）
      // 按实际位置让先到的已承诺车。放行条件把停着不动的已承诺车（被它挡住的掉头车、排在红灯车后面停不下的车、下一相位停在
      // 冲突点前的等待车）当作一直占着冲突点，等待的车又不参与防死锁兜底，会互相等过几个周期
      // 自行车的等待点在出口横道前：清尾时先等横道上的行人走过（行人灯同时变红，不再有人进横道），不像机动车那样直接驶离
      if (this.st.signals.edgeLight(conn) !== LIGHT_GREEN) {
        if (conn >= g.bikeEdgeStart && crosswalkBlocked(this.st, v, conn, pos, this.st.config.pedestrianTimeMargin)) this.markHeld(v, conn, pos);
        else this.drop(v);
      } else if (
        conflictsClear(this.st, jc.claims, jc.turns, jc.reach, jc.arrival, v, conn, pos, false) === CLEAR &&
        !crosswalkBlocked(this.st, v, conn, pos, this.st.config.pedestrianTimeMargin)
      )
        this.drop(v);
      else this.markHeld(v, conn, pos);
    }
  }

  /**
   * 左转红灯、待转区开放时：待转区还放得下、出口有空位、到等待点之前的冲突点空着，就驶入待转区。
   * granted 为真（上一步已获准驶向待转区）时不再判断放不放得下：它前面的车没有变多，zoneUsed 里却含着排在它后面、
   * 也已获准的车，按 zoneUsed 判断会让前面的短车被后面的长车挤掉。
   */
  tryZone(jc: JunctionControl, v: number, conn: number, pos: number, granted: boolean): boolean {
    if (!this.zoneOpen(conn) || (!granted && !this.zoneFits(conn))) return false;
    if (!exitHasRoom(this.st, jc.outClaims, jc.hasMerge, v, conn, pos, false, 0)) return false;
    if (!this.tryHold(jc, v, conn, pos, this.zone[conn]!, FLAG_ZONE)) return false;
    this.addZone(v, conn);
    return true;
  }

  /**
   * 到等待点 limit 之前的冲突点空着时获准驶向等待点（zone 为 FLAG_ZONE 时是待转区），停在它前面。
   * 机动车许可左转停好后车尾压着行人绿灯的本进口横道时不驶入（tailClear；待转区里的车尾压横道时横道是红灯，见 zoneFits）。
   */
  tryHold(jc: JunctionControl, v: number, conn: number, pos: number, limit: number, zone: number): boolean {
    const { g, store } = this.st;
    if (zone === 0 && conn < g.bikeEdgeStart && !this.tailClear(v, conn, limit)) return false;
    // 还没带 FLAG_HOLD：驶向等待点按普通余量判断（车还在动、到达时刻不确定），停下以后才按 permissiveHoldMargin 等空档
    if (conflictsClear(this.st, jc.claims, jc.turns, jc.reach, jc.arrival, v, conn, pos, false, limit) !== CLEAR) return false;
    // 等待点在进口横道之后：驶向等待点要先穿过进口横道
    if (crosswalkBlocked(this.st, v, conn, pos, this.st.config.pedestrianTimeMargin, limit)) return false;
    store.junctionState[v] = J_GO;
    store.flags[v]! |= FLAG_HOLD | zone;
    if (zone !== 0 && this.stagger[conn]! > 0 && store.zoneSide[v] === 0) {
      const slot = this.zoneSlot[conn]!;
      store.zoneSide[v] = this.lastSide[slot] === 1 ? -1 : 1;
      this.lastSide[slot] = store.zoneSide[v]!;
    }
    this.setStop(v, conn);
    if (zone === 0) this.markHeld(v, conn, pos);
    jc.claimOut(conn, 1);
    return true;
  }

  /**
   * 车辆 v 停在许可左转连接 conn 的等待点 limit 前（已有车在等时停在它后面）时，车尾压着的本进口横道会不会挡人：车尾让出横道，或者横道现在是行人红灯
   * 就不挡。本进口横道的行人与横向车流同一相位，本车绿灯时是红灯；等待的车在自己的灯结束时清尾，不会停到行人绿灯。
   * 只在横道行人绿灯时（与本车左转同时放行的方案）放不下的车才不驶入、在停止线前等。
   */
  private tailClear(v: number, conn: number, limit: number): boolean {
    const g = this.st.g;
    const i = entryCrossing(g, conn);
    // 已有车在等时本车停在它后面；前车还在驶向等待点时按它现在的车尾算，偏保守
    const stop = Math.min(limit, this.permTail[conn]! - minGapOf(this.st, v));
    if (i < 0 || stop - this.st.store.length[v]! >= g.crossingSOut[i]!) return true;
    return !this.st.signals.walkGreenNow(g.crossingWalk[i]!);
  }

  /**
   * 每步一次：待行区里的车（有 zoneSide）的横向偏移向 zoneSide × stagger 靠拢；离开待行区（越过前端 STAGGER_RELEASE 之后、
   * 或不再获准驶向待行区）后回到 0，回到 0 之后清掉 zoneSide。
   */
  updateOffsets(dt: number): void {
    if (!this.anyStagger) return;
    const { g, store } = this.st;
    const step = STAGGER_RATE * dt;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const side = store.zoneSide[v]!;
      if (side === 0 && store.zoneOffset[v] === 0) continue;
      const e = store.edge[v]!;
      const conn = g.edgeKind[e] === EDGE_CONNECTION ? e : store.junctionEdge[v]!;
      let target = 0;
      if (side !== 0 && conn >= 0 && this.stagger[conn]! > 0) {
        if ((store.flags[v]! & FLAG_ZONE) !== 0 || (e === conn && store.s[v]! <= g.edgeWaitStop[conn]! + STAGGER_RELEASE)) target = side * this.stagger[conn]!;
      }
      const off = store.zoneOffset[v]!;
      if (target === 0 && this.neighborClose(v)) continue;
      store.zoneOffset[v] = Math.abs(target - off) <= step ? target : off + Math.sign(target - off) * step;
      if (target === 0 && store.zoneOffset[v] === 0) store.zoneSide[v] = 0;
    }
  }

  /**
   * 车辆 v 前后有没有一辆带横向偏移的车，车身前后方向上离 v 不到 STAGGER_CLEAR（含重叠）：本边上紧挨着的前后车；
   * v 在进口车道上且要进连接边时看连接边上最后一辆，v 在连接边上时看进口车道上最前面的车。
   * 这时 v 回到列中心会让两车车身相交（前后车按缩短的车长跟车），保持偏移。
   */
  private neighborClose(v: number): boolean {
    const { g, store, lists } = this.st;
    const e = store.edge[v]!;
    const head = store.s[v]!;
    const tail = head - store.length[v]!;
    const close = (w: number, gap: number) => w !== -1 && gap < STAGGER_CLEAR && store.zoneOffset[w]! !== 0;
    const ahead = store.ahead[v]!;
    if (ahead !== -1) {
      if (close(ahead, store.s[ahead]! - store.length[ahead]! - head)) return true;
    } else if (g.edgeKind[e] !== EDGE_CONNECTION && store.junctionEdge[v]! >= 0) {
      const w = lists.rear[store.junctionEdge[v]!]!;
      if (close(w, g.edgeLength[e]! - head + store.s[w]! - store.length[w]!)) return true;
    }
    const behind = store.behind[v]!;
    if (behind !== -1) return close(behind, tail - store.s[behind]!);
    if (g.edgeKind[e] === EDGE_CONNECTION) {
      const lane = g.edgeInLane[e]!;
      const w = lists.front[lane]!;
      return w !== -1 && close(w, tail + g.edgeLength[lane]! - store.s[w]!);
    }
    return false;
  }

  /** 让车辆 v 停在连接边 conn 的等待点前：停车点是一辆车尾在等待点后 s0 处的静止前车，车头停在等待点前。 */
  setStop(v: number, conn: number): void {
    const store = this.st.store;
    store.stopEdge[v] = conn;
    store.stopS[v] = this.stopOf(v, conn) + minGapOf(this.st, v);
  }

  private touch(e: number): void {
    if (this.permHeld[e] === 0 && this.heldTail[e] === Infinity && this.permTail[e] === Infinity && this.zoneUsed[e] === 0) this.touched.push(e);
  }
}

/**
 * 许可左转 e 的等待点：与它冲突、同一相位亮绿灯、优先于它的对向（不同进口道）直行机动车连接边里，第一个交叉冲突点
 * 按车身矩形逐位置检查得到的进入范围（reach.beforeRaw）之前 buffer 处；没有这样的冲突为 -1。
 * 不用按 sin θ 取下限封顶的 reach.before：浅角相交（两条路径接近平行）时它比实际会碰到对方车身的范围短，
 * 等待的车会停在对向直行车的车道里被擦到（示例城市斜角路口，每分钟 3000 次）。（见 bodyWidth.ts 的 beforeRaw）
 * 等待的车与路口避让（guard.ts）避让对向车时要停在同一个位置，
 * 不会被避让再往回推、原地急刹：机动车 buffer 是 junctionGuardBuffer + HOLD_EXTRA，避让按 guardHoldStop 停；自行车是
 * 避让通常的停车位置 junctionGuardBuffer + s0。
 */
function permissivePoint(g: LaneGraph, winner: Uint8Array, reach: ConflictReach, buffer: number, e: number): number {
  const m = g.edgeMovement[e]!;
  let best = Infinity;
  for (let i = g.edgeConflictStart[e]!; i < g.edgeConflictStart[e + 1]!; i++) {
    const k = g.edgeConflicts[i]!;
    if (g.conflictKind[k] !== CONFLICT_CROSSING) continue;
    const isA = g.conflictA[k] === e;
    const o = isA ? g.conflictB[k]! : g.conflictA[k]!;
    const mo = g.edgeMovement[o]!;
    // 只按机动车定等待点：让对向直行自行车由路口避让在自行车的冲突点前处理，没有自行车时机动车的行为与不编自行车边时相同
    if (o >= g.bikeEdgeStart) continue;
    if (mo < 0 || g.movementTurn[mo] !== TURN_STRAIGHT || g.edgeSegment[o] === g.edgeSegment[e]) continue;
    if ((winner[k] === 0) === isA || !sharePhase(g, m, mo)) continue;
    best = Math.min(best, (isA ? g.conflictSA[k]! : g.conflictSB[k]!) - reach.beforeRaw[reachSide(k, isA)]! - buffer);
  }
  return best === Infinity ? -1 : best;
}

/** 连接边 e 穿过的最后一条横道（出口横道）的进入点之前 buffer 处；没有横道为 -1。buffer 同 permissivePoint。 */
function exitCrosswalkPoint(g: LaneGraph, e: number, buffer: number): number {
  let last = -1;
  for (let i = g.edgeCrossingStart[e]!; i < g.edgeCrossingStart[e + 1]!; i++) last = Math.max(last, g.crossingSIn[i]!);
  return last < 0 ? -1 : last - buffer;
}

/** 流向 m（全图编号）所在的信号路口编号。 */
function signalOfMovement(g: LaneGraph, m: number): number {
  let lo = 0;
  let hi = g.signalCount - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (g.signalMovementStart[mid]! <= m) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 两个流向（同一信号路口）有没有在同一个相位里亮绿灯。 */
function sharePhase(g: LaneGraph, a: number, b: number): boolean {
  const i = signalOfMovement(g, a);
  for (let p = g.signalPhaseStart[i]!; p < g.signalPhaseStart[i + 1]!; p++) {
    const list = g.phaseMovements.subarray(g.phaseMovementStart[p]!, g.phaseMovementStart[p + 1]!);
    if (list.includes(a) && list.includes(b)) return true;
  }
  return false;
}

/**
 * 直行流向 m 第一次亮绿灯的相位的前一个相位（循环意义上）里，别的进口道的左转流向（直行待行区的打开流向，
 * 几何层 straightWaitingZoneProblem 保证有）；没有为 -1。
 */
function crossLeftBefore(g: LaneGraph, m: number): number {
  const i = signalOfMovement(g, m);
  const p0 = g.signalPhaseStart[i]!;
  const p1 = g.signalPhaseStart[i + 1]!;
  const lit = (p: number) => g.phaseMovements.subarray(g.phaseMovementStart[p]!, g.phaseMovementStart[p + 1]!);
  let first = -1;
  for (let p = p0; p < p1 && first < 0; p++) if (lit(p).includes(m)) first = p;
  if (first < 0) return -1;
  for (const x of lit(first === p0 ? p1 - 1 : first - 1)) {
    if (g.movementFrom[x] !== g.movementFrom[m] && g.movementTurn[x] === TURN_LEFT) return x;
  }
  return -1;
}

/** 与流向 m 同一进口道、同一信号路口的直行流向；没有为 -1。 */
function sameApproachStraight(g: LaneGraph, m: number): number {
  const i = signalOfMovement(g, m);
  for (let x = g.signalMovementStart[i]!; x < g.signalMovementStart[i + 1]!; x++) {
    if (g.movementFrom[x] === g.movementFrom[m] && g.movementTurn[x] === TURN_STRAIGHT) return x;
  }
  return -1;
}

/**
 * 路口避让（guard.ts）：机动车许可左转连接 conn 上的车，为冲突区起点在 at 处的交叉冲突停车时，车头停在哪里；
 * 这个冲突区起点不在等待点之后时为 -1（照常停在 junctionGuardBuffer + s0 前）。与等待点一致：停在 at 前
 * junctionGuardBuffer + HOLD_EXTRA 处，免得刚放行或清尾的车从等待点被往回推。
 */
export function guardHoldStop(st: EngineState, holds: Holds, conn: number, at: number): number {
  const p = holds.permissive[conn]!;
  if (p < 0 || conn >= st.g.bikeEdgeStart) return -1;
  const stop = at - st.config.junctionGuardBuffer - HOLD_EXTRA;
  return stop >= p - 1e-9 ? stop : -1;
}
