import { VEHICLE_BIKE, isTruck } from '../../../core/vehicleTypes';
import type { Vec3 } from '../../../core/math/types';
import { STEP_SECONDS } from '../config';
import { nearestS, pointAt } from '../../graph/query';
import { EDGE_CONNECTION, EDGE_LANE, ROAD_CLASS_RANK, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, type LaneGraph } from '../../graph/types';
import { J_COMMIT, J_NONE } from '../junction/rules';
import { NO_TARGET } from '../navigator';
import { RampMerging, auxLanes, kinematicOk } from '../ramp/rampMerge';
import { headingTurn } from '../snapshotWriter';
import type { EngineState } from '../state';
import { FLAG_HOLD, FLAG_JUNCTION_FORCED, FLAG_JUNCTION_REQUEST, FLAG_MANDATORY, FLAG_ZONE } from '../vehicles';
import { findLeftAhead, recordLeftLeader, rightPassCap } from './keepRight';
import { LaneNeighbors, idmFor } from './neighbors';

// 变道（docs/modules/lane-change.md），每步在路口登记之前运行，车辆按槽位顺序逐辆判定并立即执行：
// 后面判定的车看到的是已经换过车道的状态，两辆车不会同时并进同一个间隙。
// - 强制变道：所在车道接不上路线的下一条有向路段时，离实线区不到"mandatoryDistance + mandatoryPerLane × 要跨越的车道数"
//   就只向目标车道一侧变道，只检查安全，不看收益；越接近实线区安全减速度越大（可以接受更小的间隙）。
//   下一条有向路段是短进口道（变道窗口短于跨 1 条车道的起点）时，目标车道按再下一个转向选（routing/laneFit.ts 的 targetNeed）。
// - 自由变道：MOBIL，靠右行驶（向左的收益阈值高、向右的低），本车在各车道上的加速度按"不从右侧超车"限制
//   （keepRight.ts）。不会换到离目标车道更远、且会马上进入强制变道范围的车道。
// - 只在车身完全在本车道边上、车头在变道窗口里（本边和目标边的 edgeChangeFrom 之后、目标边的实线区之前）、没有承诺进入路口时变道。
// - 分流节点前按多段前瞻（navigator.ts 的 lookahead）的车道数和期限决定强制变道；目标车道在后面的路段上时先在本路段向那一侧靠，
//   本路段那一侧没有车道时等到后面的路段再换。紧挨着目标车道时按目标车道上沿路线的前车减速（followTarget），
//   目标车道上的后车与本车车速相近时减速让它先过（seekGap 的 passSpeed）。
// - 快速路主线上分流前的强制变道（docs/modules/ramp-driving.md"出口排队"）：换到另一条主线车道时主动减速不低于 exitYieldMinSpeed（不在车道内停车等并线），
//   期限内没并进去就错过出口、按走错车道改路线；减速车道和它上游的最右车道上有排队时，强制变道的起点按排队车尾算（排到队尾）。
//   已在最右车道、等着换进减速车道的车就是在排队，照常减速、停车；交织段的辅助车道没有排队时按下面交织段的减速下限。
//   要跨 2 条以上车道才接得上分流后的路线时，强制变道起点之前离期限不到 exitEarlyDistance（约 2 km）就按交织段的安全条件提早往出口一侧换，不减速。从主线车道换进紧挨着的减速车道不受换道冷却限制（只换已有的空当）。
// - 加速车道（ramp/rampMerge.ts）：一进入变道窗口就找间隙并入主线，期限是车道尽头；主线后车的减速度上限固定为 rampYieldDecel，
//   不随紧急程度放宽（按 IDM 或 rampMerge.ts 的运动学条件判定），不减速让到主线车后方（不调用 seekGap），
//   没并进去就在车道尽头停车等，停等久了按依次交替由主线后车让行。
// - 其余车道尽头（变宽点收掉的车道等，docs/modules/ramp-driving.md"车道变少"）按普通强制变道：离车道尽头不到 mandatoryDistance + mandatoryPerLane
//   时开始，可以减速让到旁边车道某辆车后方（seekGap），安全减速度随紧急程度放宽；在尽头停等久了、旁边车道排队或缓行时依次交替。
//   在这之前照常自由变道。
// - 城市道路要转弯的车（没有分流前瞻时，含路口前跨接缝前瞻）：离期限不到 turnEarlyDistance + turnEarlyPerLane × 车道数就往目标车道一侧换，
//   用自由变道的间距和减速度，有空档才换、一次一条、不减速；离强制变道起点更近时由强制变道接手。
// - 路口前跨接缝前瞻（navigator.ts 的 lookaheadJunction）：前方越过接缝（延续节点、变宽点）才到路口时，按路口处要换几条车道、
//   到路口那条车道变道窗口终点的总距离决定强制变道的起点；自由变道也按它判断会不会离目标车道更远。
// - 自由变道不换进回不来的车道（减速车道：左侧没有相邻车道），这类车道只有路线需要时才由强制变道换入。
// - 自行车只在非机动车道的列之间做自由变道（considerBike）。
// - 横向偏移（只用于显示）按行驶距离和时间中先到的一个衰减完，停着的车也会移到新车道；快照的朝向按横向速度转向新车道，
//   低速时转角小（snapshotWriter.ts）。

/**
 * 直行的车在变宽点收掉的车道、加速车道、交织段前换到离目标车道更远的车道时，离强制变道的起点至少还要有这么远（米）：
 * 远处可以先用收掉的车道，到尽头前依次交替并回去。要转弯的车和分流前的车不这样（freeAllowed 等）。
 */
const FREE_AWAY_MARGIN = 50;
/** 变道后与前车、后车的最小间距（米）：自由变道取 s0，强制变道取这个值。 */
const MANDATORY_MIN_GAP = 1;
/** 离目标车道允许换入的位置不到这个距离（米）时，强制变道的车按目标车道上的前车提前减速。 */
const PRE_ENTRY_RANGE = 30;
/** 分流前的强制变道（多段前瞻）：目标车道上的后车比本车慢不到这么多（m/s）时也减速让它先过去。 */
const AHEAD_PASS_SPEED = 2;
/** 强制变道减速让到目标车道某辆车后方的前提：它后面的空当至少有"车长 + 2 × s0 + 此值"（米）。 */
const MERGE_ROOM_MARGIN = 2;
/** 出口排队：前后两辆低速车之间（前车车尾到后车车头）不超过这么远（米）算首尾相接。 */
const QUEUE_GAP = 20;
/** 出口排队最远找到分流点上游这么远（米）；更远的车尾不算。 */
const QUEUE_RANGE = 1500;
/** 接缝下游的车道尽头最远往上游传播这么远（米）。 */
const SEAM_LANE_END_RANGE = 1500;
/** 变道后画面上的车身与旧车道上的车身之间至少留的横向余量（米），车宽取 junctionBodyWidth。 */
const GHOST_MARGIN = 0.4;
/** 变道判定看落点前方画面上还压着目标车道的车（ghostIn）的最远间距（米）：更远时按跟驰所需的减速度很小。 */
const GHOST_FOLLOW_RANGE = 150;

export class LaneChanger {
  readonly neighbors: LaneNeighbors;
  readonly ramp: RampMerging;
  /** 累计变道次数：全部、其中强制变道。 */
  changes = 0;
  mandatoryChanges = 0;

  // 最近一次 evaluate 的结果
  private sp = 0;
  private ownAcc = 0;
  private followerGain = 0;
  /** evaluate 失败的原因：0 = 其他，1 = 前车太近，2 = 后车太近，3 = 刚从 t 换出的车画面上还压在落点（ghostIn）。 */
  private blocked = 0;

  /**
   * 每条车道边是否要按附加车道、分流前的规则判定（变道窗口起点、车道尽头、加速车道、多段前瞻、单向相邻）。
   * 其余车道边跳过这些判定，没有匝道的路网逐位不变，每步也少几次数组读取。
   */
  private readonly special: Uint8Array;
  /** 进口道展宽新车道：只能从旁边换入（几条新车道之间可以向左换）、没有车道尽头、不是附加车道。 */
  private readonly approachLane: Uint8Array;
  /**
   * 接缝下游的车道尽头（构造时算好）：从车道边 e 沿唯一的零长度直连后继往前，第一条有车道尽头的车道边上那处尽头离 e 起点的
   * 距离（米），以及要并出去的一侧（-1 向左、1 向右）；e 本身有车道尽头、或前方没有时为 Infinity。车到接缝前就按它强制并线，
   * 不用等驶入收掉的车道才知道（M5-P24）。
   */
  private readonly seamLaneEnd: Float64Array;
  private readonly seamLaneSide: Int8Array;
  /** 自由变道判定的间隔（步）。 */
  private readonly freeInterval: number;
  /**
   * 按槽位：横向偏移每行驶 1 m 减少的量（米），变道时取偏移 / laneChangeOffsetDistance，衰减期间不变。
   * 不放在 VehicleStore 里：只有变道和快照用到；槽位被新车复用时横向偏移为 0，这里的旧值不起作用。
   */
  private offsetSlope = new Float64Array(64);
  /** 按槽位：横向偏移每秒至少减少的量（米），变道时取偏移 / laneChangeOffsetTime。与 offsetSlope 同样保存。 */
  private offsetRate = new Float64Array(64);
  /** 按槽位：最近一次变道离开的车道边、换入的车道边，两者的中心距（米）。没变过道为 -1。 */
  private offsetFrom = new Int32Array(64).fill(-1);
  private offsetTo = new Int32Array(64);
  private offsetWidth = new Float64Array(64);
  /**
   * 按槽位：本步强制变道写 mergeGap 时，主动减速不低于这个车速（m/s，movement.ts 读）；0 表示不限。只在 mergeGap 有值的那一步有意义。
   */
  private mergeFloors = new Float64Array(0);
  /**
   * 按槽位：mergeFloors 是软下限（1）还是硬下限（0）。软下限只限制为换道减速，车几乎停住时不再压住它的加速度；
   * 硬下限连恢复加速也压到 0（交织段、收掉的车道在末端停等，见 seekGap 的注释）。
   */
  private mergeFloorSoft = new Uint8Array(0);
  /** 按槽位：普通强制变道已近乎静止、找不到间隙的累计时间（秒）。 */
  private stillTime = new Float64Array(0);
  /** 按槽位：stillTime 累计所在的车道边；换了车道边就从 0 重新累计。 */
  private stillEdge = new Int32Array(0);
  /** 按槽位：放弃强制变道的车道边，-1 为没有。车换到别的车道边后自然失效。 */
  private gaveUpEdge = new Int32Array(0);
  /**
   * 快速路主线车道（快速路等级、不是附加车道）：路网里有分流节点时才算，没有时为 null。
   * 附加车道按车道图认：与匝道车道零长度直连（经过延续节点也算）的快速路车道。
   */
  private readonly mainline: Uint8Array | null;
  /**
   * 主线车道数增减时收掉的车道满宽延续成的减速车道（从主线车道沿零长度直连往下游接到的附加车道），与 mainline 同时算。
   * 上面的车换到主线车道时按主线车道上的车处理（不为此减速到 exitYieldMinSpeed 以下）；作为目标车道时仍是减速车道（照常排队）。
   */
  private readonly droppedMain: Uint8Array | null;
  /**
   * 父匝道交织段的车道（匝道等级上两侧都能换道的辅助车道和与它双向相邻的父匝道车道），路网里有分流节点时才算，没有交织段时为 null。
   * 上面要换道的车一进入变道窗口就找空当，强制变道时可以减速等空当，下限见 weaveSlow（docs/modules/ramp-driving.md"交织"）。
   */
  private readonly weave: Uint8Array | null;
  /**
   * 快速路主线交织段的车道（非匝道等级上两侧都能换道的辅助车道和与它双向相邻的主线车道），与 weave 同时算。
   * 两条车道都在里面的分流前强制变道按交织段的减速曲线（weaveSlow）。
   */
  private readonly mainWeave: Uint8Array | null;
  /** 按槽位：本车本步强制变道要换进的车道边，否则为 -1。 */
  private swapTarget = new Int32Array(0);
  /** 出口排队车尾离分流点的距离（米，0 表示没有排队），按目标车道边每步算一次（queueStamp 是算的那一步）。 */
  private readonly queueTailAt: Float64Array;
  private readonly queueStamp: Float64Array;

  constructor(private readonly st: EngineState) {
    this.neighbors = new LaneNeighbors(st);
    this.ramp = new RampMerging(st.g);
    const g = st.g;
    this.special = new Uint8Array(g.laneEdgeCount);
    this.approachLane = new Uint8Array(g.laneEdgeCount);
    for (let e = 0; e < g.laneEdgeCount; e++) {
      if (g.edgeChangeFrom[e]! > 0 && g.edgeRight[e] === -1 && g.edgeAux[e] === 0 && g.edgeLaneEnd[e] === Infinity) {
        // 几条左转新车道之间可以向左换，左侧一路都是新车道（换入起点在路段中途）才算
        let x = g.edgeLeft[e]!;
        while (x !== -1 && g.edgeChangeFrom[x]! > 0) x = g.edgeLeft[x]!;
        if (x === -1) this.approachLane[e] = 1;
      }
    }
    this.seamLaneEnd = new Float64Array(g.laneEdgeCount).fill(Infinity);
    this.seamLaneSide = new Int8Array(g.laneEdgeCount);
    if (g.edgeLaneEnd.some((x) => x !== Infinity)) {
      for (let e = 0; e < g.laneEdgeCount; e++) {
        let cur = e;
        let dist = 0;
        while (g.edgeLaneEnd[cur] === Infinity && dist <= SEAM_LANE_END_RANGE) {
          const k = g.succStart[cur]!;
          if (g.succStart[cur + 1]! - k !== 1 || g.edgeKind[g.succ[k]!] !== EDGE_LANE) break;
          dist += g.edgeLength[cur]!;
          cur = g.succ[k]!;
          if (cur === e) break;
        }
        if (cur !== e && g.edgeLaneEnd[cur] !== Infinity) {
          this.seamLaneEnd[e] = dist + g.edgeLaneEnd[cur]!;
          this.seamLaneSide[e] = g.edgeLeft[cur] !== -1 ? -1 : 1;
        }
      }
    }
    for (let e = 0; e < g.laneEdgeCount; e++) {
      const l = g.edgeLeft[e]!;
      const r = g.edgeRight[e]!;
      const oneWay = (l !== -1 && g.edgeRight[l] !== e) || (r !== -1 && g.edgeLeft[r] !== e);
      if (oneWay || g.edgeChangeFrom[e]! > 0 || g.edgeLaneEnd[e] !== Infinity || this.seamLaneEnd[e] !== Infinity || st.nav.hasDivergeAhead(e)) {
        this.special[e] = 1;
      }
    }
    this.freeInterval = Math.max(1, Math.round(st.config.freeLaneChangeInterval / STEP_SECONDS));
    let diverge = false;
    for (let e = 0; e < g.laneEdgeCount && !diverge; e++) diverge = st.nav.hasDivergeAhead(e);
    this.mainline = diverge ? mainlineLanes(st) : null;
    this.droppedMain = this.mainline ? droppedMainLanes(st, this.mainline) : null;
    this.weave = diverge ? weaveLanes(st, true) : null;
    this.mainWeave = diverge ? weaveLanes(st, false) : null;
    this.queueTailAt = new Float64Array(diverge ? g.laneEdgeCount : 0);
    this.queueStamp = new Float64Array(diverge ? g.laneEdgeCount : 0).fill(-1);
  }

  /** 车辆 v 本步为强制变道主动减速时的最低车速（m/s）；不限时为 0。 */
  mergeFloor(v: number): number {
    return v < this.mergeFloors.length ? this.mergeFloors[v]! : 0;
  }

  /** 车辆 v 本步的 mergeFloor 是软下限（只限制减速，不压恢复加速）；没有下限时也是 false。 */
  mergeFloorIsSoft(v: number): boolean {
    return v < this.mergeFloorSoft.length && this.mergeFloorSoft[v] === 1 && this.mergeFloors[v]! > 0;
  }

  update(dt: number): void {
    const store = this.st.store;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      store.mergeGap[v] = Infinity;
      const due = (v + this.st.steps) % this.freeInterval === 0;
      if (store.type[v] === VEHICLE_BIKE) {
        if (store.lateralOffset[v] !== 0) this.relaxOffset(v, dt);
        const cd = store.laneChangeCooldown[v]!;
        if (cd > 0) store.laneChangeCooldown[v] = Math.max(0, cd - dt);
        else if (due) this.considerBike(v);
        continue;
      }
      // 左前车与自由变道按同样的间隔、同样的错开找一次，变道冷却期间也找
      if (due) recordLeftLeader(this.st, this.neighbors, v);
      if (store.lateralOffset[v] !== 0) this.relaxOffset(v, dt);
      const cd = store.laneChangeCooldown[v]!;
      if (cd > 0) {
        store.laneChangeCooldown[v] = Math.max(0, cd - dt);
        // 冷却期间只判定换进减速车道（consider 的 cooling）：分流段上能换入的窗口只有几十米，和冷却走过的距离同一量级
        const e = store.edge[v]!;
        if (this.mainline !== null && e < this.st.g.laneEdgeCount && this.special[e] === 1 && this.st.nav.hasDivergeAhead(e)) this.consider(v, due, dt, true);
      } else this.consider(v, due, dt, false);
    }
  }

  /** 横向偏移按本步的行驶距离和时间中衰减得多的一个线性衰减到 0；旧车道上有车赶上来时再加快（ghostRate）。 */
  private relaxOffset(v: number, dt: number): void {
    const store = this.st.store;
    const off = store.lateralOffset[v]!;
    // 横移没收完就驶过了路段交界：旧车道改按新边上偏移那一侧的相邻车道算。否则 ghostRate 只在变道的那条边上看，低速时在
    // 车道末端换道、画面车身还压着旧车道的车驶进下一段，撞上旧车道下游停着的车（M5.7-P22，laneDropAfterJunction 种子 2）
    const e = store.edge[v]!;
    if (e !== this.offsetTo[v]) {
      const g = this.st.g;
      const old = off > 0 ? g.edgeRight[e]! : g.edgeLeft[e]!;
      this.offsetTo[v] = e;
      this.offsetFrom[v] = old;
      if (old !== -1) this.offsetWidth[v] = this.neighbors.spacing(e, old);
    }
    const d = Math.max(this.lateralSpeed(v), this.ghostRate(v, Math.abs(off), dt)) * dt;
    store.lateralOffset[v] = Math.abs(off) > d ? off - Math.sign(off) * d : 0;
  }

  /**
   * 显示位置还压在旧车道上（与旧车道中心的横向距离小于车宽 + GHOST_MARGIN）时，旧车道上投影位置后方的车赶上来、或本车追上
   * 投影位置前方的车之前，横向偏移要减到不压线的程度：返回需要的横向速度（m/s），不需要时为 0。赶上来的时间按对方
   * （或本车）以最大加速度加速估计。只在车还在变道后的那条车道边上时看；旧车道上的车已经和显示位置相交时一步移开。
   * 只改画面：横向偏移不影响模拟。
   *
   * 净空按画面上的车身算（M5-P24）：车身斜着时多占的横向、纵向距离；本车在旧车道上的投影位置和两条车道中心的距离按几何取
   * （渐变段里相邻车道的起点不对齐、新车道还没展开到全宽，按边长比例换算弧长差一两米，按变道时的车道中心距算净空多算近 1 m）；
   * 旧车道上的车正从本车的新车道换过来（两车对调车道）时，它朝本车一侧的偏移也算进去。
   */
  private ghostRate(v: number, off: number, dt: number): number {
    const from = this.offsetFrom[v]!;
    const { g, store, config: c } = this.st;
    const t = store.edge[v]!;
    if (from === -1 || t !== this.offsetTo[v]) return 0;
    const len = store.length[v]!;
    const front = pointAt(g, t, store.s[v]!);
    const sp = nearestS(g, from, front.x, front.y);
    let width = Math.min(this.offsetWidth[v]!, horizontalDistance(front, pointAt(g, from, sp)));
    if (store.s[v]! > len) {
      const rear = pointAt(g, t, store.s[v]! - len);
      width = Math.min(width, horizontalDistance(rear, pointAt(g, from, nearestS(g, from, rear.x, rear.y))));
    }
    const sin = this.turnSin(v);
    // 车头转向新车道时车身斜着：车尾靠旧车道的一角多伸出 车长/2 × sin(转角)，车头靠旧车道的一角向前多伸出约 车宽/2 × sin(转角)
    const excess = off + (len / 2) * sin - (width - c.junctionBodyWidth - GHOST_MARGIN);
    const reach = (c.junctionBodyWidth / 2) * sin;
    const nb = this.neighbors;
    nb.find(from, sp, len);
    const self = store.v[v]!;
    const f = nb.follower;
    const a = nb.ahead;
    let rate = 0;
    if (f !== -1) {
      const swap = this.swapping(f, t, from);
      const time = catchUp(nb.followerGap - (swap ? (c.junctionBodyWidth / 2) * this.turnSin(f) : 0), store.v[f]! - self, store.accel[f]!);
      rate = Math.max(rate, needed(excess + (swap ? this.intrusion(f) : 0), time, dt));
    }
    if (a !== -1) {
      const time = catchUp(store.s[a]! - store.length[a]! - sp - reach, self - store.v[a]!, store.accel[v]!);
      rate = Math.max(rate, needed(excess + (this.swapping(a, t, from) ? this.intrusion(a) : 0), time, dt));
    }
    // 旧车道另一侧的车道上刚从同一条旧车道换过去、显示位置也还压在旧车道上的车（两辆车从中间车道同时向两侧变道）
    const other = g.edgeLeft[from] === t ? g.edgeRight[from]! : g.edgeLeft[from]!;
    if (excess > 0 && other !== -1 && other !== t) {
      const so = nearestS(g, other, front.x, front.y);
      nb.find(other, so, len);
      const fo = nb.follower;
      if (fo !== -1 && this.ghosting(fo, from)) rate = Math.max(rate, needed(excess, catchUp(nb.followerGap, store.v[fo]! - self, store.accel[fo]!), dt));
      const ao = nb.ahead;
      if (ao !== -1 && this.ghosting(ao, from)) rate = Math.max(rate, needed(excess, catchUp(store.s[ao]! - store.length[ao]! - so - reach, self - store.v[ao]!, store.accel[v]!), dt));
    }
    return rate;
  }

  /** 车辆 x 的车头转角的正弦（与快照朝向同一公式）。 */
  private turnSin(x: number): number {
    const tan = headingTurn(this.lateralSpeed(x), this.st.store.v[x]!, this.st.store.lateralOffset[x]!);
    return tan / Math.sqrt(1 + tan * tan);
  }

  /** 车辆 x 正从车道边 t 换到 from（与本车方向相反），显示位置还压向 t。 */
  private swapping(x: number, t: number, from: number): boolean {
    return x < this.offsetFrom.length && this.offsetFrom[x] === t && this.offsetTo[x] === from && this.st.store.edge[x] === from && this.st.store.lateralOffset[x] !== 0;
  }

  /** 车辆 x 的车身朝它旧车道一侧伸出车道中心的距离（米）：横向偏移加斜车身的展开量。 */
  private intrusion(x: number): number {
    return Math.abs(this.st.store.lateralOffset[x]!) + (this.st.store.length[x]! / 2) * this.turnSin(x);
  }

  /** 车辆 x 刚从车道边 from 换出、显示位置还没回到新车道中心。 */
  private ghosting(x: number, from: number): boolean {
    return x < this.offsetFrom.length && this.offsetFrom[x] === from && this.st.store.lateralOffset[x] !== 0;
  }

  /**
   * 车辆 v 的横向偏移按距离（每行驶 1 m 减少 offsetSlope）和按时间（offsetRate）减少的速度中较大的一个（m/s，不带方向）；
   * 没有横向偏移时为 0。快照的朝向按它算（snapshotWriter.ts），为不压旧车道上的车而加快的部分（ghostRate）不算：
   * 那是画面上让开，车头不跟着横过来。
   */
  lateralSpeed(v: number): number {
    if (v >= this.offsetSlope.length || this.st.store.lateralOffset[v] === 0) return 0;
    return Math.max(this.offsetSlope[v]! * this.st.store.v[v]!, this.offsetRate[v]!);
  }

  /**
   * 路网修改后沿用旧状态里的横向偏移衰减速度和汇入的统计（车辆数组沿用，槽位不变）。变道前后的车道边编号不跨图，
   * 留在新数组的默认值（-1，不再看旧车道）。
   */
  inherit(old: LaneChanger): void {
    this.offsetSlope = old.offsetSlope;
    this.offsetRate = old.offsetRate;
    this.offsetFrom = new Int32Array(old.offsetFrom.length).fill(-1);
    this.offsetTo = new Int32Array(old.offsetTo.length);
    this.offsetWidth = new Float64Array(old.offsetWidth.length);
    this.ramp.inherit(old.ramp);
  }

  /**
   * cooling：车在换道冷却期间，只在要从主线车道强制变道换进紧挨着的减速车道时继续判定，其余情况不动任何状态直接返回。
   * 冷却是为了防止来回换道，换进减速车道是单向的。
   */
  private consider(v: number, due: boolean, dt: number, cooling: boolean): void {
    const { g, store, nav, leader, config: c } = this.st;
    const e = store.edge[v]!;
    if (!cooling) {
      if ((store.flags[v]! & FLAG_MANDATORY) === 0) this.clearStill(v);
      store.flags[v]! &= ~FLAG_MANDATORY;
      this.setSwapTarget(v, -1);
    }
    if (e >= g.laneEdgeCount) return;
    const left = g.edgeLeft[e]!;
    const right = g.edgeRight[e]!;
    if (left === -1 && right === -1) return;
    const s = store.s[v]!;
    const distSolid = g.edgeSolidStart[e]! - s;
    if (distSolid <= 0 || s < store.length[v]! || store.tailEdge[v] !== -1) return;
    // 洞口前后的实线范围：看车头所在位置，车身不压线的要求与实线区起点一样不另算
    if (g.edgeNoChangeFrom && s >= g.edgeNoChangeFrom[e]! && s <= g.edgeNoChangeTo![e]!) return;
    // 已承诺驶入路口：只在换进减速车道时继续判定。减速车道单向、换进去不会再换回来；
    // 高速主路上变道窗口的起点可能已在承诺距离之内，一律不许变道会错过减速车道。
    const committed = store.junctionState[v] === J_COMMIT;
    if (committed && g.edgeAux[left] !== 1 && g.edgeAux[right] !== 1) return;
    const special = this.special[e] === 1;
    if (special && s < g.edgeChangeFrom[e]!) return;

    const cursor = store.cursor[v]!;
    const nextDs = nav.routeDs(v, cursor + 1);
    // 下一条有向路段的变道窗口很短时，目标车道按再下一个转向选（navigator.ts 的 targetNeed）
    const afterDs = nextDs === -1 ? -1 : nav.routeDs(v, cursor + 2);
    const thirdDs = afterDs === -1 ? -1 : nav.routeDs(v, cursor + 3);
    let need = nextDs === -1 ? 0 : nav.targetNeed(e, nextDs, afterDs, thirdDs);
    let deadline = distSolid;
    // 终点是门、在门所在的有向路段上还没到门：目标是门所在车道（最右车道），期限是门（doors/doors.ts）；
    // 这时不为超车向左换出
    let toDoor = false;
    if (nextDs === -1 && store.destDoor[v]! >= 0) {
      const doorNeed = this.st.doors.laneNeed(v, e, s);
      if (doorNeed >= 0) {
        toDoor = true;
        need = doorNeed;
        deadline = Math.min(deadline, this.st.doors.toDoor);
      }
    }
    let accel = false;
    let ahead = false;
    let laneEnd = Infinity;
    let seamDrop = false;
    if (special) {
      // 期限：变道窗口的终点，有车道尽头时到车道尽头为止
      laneEnd = g.edgeLaneEnd[e]!;
      if (laneEnd < g.edgeSolidStart[e]!) deadline = laneEnd - s;
      accel = this.ramp.accel[e] === 1;
      // 车道尽头没有后继（加速车道、变宽点收掉的车道），路线已作废或接不上时也要并出去，朝唯一能换过去的一侧。
      // 加速车道上的车一进入变道窗口就找间隙并入主线
      if (laneEnd !== Infinity && (need === 0 || need === NO_TARGET)) need = left !== -1 ? -1 : 1;
      // 接缝下游紧接着收掉这条车道、路线本身不要求变道时：按到那处尽头的距离提前强制并线，朝那条车道能换过去的一侧
      const seamEnd = this.seamLaneEnd[e]!;
      if (seamEnd !== Infinity && (need === 0 || need === NO_TARGET)) {
        need = this.seamLaneSide[e]!;
        deadline = seamEnd - s;
        seamDrop = true;
      }
      ahead = nav.lookahead(v, e, s, cursor);
      if (ahead) {
        need = nav.aheadNeed;
        deadline = nav.aheadDeadline;
        seamDrop = false;
      }
    }
    // 路口前跨接缝前瞻：前方越过接缝才到路口时，按路口处的去向和变道窗口决定（navigator.ts 的 lookaheadJunction）
    let junction = false;
    if (!ahead && nav.hasJunctionAhead(e) && nav.lookaheadJunction(v, e, s, cursor)) {
      junction = true;
      need = nav.aheadNeed;
      deadline = nav.aheadDeadline;
    }
    if (committed) {
      const target = need === 1 ? right : need === -1 ? left : -1;
      if (target === -1 || g.edgeAux[target] !== 1) return;
    }
    // 快速路主线上分流前要换到另一条主线车道：主动减速不低于 exitYieldMinSpeed；目标是附加车道时有排队就按排队车尾起算
    let main = false;
    // 出口有排队：换道插进最右车道的车随后会为排队减速，新后车的让行条件要把这点算进去（rampMerge.ts 的 kinematicOk）
    let queued = false;
    if (ahead && (this.mainline![e] === 1 || this.droppedMain![e] === 1)) {
      main = true;
      if (this.mainline![nav.aheadTarget] === 0) {
        const tail = this.queueTail(nav.aheadTarget, nav.aheadBeside);
        queued = tail > 0;
        if (queued && Math.abs(need) >= 2) {
          const toTail = nav.aheadToStart + g.edgeLength[nav.aheadLane]! - tail;
          if (toTail < deadline) deadline = toTail;
        }
      }
    }
    if (cooling) {
      const intoDecel = main && (need === 1 || need === -1) && nav.aheadLane === e && this.mainline![nav.aheadTarget] === 0;
      if (!intoDecel || deadline >= c.mandatoryDistance + c.mandatoryPerLane) return;
      store.flags[v]! &= ~FLAG_MANDATORY;
      this.setSwapTarget(v, -1);
    }
    // 父匝道交织段：分流前要换道的车（多段前瞻）
    const weave = ahead && this.weave !== null && this.weave[e] === 1;
    if (need !== 0 && need !== NO_TARGET) {
      const start = c.mandatoryDistance + c.mandatoryPerLane * Math.abs(need);
      // 快速路分流前、要跨 2 条以上车道才接得上路线（出口，或主线车道直接分出的另一路）：离期限不到 exitEarlyDistance 时，
      // 没到强制变道起点也像交织段一样按强制变道的安全条件往那一侧的主线车道换（不减速）。
      // 只在这里提早，不加大全局的强制变道起点：那样所有强制变道都提早减速找空当，拖慢直行车
      if (main && Math.abs(need) >= 2 && deadline >= start && deadline < c.exitEarlyDistance) {
        const t = need < 0 ? left : right;
        if (t !== -1 && this.mainline![t] === 1) {
          this.neighbors.follower = -1;
          if (this.evaluate(v, e, t, c.mobilSafeDecel, MANDATORY_MIN_GAP, c.rampYieldDecel, c.rampYieldDecel, queued)) {
            const follower = this.neighbors.follower;
            this.execute(v, e, t);
            this.mandatoryChanges++;
            // 让行下限不带 queued：带了之后前车为排队减速时下限立即作废，新后车改按 IDM 急刹
            if (follower !== -1) this.ramp.soften(this.st, v, follower);
            return;
          }
        }
      }
      // 城市道路要转弯的车：没到强制变道起点前就往目标车道一侧换，有舒适的空档（自由变道的间距和减速度）就换，一次一条、不减速
      if (!ahead && !accel && laneEnd === Infinity && !seamDrop && deadline >= start && deadline < c.turnEarlyDistance + c.turnEarlyPerLane * Math.abs(need)) {
        const t = need < 0 ? left : right;
        if (t !== -1 && !this.endsSoon(t, s) && this.evaluate(v, e, t, c.mobilSafeDecel, c.idmMinGap, c.mobilSafeDecel)) {
          this.execute(v, e, t);
          this.mandatoryChanges++;
          return;
        }
      }
      if (weave && deadline >= start && !accel) {
        // 没到强制变道起点也按强制变道的安全条件找空当换（不减速），长交织段因此比短交织段有更多距离换过去
        const t = need < 0 ? left : right;
        if (t !== -1) {
          this.neighbors.follower = -1;
          if (this.evaluate(v, e, t, c.mobilSafeDecel, MANDATORY_MIN_GAP, c.rampYieldDecel, c.rampYieldDecel)) {
            const follower = this.neighbors.follower;
            this.execute(v, e, t);
            this.mandatoryChanges++;
            if (follower !== -1) this.ramp.soften(this.st, v, follower);
            return;
          }
        }
      }
      if (deadline < start || accel) {
        // 已放弃这条路段上的强制变道：不变道也不减速，沿当前车道走到路口（走错车道改路线）
        if (v < this.gaveUpEdge.length && this.gaveUpEdge[v] === e) return;
        // 强制变道不受靠右行驶的两条规则影响
        store.flags[v]! |= FLAG_MANDATORY;
        store.leftLeader[v] = -1;
        const t = need < 0 ? left : right;
        // 多段前瞻：目标车道在后面的路段上，本路段这一侧已经没有车道，到后面的路段再换
        if (t === -1) return;
        this.setSwapTarget(v, t);
        const urgency = deadline > 0 ? Math.max(0, 1 - deadline / start) : 1;
        const bSafe = c.mobilSafeDecel + (c.mandatorySafeDecel - c.mobilSafeDecel) * urgency;
        if (accel && t === this.ramp.mergeTo[e]) {
          this.neighbors.follower = -1;
          if (this.evaluate(v, e, t, bSafe, MANDATORY_MIN_GAP, c.rampYieldDecel, c.rampYieldDecel)) {
            const follower = this.neighbors.follower;
            this.execute(v, e, t);
            this.mandatoryChanges++;
            if (this.ramp.outer[e] === 1) this.ramp.movedInside(this.st, v, follower);
            else this.ramp.merged(this.st, v, follower);
          } else {
            this.ramp.blocked(this.st, v, this.neighbors.follower, this.neighbors.followerGap, dt);
          }
          return;
        }
        // 快速路主线上分流前换到另一条主线车道：不为此减速到 exitYieldMinSpeed 以下，所以和加速车道汇入一样按运动学条件也算能换，
        // 换过去后新后车在条件成立时只按 rampYieldDecel 减速（rampMerge.ts 的 soften）。否则慢下来的车旁边是快得多的车流，
        // 按 IDM 要的间隙比车距还大，就一直并不进去
        // 交织段（父匝道上的和快速路主线上辅助车道两侧的）：为换道减速的下限随离期限的距离减小、最低 weaveMinSpeed，
        // 边走边找空当，越接近末端越慢；到期限仍没换过去的走错车道改路线。不设下限时，车一进强制变道范围就为每辆从后面来的
        // 目标车道车让行，越让越慢，停在起点，上游排队而交织段前方空着；下限降到 0、在末端停等时，两个方向要换道的车并排停在末端互等
        const mainToMain = main && this.mainline![t] === 1;
        // 目标车道有出口排队时照常减速排到队尾，不加下限：有下限时减不下来，沿着停住的队开到末端
        const weaveSlow = ahead && !mainToMain && !queued && (weave || (this.mainWeave !== null && this.mainWeave[e] === 1 && this.mainWeave[t] === 1));
        const floor = mainToMain ? c.exitYieldMinSpeed : weaveSlow ? Math.max(c.weaveMinSpeed, Math.sqrt(2 * c.weaveYieldDecel * Math.max(0, deadline))) : 0;
        // 其余车道尽头（变宽点收掉的车道等）按普通强制变道，另外在车道尽头停等久了、旁边车道排队或缓行时依次交替（ramp/rampMerge.ts 的 blocked）。
        // 判定也接受加速车道汇入的运动学条件，后车的减速度随紧急程度从 rampYieldDecel 放宽到 laneDropYieldDecel，换过去后新后车在条件
        // 成立时按这个减速度减速（soften）：只按 IDM 判定时，旁边车道车流密、车速中等时要的间隙比车距还大，收掉的车道上的车
        // 减速找间隙、越找越慢，最后停在尽头
        // 接缝上游提前并线（seamDrop）与收掉的车道上一样接受运动学条件，否则在上游找间隙减速，到收掉的车道上更慢
        // 父匝道交织段（weave）与收掉的车道一样：慢下来等空当的车并不进按限速行驶的车流，按 IDM 要的间隙比车距大
        const dropped = laneEnd !== Infinity || weave;
        const softDecel = mainToMain ? c.rampYieldDecel : dropped || seamDrop ? c.rampYieldDecel + (c.laneDropYieldDecel - c.rampYieldDecel) * urgency : 0;
        if (softDecel > 0) this.neighbors.follower = -1;
        if (this.evaluate(v, e, t, bSafe, MANDATORY_MIN_GAP, bSafe, softDecel, queued)) {
          const follower = this.neighbors.follower;
          this.execute(v, e, t);
          this.mandatoryChanges++;
          if (softDecel > 0 && follower !== -1) this.ramp.soften(this.st, v, follower, softDecel, queued);
          if (dropped) this.ramp.resetWait(v);
          return;
        }
        // 冷却期间只抓住已有的空当，不为换入减速：冷却期间一律减速等空当会更早堵住最右车道
        if (cooling) return;
        if (dropped) this.ramp.blocked(this.st, v, this.neighbors.follower, this.neighbors.followerGap, dt, c.laneDropZipperSpeed, c.laneDropYieldDecel);
        // 普通强制变道长时间近乎静止又找不到间隙：放弃。其余强制变道（车道尽头、交织段、主线分流前）放弃后无路可走，不放弃
        if (!dropped && !seamDrop && !main && !weaveSlow) {
          if (store.v[v]! < c.mandatoryStillSpeed) {
            const waited = this.addStill(v, e, dt);
            if (waited >= c.mandatoryGiveUpTime) {
              this.giveUp(v, e);
              store.flags[v]! &= ~FLAG_MANDATORY;
              this.setSwapTarget(v, -1);
              return;
            }
          } else this.clearStill(v);
        }
        if (ahead && this.blocked !== 2 && (need === 1 || need === -1)) {
          this.followTarget(v, e, t, floor, mainToMain);
        } else {
          this.seekGap(v, e, ahead ? AHEAD_PASS_SPEED * (weave ? urgency : 1) : 0, floor, mainToMain);
        }
        return;
      }
    }

    // 自由变道（MOBIL）：本车的增益 + p × (新后车的增益 + 原后车的增益) > Δa ± 靠右偏好（向左加、向右减；货车用 truckKeepRightBias）。
    // 按槽位错开，每辆车隔 freeLaneChangeInterval 判定一次
    if (committed || !due) return;
    leader.find(v, e, s, cursor, this.st.leaderRange(v), store.ahead[v]!, false);
    const gapHere = leader.gap;
    const speedHere = leader.leaderSpeed;
    const leaderHere = leader.leader;
    const accHere = Math.min(idmFor(this.st, v, e, gapHere, speedHere), this.leftCap(v, e, s));
    let oldFollowerGain = 0;
    const o = store.behind[v]!;
    if (o !== -1) {
      const gapO = s - store.length[v]! - store.s[o]!;
      // 本车离开后，原后车的前车变成本车的前车
      oldFollowerGain = idmFor(this.st, o, e, gapO + store.length[v]! + gapHere, speedHere) - idmFor(this.st, o, e, gapO, store.v[v]!);
    }
    let best = -1;
    let bestSp = 0;
    let bestMargin = 0;
    const bias = isTruck(store.type[v]!) ? c.truckKeepRightBias : c.keepRightBias;
    for (let side = 0; side < 2; side++) {
      const t = side === 0 ? left : right;
      if (t === -1) continue;
      // 换过去就回不来的车道（减速车道）只由强制变道换入；从车道尽头（变宽点收掉的车道）换出去本来就不回来。
      // 进口道展宽的新车道也是单向的（只能从右侧换入、几条新车道之间向左换），但路线在 t 上接得上、不用换回来时
      // 照常按自由变道换入：同一转向有两条新车道时按排队长短分摊（左转车不都挤在靠右的那条）
      if (special && laneEnd === Infinity && (side === 0 ? g.edgeRight[t] : g.edgeLeft[t]) !== e) {
        if (this.approachLane[t] !== 1 || nextDs === -1 || nav.targetNeed(t, nextDs, afterDs, thirdDs) !== 0) continue;
      }
      if (this.endsSoon(t, s) || (toDoor && side === 0)) continue;
      if (ahead) {
        if (!this.freeAllowedAhead(side === 0 ? need + 1 : need - 1, need)) continue;
      } else if (junction) {
        if (!this.freeAllowedJunction(v, t, need)) continue;
      } else if (nextDs !== -1 && !this.freeAllowed(e, t, nextDs, afterDs, thirdDs, need, distSolid)) continue;
      if (!this.evaluate(v, e, t, c.mobilSafeDecel, c.idmMinGap, c.mobilSafeDecel)) continue;
      const sp = this.sp;
      let own = this.ownAcc;
      // 换过去之后的左前车：向右变道时是本车道上的前车，向左变道时在 t 的左侧车道上找
      if (side === 1) {
        if (leaderHere >= 0) own = Math.min(own, rightPassCap(this.st, v, t, sp, leaderHere, sp + gapHere + store.length[leaderHere]!));
      } else {
        own = Math.min(own, this.leftCap(v, t, sp));
      }
      const gain = own - accHere + c.mobilPoliteness * (this.followerGain + oldFollowerGain);
      const margin = gain - (side === 0 ? c.mobilThreshold + bias : c.mobilThreshold - bias);
      if (margin > bestMargin) {
        bestMargin = margin;
        best = t;
        bestSp = sp;
      }
    }
    if (best !== -1) {
      this.sp = bestSp;
      this.execute(v, e, best);
    }
  }

  /**
   * 自行车在非机动车道的列之间变道（docs/modules/bikes-columns.md）：MOBIL 自由变道，靠右偏好与小客车相同；离车道末端不到 bikeTurnColumnRange 时按下一步转向加偏置（右转靠右、左转靠左）。
   * 各列的连接相同（路线按第 0 列记），换列不影响路线，所以没有强制变道；混行车道只有一列，旁边是机动车道，不换。
   * 前车慢或停着时换到旁边空的列，就是超车和在停止线前并排等。
   */
  private considerBike(v: number): void {
    const { g, store, leader, config: c } = this.st;
    const e = store.edge[v]!;
    if (e < g.bikeEdgeStart || g.edgeKind[e] !== EDGE_LANE) return;
    const left = g.edgeLeft[e]!;
    const right = g.edgeRight[e]!;
    if (left === -1 && right === -1) return;
    const s = store.s[v]!;
    if (s < store.length[v]! || store.tailEdge[v] !== -1 || store.junctionState[v] === J_COMMIT) return;
    // 已获准驶向路口里等待点（待行区、许可左转等待点）的车不换列：换列会清掉获准，紧挨停止线时新列上按红灯等待的停车点
    // 比待行区里靠前，车停不住而闯红灯（M5.7-P21）
    if ((store.flags[v]! & FLAG_HOLD) !== 0) return;
    const cursor = store.cursor[v]!;
    leader.find(v, e, s, cursor, this.st.leaderRange(v), store.ahead[v]!, false);
    const gapHere = leader.gap;
    const speedHere = leader.leaderSpeed;
    const accHere = idmFor(this.st, v, e, gapHere, speedHere);
    let oldFollowerGain = 0;
    const o = store.behind[v]!;
    if (o !== -1) {
      const gapO = s - store.length[v]! - store.s[o]!;
      oldFollowerGain = idmFor(this.st, o, e, gapO + store.length[v]! + gapHere, speedHere) - idmFor(this.st, o, e, gapO, store.v[v]!);
    }
    // 路口前按下一步的转向换列：右转的车靠右、左转的车靠左，不在中间或另一侧去横穿别的列的直行路径、排队等冲突
    let turnBias = 0;
    if (g.edgeLength[e]! - s < c.bikeTurnColumnRange) {
      const via = this.st.nav.next(v, e, cursor);
      if (via !== -1 && g.edgeKind[via] === EDGE_CONNECTION) {
        const turn = g.edgeTurn[via];
        if (turn === TURN_RIGHT) turnBias = -c.bikeTurnColumnBias;
        else if (turn === TURN_LEFT) turnBias = g.edgeFirstMovement[via]! >= 0 ? this.zoneColumnBias(v, e, left, right, cursor) : c.bikeTurnColumnBias;
      }
    }
    let best = -1;
    let bestSp = 0;
    let bestMargin = 0;
    for (let side = 0; side < 2; side++) {
      const t = side === 0 ? left : right;
      if (t === -1) continue;
      if (!this.evaluate(v, e, t, c.mobilSafeDecel, c.idmMinGap, c.mobilSafeDecel)) continue;
      const gain = this.ownAcc - accHere + c.mobilPoliteness * (this.followerGain + oldFollowerGain);
      // turnBias 为正是往左换列的收益加成，为负是往右
      const margin = gain - (side === 0 ? c.mobilThreshold + c.keepRightBias - turnBias : c.mobilThreshold - c.keepRightBias + turnBias);
      if (margin > bestMargin) {
        bestMargin = margin;
        best = t;
        bestSp = this.sp;
      }
    }
    if (best !== -1) {
      this.sp = bestSp;
      this.execute(v, e, best);
    }
  }

  /**
   * 二次左转的自行车（下一步是有待行区的连接边）的换列偏置：本列待行区放得下就留在本列（左边那列也放得下时往左，与一次左转相同），
   * 放不下就往右边放得下的列；各列都放不下时不换。偏置符号同 turnBias：正为往左。
   */
  private zoneColumnBias(v: number, e: number, left: number, right: number, cursor: number): number {
    const { g, store, config: c } = this.st;
    const s = store.s[v]!;
    const project = (t: number) => (s * g.edgeLength[t]!) / g.edgeLength[e]!;
    // 偏置 keepRightBias 抵消靠右偏好：不抵消时空路上车会往右换、再被"左边放得下"的偏置换回来，来回换列
    const stay = c.keepRightBias;
    if (this.zoneFits(v, e, s, cursor)) return left !== -1 && this.zoneFits(v, left, project(left), cursor) ? c.bikeTurnColumnBias : stay;
    if (right !== -1 && this.zoneFits(v, right, project(right), cursor)) return -c.bikeTurnColumnBias;
    // 各列都放不下：与一次左转相同往左偏，排在最左一列等
    return c.bikeTurnColumnBias;
  }

  /**
   * 车辆 v 车头在车道边 t 的弧长 sp 处时，t 这一列的二次过街待行区还放不放得下它：待行区里已获准的车，加上 t 上比 v 靠前、
   * 也去这块待行区且还没获准的车，按各自车长加待行区静止间距排开（与 Holds.zoneFits 同一个判据）。t 的下一步不是有待行区的连接边时放不下。
   */
  private zoneFits(v: number, t: number, sp: number, cursor: number): boolean {
    const { g, store } = this.st;
    const holds = this.st.junctions.holds;
    const conn = this.st.nav.next(v, t, cursor);
    if (conn === -1 || g.edgeKind[conn] !== EDGE_CONNECTION || g.edgeFirstMovement[conn]! < 0 || holds.zone[conn]! < 0) return false;
    let used = holds.zoneUsed[holds.zoneSlot[conn]!]!;
    for (let w = this.st.lists.rear[t]!; w !== -1; w = store.ahead[w]!) {
      if (store.s[w]! <= sp || w === v || (store.flags[w]! & FLAG_ZONE) !== 0) continue;
      if (this.st.nav.next(w, t, store.cursor[w]!) === conn) used += holds.pitchOf(w, conn);
    }
    return holds.zone[conn]! - used >= g.edgeZoneStart[conn]! - 1e-6;
  }

  /**
   * 强制变道被目标车道上的车挡住时，记下要让到哪辆车的后方（movement.ts 按舒适减速度以内减速）：
   * 前车太近时让到前车后方；后车太近、且它不比本车慢 passSpeed 以上时让它先过去（多段前瞻的分流前取 AHEAD_PASS_SPEED：
   * 两车车速几乎相同时本车追不上前面的空当，后车也超不过本车，不让就一直并排到错过出口）。那辆车后面的空当放不下本车时不减速，
   * 否则车辆会停在一条停满车的目标车道旁边，既并不进去，也不走错车道改路线。
   */
  private seekGap(v: number, e: number, passSpeed: number, floor: number, soft = false): void {
    const { store, config: c } = this.st;
    const nb = this.neighbors;
    let x = -1;
    if (this.blocked === 1) x = nb.ahead;
    else if (this.blocked === 2 && nb.behind !== -1 && store.v[nb.behind]! >= store.v[v]! - passSpeed && !this.swapsWith(nb.behind, e)) x = nb.behind;
    if (x === -1) return;
    const y = store.behind[x]!;
    const xRear = store.s[x]! - store.length[x]!;
    if (y !== -1 && xRear - store.s[y]! < store.length[v]! + 2 * c.idmMinGap + MERGE_ROOM_MARGIN && !(x === nb.ahead && this.swapsWith(x, e))) return;
    store.mergeGap[v] = xRear - this.sp;
    store.mergeSpeed[v] = store.v[x]!;
    this.setFloor(v, floor, soft);
  }

  /**
   * 分流前紧挨着目标车道（减速车道）、还没换过去的车：按目标车道上沿路线的前车（多半是匝道上慢下来的车）减速，
   * 与 seekGap 一样记在 mergeGap 上，按舒适减速度以内减速。不先减速的话，前车在匝道上、比本车慢很多时，
   * 换过去后本车要急刹，变道判定一直不通过，车就错过出口。
   */
  private followTarget(v: number, e: number, t: number, floor: number, soft = false): void {
    const { g, store, leader } = this.st;
    const nb = this.neighbors;
    const sp = (store.s[v]! * g.edgeLength[t]!) / g.edgeLength[e]!;
    nb.find(t, sp, store.length[v]!);
    leader.find(v, t, sp, store.cursor[v]!, this.st.leaderRange(v), nb.ahead);
    if (leader.gap === Infinity) return;
    store.mergeGap[v] = leader.gap;
    store.mergeSpeed[v] = leader.leaderSpeed;
    this.setFloor(v, floor, soft);
  }

  /**
   * 车 y 本身正强制变道换进车道 e。两车互换车道（交织段、路口前）时靠前的车不为对方减速，靠后的车总是让到它后方，
   * 不看它后面的空当（seekGap）：两车都让会并排停下、永久互等；都不让会并排开到窗口终点、一起走错车道。
   * 只看 FLAG_MANDATORY：槽位刚被新车复用、本步还没判定时，swapTarget 里是上一辆车的值。
   */
  private swapsWith(y: number, e: number): boolean {
    return (this.st.store.flags[y]! & FLAG_MANDATORY) !== 0 && y < this.swapTarget.length && this.swapTarget[y] === e;
  }

  private addStill(v: number, e: number, dt: number): number {
    if (v >= this.stillTime.length) {
      const n = Math.max(v + 1, this.stillTime.length * 2, 64);
      const grown = new Float64Array(n);
      grown.set(this.stillTime);
      this.stillTime = grown;
      const grownEdge = new Int32Array(n).fill(-1);
      grownEdge.set(this.stillEdge);
      this.stillEdge = grownEdge;
    }
    if (this.stillEdge[v] !== e) {
      this.stillEdge[v] = e;
      this.stillTime[v] = 0;
    }
    return (this.stillTime[v] = this.stillTime[v]! + dt);
  }

  private clearStill(v: number): void {
    if (v < this.stillTime.length) this.stillTime[v] = 0;
  }

  private giveUp(v: number, e: number): void {
    if (v >= this.gaveUpEdge.length) {
      const grown = new Int32Array(Math.max(v + 1, this.gaveUpEdge.length * 2, 64)).fill(-1);
      grown.set(this.gaveUpEdge);
      this.gaveUpEdge = grown;
    }
    this.gaveUpEdge[v] = e;
    this.clearStill(v);
  }

  private setSwapTarget(v: number, t: number): void {
    if (v >= this.swapTarget.length) {
      if (t === -1) return;
      const grown = new Int32Array(Math.max(v + 1, this.swapTarget.length * 2, 64)).fill(-1);
      grown.set(this.swapTarget);
      this.swapTarget = grown;
    }
    this.swapTarget[v] = t;
  }

  private setFloor(v: number, floor: number, soft = false): void {
    if (v >= this.mergeFloors.length) {
      if (floor === 0) return;
      const grown = new Float64Array(Math.max(v + 1, this.mergeFloors.length * 2, 64));
      grown.set(this.mergeFloors);
      this.mergeFloors = grown;
      const grownSoft = new Uint8Array(grown.length);
      grownSoft.set(this.mergeFloorSoft);
      this.mergeFloorSoft = grownSoft;
    }
    this.mergeFloors[v] = floor;
    this.mergeFloorSoft[v] = soft ? 1 : 0;
  }

  /**
   * 出口排队车尾离分流点的距离（米，量在 beside 上；没有排队为 0）。t 是分流节点所在路段上通往匝道的车道（减速车道），
   * beside 是它左侧的主线车道（最右车道）。从分流点往上游，按离分流点由近到远依次看 t 上的车和 beside 及其上游最右车道上的车：
   * 车速低于 exitQueueSpeed、车头离目前的车尾不超过 QUEUE_GAP 的车接上排队；快车（例如最右车道上直行通过的车）跳过。
   * 每条 t 每步只算一次，只走到排队车尾之后 QUEUE_GAP 为止。
   */
  private queueTail(t: number, beside: number): number {
    const { g, store, lists, config: c } = this.st;
    if (this.queueStamp[t] === this.st.steps) return this.queueTailAt[t]!;
    const scale = g.edgeLength[beside]! / g.edgeLength[t]!;
    let tail = 0;
    let x = lists.front[t]!;
    let lane = beside;
    let base = 0;
    let y = lists.front[lane]!;
    for (;;) {
      // beside 这一段的车看完了，接着看上游唯一直连的车道
      while (y === -1 && lane !== -1) {
        base += g.edgeLength[lane]!;
        const k = g.predStart[lane]!;
        const p = g.predStart[lane + 1]! - k === 1 ? g.pred[k]! : -1;
        lane = p !== -1 && g.edgeKind[p] === EDGE_LANE && base <= tail + QUEUE_GAP && base <= QUEUE_RANGE ? p : -1;
        if (lane !== -1) y = lists.front[lane]!;
      }
      const dx = x === -1 ? Infinity : (g.edgeLength[t]! - store.s[x]!) * scale;
      const dy = y === -1 ? Infinity : base + g.edgeLength[lane]! - store.s[y]!;
      const fromT = dx <= dy;
      const car = fromT ? x : y;
      const d = fromT ? dx : dy;
      if (car === -1 || d > tail + QUEUE_GAP) break;
      if (store.v[car]! < c.exitQueueSpeed) tail = Math.max(tail, d + store.length[car]!);
      if (fromT) x = store.behind[car]!;
      else y = store.behind[car]!;
    }
    this.queueStamp[t] = this.st.steps;
    this.queueTailAt[t] = tail;
    return tail;
  }

  /** 车头在车道边 lane 的弧长 s 处时，lane 的左侧车道上前方最近的车对本车加速度的上限；不受限制时为 Infinity。 */
  private leftCap(v: number, lane: number, s: number): number {
    const nb = this.neighbors;
    const xs = findLeftAhead(this.st, nb, lane, s, this.st.store.length[v]!);
    return nb.ahead === -1 ? Infinity : rightPassCap(this.st, v, lane, s, nb.ahead, xs);
  }

  /**
   * 自由变道能否换到车道 t：车在 e 上是为了转弯时，不为超车离开目标车道，不比现在离目标车道更远才换；
   * 直行的车和加速车道、交织段上，离强制变道的起点还有 FREE_AWAY_MARGIN 以上也可以换。
   */
  private freeAllowed(e: number, t: number, nextDs: number, afterDs: number, thirdDs: number, need: number, distSolid: number): boolean {
    const c = this.st.config;
    const k = this.st.nav.targetNeed(t, nextDs, afterDs, thirdDs);
    if (need === NO_TARGET || Math.abs(k) <= Math.abs(need)) return true;
    if (k === NO_TARGET) return false;
    if (this.special[e] === 0 && this.turnsInto(e, nextDs)) return false;
    return distSolid > c.mandatoryDistance + c.mandatoryPerLane * Math.abs(k) + FREE_AWAY_MARGIN;
  }

  /**
   * 车在车道边 e 上要驶入有向路段 ds：同一有向路段各车道（沿相邻车道左右找）通往 ds 的连接都是转弯（左转、右转、掉头），
   * 即这个路口要转弯。车还没进转弯车道时 e 自己没有通往 ds 的连接，所以按整个进口看。
   */
  private turnsInto(e: number, ds: number): boolean {
    const { g, rg } = this.st;
    let turns = false;
    for (let dir = 0; dir < 2; dir++) {
      for (let x = e; x !== -1; x = dir === 0 ? g.edgeLeft[x]! : g.edgeRight[x]!) {
        // 有掉头段时连接边从掉头段车道边出发，x 的后继是它
        let from = x;
        for (let k = g.succStart[x]!; k < g.succStart[x + 1]!; k++) if (g.edgeUturnZone[g.succ[k]!] === 1) from = g.succ[k]!;
        for (let k = g.succStart[from]!; k < g.succStart[from + 1]!; k++) {
          const c = g.succ[k]!;
          if (g.edgeKind[c] !== EDGE_CONNECTION || rg.edgeDs[g.edgeOutLane[c]!] !== ds) continue;
          if (g.edgeTurn[c] === TURN_STRAIGHT) return false;
          turns = true;
        }
      }
    }
    return turns;
  }

  /**
   * 车道 t（与本车所在车道边平行，位置 s 处）离车道尽头（含接缝下游的）不到跨 1 条车道的强制变道起点：
   * 自由变道换进去，立刻又要强制并回来，在尽头前找不到空当就停下等。
   */
  private endsSoon(t: number, s: number): boolean {
    const { g, config: c } = this.st;
    const end = g.edgeLaneEnd[t]! !== Infinity ? g.edgeLaneEnd[t]! : this.seamLaneEnd[t]!;
    return end - s < c.mandatoryDistance + c.mandatoryPerLane;
  }

  /** 路口前跨接缝前瞻时自由变道能否换到车道 t：t 要跨越的车道数按跨接缝前瞻算；前瞻里看不出本车是否转弯，一律不换到离目标更远的车道。 */
  private freeAllowedJunction(v: number, t: number, need: number): boolean {
    const k = this.st.nav.junctionNeed(v, t, this.st.store.cursor[v]!);
    return k !== NO_TARGET && Math.abs(k) <= Math.abs(need);
  }

  /** 多段前瞻时自由变道能否换到要跨越 needT 条车道的车道：不比现在（need）离目标车道更远。 */
  private freeAllowedAhead(needT: number, need: number): boolean {
    return Math.abs(needT) <= Math.abs(need);
  }

  /**
   * 换到车道 t 是否安全：按相同弧长比例投影到 t 上，投影位置在 t 的变道窗口里，与前车、后车的间距不小于 minGap，
   * 本车按 IDM 的加速度不低于 −bSafe，新后车不低于 −bFollower。结果（投影弧长、本车加速度、新后车的增益）写在字段上；
   * 找过后车时 neighbors.follower、followerGap 是 t 上的后车和间距。softDecel > 0 时新后车也可以按运动学条件（后车减速度 softDecel）判定。
   */
  private evaluate(v: number, e: number, t: number, bSafe: number, minGap: number, bFollower: number, softDecel = 0, braking = false): boolean {
    const { g, store, leader } = this.st;
    const nb = this.neighbors;
    const len = store.length[v]!;
    const sp = (store.s[v]! * g.edgeLength[t]!) / g.edgeLength[e]!;
    this.sp = sp;
    this.blocked = 0;
    if (sp < len || sp >= g.edgeSolidStart[t]! || (g.edgeNoChangeFrom !== undefined && sp >= g.edgeNoChangeFrom[t]! && sp <= g.edgeNoChangeTo![t]!)) return false;
    if (sp < g.edgeChangeFrom[t]!) {
      // 展宽新车道还没到允许换入的位置：新车道上的前车车尾在换入起点附近时记下它，强制变道的车据此提前减速、到起点时已在队尾后方（seekGap）
      if (this.approachLane[t] === 1 && g.edgeChangeFrom[t]! - sp < PRE_ENTRY_RANGE) {
        nb.find(t, sp, len);
        const x = nb.ahead;
        if (x !== -1 && store.s[x]! - store.length[x]! - g.edgeChangeFrom[t]! < PRE_ENTRY_RANGE) this.blocked = 1;
      }
      return false;
    }
    nb.find(t, sp, len);
    // t 与 e 属于同一条有向路段，路线游标不变
    leader.find(v, t, sp, store.cursor[v]!, this.st.leaderRange(v), nb.ahead);
    const gapT = leader.gap;
    const speedT = leader.leaderSpeed;
    this.blocked = 1;
    if (gapT < minGap) return false;
    const own = idmFor(this.st, v, t, gapT, speedT);
    if (own < -bSafe) return false;
    this.blocked = 2;
    let followerGain = 0;
    const f = nb.follower;
    if (f !== -1) {
      if (nb.followerGap < minGap) return false;
      const fe = store.edge[f]!;
      const after = idmFor(this.st, f, fe, nb.followerGap, store.v[v]!);
      if (after < -bFollower && !(softDecel > 0 && kinematicOk(this.st, f, v, nb.followerGap, own, undefined, softDecel, braking))) return false;
      // 本车插进来之前，后车的前车就是本车在 t 上的前车
      followerGain = after - idmFor(this.st, f, fe, nb.followerGap + len + gapT, speedT);
    }
    this.blocked = 3;
    const u = g.edgeLeft[e] === t ? g.edgeLeft[t]! : g.edgeRight[t]!;
    if (u !== -1 && this.ghostIn(t, u, sp, len, minGap, v, bSafe)) return false;
    // 本车道上车头在本车之后、刚从 t 换过来、画面上还压着 t 的车也算：否则两车在同一处对调车道，各自的显示位置都还在对方的
    // 新车道上，ghostRate 只能一步移开，车身穿过对方（M5-P201）。车头在本车之前的不算：本车换出后仍在它的画面车尾后面，
    // 和在本车道上跟着它一样；算上它，交织段里互换车道的后车要多等约 2 s，走错车道变多
    if (this.ghostIn(t, e, sp, len, minGap, v, bSafe, true)) return false;
    this.blocked = 0;
    this.ownAcc = own;
    this.followerGain = followerGain;
    return true;
  }

  /**
   * 车道 u 上有没有刚从车道 t 换过去、画面上车身还伸进 t（与 ghostRate 的净空同一判据），并且与 t 上弧长 sp 处、车长 len 的车身
   * 前后间距不到 minGap 的车。模拟里 t 上那段已经空出来，这时有车换进或驶入那里，那辆车的显示位置马上和它相交，ghostRate 只能
   * 一步移开，画面上一帧横移一个车道（M5-P171）。变道判定（evaluate）和出入口放车（spawning.ts 的 laneGap）遇到时先不进，
   * 等显示位置按正常衰减移出 t，约 2 s。
   * 换入的是车辆 slot（变道判定）时，落点前方这样的车还要来得及跟上：本车比它快、按 bSafe 减到它的车速所需的距离超过
   * 间距减 minGap 时不换入。否则换入的快车贴上它的画面车尾，ghostRate 让它横着快滑让开（M5-P174）。不用 IDM 的减速度判断：
   * 中等间距、有速度差时 IDM 就要求大减速度，收掉车道上的车并不进去。出入口放车 slot 传 -1，只看间距。
   * behindOnly：只看车头在 sp 之后的车（u 是本车所在车道时）。
   */
  ghostIn(t: number, u: number, sp: number, len: number, minGap: number, slot: number, bSafe: number, behindOnly = false): boolean {
    const { g, store, lists, config: c } = this.st;
    const spacing = this.neighbors.spacing(t, u);
    const ratio = g.edgeLength[t]! / g.edgeLength[u]!;
    const range = slot === -1 ? minGap : GHOST_FOLLOW_RANGE;
    for (let x = lists.rear[u]!; x !== -1; x = store.ahead[x]!) {
      const xs = store.s[x]! * ratio;
      const gap = xs - store.length[x]! - sp;
      if (gap >= range) break;
      if (x === slot || xs + minGap <= sp - len || (behindOnly && xs > sp) || !this.ghosting(x, t) || this.offsetTo[x] !== u) continue;
      if (this.intrusion(x) <= Math.min(spacing, this.offsetWidth[x]!) - c.junctionBodyWidth - GHOST_MARGIN) continue;
      if (gap < minGap) return true;
      const closing = store.v[slot]! - store.v[x]!;
      if (closing > 0 && (closing * closing) / (2 * bSafe) > gap - minGap) return true;
    }
    return false;
  }

  private growOffsets(min: number): void {
    const n = Math.max(min, this.offsetSlope.length * 2);
    const f64 = (a: Float64Array) => {
      const b = new Float64Array(n);
      b.set(a);
      return b;
    };
    this.offsetSlope = f64(this.offsetSlope);
    this.offsetRate = f64(this.offsetRate);
    this.offsetWidth = f64(this.offsetWidth);
    const from = new Int32Array(n).fill(-1);
    from.set(this.offsetFrom);
    this.offsetFrom = from;
    const to = new Int32Array(n);
    to.set(this.offsetTo);
    this.offsetTo = to;
  }

  /** 换到相邻车道 t 的 sp 处（evaluate 算出的投影弧长）；目标车道上的后车下一次找前车时就会看到这辆车。 */
  private execute(v: number, e: number, t: number): void {
    const { g, store, lists, config: c } = this.st;
    // 横向偏移向右为正：换到左侧车道后，显示位置先留在新车道中心的右侧，再逐渐移过去。偏移取变道前后画面上车身中心的
    // 横向距离（上一次变道没衰减完的偏移也在里面），显示位置不跳。不用车道中点处的中心距：匝道弯道、渐变段里两者差 0.5 m 以上，
    // 画面上一步横移（M5-P174）
    const len = store.length[v]!;
    const before = bodyCenter(g, e, store.s[v]!, len, store.lateralOffset[v]!);
    const bx = before.x;
    const by = before.y;
    const after = bodyCenter(g, t, this.sp, len, 0);
    const off = (bx - after.x) * after.ny - (by - after.y) * after.nx;
    const w = this.neighbors.spacing(e, t);
    lists.remove(store, v);
    store.s[v] = this.sp;
    lists.insert(store, v, t);
    store.laneChangeCooldown[v] = c.laneChangeCooldown;
    store.lateralOffset[v] = off;
    if (v >= this.offsetSlope.length) this.growOffsets(v + 1);
    this.offsetSlope[v] = Math.abs(off) / c.laneChangeOffsetDistance;
    this.offsetRate[v] = Math.abs(off) / c.laneChangeOffsetTime;
    this.offsetFrom[v] = e;
    this.offsetTo[v] = t;
    this.offsetWidth[v] = w;
    recordLeftLeader(this.st, this.neighbors, v);
    if (v < this.swapTarget.length) this.swapTarget[v] = -1;
    // 路口的登记、停车点都按所在车道算，换了车道后清掉，本步的路口登记按新车道重新判定
    if (store.junctionEdge[v] !== -1) {
      this.st.junctions.holds.drop(v);
      // 在掉头段车道边之前那一段上登记的车，停车点在原车道的掉头段车道边上
      if (store.stopEdge[v] === e || store.stopEdge[v] === g.edgeInLane[store.junctionEdge[v]!]) store.stopEdge[v] = -1;
      store.junctionEdge[v] = -1;
      store.junctionState[v] = J_NONE;
      store.conflictWait[v] = 0;
      store.flags[v]! &= ~(FLAG_JUNCTION_REQUEST | FLAG_JUNCTION_FORCED);
    }
    this.changes++;
  }
}

const center = { x: 0, y: 0, nx: 1, ny: 0 };

/**
 * 车头在边 e 弧长 s 处、车长 len、横向偏移 off 的车画面上的车身中心（与 snapshotWriter.ts 相同：车头、车尾两点的中点加偏移乘
 * 右侧法向；变道时车身在边上，车尾不用找前驱边），以及车尾指向车头的水平单位向量（nx, ny）。结果写在共用对象上。
 */
function bodyCenter(g: LaneGraph, e: number, s: number, len: number, off: number): typeof center {
  const f = pointAt(g, e, s);
  const r = pointAt(g, e, s - len);
  const d = Math.hypot(f.x - r.x, f.y - r.y);
  center.nx = d > 0 ? (f.x - r.x) / d : 1;
  center.ny = d > 0 ? (f.y - r.y) / d : 0;
  center.x = (f.x + r.x) / 2 + off * center.ny;
  center.y = (f.y + r.y) / 2 - off * center.nx;
  return center;
}

/** 在 time 秒内把横向偏移多出的 excess 米走完需要的横向速度（m/s）；不需要时为 0。 */
function needed(excess: number, time: number, dt: number): number {
  return excess > 0 && time !== Infinity ? excess / Math.max(time, dt) : 0;
}

function horizontalDistance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 间距 gap（米）、以 closing（m/s）接近、接近的一方再以加速度 a 加速时，多久（秒）间距减到 0；gap ≤ 0 时为 0。 */
function catchUp(gap: number, closing: number, a: number): number {
  if (gap <= 0) return 0;
  return (Math.sqrt(closing * closing + 2 * a * gap) - closing) / a;
}

/** 主线车道：快速路、高速公路等级的车道边里，去掉附加车道（ramp/rampMerge.ts 的 auxLanes）。 */
function mainlineLanes(st: EngineState): Uint8Array {
  const g = st.g;
  const aux = auxLanes(g);
  const out = new Uint8Array(g.laneEdgeCount);
  for (let e = 0; e < g.laneEdgeCount; e++) if ((g.edgeClassRank[e] === ROAD_CLASS_RANK.expressway || g.edgeClassRank[e] === ROAD_CLASS_RANK.highway) && aux[e] === 0) out[e] = 1;
  return out;
}

/**
 * 主线车道数增减时收掉的车道满宽延续成的减速车道：从主线车道沿零长度直连往下游走到的附加车道（LaneChanger.droppedMain），
 * 上面的车换到主线车道时按主线车道上的车处理。没有主线车道数增减的路网里结果全是 0。
 */
function droppedMainLanes(st: EngineState, mainline: Uint8Array): Uint8Array {
  const g = st.g;
  const out = new Uint8Array(g.laneEdgeCount);
  const stack: number[] = [];
  for (let e = 0; e < g.laneEdgeCount; e++) if (mainline[e] === 1) stack.push(e);
  while (stack.length > 0) {
    const e = stack.pop()!;
    for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
      const n = g.succ[k]!;
      if (n < g.laneEdgeCount && g.edgeKind[n] === EDGE_LANE && g.edgeAux[n] === 1 && mainline[n] === 0 && out[n] === 0) {
        out[n] = 1;
        stack.push(n);
      }
    }
  }
  return out;
}

/**
 * 交织段的车道：ramp 为 true 时是匝道等级（父匝道交织段），否则是其余等级（快速路主线交织段）上两侧都能换道的附加车道
 * （贯通的辅助车道；减速车道外侧没有相邻车道，加速车道朝主线一侧的相邻车道不能换入），加上与它双向相邻的车道
 * （右侧附加车道是左邻，左侧附加车道是右邻）。没有时返回 null。
 */
function weaveLanes(st: EngineState, ramp: boolean): Uint8Array | null {
  const g = st.g;
  let out: Uint8Array | null = null;
  for (let e = 0; e < g.laneEdgeCount; e++) {
    if (g.edgeKind[e] !== EDGE_LANE || g.edgeAux[e] !== 1 || (g.edgeClassRank[e] === ROAD_CLASS_RANK.ramp) !== ramp) continue;
    const l = g.edgeLeft[e]!;
    const r = g.edgeRight[e]!;
    const twoWayLeft = l !== -1 && g.edgeRight[l] === e;
    const twoWayRight = r !== -1 && g.edgeLeft[r] === e;
    if (!twoWayLeft && !twoWayRight) continue;
    out ??= new Uint8Array(g.laneEdgeCount);
    out[e] = 1;
    if (twoWayLeft) out[l] = 1;
    if (twoWayRight) out[r] = 1;
  }
  return out;
}
