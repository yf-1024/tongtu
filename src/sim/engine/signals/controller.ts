import { crosswalkRow, pedestrianRuns, runWalkTime } from '../../../core/geometry/pedestrianSignal';
import { type SignalStage, fixedTimeState, movementLight } from '../../../core/geometry/signalState';
import type { JunctionMovement, TurnType } from '../../../core/geometry/types';
import { SIGNAL_ALL_RED, SIGNAL_YELLOW, cycleLength, planGap } from '../../../core/network/signals';
import type { Movement, SignalPhase, SignalPlan } from '../../../core/network/types';
import { BIKE_RIDE_SPEED, isBikeRide } from '../../graph/bikeRide';
import { type LaneGraph, SIGN_STOP, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from '../../graph/types';
import { STEP_SECONDS } from '../config';
import { ActuatedJunction, type Sensors } from './actuated';

// 信号控制器（docs/modules/junction-signals.md"控制器与灯色"）：每个启用的信号路口一份状态（当前相位、阶段、阶段开始时刻），
// 每步按模拟时间推进，阶段变化时用几何层的 movementLight 重新算这个路口每个流向的灯色。
// 定时控制的状态由几何层的 fixedTimeState 给出，界面的灯色也用这两个函数，两边一致。
// 感应控制（plan.actuated）的状态由 actuated.ts 按车辆位置推进，阶段变化时同样用 movementLight 算灯色。

/** 流向、连接边的灯色。LIGHT_NONE：不受灯控（不在启用的信号路口，或不受灯控的右转、没有可跟随的灯的掉头）。 */
export const LIGHT_NONE = 0;
export const LIGHT_GREEN = 1;
export const LIGHT_YELLOW = 2;
export const LIGHT_RED = 3;

export const STAGE_GREEN = 0;
export const STAGE_YELLOW = 1;
export const STAGE_ALL_RED = 2;

const STAGE_CODE: Readonly<Record<SignalStage, number>> = { green: STAGE_GREEN, yellow: STAGE_YELLOW, allRed: STAGE_ALL_RED };
const STAGE_NAME: readonly SignalStage[] = ['green', 'yellow', 'allRed'];
const LIGHT_CODE = { none: LIGHT_NONE, green: LIGHT_GREEN, yellow: LIGHT_YELLOW, red: LIGHT_RED } as const;
const TURN_NAME: Readonly<Record<number, TurnType>> = { [TURN_LEFT]: 'left', [TURN_STRAIGHT]: 'straight', [TURN_RIGHT]: 'right', [TURN_UTURN]: 'uturn' };

/** 车道图第 i 个信号路口的方案和流向，还原成几何层的类型，交给 fixedTimeState / movementLight。 */
export function signalPlanOf(g: LaneGraph, i: number): { plan: SignalPlan; movements: JunctionMovement[] } {
  const m0 = g.signalMovementStart[i]!;
  const m1 = g.signalMovementStart[i + 1]!;
  const movements: JunctionMovement[] = [];
  for (let m = m0; m < m1; m++) {
    movements.push({ from: g.movementFrom[m]!, to: g.movementTo[m]!, turn: TURN_NAME[g.movementTurn[m]!]!, connections: [], fromLanes: [] });
  }
  const phases: SignalPhase[] = [];
  for (let p = g.signalPhaseStart[i]!; p < g.signalPhaseStart[i + 1]!; p++) {
    const list = g.phaseMovements.subarray(g.phaseMovementStart[p]!, g.phaseMovementStart[p + 1]!);
    const phase: { movements: Movement[]; green: number; minGreen?: number } = {
      movements: Array.from(list, (m) => ({ from: g.movementFrom[m]!, to: g.movementTo[m]! })),
      green: g.phaseGreen[p]!,
    };
    // 车道图里没有最短绿灯时存 0；有时要带上，否则感应控制退回到默认的 5 s
    if (g.phaseMinGreen[p]! > 0) phase.minGreen = g.phaseMinGreen[p]!;
    phases.push(phase);
  }
  const plan: SignalPlan = {
    phases,
    offset: g.signalOffset[i]!,
    ...(g.signalYellow[i] !== SIGNAL_YELLOW ? { yellow: g.signalYellow[i]! } : {}),
    ...(g.signalAllRed[i] !== SIGNAL_ALL_RED ? { allRed: g.signalAllRed[i]! } : {}),
    controlledRight: Array.from(g.signalRight.subarray(g.signalRightStart[i]!, g.signalRightStart[i + 1]!)),
  };
  return { plan, movements };
}

export class SignalController {
  /** 启用的信号路口数：autoSignals 为 false 时自动装的灯不启用，按无信号路口处理。 */
  readonly count: number;
  /** 启用的第 i 个信号路口在车道图里的编号、节点 id。 */
  readonly graphSignal: Int32Array;
  readonly node: Int32Array;
  /** 每个启用的信号路口：当前相位（plan.phases 的序号）、阶段 STAGE_*、阶段开始的模拟时刻、当前相位绿灯开始以来的秒数。 */
  readonly phase: Int32Array;
  readonly stage: Uint8Array;
  readonly stageStart: Float64Array;
  readonly elapsed: Float64Array;
  /** 每个流向（车道图的流向编号）当前的灯色 LIGHT_*；不在启用的信号路口为 LIGHT_NONE。 */
  readonly light: Uint8Array;
  /** 每条边：所属流向（只在启用的信号路口）；其余为 -1。 */
  private readonly edgeMovement: Int32Array;
  /** 每条边：是否是启用的信号路口里的连接边（含不受灯控的）。 */
  private readonly edgeOn: Uint8Array;
  private readonly plans: SignalPlan[] = [];
  private readonly movements: JunctionMovement[][] = [];
  /** 每个启用的信号路口：感应控制的状态；定时控制为 null。 */
  private readonly actuated: (ActuatedJunction | null)[] = [];
  /**
   * 每个启用的信号路口：属于它的横道（车道图的横道编号）。每步判断有没有自行车在横道上等着沿横道掉头时只查这些，
   * 不扫全图横道：40 × 40 网格有 1600 个感应控制路口、6400 条横道，每个路口扫一遍是每步 1020 万次（#211）。
   */
  private readonly crosswalksOf: number[][];
  /** 累计在 updateActuated 里检查过的横道数（性能回归测试用，signals/actuated.test.ts）：每步只查本路口的横道。 */
  crosswalkChecks = 0;
  /**
   * 每条横道（车道图的横道编号）：所在的启用信号路口；不在启用的信号路口、没有放行它的相位、或不模拟行人时为 -1。
   * 只有这些横道上有行人。
   */
  readonly crosswalkSignal: Int32Array;
  /**
   * 每条横道：是不是无信号路口的斑马线（所在节点不是启用的信号路口，含 &signals=off 时自动装灯的路口）；不模拟行人时全为 0。
   * 斑马线上的人随到随走（walkOpen 恒为真），只等已承诺、停不下的车和已经驶过停止线的车（Pedestrians.vehicleBlocks）。
   */
  readonly crosswalkZebra: Uint8Array;
  /** 每条横道在它所在路口的横道里的序号（感应控制的行人呼叫按它写）。 */
  private readonly crosswalkLocal: Int32Array;
  /** 每条横道在各相位是否放行（core/geometry/pedestrianSignal.ts 的 crosswalkReleased）。 */
  private readonly walks: (readonly boolean[])[];
  /**
   * 每条横道、每个放行它的相位：起步窗口按的行人绿灯（含绿闪，秒，pedestrianSignal.ts 的 runWalkTime）。定时控制是这个相位所在的
   * 一段连续放行；感应控制只算这个相位，按最短绿灯。每个相位都放行时为 Infinity。
   */
  private readonly walkTime: (readonly number[])[];
  /** 每条横道：行人灯现在是否绿灯、这次绿灯开始的模拟时刻。 */
  private readonly walkGreen: Uint8Array;
  private readonly walkStart: Float64Array;
  private time = 0;
  /** 模拟行人过街（EngineConfig.pedestrians）；关闭时没有行人灯，自行车沿横道掉头不受限。 */
  private readonly withPedestrians: boolean;

  /** sensors：感应控制判断请求要用的车辆状态；没有时（只算灯色、寻路等待的场合）感应控制的路口停在第一个相位。 */
  constructor(
    private readonly g: LaneGraph,
    autoSignals: boolean,
    private readonly sensors: Sensors | null = null,
    pedestrians = false,
  ) {
    this.withPedestrians = pedestrians;
    const active: number[] = [];
    for (let i = 0; i < g.signalCount; i++) if (autoSignals || g.signalAuto[i] === 0) active.push(i);
    this.count = active.length;
    this.graphSignal = Int32Array.from(active);
    this.node = Int32Array.from(active, (i) => g.signalNode[i]!);
    this.phase = new Int32Array(this.count).fill(-1);
    this.stage = new Uint8Array(this.count);
    this.stageStart = new Float64Array(this.count);
    this.elapsed = new Float64Array(this.count);
    this.light = new Uint8Array(g.movementFrom.length);
    this.edgeMovement = new Int32Array(g.edgeCount).fill(-1);
    this.edgeOn = new Uint8Array(g.edgeCount);
    const isActive = new Uint8Array(g.signalCount);
    this.crosswalkSignal = new Int32Array(g.crosswalkCount).fill(-1);
    this.crosswalkLocal = new Int32Array(g.crosswalkCount).fill(-1);
    this.walks = Array.from({ length: g.crosswalkCount }, () => []);
    this.walkTime = Array.from({ length: g.crosswalkCount }, () => []);
    this.walkGreen = new Uint8Array(g.crosswalkCount);
    this.walkStart = new Float64Array(g.crosswalkCount);
    const byNode = new Map<number, number>();
    active.forEach((i, k) => byNode.set(g.signalNode[i]!, k));
    // 横道按节点分组：构造时也按节点取横道，不再每个信号路口扫一遍全图（#211）
    const crosswalksByNode = new Map<number, number[]>();
    for (let w = 0; w < g.crosswalkCount; w++) {
      const node = g.crosswalkNode[w]!;
      const list = crosswalksByNode.get(node);
      if (list) list.push(w);
      else crosswalksByNode.set(node, [w]);
    }
    for (const i of active) {
      isActive[i] = 1;
      const { plan, movements } = signalPlanOf(g, i);
      this.plans.push(plan);
      this.movements.push(movements);
      const walkPhases: number[][] = [];
      const k = byNode.get(g.signalNode[i]!)!;
      const actuated = g.signalActuated[i]! > 0;
      const nodeCrosswalks = crosswalksByNode.get(g.signalNode[i]!) ?? [];
      if (pedestrians) {
        for (const w of nodeCrosswalks) {
          const open = crosswalkRow(plan.phases, movements, g.crosswalkSegment[w]!);
          if (!open.includes(true)) continue;
          this.crosswalkSignal[w] = k;
          this.crosswalkLocal[w] = walkPhases.length;
          this.walks[w] = open;
          walkPhases.push(open.flatMap((x, p) => (x ? [p] : [])));
        }
      }
      const a = actuated ? new ActuatedJunction(g, g.signalMovementStart[i]!, plan, movements, 0, pedestrians, walkPhases, g.signalActuated[i] === 2, (e) => this.rideWalkOf(e, k)) : null;
      this.actuated.push(a);
      const greens = plan.phases.map((phase, p) => (a ? a.minGreenOf(p) : phase.green));
      for (const w of nodeCrosswalks) {
        if (this.crosswalkSignal[w]! < 0) continue;
        const runs = pedestrianRuns(this.walks[w]!);
        this.walkTime[w] = plan.phases.map((_, p) => {
          if (runs === 'always') return Infinity;
          const run = runs.find((r) => (p - r.first + greens.length) % greens.length < r.count);
          if (!run) return 0;
          // 感应控制可能跳过一段里后面的相位，只按这个相位自己算；一直停在这个相位时 restartWalk 重开窗口
          return runWalkTime(a ? { first: p, count: 1 } : run, greens, planGap(plan));
        });
      }
    }
    // 每条横道只属于一个启用路口，按 crosswalkSignal 分好组后每步检查的横道总数就是全图横道数
    this.crosswalksOf = Array.from({ length: this.count }, () => []);
    for (let w = 0; w < g.crosswalkCount; w++) {
      const i = this.crosswalkSignal[w]!;
      if (i >= 0) this.crosswalksOf[i]!.push(w);
    }
    this.crosswalkZebra = new Uint8Array(g.crosswalkCount);
    if (pedestrians) for (let w = 0; w < g.crosswalkCount; w++) if (!byNode.has(g.crosswalkNode[w]!)) this.crosswalkZebra[w] = 1;
    for (let e = g.laneEdgeCount; e < g.edgeCount; e++) {
      const s = g.edgeSignal[e]!;
      if (s < 0 || isActive[s] === 0) continue;
      this.edgeOn[e] = 1;
      this.edgeMovement[e] = g.edgeMovement[e]!;
    }
  }

  /** 推进到模拟时刻 t：阶段变化的路口重新算灯色，记下行人灯变绿的时刻。 */
  update(t: number): void {
    this.updateLights(t);
    this.time = t;
    for (let w = 0; w < this.walkGreen.length; w++) {
      const green = this.walkLightGreen(w);
      if (green && this.walkGreen[w] === 0) this.walkStart[w] = t;
      this.walkGreen[w] = green ? 1 : 0;
    }
  }

  private updateLights(t: number): void {
    for (let i = 0; i < this.count; i++) {
      const a = this.actuated[i];
      if (a) {
        this.updateActuated(i, a, t);
        continue;
      }
      const s = fixedTimeState(this.plans[i]!, t);
      const stage = STAGE_CODE[s.stage];
      this.elapsed[i] = s.elapsed;
      if (s.phase === this.phase[i] && stage === this.stage[i]) continue;
      this.phase[i] = s.phase;
      this.stage[i] = stage;
      const green = this.plans[i]!.phases[s.phase]!.green;
      // 阶段开始时刻按状态倒推：elapsed 从本相位绿灯开始算
      this.stageStart[i] = t - (s.elapsed - (stage === STAGE_GREEN ? 0 : stage === STAGE_YELLOW ? green : green + planGap(this.plans[i]!).yellow));
      this.applyLights(i, s);
    }
  }

  /** 感应控制的路口：状态机推进，阶段变了时重算灯色。第一次调用（phase 为 -1）时也算一次。 */
  private updateActuated(i: number, a: ActuatedJunction, t: number): void {
    const changed = this.sensors !== null && a.update(t, this.sensors);
    // 等沿横道掉头的自行车和行人一样：起步窗口已过而相位会一直亮绿灯时重开窗口，否则这辆车永远走不了。
    // 只查本路口的横道：每步检查的横道总数是全图横道数，不是 路口数 × 横道数（#211）
    if (this.sensors !== null) {
      const crosswalks = this.crosswalksOf[i]!;
      for (let k = 0; k < crosswalks.length; k++) {
        const w = crosswalks[k]!;
        this.crosswalkChecks++;
        if (a.bikeWaiting[this.crosswalkLocal[w]!] === 1) this.restartWalk(w, BIKE_RIDE_SPEED, STEP_SECONDS);
      }
    }
    this.elapsed[i] = t - a.greenStart;
    if (!changed && this.phase[i] === a.phase && this.stage[i] === a.stage) return;
    this.phase[i] = a.phase;
    this.stage[i] = a.stage;
    this.stageStart[i] = a.stageStart;
    this.applyLights(i, { phase: a.phase, stage: STAGE_NAME[a.stage]!, elapsed: this.elapsed[i]! });
  }

  /**
   * 换图后（graphChange.ts）：感应控制的路口按节点 id 继承旧控制器的状态。新方案的相位数变少、当前相位已不存在时从第一个相位重新开始。
   * 定时控制的状态只取决于时间，不用继承。
   */
  inherit(old: SignalController, t: number): void {
    const byNode = new Map<number, ActuatedJunction>();
    for (let i = 0; i < old.count; i++) {
      const a = old.actuated[i];
      if (a) byNode.set(old.node[i]!, a);
    }
    for (let i = 0; i < this.count; i++) {
      const a = this.actuated[i];
      const prev = byNode.get(this.node[i]!);
      if (!a) continue;
      if (prev) a.copyFrom(prev, this.plans[i]!.phases.length, t);
      else a.reset(t);
      this.phase[i] = -1;
      this.updateActuated(i, a, t);
    }
    // 行人灯按横道的标识（节点 id + 横穿的臂）接着旧的绿灯开始时刻：否则换图那一步每条绿灯的横道重新开一次起步窗口
    const key = (g: LaneGraph, w: number) => `${g.crosswalkNode[w]}:${g.crosswalkSegment[w]}:${g.crosswalkEnd[w]}:${g.crosswalkLeg[w]}`;
    const walkByKey = new Map<string, number>();
    for (let w = 0; w < old.walkGreen.length; w++) if (old.walkGreen[w] === 1) walkByKey.set(key(old.g, w), old.walkStart[w]!);
    this.updateLights(t);
    this.time = t;
    for (let w = 0; w < this.walkGreen.length; w++) {
      if (!this.walkLightGreen(w)) continue;
      this.walkGreen[w] = 1;
      this.walkStart[w] = walkByKey.get(key(this.g, w)) ?? t;
    }
  }

  /** 自行车沿横道掉头的连接边 e 骑的横道若属于第 k 个启用的信号路口，返回它在路口里的序号，否则 -1。 */
  private rideWalkOf(e: number, k: number): number {
    const g = this.g;
    if (!isBikeRide(g, e) || g.edgeCrossingStart[e]! >= g.edgeCrossingStart[e + 1]!) return -1;
    const w = g.crossingWalk[g.edgeCrossingStart[e]!]!;
    return this.crosswalkSignal[w] === k ? this.crosswalkLocal[w]! : -1;
  }

  /**
   * 横道 w 的行人灯是不是绿灯（不含绿闪），规则同 pedestrianSignal.ts 的 pedestrianLight：放行它的相位绿灯时绿灯，
   * 下一个相位（按方案顺序）也放行时这个相位的黄灯、全红保持绿灯。
   */
  private walkLightGreen(w: number): boolean {
    const i = this.crosswalkSignal[w]!;
    if (i < 0) return false;
    const open = this.walks[w]!;
    const p = this.phase[i]!;
    if (!open[p]) return false;
    return this.stage[i] === STAGE_GREEN || open[(p + 1) % open.length]!;
  }

  /** 横道 w 的行人灯此刻是红灯（不是绿灯也不是绿闪）；斑马线和没有信号的横道恒为假。 */
  walkRedNow(w: number): boolean {
    const i = this.crosswalkSignal[w]!;
    if (i < 0 || this.crosswalkZebra[w] === 1 || this.walkGreen[w] === 1) return false;
    // 放行它的相位在黄灯阶段且下一个相位不放行时是绿闪
    return !(this.walks[w]![this.phase[i]!] && this.stage[i] === STAGE_YELLOW);
  }

  /**
   * 横道 w 此刻能不能起步过街（起步窗口）：行人灯绿灯，且这次绿灯开始后不超过 max(W − L / 步速, 0) 秒（再加一步，保证绿灯第一步算在内）。
   * W 是这一段连续放行的行人绿灯（walkTime），L 是横道长度；定时控制下在窗口里起步的人在绿闪结束前走完。
   * 无信号路口的斑马线（crosswalkZebra）一直开着。
   */
  walkOpen(w: number, walkSpeed: number, step: number): boolean {
    if (this.crosswalkZebra[w] === 1) return true;
    if (this.walkGreen[w] === 0) return false;
    const i = this.crosswalkSignal[w]!;
    const window = this.walkTime[w]![this.phase[i]!]! - this.g.crosswalkLength[w]! / walkSpeed;
    return this.time - this.walkStart[w]! < Math.max(window, 0) + step;
  }

  /** 自行车能不能沿横道 w 掉头起步：没有行人时不限，否则看行人灯的起步窗口（斑马线一直开着）；按骑行速度 speed 算来得及。 */
  rideOpen(w: number, speed: number, step: number): boolean {
    return !this.withPedestrians || this.walkOpen(w, speed, step);
  }

  /** 横道 w 的行人灯此刻是绿灯（不含绿闪）；斑马线恒为真。 */
  walkGreenNow(w: number): boolean {
    return this.crosswalkZebra[w] === 1 || this.walkGreen[w] === 1;
  }

  /**
   * 横道 w 这次行人绿灯按配时的时长（秒，不含绿闪；感应控制按最短绿灯），行人灯是绿灯时才有意义。
   * 斑马线和每个相位都放行的横道没有一次绿灯，为 Infinity。
   */
  walkGreenTime(w: number): number {
    if (this.crosswalkZebra[w] === 1) return Infinity;
    return this.walkTime[w]![this.phase[this.crosswalkSignal[w]!]!]! - planGap(this.plans[this.crosswalkSignal[w]!]!).yellow;
  }

  /** 横道 w 这次行人绿灯开始的模拟时刻（感应控制重开绿灯时从重开时算）。 */
  walkGreenStart(w: number): number {
    return this.walkStart[w]!;
  }

  /**
   * 横道 w 上有人在等、行人灯绿灯而起步窗口已过时：感应控制的路口如果会一直停在这个相位（ActuatedJunction.restartGreen），
   * 从现在起重新计绿灯、重开起步窗口。
   */
  restartWalk(w: number, walkSpeed: number, step: number): void {
    const i = this.crosswalkSignal[w]!;
    const a = this.actuated[i];
    if (!a || this.walkGreen[w] === 0 || this.walkOpen(w, walkSpeed, step) || !a.restartGreen(this.time)) return;
    this.elapsed[i] = 0;
    this.walkStart[w] = this.time;
  }

  /** 横道 w 上有没有行人在等：感应控制的路口按它呼叫放行横道的相位。 */
  setPedestrianWaiting(w: number, waiting: boolean): void {
    const a = this.actuated[this.crosswalkSignal[w]!];
    if (a) a.pedestrianWaiting[this.crosswalkLocal[w]!] = waiting ? 1 : 0;
  }

  /** 连接边 e 的灯色。 */
  edgeLight(e: number): number {
    const m = this.edgeMovement[e]!;
    return m < 0 ? LIGHT_NONE : this.light[m]!;
  }

  /** 边 e 是启用的信号路口里的连接边（含不受灯控的右转、掉头）。 */
  atSignal(e: number): boolean {
    return this.edgeOn[e] === 1;
  }

  /** 连接边 e 亮红灯或黄灯：没有获准的车不能进入。 */
  held(e: number): boolean {
    const m = this.edgeMovement[e]!;
    return m >= 0 && this.light[m]! >= LIGHT_YELLOW;
  }

  /**
   * 每条边寻路时多算的路口等待（秒，docs/modules/junction-signals.md"寻路里的路口等待"）：启用的信号路口里受灯控的连接边加平均红灯等待
   * (C − g)² / (2C)，C 是周期，g 是这个流向一个周期里亮绿灯的总时长（掉头按它跟随的灯）；不受灯控的为 0。
   * 停车让行的进口再加 stopSignDelay。其余为 0。
   */
  routeDelays(stopSignDelay: number): Float64Array {
    const g = this.g;
    const out = new Float64Array(g.edgeCount);
    const wait = new Float64Array(g.movementFrom.length);
    for (let i = 0; i < this.count; i++) {
      const plan = this.plans[i]!;
      const movements = this.movements[i]!;
      const base = g.signalMovementStart[this.graphSignal[i]!]!;
      const cycle = cycleLength(plan);
      movements.forEach((m, k) => {
        let green = 0;
        let free = false;
        plan.phases.forEach((p, phase) => {
          const light = movementLight(movements, plan, { phase, stage: 'green', elapsed: 0 }, m);
          if (light === 'none') free = true;
          else if (light === 'green') green += p.green;
        });
        wait[base + k] = free ? 0 : ((cycle - green) * (cycle - green)) / (2 * cycle);
      });
    }
    const walkWait = this.crosswalkRouteWaits();
    for (let e = g.laneEdgeCount; e < g.edgeCount; e++) {
      if (isBikeRide(g, e)) {
        // 沿横道掉头：等它骑的那条横道的行人灯；没有放行行人的信号横道没人能过，自行车也不能，代价为无穷大（寻路不走）
        const i = g.edgeCrossingStart[e]!;
        const w = i < g.edgeCrossingStart[e + 1]! ? g.crossingWalk[i]! : -1;
        out[e] = w < 0 ? 0 : this.withPedestrians && this.crosswalkSignal[w]! < 0 && this.crosswalkZebra[w] === 0 ? Infinity : walkWait[w]!;
      } else {
        const m = this.edgeMovement[e]!;
        if (m >= 0) out[e] = wait[m]!;
        // 二次过街的自行车左转要等两次灯
        if (m >= 0 && g.edgeFirstMovement[e]! >= 0) out[e]! += wait[g.edgeFirstMovement[e]!]!;
      }
      if (g.edgeSign[e] === SIGN_STOP) out[e]! += stopSignDelay;
    }
    return out;
  }

  /**
   * 每条横道（车道图的横道编号）在步行寻路里的预计等待（秒），与 routeDelays 同一算法：行人红灯² ÷ (2 × 周期)，
   * 行人绿灯按放行它的相位的绿灯时间之和算。不在启用的信号路口里（斑马线）、或每个相位都放行时为 0。
   */
  crosswalkRouteWaits(): Float64Array {
    const g = this.g;
    const out = new Float64Array(g.crosswalkCount);
    for (let w = 0; w < g.crosswalkCount; w++) {
      const i = this.crosswalkSignal[w]!;
      if (i < 0) continue;
      const plan = this.plans[i]!;
      const cycle = cycleLength(plan);
      let green = 0;
      plan.phases.forEach((p, phase) => {
        if (this.walks[w]![phase]) green += p.green;
      });
      const red = Math.max(0, cycle - green);
      out[w] = cycle > 0 ? (red * red) / (2 * cycle) : 0;
    }
    return out;
  }

  /** 启用的第 i 个信号路口的方案（还原成几何层的类型）。 */
  planOf(i: number): SignalPlan {
    return this.plans[i]!;
  }

  stageName(i: number): SignalStage {
    return STAGE_NAME[this.stage[i]!]!;
  }

  private applyLights(i: number, state: { phase: number; stage: SignalStage; elapsed: number }): void {
    const movements = this.movements[i]!;
    const plan = this.plans[i]!;
    const base = this.g.signalMovementStart[this.graphSignal[i]!]!;
    for (let k = 0; k < movements.length; k++) this.light[base + k] = LIGHT_CODE[movementLight(movements, plan, state, movements[k]!)];
  }
}
