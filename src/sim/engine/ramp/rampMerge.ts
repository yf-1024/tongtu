import { EDGE_LANE, type LaneGraph, ROAD_CLASS_RANK } from '../../graph/types';
import { idmFor } from '../laneChange/neighbors';
import type { EngineState } from '../state';

// 加速车道汇入（docs/modules/ramp-driving.md"加速车道汇入"）：变道判定里加速车道的特殊规则用到的状态。
// - 加速车道：快速路上的附加车道（auxLanes）里，朝主线一侧的相邻车道是主线车道、主线车道却不能换入的车道边（相邻关系单向，见 graph/types.ts 的 edgeLeft）。
//   右侧入口朝左汇入，左侧入口（附加车道在主线左侧）朝右汇入。
//   贯通的辅助车道两个方向都能变道，按普通的强制变道处理。变宽点收掉的车道也是单向相邻、有车道尽头，但不是加速车道：
//   按普通强制变道（可以减速插到旁边车道某辆车后方，安全减速度随紧急程度放宽），只借用这里的依次交替（blocked）（docs/modules/ramp-driving.md"车道变少"）。
// - 汇入时主线后车的减速度上限是 rampYieldDecel。按 IDM 判定时，后车对插到前面的车反应过度：间距小于期望间距
//   s0 + v·T（80 km/h 时约 26 m）就算出很大的减速度，汇入车比主线慢几米每秒时要的间隙比主线的车距还大，
//   几乎并不进去，停在车道尽头后从静止汇入要的间隙更大，加速车道就堵死了。所以另加一条运动学条件：后车按 rampYieldDecel
//   减速、汇入车按它在主线上的 IDM 加速度加速时，后车不会进入汇入车后方 s0 以内（再留 SOFT_MARGIN），也算可以汇入；
//   汇入后 SOFT_TIME 秒内，
//   只要这条条件仍成立，后车以汇入车为前车时的减速度不超过 rampYieldDecel（softFloor），与 keepRight.ts 对刚找到的
//   左前车只按舒适减速度减速同理。条件不成立时照常按 IDM，不会追尾。
// - 依次交替：汇入车在加速车道上停等超过 zipperWait、主线上它后方最近的车车速低于 zipperSpeed 时，那辆车把汇入车当作前车，
//   按舒适减速度以内停在它的投影位置后方，留出间隙让它并进来。这辆车本步的加速度上限在 applyYields 里统一施加。
// - 汇入的统计：每次从加速车道换入主线后，在 MERGE_WATCH 秒内、新后车的前车仍是汇入车时看它的加速度，
//   低于 −HARD_YIELD_DECEL 计一次"让行急刹"。前车已换成别的车（又有车变道插进来）之后的减速不算这次汇入造成的。

/** 汇入后观察新后车加速度的时长（秒）。 */
const MERGE_WATCH = 3;
/** 让行急刹的阈值（m/s²），与验收标准"因汇入让主线后车减速超过 3 m/s²"一致。 */
const HARD_YIELD_DECEL = 3;
/** 汇入后新后车的减速度下限保持多久（秒）。 */
const SOFT_TIME = 10;
/** 按运动学条件判定可以汇入时多留的间距（米）：汇入后条件刚好成立的话，下一步的数值误差就会让它不成立、改回 IDM 急刹。 */
const SOFT_MARGIN = 1;

export class RampMerging {
  /** 每条车道边是否加速车道（只能并入主线，主线车不能换入）。 */
  readonly accel: Uint8Array;
  /** 加速车道里的外侧一条（双车道入口）：它先并入内侧的加速车道，不是汇入主线。 */
  readonly outer: Uint8Array;
  /** 加速车道汇入时换过去的那条相邻车道边（右侧入口是左邻，左侧入口是右邻）；不是加速车道为 -1。 */
  readonly mergeTo: Int32Array;
  /** 从加速车道换入主线的次数；其中新后车在观察期内减速超过 HARD_YIELD_DECEL 的次数。 */
  merges = 0;
  hardYields = 0;
  /** 依次交替时，主线车为汇入车让行的步数（同一辆车连续让行的每一步都算）。 */
  zipperSteps = 0;
  /** 按槽位登记过汇入车前车、还没作废的数量；为 0 时 softFloor 不用查。 */
  softCount = 0;

  /** 按槽位：在加速车道上停等（车速低于 waitSpeed）的累计时间（秒）和记录它时的车辆编号（槽位复用时作废）。 */
  private stopTime = new Float64Array(64);
  private stopId = new Int32Array(64);
  /** 按槽位（后车）：刚汇入的前车的槽位（没有为 -1）、编号和截止时刻。 */
  private softOf = new Int32Array(64).fill(-1);
  private softId = new Int32Array(64);
  private softUntil = new Float64Array(64);
  /** 按槽位（后车）：登记时运动学条件用的后车减速度（m/s²）。 */
  private softDecel = new Float64Array(64);
  /** 按槽位（后车）：续期判定时前车的减速也算进去（快速路主线分流前换道登记的，见 kinematicOk 的 braking）。 */
  private softBraking = new Uint8Array(64);

  /** 本步要让行的主线车：槽位、到汇入车车尾的距离、汇入车车速。 */
  private yieldSlot: number[] = [];
  private yieldGap: number[] = [];
  private yieldSpeed: number[] = [];
  /** 让行的减速度上限（m/s²）。 */
  private yieldDecel: number[] = [];

  /** 观察中的汇入：新后车的槽位、编号、汇入车的槽位、观察截止时刻。 */
  private watchSlot: number[] = [];
  private watchId: number[] = [];
  private watchMerger: number[] = [];
  private watchUntil: number[] = [];

  constructor(g: LaneGraph) {
    this.accel = new Uint8Array(g.laneEdgeCount);
    this.outer = new Uint8Array(g.laneEdgeCount);
    this.mergeTo = new Int32Array(g.laneEdgeCount).fill(-1);
    const aux = auxLanes(g);
    // 朝 next 一侧一直走能走到主线车道（非附加车道）时，这一侧才是主线；双车道减速车道内侧到外侧也是单向相邻，但外侧走不到主线
    const reachesMain = (t: number, next: Int32Array): boolean => {
      for (let x = t; x !== -1; x = next[x]!) if (aux[x] !== 1) return true;
      return false;
    };
    for (let e = 0; e < g.laneEdgeCount; e++) {
      if (aux[e] !== 1) continue;
      const l = g.edgeLeft[e]!;
      const r = g.edgeRight[e]!;
      const t = l !== -1 && g.edgeRight[l] !== e && reachesMain(l, g.edgeLeft) ? l : r !== -1 && g.edgeLeft[r] !== e && reachesMain(r, g.edgeRight) ? r : -1;
      if (t === -1) continue;
      this.accel[e] = 1;
      this.mergeTo[e] = t;
      if (aux[t] === 1) this.outer[e] = 1;
    }
  }

  /** 车辆 v 从车道尽头换出去了（不是加速车道汇入，不计入汇入统计）：清掉停等时间。 */
  resetWait(v: number): void {
    if (v < this.stopTime.length) this.stopTime[v] = 0;
  }

  /** 路网修改后沿用旧状态里的统计和按槽位的状态（车辆数组沿用，槽位不变）。观察中的汇入和本步的让行不跨图。 */
  inherit(old: RampMerging): void {
    this.merges = old.merges;
    this.hardYields = old.hardYields;
    this.zipperSteps = old.zipperSteps;
    this.softCount = old.softCount;
    this.stopTime = old.stopTime;
    this.stopId = old.stopId;
    this.softOf = old.softOf;
    this.softId = old.softId;
    this.softUntil = old.softUntil;
    this.softDecel = old.softDecel;
    this.softBraking = old.softBraking;
  }

  /** 车辆 v 从外侧加速车道并入内侧加速车道：新后车按汇入同样的条件让行，但不计入汇入主线的统计。 */
  movedInside(st: EngineState, v: number, follower: number): void {
    if (v < this.stopTime.length) this.stopTime[v] = 0;
    if (follower !== -1) this.soften(st, v, follower);
  }

  /** 车辆 v 从加速车道换入主线，新后车是 follower（没有为 -1）。 */
  merged(st: EngineState, v: number, follower: number): void {
    this.merges++;
    if (v < this.stopTime.length) this.stopTime[v] = 0;
    if (follower === -1) return;
    const store = st.store;
    this.soften(st, v, follower);
    this.watchSlot.push(follower);
    this.watchId.push(store.id[follower]!);
    this.watchMerger.push(v);
    this.watchUntil.push(st.time + MERGE_WATCH);
  }

  /**
   * 车辆 v 刚换到 follower 前方：SOFT_TIME 秒内、运动学条件（后车减速度 decel）仍成立时，follower 以它为前车的减速度不超过 decel（softFloor）。
   * 加速车道汇入（merged）、快速路主线上分流前按运动学条件换道的车（laneChanger.ts，docs/modules/ramp-driving.md"出口排队"）取 rampYieldDecel，
   * 从变宽点收掉的车道换出的车取随紧急程度放宽的值；都不计入汇入统计。
   */
  soften(st: EngineState, v: number, follower: number, decel = st.config.rampYieldDecel, braking = false): void {
    if (follower >= this.softOf.length) this.growSoft(follower + 1);
    if (this.softOf[follower] === -1) this.softCount++;
    this.softOf[follower] = v;
    this.softId[follower] = st.store.id[v]!;
    this.softUntil[follower] = st.time + SOFT_TIME;
    this.softDecel[follower] = decel;
    this.softBraking[follower] = braking ? 1 : 0;
  }

  /**
   * 车辆 v 在加速车道（或其他车道尽头）上没能换入主线（本步的变道判定刚找过目标车道上的后车 follower，间距 followerGap）：
   * 累计停等时间，满足依次交替的条件时让 follower 本步让行。加速车道上主线后车车速低于 zipperSpeed、按舒适减速度 idmDecel
   * 停得下才让；变宽点收掉的车道（laneChanger.ts）传入 laneDropZipperSpeed 和 laneDropYieldDecel。
   */
  blocked(
    st: EngineState,
    v: number,
    follower: number,
    followerGap: number,
    dt: number,
    speed = st.config.zipperSpeed,
    decel = st.config.idmDecel,
  ): void {
    const { store, config: c } = st;
    if (v >= this.stopTime.length) this.growStop(v + 1);
    if (this.stopId[v] !== store.id[v]) {
      this.stopId[v] = store.id[v]!;
      this.stopTime[v] = 0;
    }
    if (store.v[v]! >= c.waitSpeed) {
      this.stopTime[v] = 0;
      return;
    }
    this.stopTime[v]! += dt;
    if (this.stopTime[v]! <= c.zipperWait || follower === -1) return;
    const vf = store.v[follower]!;
    if (vf >= speed) return;
    // 按 decel 来不及在汇入车后方停下的车不让行，等它过去，由下一辆车让
    if (followerGap - c.idmMinGap < (vf * vf) / (2 * decel)) return;
    this.yieldSlot.push(follower);
    this.yieldGap.push(followerGap);
    this.yieldSpeed.push(store.v[v]!);
    this.yieldDecel.push(decel);
    this.zipperSteps++;
  }

  /**
   * 车辆 f 以 m 为前车、间距 gap 时的加速度下限：m 是刚汇入、登记在 f 上的车，并且仍满足运动学条件时
   * 返回登记的 −decel（soften）；否则返回 −Infinity（不限制），登记作废。
   */
  softFloor(st: EngineState, f: number, m: number, gap: number): number {
    if (f >= this.softOf.length || this.softOf[f] !== m) return -Infinity;
    const decel = this.softDecel[f]!;
    if (st.store.id[m] !== this.softId[f] || st.time > this.softUntil[f]! || !kinematicOk(st, f, m, gap, st.store.acc[m]!, 0, decel, this.softBraking[f] === 1)) {
      this.softOf[f] = -1;
      this.softCount--;
      return -Infinity;
    }
    return -decel;
  }

  /** 加速度算完后：让行的车不超过以汇入车为前车的 IDM 加速度（不低于 −b），然后记录观察中的汇入。 */
  afterAccelerations(st: EngineState): void {
    if (this.yieldSlot.length > 0) this.applyYields(st);
    if (this.watchSlot.length > 0) this.watch(st);
  }

  private applyYields(st: EngineState): void {
    const { store } = st;
    for (let k = 0; k < this.yieldSlot.length; k++) {
      const f = this.yieldSlot[k]!;
      if (store.alive[f] !== 1) continue;
      const a = Math.max(-this.yieldDecel[k]!, idmFor(st, f, store.edge[f]!, this.yieldGap[k]!, this.yieldSpeed[k]!));
      if (a < store.acc[f]!) store.acc[f] = a;
    }
    this.yieldSlot.length = 0;
    this.yieldGap.length = 0;
    this.yieldSpeed.length = 0;
    this.yieldDecel.length = 0;
  }

  private watch(st: EngineState): void {
    const { store, lists } = st;
    let n = 0;
    for (let k = 0; k < this.watchSlot.length; k++) {
      const f = this.watchSlot[k]!;
      const m = this.watchMerger[k]!;
      if (store.alive[f] !== 1 || store.id[f] !== this.watchId[k] || store.alive[m] !== 1) continue;
      // 新后车的前车已不是汇入车（同一条边上紧挨着，或汇入车是后车下一条边上最靠后的车）
      const ahead = store.ahead[f]!;
      if (ahead !== m && !(ahead === -1 && lists.rear[store.edge[m]!] === m)) continue;
      if (store.acc[f]! < -HARD_YIELD_DECEL) {
        this.hardYields++;
        continue;
      }
      if (st.time >= this.watchUntil[k]!) continue;
      this.watchSlot[n] = f;
      this.watchId[n] = this.watchId[k]!;
      this.watchMerger[n] = m;
      this.watchUntil[n] = this.watchUntil[k]!;
      n++;
    }
    this.watchSlot.length = n;
    this.watchId.length = n;
    this.watchMerger.length = n;
    this.watchUntil.length = n;
  }

  private growStop(min: number): void {
    const n = Math.max(min, this.stopTime.length * 2);
    const t = new Float64Array(n);
    t.set(this.stopTime);
    const id = new Int32Array(n);
    id.set(this.stopId);
    this.stopTime = t;
    this.stopId = id;
  }

  private growSoft(min: number): void {
    const n = Math.max(min, this.softOf.length * 2);
    const of = new Int32Array(n).fill(-1);
    of.set(this.softOf);
    const id = new Int32Array(n);
    id.set(this.softId);
    const until = new Float64Array(n);
    until.set(this.softUntil);
    const decel = new Float64Array(n);
    decel.set(this.softDecel);
    this.softOf = of;
    this.softId = id;
    this.softUntil = until;
    this.softDecel = decel;
    const braking = new Uint8Array(n);
    braking.set(this.softBraking);
    this.softBraking = braking;
  }
}

/**
 * 快速路上与匝道相连的附加车道（分合流节点的变速车道、贯通的辅助车道）：从匝道车道沿零长度直连（前后两个方向）只经过附加车道
 * （LaneGraph.edgeAux）能走到的车道。附加车道在分合流节点上与匝道车道零长度直连，被接缝切开时经过延续节点一段段直连下去；
 * 主线车道数增减时在变宽点接较宽一条的基本车道，走到那里停下。变宽点收掉的车道（包括双车道匝道 2→1 的过渡）不是附加车道，不算。
 */
export function auxLanes(g: LaneGraph): Uint8Array {
  const out = new Uint8Array(g.laneEdgeCount);
  const stack: number[] = [];
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeClassRank[e] === ROAD_CLASS_RANK.ramp) stack.push(e);
  const visit = (n: number) => {
    if (n < g.laneEdgeCount && g.edgeKind[n] === EDGE_LANE && g.edgeAux[n] === 1 && out[n] === 0) {
      out[n] = 1;
      stack.push(n);
    }
  };
  while (stack.length > 0) {
    const e = stack.pop()!;
    for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) visit(g.succ[k]!);
    for (let k = g.predStart[e]!; k < g.predStart[e + 1]!; k++) visit(g.pred[k]!);
  }
  return out;
}

/**
 * 后车 f 按 decel（默认 rampYieldDecel）减速、前车 m 按加速度 accM（夹在 0 到前车 m 的最大加速度之间）加速时，两车车速相同之前 f 不会进入 m 后方
 * s0 + margin 以内：间距 − s0 − margin ≥ (vf − vm)² / (2 × (decel + accM))。
 * braking 为真时 accM 可以为负（最低 −idmDecel）：前车随后为排队减速，后车要的间距更大；decel + accM ≤ 0 时前车减速不小于后车，只在两车车速相同且间距够时才成立（车速一拉开就不成立，后车改按 IDM）。
 */
export function kinematicOk(
  st: EngineState,
  f: number,
  m: number,
  gap: number,
  accM: number,
  margin = SOFT_MARGIN,
  decel = st.config.rampYieldDecel,
  braking = false,
): boolean {
  const { store, config: c } = st;
  const dv = Math.max(0, store.v[f]! - store.v[m]!);
  const a = Math.min(store.accel[m]!, Math.max(braking ? -c.idmDecel : 0, accM));
  if (decel + a <= 0) return dv === 0 && gap - c.idmMinGap - margin >= 0;
  return gap - c.idmMinGap - margin >= (dv * dv) / (2 * (decel + a));
}
