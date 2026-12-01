import { DEFAULT_GAP, type SignalGap } from '../network/signals';
import type { Movement, SegmentId, SignalPhase, SignalPlan } from '../network/types';
import { pedestrianSetting } from './constants';
import type { Crosswalk } from './crosswalkFlow';
import type { SignalState } from './signalState';
import type { JunctionMovement } from './types';

// 行人过街信号（docs/modules/junction-control.md"行人信号"）：哪些相位放行一条人行横道、行人灯色、行人最短绿灯。
// 自动配时、配时编辑器、模拟、渲染层都用这里，行人灯在各处才一致。
// 依据：GB 50647-2011 第 7.1.6 条第 2 款（行人绿灯不小于安全过街所需时间，条文说明：按横道长度和步速算，红灯一般不超过 90 s），
// 第 3.5.7 条（设计步速 1.0 m/s）。规范没给起步时间数值，PED_START_TIME 是工程取值，理由见决策记录[行人最短绿灯](../../../.agents/notes/implemented/feature/2026-11-19-行人最短绿灯.md)。

/** 行人设计步速（米/秒）。 */
export const PED_WALK_SPEED = 1;
/**
 * 行人起步时间（秒）：行人绿灯里留给排队的人起步的时间。最后一个起步的人也要在绿闪结束前走完横道，
 * 所以行人最短绿灯 = 起步时间 + 横道长度 / 步速。
 */
export const PED_START_TIME = 5;
/** 行人红灯超过它（秒）时提示。 */
export const PED_RED_MAX = 90;

/** 算行人信号用到的横道信息。 */
export type SignalCrosswalk = Pick<Crosswalk, 'segmentId' | 'walkLength'>;

type TurnOf = Pick<JunctionMovement, 'from' | 'to' | 'turn'>;

/** 行人最短绿灯（秒，含绿闪）：起步时间 + 一次连续步行的长度 / 步速；有画线方框的横道取较长的半段（人可在方框里等下一轮绿灯）。 */
export function pedestrianGreenNeed(length: number): number {
  return PED_START_TIME + length / PED_WALK_SPEED;
}

/** 自动配时要满足的横道：行人开关打开时过街流量 > 0 的横道；关掉时没有。 */
export function timedCrosswalks(crosswalks: readonly Crosswalk[]): Crosswalk[] {
  return pedestrianSetting.enabled ? crosswalks.filter((c) => c.flow > 0) : [];
}

/**
 * 相位放不放行横穿 crossed 这条臂的行人：相位里没有从这条臂驶入的流向、没有驶出到这条臂的直行、
 * 也没有驶出到这条臂的保护左转时放行。保护左转：同一相位里没有来自别的进口道的直行（有就是与对向直行同相位的许可左转），
 * 左转车不让行人，横道红灯。许可左转、右转驶出到这条臂在横道前让行人（道路交通安全法第四十七条），不挡行人；
 * 不受灯控的右转不在相位里。没有任何流向的相位放行所有横道（行人专用相位）。
 * leftBlocks 为 false 时保护左转也不挡行人，只给 crosswalkRow 兜底用。
 * 判断保护左转只看别的进口道有没有直行：合法相位里与左转冲突的别的进口道的流向只能来自对向，所以只会把保护左转误判成许可左转（行人仍放行），
 * 不会反过来；与模拟里许可左转的判定（junction/holds.ts 的 permissivePoint）同方向：五臂路口里同相位有与左转不冲突的别的进口直行时，模拟里左转是保护的，这里仍按许可左转放行行人。
 */
export function crosswalkReleased(phase: { readonly movements: readonly Movement[] }, movements: readonly TurnOf[], crossed: SegmentId, leftBlocks = true): boolean {
  const turnOf = (m: Movement) => movements.find((x) => x.from === m.from && x.to === m.to)?.turn;
  for (const m of phase.movements) {
    if (m.from === crossed) return false;
    if (m.to !== crossed) continue;
    const turn = turnOf(m);
    if (turn === 'straight') return false;
    if (leftBlocks && turn === 'left' && !phase.movements.some((x) => x.from !== m.from && turnOf(x) === 'straight')) return false;
  }
  return true;
}

/**
 * 一条横道在各相位是否放行。按 crosswalkReleased 的规则所有相位都不放行时（如丁字路口方案里单独放行的左转是这条横道唯一没被挡的相位），
 * 保护左转不再挡行人，否则这条横道整个周期都没有行人绿灯，行人过不了街。
 */
export function crosswalkRow(phases: readonly { readonly movements: readonly Movement[] }[], movements: readonly TurnOf[], crossed: SegmentId): boolean[] {
  const row = phases.map((p) => crosswalkReleased(p, movements, crossed));
  return row.includes(true) || phases.length === 0 ? row : phases.map((p) => crosswalkReleased(p, movements, crossed, false));
}

/**
 * 行人灯色。放行这条横道的相位绿灯时亮绿灯；下一个相位（按方案顺序）也放行时，这个相位的黄灯、全红保持绿灯；
 * 否则黄灯期间绿闪、全红起红灯。感应控制跳过相位时，按方案顺序判断的"下一个相位"可能不是实际的下一个相位。
 */
export function pedestrianLight(movements: readonly TurnOf[], plan: SignalPlan, state: SignalState, crossed: SegmentId): 'green' | 'flash' | 'red' {
  const n = plan.phases.length;
  const row = crosswalkRow(plan.phases, movements, crossed);
  if (!row[state.phase]) return 'red';
  if (state.stage === 'green') return 'green';
  if (row[(state.phase + 1) % n]) return 'green';
  return state.stage === 'yellow' ? 'flash' : 'red';
}

/** 一段连续放行：从 first 起 count 个相位。 */
export interface PedestrianRun {
  readonly first: number;
  readonly count: number;
}

/** 一条横道在一个周期里的各段连续放行；每个相位都放行时为 'always'，都不放行时为空。 */
export function pedestrianRuns(released: readonly boolean[]): PedestrianRun[] | 'always' {
  const n = released.length;
  if (released.every((r) => r)) return 'always';
  // 从一个不放行的相位之后开始数，连续段不会跨过数组末尾被切成两段
  const start = released.indexOf(false);
  const runs: PedestrianRun[] = [];
  for (let k = 1; k <= n; k++) {
    const i = (start + k) % n;
    if (!released[i]) continue;
    const last = runs[runs.length - 1];
    if (last && (last.first + last.count) % n === i) runs[runs.length - 1] = { first: last.first, count: last.count + 1 };
    else runs.push({ first: i, count: 1 });
  }
  return runs;
}

const phaseIndex = (run: PedestrianRun, k: number, n: number) => (run.first + k) % n;

/** 一段连续放行的行人绿灯（含绿闪，秒）：各相位绿灯 + 相位之间的黄灯和全红 + 最后一个相位的黄灯（绿闪）。 */
export function runWalkTime(run: PedestrianRun, greens: readonly number[], gap: SignalGap = DEFAULT_GAP): number {
  let t = (run.count - 1) * (gap.yellow + gap.allRed) + gap.yellow;
  for (let k = 0; k < run.count; k++) t += greens[phaseIndex(run, k, greens.length)]!;
  return t;
}

/** 每条横道在每个相位里是否放行：result[c][i]。 */
export function releaseTable(phases: readonly { readonly movements: readonly Movement[] }[], movements: readonly TurnOf[], crosswalks: readonly SignalCrosswalk[]): boolean[][] {
  return crosswalks.map((c) => crosswalkRow(phases, movements, c.segmentId));
}

/**
 * 把绿灯加长到每段连续放行的行人绿灯（含绿闪）≥ 横道的行人最短绿灯：不足的差额加到这一段里绿灯最长的相位
 * （相同时取靠前的），按整秒向上取。每次只加长，满足了的段不会再变成不满足，所以循环会结束。
 */
export function raiseForPedestrians(greens: readonly number[], released: readonly (readonly boolean[])[], crosswalks: readonly SignalCrosswalk[], gap: SignalGap = DEFAULT_GAP): number[] {
  const out = [...greens];
  const n = out.length;
  const runsOf = released.map(pedestrianRuns);
  for (let changed = true; changed; ) {
    changed = false;
    crosswalks.forEach((c, ci) => {
      const runs = runsOf[ci]!;
      if (runs === 'always') return;
      const need = pedestrianGreenNeed(c.walkLength);
      for (const run of runs) {
        const short = need - runWalkTime(run, out, gap);
        if (short <= 1e-9) continue;
        let best = run.first;
        for (let k = 1; k < run.count; k++) {
          const i = phaseIndex(run, k, n);
          if (out[i]! > out[best]!) best = i;
        }
        out[best] = out[best]! + Math.ceil(short - 1e-9);
        changed = true;
      }
    });
  }
  return out;
}

/** 一条横道在一个周期里的行人灯时段（从第一个相位绿灯开始算的秒数）。 */
export interface PedestrianWindow {
  /** 绿灯开始。 */
  readonly start: number;
  /** 绿灯（不含绿闪）时长。 */
  readonly green: number;
  /** 绿闪时长。 */
  readonly flash: number;
}

export interface PedestrianTiming {
  /** 每段连续放行；每个相位都放行时是整个周期的一段绿灯（没有绿闪）。 */
  readonly windows: readonly PedestrianWindow[];
  /** 最短一段行人绿灯（含绿闪，秒）；没有绿灯时为 0，一直绿灯时为 Infinity。 */
  readonly shortestWalk: number;
  /** 最长一段行人红灯（秒）。 */
  readonly longestRed: number;
}

/** 按每个相位的绿灯时长 greens 算一条横道的行人灯时段。 */
export function pedestrianTiming(released: readonly boolean[], greens: readonly number[], gap: SignalGap = DEFAULT_GAP): PedestrianTiming {
  const starts: number[] = [];
  let cycle = 0;
  for (const g of greens) {
    starts.push(cycle);
    cycle += g + gap.yellow + gap.allRed;
  }
  const runs = pedestrianRuns(released);
  if (runs === 'always') return { windows: [{ start: 0, green: cycle, flash: 0 }], shortestWalk: Infinity, longestRed: 0 };
  if (runs.length === 0) return { windows: [], shortestWalk: 0, longestRed: cycle };
  const windows = runs.map((r) => {
    const walk = runWalkTime(r, greens, gap);
    return { start: starts[r.first]!, green: walk - gap.yellow, flash: gap.yellow };
  });
  let longestRed = 0;
  windows.forEach((w, k) => {
    const next = windows[(k + 1) % windows.length]!;
    const end = w.start + w.green + w.flash;
    // 只有一段时 next 就是 w 自己，红灯 = 周期 − 这一段
    longestRed = Math.max(longestRed, (((next.start - end) % cycle) + cycle) % cycle);
  });
  return { windows, shortestWalk: Math.min(...runs.map((r) => runWalkTime(r, greens, gap))), longestRed };
}

/** 定时控制：每个相位的绿灯按 raiseForPedestrians 加长。 */
export function pedestrianGreens(phases: readonly SignalPhase[], movements: readonly TurnOf[], crosswalks: readonly SignalCrosswalk[], gap: SignalGap = DEFAULT_GAP): SignalPhase[] {
  if (crosswalks.length === 0) return [...phases];
  const greens = raiseForPedestrians(
    phases.map((p) => p.green),
    releaseTable(phases, movements, crosswalks),
    crosswalks,
    gap,
  );
  return phases.map((p, i) => ({ ...p, green: greens[i]! }));
}

/**
 * 感应控制：相位可能按最短绿灯结束，所以最短绿灯也按 raiseForPedestrians 加长，最长绿灯不小于最短绿灯。
 * phases 的 minGreen 都有值。
 */
export function pedestrianMinGreens(phases: readonly SignalPhase[], movements: readonly TurnOf[], crosswalks: readonly SignalCrosswalk[], gap: SignalGap = DEFAULT_GAP): SignalPhase[] {
  if (crosswalks.length === 0) return [...phases];
  const mins = raiseForPedestrians(
    phases.map((p) => p.minGreen!),
    releaseTable(phases, movements, crosswalks),
    crosswalks,
    gap,
  );
  return phases.map((p, i) => ({ ...p, green: Math.max(p.green, mins[i]!), minGreen: mins[i]! }));
}
