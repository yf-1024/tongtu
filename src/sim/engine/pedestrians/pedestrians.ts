import type { LaneGraph } from '../../graph/types';
import { WALK_CROSSWALK } from '../../graph/walkTypes';
import { NO_PERSON, PERSON_FLOATS } from '../../snapshot';
import { STEP_SECONDS } from '../config';
import { canStopBeforeCrosswalk } from '../junction/crosswalkYield';
import { claimCommitted, earliestTime, latestTime } from '../junction/rules';
import type { Random } from '../random';
import type { SignalController } from '../signals/controller';
import type { EngineState } from '../state';
import { ArrivalQueue } from './arrivalQueue';

// 人行横道上过街的人（docs/modules/pedestrians.md）：每条横道上的过街时刻序列。
// - 到达有两种来源：没有步行出行时（poisson 为真）每条横道两个方向各一个泊松到达过程，到达率为流量的一半；
//   有步行出行时（walking/walking.ts）到达的是沿路线走过来的人（arrive），走完横道后记进 finished，由步行出行接着走下一条边。
//   启用的信号路口里有放行相位的横道（SignalController.crosswalkSignal）和无信号路口的斑马线（SignalController.crosswalkZebra）有人。
// - 到达后排队；起步窗口（SignalController.walkOpen）开着时按到达先后起步，绿灯开始的那一步排队的人一起起步；斑马线的窗口一直开着。
//   横道上有已承诺、停不下的车（canStopBeforeCrosswalk）正要驶过这个人要走的位置时，这个人等它过去再起步（vehicleBlocks）。
//   被停在横道带上的车连续挡住 AROUND_PARKED_AFTER 秒以上时，从车后绕过去起步（提案第 5 节防死锁），计"绕车过街"。
// - 有步行出行时按排起步：每个方向一排最多 ⌊宽 ÷ START_ROW_SPACING⌋ 人，同一方向相邻两排相隔 ROW_INTERVAL 秒；起步人数受起步额度限制，
//   两个方向共用。信号横道的额度按一次行人绿灯算（宽 × START_RATE_PER_M × 绿灯时长），绿灯开头排队的人一排排连着起步；
//   斑马线没有一次绿灯，额度按宽 × START_RATE_PER_M 每秒恢复、上限一排。排队的人在行人绿灯（不含绿闪）期间都能起步，
//   不只在起步窗口里（实施条例第三十九条：绿灯亮时准许行人通过），晚起步的人在行人红灯后走完，车辆让行。泊松到达时不变。
// - 起步后按本人的步速（Walker.speed）匀速走完横道，位置 = (t − 起步时刻) × 步速，从这个方向的起点量起。步行出行的人用自己的自由步速，
//   泊松到达的人到达时从行人自己的随机序列按同一分布抽。信号配时和起步窗口仍按设计步速 WALK_SPEED，保证窗口内起步的人（含慢的人）在绿闪结束前走得完。
// 车辆让行只读这份序列（occupied）；画面用 writePeople 把同一份序列写进快照。

/** 行人设计步速（m/s），GB 50647-2011 第 3.5.7 条。只用于信号配时和起步窗口，模拟里每个人按自己的步速走。 */
export const WALK_SPEED = 1.0;
/** 每人的步速（m/s）在这个范围内均匀抽：CJJ 37 表 4.5.2 一级服务水平 > 1.1 m/s。人行道上和过横道用同一个速度。 */
export const PERSON_SPEED_MIN = 1.1;
export const PERSON_SPEED_MAX = 1.5;
/**
 * 横道起步率（人/(s·m)，按横道宽）：CJJ 37-2012（2016 年版）表 4.5.1 人行横道设计通行能力 2000～2400 人/(h绿·m) 取中值约 2200。
 * 信号横道一次行人绿灯的起步额度 = 宽 × 它 × 绿灯秒数；斑马线的额度按它恢复。起步一人用掉 1。
 */
export const START_RATE_PER_M = 0.6;
/** 并肩起步的人的横向间距（米），表 4.5.2 三级服务水平 0.7～0.8 m：一排并肩起步的人数 = ⌊宽 ÷ 它⌋。 */
export const START_ROW_SPACING = 0.75;
/** 同一方向相邻两排起步相隔的秒数：前后约隔一个人距（按 WALK_SPEED 0.8 m），取步长的整数倍。 */
export const ROW_INTERVAL = 0.8;
/**
 * 被停在横道带上的车连续挡住这么多秒后从车后起步。停着的车多是出口排队溢回，可能停几百秒；现实中行人几乎马上绕过车头车尾。
 * 取 3 s：示例城市（步行倍数 2）实测，20 s 时绿灯后最长 21.6 s 才有人起步，3 s 时不超过约 4 s，
 * 路口里为行人停车的车·秒增约 15%，车辆完成数持平（M5-P234）。不区分是哪一辆：排队溢回时常有两辆车同时压在横道带上。
 */
export const AROUND_PARKED_AFTER = 3;
/**
 * 斑马线上车和行人轮流放行（只在有步行出行时）：一辆车在横道前为行人连续静止这么多秒后，新到的人暂停起步，横道上已有的人走完后放车。
 * 道路交通安全法第四十七条只要求车让"正在通过"的行人，不要求让一直有人在到达的整条横道；30 s 约为一个信号周期，行人等一次可接受。
 */
export const VEHICLE_WAIT_LIMIT = 30;
/** 放车阶段里没有车被横道上的人挡住后最长这么多秒：约 15 s 能放过一队车（饱和流量约 0.5 辆/s），之后回到行人阶段。 */
export const RELEASE_LIMIT = 15;
/** 停止线前这么远（m）以内还有没驶过横道的车，算车队没走完。 */
const QUEUE_REACH = 15;
/** 车队走完后再保持放车阶段的秒数，防止队尾的车刚起步就被新到的人挡住。 */
const QUEUE_EMPTY_HOLD = 1.5;
/** 同一辆车为行人静止的报告断开超过这么多秒，算它已经走了。 */
const REPORT_GAP = 1.5;

/** 一个过街的人。dir 0 从横道 x = 0 一端走向 x = 横道长度一端（x 的量法见 core/geometry/crossingBands.ts 的 ConnectionCrossing），dir 1 相反。 */
export interface Walker {
  readonly dir: 0 | 1;
  /** 步行出行的人的编号（walking/walking.ts）；泊松到达的人为 -1。 */
  readonly person: number;
  /** 本人过横道的步速（m/s）。 */
  readonly speed: number;
  /** 到达横道端的时刻（模拟秒）。 */
  readonly arrive: number;
  /** 起步时刻；还在等时为 Infinity。 */
  start: number;
}

/** 一条横道上的人：在走的按起步时刻先后排列，在等的按到达先后排列。 */
export interface CrosswalkPeople {
  readonly walking: Walker[];
  readonly waiting: Walker[];
  /** walking 里最早走完的时刻的下界（比它早时这一步没有人走完，不用逐个检查）；没有人在走为 Infinity。 */
  walkEnd: number;
  /** 上次更新 walkEnd 时 walking 的人数；人数不同说明有人被直接加进了 walking（测试里这样布置），要重新检查。 */
  walkCount: number;
  /**
   * 两个方向下一个人到达的时刻。泊松到达时是下一次到达；步行出行时是 incoming 里最早的时刻，没有为 Infinity。
   * 车辆让行按它预判马上要到的人（occupied）。
   */
  readonly next: [number, number];
  /** 步行出行：两个方向正走向这条横道、已知到达时刻的人的到达时刻，升序（Pedestrians.announce）。 */
  readonly incoming: [number[], number[]];
  /** 路口信息显示的统计；流量变了（换图时）重新计。 */
  stats: CrosswalkStats;
  /**
   * 起步额度（人）；只在有步行出行时用。信号横道：这次行人绿灯（开始时刻 allowTime）已起步的人数；
   * 斑马线：剩余额度，allowTime 是它对应的时刻。
   */
  allow: number;
  allowTime: number;
  /** 两个方向下一排最早能起步的时刻。 */
  readonly rowAt: [number, number];
  /** 两个方向：停在横道带上的车开始连续挡住起步的时刻；没有挡住为 NaN。 */
  readonly parkedSince: [number, number];
  /** 上一次处理时能起步（startOpen）、还有人没起步：不能起步时计一次"没放完"。 */
  leftOpen: boolean;
  /** 斑马线的放车阶段：在等的人不起步，横道上的人走完后车通行（Pedestrians.updateGiveWay）。 */
  giveWay: boolean;
  /** 上一次放车阶段结束的时刻；下一次放车至少再等 VEHICLE_WAIT_LIMIT。 */
  giveWayEnd: number;
  /** 放车阶段里：开始的时刻或最近一次有静止的车被横道上的人挡住的时刻（取晚的）、队尾没有车的起始时刻（没有为 NaN）。 */
  releaseFrom: number;
  emptySince: number;
  /** 正为这条横道上的行人静止的车（车辆编号 → 报告）。 */
  readonly waits: Map<number, VehicleWait>;
  /** 放车阶段一起放车的横道（含自己，车辆编号的车要经过的斑马线）；不在放车阶段为空。 */
  group: number[];
}

/** 一辆车为行人静止的报告：开始静止的时刻、最近一次报告的时刻，以及它的连接边和车尾位置（确定一起放车的横道）。 */
interface VehicleWait {
  since: number;
  seen: number;
  conn: number;
  tail: number;
}

/** 一条横道累计的统计。 */
export interface CrosswalkStats {
  /** 统计时的过街流量（人/h）。 */
  readonly flow: number;
  /** 起步过街的人数、他们在横道端等待的总秒数。 */
  crossed: number;
  waited: number;
  /** 最长等待（秒）、起步窗口结束时还有人没起步的次数。 */
  maxWait: number;
  leftovers: number;
}

/** 选中路口一条横道的统计（Simulation.crosswalkStats），横道用节点 id + 横穿的臂标识。 */
export interface CrosswalkReading {
  readonly segmentId: number;
  readonly end: 'start' | 'end';
  readonly crossed: number;
  /** 平均等待（秒）；还没有人过街时为 null。 */
  readonly averageWait: number | null;
  /** 最长等待（秒）。 */
  readonly maxWait: number;
  /** 起步窗口结束时还有人没起步的次数。 */
  readonly leftovers: number;
}

export class Pedestrians {
  /** 每条横道（车道图的横道编号）上的人；没有行人的横道为 null。 */
  readonly people: (CrosswalkPeople | null)[];
  /** 累计：起步过街的人数、他们在横道端等待的总秒数。 */
  crossings = 0;
  waitSum = 0;
  /** 累计：横道端排队人数的最大值、起步窗口结束时还有人没起步的次数。 */
  maxQueue = 0;
  leftovers = 0;
  /** 累计：绕过停在横道带上的车起步的人数。 */
  aroundParked = 0;
  /** 累计：斑马线进入放车阶段的次数。 */
  giveWays = 0;
  /** 每条横道一排起步的人数（斑马线的额度上限）和起步率（人/s）；步行网络里没有这条横道时为 0（不限）。 */
  private readonly allowMax: Float64Array;
  private readonly allowRate: Float64Array;
  /** 每条横道被哪些"连接边穿过横道"（LaneGraph 的 crossing*）穿过：walkCrossings[walkCrossingStart[w]] …。 */
  private readonly walkCrossingStart: Uint32Array;
  private readonly walkCrossings: Int32Array;
  /** 每个"连接边穿过横道"所在的连接边。 */
  private readonly crossingEdge: Int32Array;
  /** 到达是否按泊松过程生成；有步行出行时为假（Simulation.setWalkMultiplier）。 */
  private poisson: boolean;
  /** 泊松到达时的更新名单（update）：有人的横道、空闲横道按下一个到达时刻排的队，scanAll 为真时下一次逐条检查。 */
  private readonly activeList: number[] = [];
  private readonly idleQueue = new ArrivalQueue();
  private readonly due: number[] = [];
  private scanAll = true;
  /** updateCrosswalk 起步判定用的临时数组（两个方向），复用以免每步分配。 */
  private readonly rowTmp = [0, 0];
  private readonly wentTmp = [0, 0];
  private readonly blockedTmp = [false, false];
  /** 本步走完横道的步行出行的人：每两个数一组，人的编号、走完的时刻。由步行出行取走后清空。 */
  readonly finished: number[] = [];

  /**
   * rng 是行人自己的随机数序列（与车辆、出行的序列分开）；old 是换图前的行人（graphChange.ts），按横道的标识（节点 id + 横穿的臂）
   * 接过旧横道上的人和下一个到达时刻，其余横道在第一次 update 时抽第一个到达。
   */
  constructor(
    private readonly g: LaneGraph,
    private readonly signals: SignalController,
    readonly rng: Random,
    old: Pedestrians | null = null,
    poisson = true,
  ) {
    this.poisson = poisson;
    const key = (x: LaneGraph, w: number) => `${x.crosswalkNode[w]}:${x.crosswalkSegment[w]}:${x.crosswalkEnd[w]}:${x.crosswalkLeg[w]}`;
    const byKey = new Map<string, CrosswalkPeople>();
    old?.people.forEach((p, w) => {
      if (p) byKey.set(key(old.g, w), p);
    });
    if (old) {
      this.crossings = old.crossings;
      this.waitSum = old.waitSum;
      this.maxQueue = old.maxQueue;
      this.leftovers = old.leftovers;
      this.aroundParked = old.aroundParked;
      this.giveWays = old.giveWays;
      this.finished.push(...old.finished);
    }
    this.allowMax = new Float64Array(g.crosswalkCount);
    this.allowRate = new Float64Array(g.crosswalkCount);
    const walk = g.walk;
    if (walk) {
      for (let e = 0; e < walk.edgeCount; e++) {
        if (walk.edgeKind[e] !== WALK_CROSSWALK) continue;
        const w = walk.edgeCrosswalk[e]!;
        const width = walk.edgeWidth[e]!;
        this.allowMax[w] = Math.max(1, Math.floor(width / START_ROW_SPACING));
        this.allowRate[w] = width * START_RATE_PER_M;
      }
    }
    this.crossingEdge = new Int32Array(g.crossingWalk.length);
    const counts = new Uint32Array(g.crosswalkCount + 1);
    for (let e = 0; e < g.edgeCount; e++) {
      for (let i = g.edgeCrossingStart[e]!; i < g.edgeCrossingStart[e + 1]!; i++) {
        this.crossingEdge[i] = e;
        counts[g.crossingWalk[i]! + 1]!++;
      }
    }
    for (let w = 0; w < g.crosswalkCount; w++) counts[w + 1]! += counts[w]!;
    this.walkCrossingStart = counts;
    this.walkCrossings = new Int32Array(g.crossingWalk.length);
    const fill = counts.slice(0, g.crosswalkCount);
    for (let i = 0; i < g.crossingWalk.length; i++) this.walkCrossings[fill[g.crossingWalk[i]!]!++] = i;
    this.people = Array.from({ length: g.crosswalkCount }, (_, w) => {
      // 流量为 0 的横道也建：步行出行的人可以走；泊松到达时它没有人，update 跳过它
      if (signals.crosswalkSignal[w]! < 0 && signals.crosswalkZebra[w] === 0) return null;
      const flow = g.crosswalkFlow[w]!;
      const prev = byKey.get(key(g, w));
      if (prev) {
        if (prev.stats.flow !== flow) prev.stats = newStats(flow);
        // 放车阶段、车辆报告和横道编号、连接边编号都属于旧图；路口改成信号控制后也不再是斑马线
        prev.walkEnd = -Infinity;
        prev.giveWay = false;
        prev.waits.clear();
        prev.group = [];
        return prev;
      }
      // 第一个到达时刻在第一次 update 时抽：换图时新状态的时刻还没接上
      return {
        walking: [],
        waiting: [],
        walkEnd: Infinity,
        walkCount: 0,
        next: poisson ? [NaN, NaN] : [Infinity, Infinity],
        incoming: [[], []],
        stats: newStats(flow),
        allow: signals.crosswalkZebra[w] === 1 ? this.allowMax[w]! : 0,
        allowTime: NaN,
        rowAt: [-Infinity, -Infinity],
        parkedSince: [NaN, NaN],
        leftOpen: false,
        giveWay: false,
        giveWayEnd: -Infinity,
        releaseFrom: NaN,
        emptySince: NaN,
        waits: new Map(),
        group: [],
      };
    });
  }

  /** 横道 w 一个方向的平均到达间隔（秒）。 */
  private meanGap(w: number): number {
    return 7200 / this.g.crosswalkFlow[w]!;
  }

  /** 是否按泊松过程生成到达。 */
  get poissonArrivals(): boolean {
    return this.poisson;
  }

  /**
   * 切换到达的来源（步行倍数在 0 和大于 0 之间变化时）。改成泊松时下一个到达在下一次 update 时重新抽；
   * 改成步行出行时下一个到达取已知要到的人。已经在横道上的人照常走完。
   */
  setPoisson(on: boolean): void {
    if (on === this.poisson) return;
    this.poisson = on;
    this.scanAll = true;
    for (const p of this.people) {
      if (!p) continue;
      for (let d = 0; d < 2; d++) p.next[d] = on ? NaN : (p.incoming[d]![0] ?? Infinity);
      if (on) {
        p.giveWay = false;
        p.waits.clear();
        p.group = [];
      }
    }
  }

  /**
   * 车辆 vehicle（编号）在连接边 conn 上、车尾在 tail（米，从连接边起点量），正为横道 w 上的人静止了 waited 秒
   * （路口判定调用，只在车慢于 waitSpeed 时报）。车辆的起算时刻取它自己的静止时间，但不早于这条横道上一次放车阶段结束。
   */
  noteVehicleWait(w: number, vehicle: number, waited: number, t: number, conn: number, tail: number): void {
    const p = this.people[w];
    if (!p || this.poisson || this.signals.crosswalkZebra[w] !== 1) return;
    if (p.giveWay) {
      for (const v of p.group) this.people[v]!.releaseFrom = t;
      return;
    }
    const x = p.waits.get(vehicle);
    if (x && t - x.seen <= REPORT_GAP) {
      x.seen = t;
      x.tail = tail;
      return;
    }
    p.waits.set(vehicle, { since: Math.max(t - waited, p.giveWayEnd), seen: t, conn, tail });
  }

  /**
   * 斑马线的放车阶段：静止且被这条横道上的人挡住的车，静止累计满 VEHICLE_WAIT_LIMIT 后开始，这辆车还要经过的斑马线（进口和出口横道）一起开始，
   * 否则车过了进口横道又被出口横道上连续的人挡住。组内没有车被人挡住后（已在横道上的人走过车的路径）计 RELEASE_LIMIT，
   * 车队走完（停止线前 QUEUE_REACH 以内没有车）QUEUE_EMPTY_HOLD 秒或放车满 RELEASE_LIMIT 就回到行人阶段。
   */
  private updateGiveWay(st: EngineState, w: number, p: CrosswalkPeople, t: number): void {
    if (!p.giveWay) {
      if (p.waits.size === 0) return;
      for (const [id, x] of p.waits) {
        if (t - x.seen > REPORT_GAP) p.waits.delete(id);
        else if (t - x.since >= VEHICLE_WAIT_LIMIT) {
          this.startGiveWay(w, x, t);
          return;
        }
      }
      return;
    }
    if (this.vehiclesQueued(st, w)) p.emptySince = NaN;
    else if (Number.isNaN(p.emptySince)) p.emptySince = t;
    if (t - p.releaseFrom >= RELEASE_LIMIT || t - p.emptySince >= QUEUE_EMPTY_HOLD) {
      p.giveWay = false;
      p.giveWayEnd = t;
      p.waits.clear();
      p.group = [];
    }
  }

  /** 这辆车（报告 x）还要经过的斑马线一起进入放车阶段。 */
  private startGiveWay(w: number, x: VehicleWait, t: number): void {
    const { g } = this;
    const group = [w];
    for (let i = g.edgeCrossingStart[x.conn]!; i < g.edgeCrossingStart[x.conn + 1]!; i++) {
      const v = g.crossingWalk[i]!;
      if (v !== w && g.crossingSOut[i]! > x.tail && this.signals.crosswalkZebra[v] === 1 && this.people[v]) group.push(v);
    }
    for (const v of group) {
      const q = this.people[v]!;
      if (q.giveWay) continue;
      q.giveWay = true;
      q.group = group;
      q.releaseFrom = t;
      q.emptySince = NaN;
      this.giveWays++;
    }
  }

  /** 横道 w 前（停止线前 QUEUE_REACH 以内到车尾驶出横道带）有没有车。 */
  private vehiclesQueued(st: EngineState, w: number): boolean {
    const { g, store } = st;
    const claims = st.junctions.claims;
    for (let k = this.walkCrossingStart[w]!; k < this.walkCrossingStart[w + 1]!; k++) {
      const conn = this.crossingEdge[this.walkCrossings[k]!]!;
      const sOut = g.crossingSOut[this.walkCrossings[k]!]!;
      for (let q = claims.head[conn]!; q !== -1; q = claims.next[q]!) {
        const pos = claims.pos[q]!;
        if (pos >= -QUEUE_REACH && pos - store.length[claims.vehicle[q]!]! <= sOut) return true;
      }
    }
    return false;
  }

  /** 步行出行的人 person（步速 speed）在 time 到达横道 w 的 dir 方向起点，排进在等的人。他登记的到达由调用方先撤掉（forget）。 */
  arrive(w: number, dir: 0 | 1, time: number, person: number, speed: number): void {
    this.people[w]!.waiting.push({ dir, arrive: time, start: Infinity, person, speed });
    // 泊松到达时更新名单只含有人和到点的横道，从外面加人后下一次逐条检查
    this.scanAll = true;
  }

  /** 步行出行的人预计在 time 到达横道 w 的 dir 方向起点：车辆让行按它预判（next）。 */
  announce(w: number, dir: 0 | 1, time: number): void {
    const p = this.people[w];
    if (!p) return;
    const list = p.incoming[dir];
    let i = list.length;
    while (i > 0 && list[i - 1]! > time) i--;
    list.splice(i, 0, time);
    if (!this.poisson) p.next[dir] = list[0]!;
  }

  /** 去掉 announce 记下的一个到达时刻（人到了、被移除或改了路线）。 */
  forget(w: number, dir: 0 | 1, time: number): void {
    const p = this.people[w];
    if (!p) return;
    const list = p.incoming[dir];
    const i = list.indexOf(time);
    if (i < 0) return;
    list.splice(i, 1);
    if (!this.poisson) p.next[dir] = list[0] ?? Infinity;
  }

  /** 清掉全部 announce 记下的到达时刻（换图后由步行出行重新登记）。 */
  clearIncoming(): void {
    for (const p of this.people) {
      if (!p) continue;
      for (let d = 0; d < 2; d++) {
        p.incoming[d]!.length = 0;
        if (!this.poisson) p.next[d] = Infinity;
      }
    }
  }

  /**
   * 推进到模拟时刻 st.time（信号灯已推进）：生成到达、起步、删掉走完的人，更新感应控制的行人呼叫。
   * 泊松到达时只处理有人的横道和到达时刻已到的横道（空闲横道一步内没有任何状态变化），按横道编号顺序，结果与逐条检查相同；
   * 刚切换到达来源或第一次更新时逐条检查一遍，同时建立这份名单。
   */
  update(st: EngineState): void {
    const t = st.time;
    if (!this.poisson || this.scanAll) {
      for (let w = 0; w < this.people.length; w++) {
        const p = this.people[w];
        if (p) this.updateCrosswalk(st, w, p, t);
      }
      if (this.poisson) this.rebuildSchedule();
      this.scanAll = !this.poisson;
      return;
    }
    const due = this.due;
    due.length = 0;
    for (const w of this.activeList) due.push(w);
    const idle = this.idleQueue;
    while (idle.size > 0 && idle.minKey() <= t) due.push(idle.pop());
    if (due.length === 0) return;
    due.sort((x, y) => x - y);
    this.activeList.length = 0;
    for (const w of due) {
      const p = this.people[w]!;
      this.updateCrosswalk(st, w, p, t);
      this.classify(w, p);
    }
  }

  /** 横道 w 处理完后：有人的留在活动名单，空闲且有到达的按下一个到达时刻排队。 */
  private classify(w: number, p: CrosswalkPeople): void {
    if (p.waiting.length > 0 || p.walking.length > 0) this.activeList.push(w);
    else if (this.g.crosswalkFlow[w]! > 0) this.idleQueue.push(w, Math.min(p.next[0]!, p.next[1]!));
  }

  private rebuildSchedule(): void {
    this.activeList.length = 0;
    this.idleQueue.clear();
    for (let w = 0; w < this.people.length; w++) {
      const p = this.people[w];
      if (p) this.classify(w, p);
    }
  }

  private updateCrosswalk(st: EngineState, w: number, p: CrosswalkPeople, t: number): void {
    const { g, signals, rng } = this;
    if (this.poisson) {
      // 流量为 0 的横道没有泊松到达；没有步行出行留下的人时与没有这条横道一样，不碰信号的行人呼叫
      if (g.crosswalkFlow[w]! <= 0 && p.waiting.length === 0 && p.walking.length === 0) return;
      for (let d = 0; d < 2 && g.crosswalkFlow[w]! > 0; d++) {
        if (Number.isNaN(p.next[d])) p.next[d] = t + rng.exponential(this.meanGap(w));
        while (p.next[d]! <= t) {
          const arrive = p.next[d]!;
          p.next[d] = arrive + rng.exponential(this.meanGap(w));
          p.waiting.push({ dir: d as 0 | 1, arrive, start: Infinity, person: -1, speed: rng.range(PERSON_SPEED_MIN, PERSON_SPEED_MAX) });
        }
      }
    }
    if (!this.poisson && p.waiting.length > this.maxQueue) this.maxQueue = p.waiting.length;
    if (p.waiting.length > 0) signals.restartWalk(w, WALK_SPEED, STEP_SECONDS);
    if (!this.poisson && signals.crosswalkZebra[w] === 1) this.updateGiveWay(st, w, p, t);
    const open = p.waiting.length > 0 && this.startOpen(w, p);
    if (open) {
      // 起步额度和按排起步：有步行出行时才限。步行网络里没有对应横道边的横道额度为 0，泊松阶段留在那里的人要能走完，不限
      const limit = !this.poisson && this.allowRate[w]! > 0;
      const left = limit ? this.startAllowance(p, w, t) : Infinity;
      const row = this.rowTmp;
      row[0] = row[1] = 0;
      if (limit) for (let d = 0; d < 2; d++) row[d] = t >= p.rowAt[d]! - 1e-9 ? this.allowMax[w]! : 0;
      else row[0] = row[1] = Infinity;
      const went = this.wentTmp;
      went[0] = went[1] = 0;
      let kept = 0;
      const blocked = this.blockedTmp;
      blocked[0] = blocked[1] = false;
      for (const x of p.waiting) {
        // 同一方向前面的人被车挡住或这一排满了，后面的人也等；额度用完时两个方向都等
        const free = !blocked[x.dir] && row[x.dir]! > 0 && went[0]! + went[1]! + 1 <= left ? this.vehicleBlocks(st, w, p, x) : BLOCKED;
        if (free !== BLOCKED) {
          this.begin(p, x, t, w);
          if (free === AROUND) this.aroundParked++;
          went[x.dir]!++;
          row[x.dir]!--;
        } else {
          blocked[x.dir] = true;
          p.waiting[kept++] = x;
        }
      }
      p.waiting.length = kept;
      // 一个方向的人都走了，下一批人被挡住时重新计连续挡住的时长
      for (let d = 0; d < 2; d++) if (!blocked[d]) p.parkedSince[d] = NaN;
      if (limit) {
        const used = went[0]! + went[1]!;
        if (this.signals.walkGreenTime(w) === Infinity) p.allow -= used;
        else p.allow += used;
        for (let d = 0; d < 2; d++) if (went[d]! > 0) p.rowAt[d] = t + ROW_INTERVAL;
      }
      p.leftOpen = kept > 0;
    } else if (p.waiting.length > 0) {
      // 不能起步：上一次处理时能起步、有人没走成就计一次没放完
      if (p.leftOpen && !this.poisson) {
        this.leftovers++;
        p.stats.leftovers++;
      }
      p.leftOpen = false;
    } else p.leftOpen = false;
    // 不能起步或没人等时不查车，"连续挡住"从下一次能起步时重新计
    if (!open) p.parkedSince[0] = p.parkedSince[1] = NaN;
    // 各人步速不同，先起步的不一定先走完：逐个检查，走完的移出
    if (p.walkEnd <= t || p.walking.length !== p.walkCount) {
      const len = g.crosswalkLength[w]!;
      let alive = 0;
      let earliest = Infinity;
      for (const x of p.walking) {
        const end = x.start + len / x.speed;
        if (end <= t) {
          if (x.person >= 0) this.finished.push(x.person, end);
        } else {
          p.walking[alive++] = x;
          if (end < earliest) earliest = end;
        }
      }
      p.walking.length = alive;
      p.walkEnd = earliest;
      p.walkCount = alive;
    }
    signals.setPedestrianWaiting(w, p.waiting.length > 0);
  }

  /**
   * 方向 dir 的人现在起步，会不会碰上已承诺、停不下的车（canStopBeforeCrosswalk）（还能停下的车会在横道前让行，不算）；
   * 无信号路口的斑马线还算上已经驶过停止线的车。
   * 车辆位置取上一步的登记（JunctionControl.claims）加一步的行驶距离。
   * 停在横道带上的车按一直占着算；有步行出行时，停着的车连续挡住这个方向 AROUND_PARKED_AFTER 秒以上就不再算它们（从车后绕过去），返回 AROUND。
   */
  private vehicleBlocks(st: EngineState, w: number, p: CrosswalkPeople, who: Walker): typeof FREE | typeof BLOCKED | typeof AROUND {
    const { g, store, config: c } = st;
    const claims = st.junctions.claims;
    const t = st.time;
    const len = g.crosswalkLength[w]!;
    const dir = who.dir;
    const zebra = this.signals.crosswalkZebra[w] === 1;
    let around = false;
    for (let k = this.walkCrossingStart[w]!; k < this.walkCrossingStart[w + 1]!; k++) {
      const i = this.walkCrossings[k]!;
      const conn = this.crossingEdge[i]!;
      const sIn = g.crossingSIn[i]!;
      const sOut = g.crossingSOut[i]!;
      const lo = Math.max(0, g.crossingLo[i]! - c.pedestrianClearance);
      const hi = Math.min(len, g.crossingHi[i]! + c.pedestrianClearance);
      for (let q = claims.head[conn]!; q !== -1; q = claims.next[q]!) {
        if (!claimCommitted(st, claims, q)) continue;
        const y = claims.vehicle[q]!;
        const v = store.v[y]!;
        const pos = claims.pos[q]! + v * STEP_SECONDS;
        const yLen = store.length[y]!;
        if (pos - yLen > sOut) continue;
        // 斑马线上的人还等已经驶过停止线、在路口里的车：这些车停在路口里等人会占住冲突点，把别的进口也堵住
        if (pos < sIn && !(zebra && claims.pos[q]! >= 0) && canStopBeforeCrosswalk(st, sIn - pos, v)) continue;
        const tIn = pos >= sIn ? t : t + earliestTime(st, y, conn, sIn - pos);
        // 停在横道带上的车（多是出口排队溢回）什么时候走估计不了，按一直占着算
        const parked = pos >= sIn && v < c.waitSpeed;
        const tOut = parked ? Infinity : t + latestTime(st, y, conn, sOut + yLen - pos);
        if (!crosses(dir, t, who.speed, lo, hi, len, tIn, tOut)) continue;
        // 泊松到达的人数是估计值（约为实际的 10 倍），不绕车，保持步行倍数为 0 时结果不变
        if (!parked || this.poisson) return BLOCKED;
        if (Number.isNaN(p.parkedSince[dir])) p.parkedSince[dir] = t;
        if (t - p.parkedSince[dir]! < AROUND_PARKED_AFTER) return BLOCKED;
        around = true;
      }
    }
    if (!around) p.parkedSince[dir] = NaN;
    return around ? AROUND : FREE;
  }

  /**
   * 横道 w 此刻还能起步多少人（能起步时调用）。信号横道：这次行人绿灯的额度 = 宽 × START_RATE_PER_M × max(配时的绿灯时长, 已绿的时长)，
   * 减去已起步的人数；绿灯开始时刻变了（新的一次绿灯、感应控制重开）从 0 重新计。
   * 斑马线和每个相位都放行的横道：按宽 × START_RATE_PER_M 每秒恢复，上限一排。
   */
  private startAllowance(p: CrosswalkPeople, w: number, t: number): number {
    const green = this.signals.walkGreenTime(w);
    const rate = this.allowRate[w]!;
    if (green === Infinity) {
      p.allow = Number.isNaN(p.allowTime) ? this.allowMax[w]! : Math.min(this.allowMax[w]!, p.allow + rate * (t - p.allowTime));
      p.allowTime = t;
      return p.allow;
    }
    const from = this.signals.walkGreenStart(w);
    if (p.allowTime !== from) {
      p.allowTime = from;
      p.allow = 0;
    }
    return rate * Math.max(green, t - from + STEP_SECONDS) - p.allow;
  }

  /** 横道 w 此刻能不能起步：起步窗口开着；有步行出行时行人灯绿灯（不含绿闪）也可以；斑马线的放车阶段不能。 */
  private startOpen(w: number, p: CrosswalkPeople): boolean {
    if (p.giveWay) return false;
    return this.signals.walkOpen(w, WALK_SPEED, STEP_SECONDS) || (!this.poisson && this.signals.walkGreenNow(w));
  }

  private begin(p: CrosswalkPeople, x: Walker, t: number, w: number): void {
    x.start = t;
    p.walkEnd = Math.min(p.walkEnd, t + this.g.crosswalkLength[w]! / x.speed);
    p.walking.push(x);
    p.walkCount = p.walking.length;
    this.crossings++;
    this.waitSum += t - x.arrive;
    p.stats.crossed++;
    p.stats.waited += t - x.arrive;
    if (t - x.arrive > p.stats.maxWait) p.stats.maxWait = t - x.arrive;
  }

  /** 横道 w 上此刻有人在走或在等。 */
  hasPeople(w: number): boolean {
    const p = this.people[w];
    return !!p && (p.walking.length > 0 || p.waiting.length > 0);
  }

  /** 横道上过街的人数（在等的和在走的），即快照里的行人记录数。 */
  count(): number {
    let n = 0;
    for (const p of this.people) if (p) n += p.waiting.length + p.walking.length;
    return n;
  }

  /**
   * 把过街的人写进快照的行人记录区（格式见 ../../snapshot.ts），按横道编号，每条横道先在等的、再在走的；返回写入的人数。
   * 时刻写成相对 now 的秒数（Float32 放不下几天的模拟秒的精度）。
   */
  writePeople(f32: Float32Array, u32: Uint32Array, now: number): number {
    const g = this.g;
    let k = 0;
    const put = (w: number, x: Walker) => {
      const o = k * PERSON_FLOATS;
      u32[o] = g.crosswalkNode[w]!;
      u32[o + 1] = g.crosswalkSegment[w]!;
      u32[o + 2] = g.crosswalkEnd[w]! | (x.dir << 1) | (g.crosswalkLeg[w]! << 2);
      f32[o + 3] = x.arrive - now;
      f32[o + 4] = x.start - now;
      f32[o + 7] = x.speed;
      u32[o + 5] = x.person >= 0 ? personLook(x.person) : lookOf(x.arrive, w);
      u32[o + 6] = x.person >= 0 ? x.person : NO_PERSON;
      k++;
    };
    this.people.forEach((p, w) => {
      if (!p) return;
      for (const x of p.waiting) put(w, x);
      for (const x of p.walking) put(w, x);
    });
    return k;
  }

  /** 节点 node 上有行人的横道的统计，按横道编号顺序。 */
  readings(node: number): CrosswalkReading[] {
    const g = this.g;
    const out: CrosswalkReading[] = [];
    for (let w = 0; w < g.crosswalkCount; w++) {
      const p = this.people[w];
      if (!p || g.crosswalkLeg[w]! > 1 || g.crosswalkNode[w] !== node || (this.poisson && g.crosswalkFlow[w]! <= 0 && p.stats.crossed === 0)) continue;
      const { crossed, waited, maxWait, leftovers } = p.stats;
      out.push({
        segmentId: g.crosswalkSegment[w]!,
        end: g.crosswalkEnd[w] === 0 ? 'start' : 'end',
        crossed,
        averageWait: crossed > 0 ? waited / crossed : null,
        maxWait,
        leftovers,
      });
    }
    return out;
  }

  /**
   * 车辆在 [tIn, tOut]（模拟秒）里驶过第 i 个"连接边穿过横道"（LaneGraph 的 crossing*）时，横道上有没有人在它经过的横向区间
   * （两侧各加 clearance 米）里。能起步时（startOpen），在等的人按 now 起步、还没到达的下一个人按到达时刻起步（步速未知，按设计步速 WALK_SPEED）算进去。
   * now 为 Infinity 时只看已经在走的人。
   */
  occupied(i: number, tIn: number, tOut: number, clearance: number, now: number): boolean {
    const g = this.g;
    const w = g.crossingWalk[i]!;
    const p = this.people[w];
    if (!p) return false;
    const len = g.crosswalkLength[w]!;
    const lo = Math.max(0, g.crossingLo[i]! - clearance);
    const hi = Math.min(len, g.crossingHi[i]! + clearance);
    for (const x of p.walking) if (crosses(x.dir, x.start, x.speed, lo, hi, len, tIn, tOut)) return true;
    if (p.waiting.length === 0 && !(p.next[0]! < tOut || p.next[1]! < tOut)) return false;
    if (!this.startOpen(w, p)) return false;
    // 能起步：在等的人（被停不下的车挡着）按现在起步算，下一个到达的人按到达时刻起步算
    for (const x of p.waiting) if (crosses(x.dir, now, x.speed, lo, hi, len, tIn, tOut)) return true;
    for (let d = 0; d < 2; d++) {
      const a = Math.max(p.next[d]!, now);
      if (a < tOut && crosses(d, a, WALK_SPEED, lo, hi, len, tIn, tOut)) return true;
    }
    return false;
  }
}

/** vehicleBlocks 的结果：能起步、被车挡住、绕过停着的车起步。 */
const FREE = 0;
const BLOCKED = 1;
const AROUND = 2;

const lookBits = new Float64Array(1);
const lookWords = new Uint32Array(lookBits.buffer);

/** 泊松到达的人的外观编号：到达时刻（两个方向的到达过程各自独立，同一横道上同一时刻到达两人的概率可以不管）和横道编号的散列。 */
function lookOf(arrive: number, w: number): number {
  lookBits[0] = arrive;
  let h = Math.imul(lookWords[0]! ^ Math.imul(w, 0x9e3779b1), 0x85ebca6b) ^ lookWords[1]!;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** 步行出行的人的外观编号：人的编号的散列，过街前后（人行道记录和横道记录里）相同。 */
export function personLook(id: number): number {
  let h = Math.imul(id ^ 0x5bd1e995, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function newStats(flow: number): CrosswalkStats {
  return { flow, crossed: 0, waited: 0, maxWait: 0, leftovers: 0 };
}

/** 方向 dir、在 start 起步、步速 speed 的人在横向区间 [lo, hi] 里的时段与 [tIn, tOut] 是否重叠。 */
function crosses(dir: number, start: number, speed: number, lo: number, hi: number, len: number, tIn: number, tOut: number): boolean {
  const enter = start + (dir === 0 ? lo : len - hi) / speed;
  const leave = start + (dir === 0 ? hi : len - lo) / speed;
  return enter < tOut && leave > tIn;
}
