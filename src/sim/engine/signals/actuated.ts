import { movementLight } from '../../../core/geometry/signalState';
import type { JunctionMovement } from '../../../core/geometry/types';
import { type SignalGap, actuatedMinGreen, planGap } from '../../../core/network/signals';
import type { SignalPlan } from '../../../core/network/types';
import { EDGE_CONNECTION, type LaneGraph } from '../../graph/types';
import type { EdgeLists } from '../edgeLists';
import { travelTime, zoneUpstream } from '../junction/rules';
import type { Navigator } from '../navigator';
import { FLAG_ZONE, type VehicleStore } from '../vehicles';

// 感应控制（docs/modules/junction-signals.md"感应控制"）：
// - 请求：进口车道上停止线前 DETECT_RANGE 米内有车，它要走的连接边所属的流向就"有请求"，这个流向亮绿灯的相位都有请求；
//   不受灯控的右转呼叫同一进口其他流向亮绿灯的相位（见 callOf）。横道上有行人在等时呼叫横道放行的相位，
//   否则没有车来的方向一直不亮灯，行人一直等。
// - 绿灯至少 minGreen；之后这个相位的流向里有行驶中的车 EXTEND_TIME 秒内会到达停止线（按最大加速度估计）就延长，绿灯最长 green；
//   断开（或到了最长）就经黄灯、全红切到下一个有请求的相位（按相位顺序往后找，没有请求的相位跳过）。
//   "有请求"只算当前相位不放行的流向的请求：本相位已经亮绿灯的流向不需要切换就能走（丁字路口主路直行同时在两个相位里）。
//   别的相位都没有这样的请求时不切换，继续亮绿灯；任何相位都没有请求时回到第一个相位亮绿灯。
// - 不用相位差。状态（相位、阶段、阶段开始时刻、绿灯开始时刻）在模拟里推进，换图时按节点 id 继承。
// 只看紧接着停止线的那条进口车道边：进口车道短于 DETECT_RANGE 时，上游车道上的车不算请求。
// 已驶入待转区、直行待行区（holds.ts 的 FLAG_ZONE）的车也是它的流向的请求：它已经离开进口车道，不算的话待行区里的车
// 后面没有同流向的车时，它的相位没有请求、被跳过，车停在待行区里等到下一辆同流向的车来。

/** 有请求的范围：停止线前多少米（米）。 */
export const DETECT_RANGE = 40;
/** 延长绿灯：这个相位的流向里有车在多少秒内会到达停止线。 */
export const EXTEND_TIME = 3;
/** 阶段时长比较时的容差（秒）：模拟时间按 0.1 s 累加，有浮点误差。 */
const EPS = 1e-6;

/** 阶段，取值与 controller.ts 的 STAGE_* 相同。 */
export const A_GREEN = 0;
export const A_YELLOW = 1;
export const A_ALL_RED = 2;

/** 判断请求、到达要用的车辆状态（EngineState 的一部分）。 */
export interface Sensors {
  readonly store: VehicleStore;
  readonly lists: EdgeLists;
  readonly nav: Navigator;
  readonly config: { readonly waitSpeed: number };
}

/** 一个感应控制路口的检测器和状态。 */
export class ActuatedJunction {
  phase = 0;
  stage = A_GREEN;
  stageStart: number;
  greenStart: number;
  /** 进口车道边（只含接出受控连接边的车道）。 */
  private readonly lanes: number[] = [];
  /** 有待行区（edgeWaitStop）的受控连接边。 */
  private readonly zoneEdges: number[] = [];
  /** 每个流向（本路口的序号）亮绿灯的相位；不受灯控的为空。 */
  private readonly phasesOf: number[][];
  /**
   * 每个流向有请求时呼叫的相位：受控流向是它亮绿灯的相位；不受灯控的流向（不受灯控的右转）是同一进口其他流向亮绿灯的相位。
   * 不受灯控的右转要让主路车流，主路一直有车、别的相位又没有请求时绿灯会一直延长下去，右转车等不到空档：
   * mixedClass 每分钟 90 次、种子 1，支路停止线前最长静止 159 s（周期 43 s）。它呼叫本进口的相位，主路才会停下。
   */
  private readonly callOf: number[][];
  private readonly minGreen: number[];
  /**
   * 没有流向的相位（行人专用相位，pedestrianSignal.ts 的 crosswalkReleased）：没有车辆请求，按一直有行人请求处理，
   * 否则没有横道呼叫它时永远被跳过；每个周期都放行。
   */
  private readonly walkOnly: boolean[];
  private readonly maxGreen: number[];
  /** 每个流向是否有请求；流向之后是每条横道（行人呼叫）。 */
  private readonly gap: SignalGap;
  private readonly request: Uint8Array;
  /** 本路口每条横道有没有行人在等（pedestrians/pedestrians.ts 每步写入），detect 时作为呼叫它放行的相位的请求。 */
  readonly pedestrianWaiting: Uint8Array;
  /** 每条横道有没有自行车在停止线前等着沿它掉头（detect 时算），和行人一样呼叫放行这条横道的相位。 */
  readonly bikeWaiting: Uint8Array;
  /** 每个相位：放行的流向里有没有车 EXTEND_TIME 内到达。 */
  private readonly arriving: Uint8Array;

  constructor(
    private readonly g: LaneGraph,
    /** 本路口第一个流向在全图流向表里的编号。 */
    private readonly base: number,
    plan: SignalPlan,
    movements: readonly JunctionMovement[],
    t: number,
    /** 是否模拟行人（SimConfig.pedestrians）。 */
    pedestrians = false,
    /** 本路口每条横道放行的相位（行人在等时呼叫它们）；没有行人时为空。 */
    walkPhases: readonly (readonly number[])[] = [],
    /** 行人专用相位只在有行人呼叫时放行（路段按钮横道）。 */
    walkOnCall = false,
    /** 自行车沿横道掉头的连接边 → 本路口横道的序号（walkPhases 里的下标），不是本路口的横道为 -1。 */
    private readonly rideWalk: (conn: number) => number = () => -1,
  ) {
    this.gap = planGap(plan);
    this.stageStart = t;
    this.greenStart = t;
    const n = plan.phases.length;
    this.phasesOf = movements.map((m) => {
      const out: number[] = [];
      for (let p = 0; p < n; p++) if (movementLight(movements, plan, { phase: p, stage: 'green', elapsed: 0 }, m) === 'green') out.push(p);
      return out;
    });
    this.callOf = movements.map((m, k) => {
      if (this.phasesOf[k]!.length > 0) return this.phasesOf[k]!;
      const out = new Set<number>();
      movements.forEach((x, i) => {
        if (x.from === m.from) for (const p of this.phasesOf[i]!) out.add(p);
      });
      return [...out].sort((a, b) => a - b);
    });
    for (const w of walkPhases) this.callOf.push([...w]);
    this.pedestrianWaiting = new Uint8Array(walkPhases.length);
    this.bikeWaiting = new Uint8Array(walkPhases.length);
    this.maxGreen = plan.phases.map((p) => p.green);
    // 不模拟行人时空相位按没有行人的规则处理（没有请求，被跳过）
    this.walkOnly = plan.phases.map((p) => pedestrians && !walkOnCall && p.movements.length === 0);
    this.minGreen = plan.phases.map(actuatedMinGreen);
    this.request = new Uint8Array(this.callOf.length);
    this.arriving = new Uint8Array(n);
    const seen = new Set<number>();
    for (let e = g.laneEdgeCount; e < g.edgeCount; e++) {
      // 自行车沿横道掉头的连接边没有流向，但它的进口车道上等着的自行车要呼叫横道
      if (this.rideWalk(e) >= 0 && !seen.has(g.edgeInLane[e]!)) {
        seen.add(g.edgeInLane[e]!);
        this.lanes.push(g.edgeInLane[e]!);
      }
      const m = g.edgeMovement[e]!;
      if (g.edgeKind[e] !== EDGE_CONNECTION || m < base || m >= base + movements.length) continue;
      const lane = g.edgeInLane[e]!;
      if (this.callOf[m - base]!.length > 0 && !seen.has(lane)) {
        seen.add(lane);
        this.lanes.push(lane);
      }
      if (this.phasesOf[m - base]!.length > 0 && g.edgeWaitStop[e]! > 0) this.zoneEdges.push(e);
    }
    this.lanes.sort((a, b) => a - b);
  }

  /** 相位 p 的最短绿灯（秒）。 */
  minGreenOf(p: number): number {
    return this.minGreen[p]!;
  }

  /** 从第一个相位的绿灯重新开始。 */
  reset(t: number): void {
    this.phase = 0;
    this.stage = A_GREEN;
    this.stageStart = t;
    this.greenStart = t;
  }

  /** 换图时继承旧状态；新方案只有 phaseCount 个相位，旧的当前相位已不存在时从第一个相位重新开始。 */
  copyFrom(prev: ActuatedJunction, phaseCount: number, t: number): void {
    if (prev.phase >= phaseCount) {
      this.reset(t);
      return;
    }
    this.phase = prev.phase;
    this.stage = prev.stage;
    this.stageStart = prev.stageStart;
    this.greenStart = prev.greenStart;
  }

  /** 推进到模拟时刻 t，返回相位或阶段是否变了。 */
  update(t: number, s: Sensors): boolean {
    if (this.stage === A_YELLOW) {
      if (t - this.stageStart < this.gap.yellow - EPS) return false;
      this.stage = A_ALL_RED;
      this.stageStart = t;
      return true;
    }
    if (this.stage === A_ALL_RED) {
      if (t - this.stageStart < this.gap.allRed - EPS) return false;
      this.detect(s);
      let next = this.nextWanted(this.phase);
      if (next < 0) next = this.nextAny(this.phase);
      this.phase = next < 0 ? 0 : next;
      this.stage = A_GREEN;
      this.stageStart = t;
      this.greenStart = t;
      return true;
    }
    const green = t - this.greenStart;
    if (green < this.minGreen[this.phase]! - EPS) return false;
    this.detect(s);
    if (this.arriving[this.phase] === 1 && green < this.maxGreen[this.phase]! - EPS) return false;
    // 别的相位没有要放行的请求：还有任何请求（都是本相位放行的），或者已经在第一个相位时，继续亮绿灯
    if (this.nextWanted(this.phase) < 0 && (this.nextAny(this.phase) >= 0 || this.phase === 0)) return false;
    this.stage = A_YELLOW;
    this.stageStart = t;
    return true;
  }

  /**
   * 当前相位放行的横道上有人在等、起步窗口已过时调用：别的相位没有要放行的请求（相位会一直亮绿灯）时，从 t 起重新计绿灯，
   * 最短绿灯重新保证，这些人才能起步；否则他们的呼叫落在当前相位上，nextWanted 不认，要等别的方向来车。
   * 只在最短绿灯过后判断：之前 update 不检测，request 还是上一个相位的。返回是否重新计了。
   */
  restartGreen(t: number): boolean {
    if (this.stage !== A_GREEN || t - this.greenStart < this.minGreen[this.phase]! - EPS || this.nextWanted(this.phase) >= 0) return false;
    this.greenStart = t;
    return true;
  }

  /** 从相位 from 往后数（不含 from）第一个行人专用相位、或能放行"有请求、在 from 里不亮绿灯"的流向的相位；没有返回 -1。 */
  private nextWanted(from: number): number {
    const n = this.arriving.length;
    for (let k = 1; k < n; k++) {
      const p = (from + k) % n;
      if (this.walkOnly[p]) return p;
      for (let m = 0; m < this.request.length; m++) {
        if (this.request[m] === 1 && this.greenIn(m, p) && !this.greenIn(m, from)) return p;
      }
    }
    return -1;
  }

  /** 从相位 from 往后数（最后是 from 自己）第一个放行有请求的流向的相位；没有返回 -1。 */
  private nextAny(from: number): number {
    const n = this.arriving.length;
    for (let k = 1; k <= n; k++) {
      const p = (from + k) % n;
      for (let m = 0; m < this.request.length; m++) if (this.request[m] === 1 && this.greenIn(m, p)) return p;
    }
    return -1;
  }

  /** 流向 m 的请求能不能在相位 p 里得到放行（不受灯控的流向按它呼叫的相位算）。 */
  private greenIn(m: number, p: number): boolean {
    return this.callOf[m]!.includes(p);
  }

  /** 按车辆位置算每个相位的请求和 EXTEND_TIME 内的到达。 */
  private detect(s: Sensors): void {
    const { g } = this;
    const { store, lists, nav } = s;
    this.request.fill(0);
    this.bikeWaiting.fill(0);
    this.arriving.fill(0);
    for (const lane of this.lanes) {
      // 掉头段车道边只有约 20 m：接着看它之前那一段上要驶入它的车，距离加上掉头段车道边的长度
      const passes = g.edgeUturnZone[lane] === 1 ? 2 : 1;
      for (let pass = 0; pass < passes; pass++) {
        const on = pass === 0 ? lane : zoneUpstream(g, lane);
        const len = g.edgeLength[on]! + (pass === 0 ? 0 : g.edgeLength[lane]!);
        for (let v = lists.front[on]!; v !== -1; v = store.behind[v]!) {
          const d = len - store.s[v]!;
          if (d > DETECT_RANGE) break;
          let conn = nav.next(v, on, store.cursor[v]!);
          if (pass === 1) conn = conn === lane ? nav.next(v, lane, nav.nextCursor) : -1;
          if (conn < 0 || g.edgeKind[conn] !== EDGE_CONNECTION) continue;
          const ride = this.rideWalk(conn);
          if (ride >= 0) {
            this.bikeWaiting[ride] = 1;
            continue;
          }
          // 二次过街的自行车左转在停止线前等的是本进口直行
          const first = g.edgeFirstMovement[conn]!;
          const k = (first >= 0 ? first : g.edgeMovement[conn]!) - this.base;
          const calls = this.callOf[k];
          if (calls === undefined || calls.length === 0) continue;
          this.request[k] = 1;
          // 只有受控流向的来车延长绿灯；停着的车也不延长：绿灯时还停在停止线前的车在等对向空档、出口空位
          // 或前面在路口里等着的车，延长也走不了
          const phases = this.phasesOf[k]!;
          if (phases.length === 0) continue;
          const soon = store.v[v]! >= s.config.waitSpeed && travelTime(d, store.v[v]!, store.desiredSpeedOn(g, v, lane), store.accel[v]!) <= EXTEND_TIME;
          if (soon) for (const p of phases) this.arriving[p] = 1;
        }
      }
    }
    const base = this.request.length - this.pedestrianWaiting.length;
    for (let k = 0; k < this.pedestrianWaiting.length; k++) this.request[base + k] = this.pedestrianWaiting[k]! | this.bikeWaiting[k]!;
    for (const e of this.zoneEdges) {
      for (let v = lists.front[e]!; v !== -1; v = store.behind[v]!) {
        if ((store.flags[v]! & FLAG_ZONE) === 0) continue;
        this.request[g.edgeMovement[e]! - this.base] = 1;
        break;
      }
    }
  }
}
