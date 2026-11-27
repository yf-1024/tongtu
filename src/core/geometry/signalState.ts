import { SIGNAL_ALL_RED, SIGNAL_YELLOW, cycleLength } from '../network/signals';
import type { SegmentId, SignalPlan } from '../network/types';
import type { JunctionMovement } from './types';

// 信号灯在某一时刻的状态和每个流向的灯色（docs/modules/junction-control.md"灯态"）。
// 模拟的定时控制和渲染的灯色都用这里，两边才不会不一致；感应控制的状态由模拟给出，灯色仍用 movementLight。

export type SignalStage = 'green' | 'yellow' | 'allRed';

export interface SignalState {
  /** 当前相位在 plan.phases 里的序号。 */
  readonly phase: number;
  readonly stage: SignalStage;
  /** 当前相位绿灯开始以来的秒数（包括已经过去的黄灯、全红）。 */
  readonly elapsed: number;
}

/** 定时控制在模拟时间 t 的状态：(t − offset) mod 周期 = 0 时第一个相位的绿灯开始。 */
export function fixedTimeState(plan: SignalPlan, t: number): SignalState {
  const cycle = cycleLength(plan);
  // 先加一个周期再取模：负数取模会得到 −0
  let x = (((t - plan.offset) % cycle) + cycle) % cycle;
  const last = plan.phases.length - 1;
  for (let i = 0; i <= last; i++) {
    const p = plan.phases[i]!;
    const len = p.green + SIGNAL_YELLOW + SIGNAL_ALL_RED;
    // 浮点取模可能让 x 比周期差一点点，落到最后一个相位
    if (x < len || i === last) {
      const stage: SignalStage = x < p.green ? 'green' : x < p.green + SIGNAL_YELLOW ? 'yellow' : 'allRed';
      return { phase: i, stage, elapsed: x };
    }
    x -= len;
  }
  throw new Error('信号方案没有相位');
}

/** 'none'：不受灯控（不受灯控的右转），不显示灯，让行通过。 */
export type MovementLight = 'green' | 'yellow' | 'red' | 'none';

/**
 * 流向 m 在 state 时的灯色。movements 是这个路口的全部流向（JunctionGeometry.movements）。
 * 掉头没有自己的灯（方案里没有掉头时）跟随同一进口道的直行和左转：其中有一个亮绿灯就是绿灯，否则有一个亮黄灯就是黄灯，否则红灯。
 * 依据实施条例第三十八条（圆形红灯禁止通行）、第四十一条（方向指示灯只管左转、直行、右转）、第四十九条（没有禁止就可以掉头），
 * 条例没有逐字规定"左转红灯时可以掉头"，这是由这几条推出的。掉头仍让所有方向（让行在模拟的优先方里）；禁止掉头时没有掉头流向。
 * 方案里有掉头（掉头信号灯）时按它自己的相位。直行和左转都不在任何相位里时掉头不受灯控。
 * 受控流向在哪个相位里都没有时（路网变了、方案没跟上）也按不受灯控处理：当成一直红灯，这个流向的车会永远等下去。
 */
export function movementLight(
  movements: readonly JunctionMovement[],
  plan: SignalPlan,
  state: SignalState,
  m: Pick<JunctionMovement, 'from' | 'to' | 'turn'>,
): MovementLight {
  if (m.turn === 'right' && !plan.controlledRight?.includes(m.from)) return 'none';
  if (m.turn !== 'uturn') return inAnyPhase(plan, m) ? phaseLight(plan, state, m) : 'none';
  if (inAnyPhase(plan, m)) return phaseLight(plan, state, m);
  const leaders = movements.filter((x) => x.from === m.from && (x.turn === 'left' || x.turn === 'straight') && inAnyPhase(plan, x));
  if (leaders.length === 0) return 'none';
  const lights = leaders.map((x) => phaseLight(plan, state, x));
  return lights.includes('green') ? 'green' : lights.includes('yellow') ? 'yellow' : 'red';
}

/**
 * 直行待行区的可变信息牌（GB 51038-2015 第 12.6.3 条）在 state 时亮不亮"直行进入待行区"：进口道 approach 的直行
 * 第一次亮绿灯的相位，它的前一个相位（循环意义上，横向左转）正在绿灯阶段时亮，其余时间（含这个相位的黄灯、全红）暗。
 * 与模拟里待行区开放的时段一致（holds.ts 的 zoneOpen：打开它的横向左转绿灯、直行红灯）。没有直行流向、直行没有亮绿灯的相位时不亮。
 */
export function straightZoneBoardLit(
  movements: readonly Pick<JunctionMovement, 'from' | 'to' | 'turn'>[],
  plan: SignalPlan,
  state: SignalState,
  approach: SegmentId,
): boolean {
  if (state.stage !== 'green') return false;
  const straights = movements.filter((m) => m.from === approach && m.turn === 'straight');
  const first = plan.phases.findIndex((p) => p.movements.some((x) => straights.some((m) => m.from === x.from && m.to === x.to)));
  if (first < 0) return false;
  const n = plan.phases.length;
  return state.phase === (first - 1 + n) % n;
}

function inAnyPhase(plan: SignalPlan, m: Pick<JunctionMovement, 'from' | 'to'>): boolean {
  return plan.phases.some((p) => p.movements.some((x) => x.from === m.from && x.to === m.to));
}

function phaseLight(plan: SignalPlan, state: SignalState, m: Pick<JunctionMovement, 'from' | 'to'>): 'green' | 'yellow' | 'red' {
  const phase = plan.phases[state.phase];
  if (!phase || !phase.movements.some((x) => x.from === m.from && x.to === m.to)) return 'red';
  return state.stage === 'green' ? 'green' : state.stage === 'yellow' ? 'yellow' : 'red';
}
