import type { JunctionControl, Movement, SignalPhase, SignalPlan } from './types';

// 路口控制（docs/modules/junction-settings.md"数据"）的常量，以及控制数据的复制、比较。

/** 每个相位绿灯之后的黄灯时长（秒）。 */
export const SIGNAL_YELLOW = 3;
/** 黄灯之后的全红时长（秒）。 */
export const SIGNAL_ALL_RED = 2;
/** 玩家可设的黄灯范围（秒）：GB 14886-2016 第 4.6 条黄灯 3 s，路口大、车速高时加长。 */
export const SIGNAL_YELLOW_MIN = 3;
export const SIGNAL_YELLOW_MAX = 6;
/** 玩家可设的全红范围（秒）。 */
export const SIGNAL_ALL_RED_MIN = 0;
export const SIGNAL_ALL_RED_MAX = 6;
export const SIGNAL_GREEN_MIN = 5;
export const SIGNAL_GREEN_MAX = 120;

/** 感应控制相位实际用的最短绿灯：方案没写时取 SIGNAL_GREEN_MIN，不超过最长绿灯。模拟、编辑器、测量共用。 */
export function actuatedMinGreen(p: SignalPhase): number {
  return Math.min(p.green, p.minGreen ?? SIGNAL_GREEN_MIN);
}

/** 一个相位绿灯之后的黄灯和全红（秒）。 */
export interface SignalGap {
  readonly yellow: number;
  readonly allRed: number;
}

export const DEFAULT_GAP: SignalGap = { yellow: SIGNAL_YELLOW, allRed: SIGNAL_ALL_RED };

/** 方案的黄灯、全红：没有设定时取默认值。 */
export function planGap(plan: { readonly yellow?: number; readonly allRed?: number }): SignalGap {
  return { yellow: plan.yellow ?? SIGNAL_YELLOW, allRed: plan.allRed ?? SIGNAL_ALL_RED };
}

/** 周期：所有相位的绿灯、黄灯、全红之和。 */
export function cycleLength(plan: SignalPlan): number {
  const gap = planGap(plan);
  let c = 0;
  for (const p of plan.phases) c += p.green + gap.yellow + gap.allRed;
  return c;
}

export function movementKey(m: Movement): string {
  return `${m.from}>${m.to}`;
}

// 可选字段没有值时不写这个键（与 Changeset.cloneNode 的约定相同），同一状态只有一种存法

export function clonePhase(p: SignalPhase): SignalPhase {
  const out: { movements: Movement[]; green: number; minGreen?: number } = {
    movements: p.movements.map((m) => ({ from: m.from, to: m.to })),
    green: p.green,
  };
  if (p.minGreen !== undefined) out.minGreen = p.minGreen;
  return out;
}

export function clonePlan(plan: SignalPlan): SignalPlan {
  const out: {
    phases: SignalPhase[];
    offset: number;
    actuated?: boolean;
    controlledRight?: number[];
    waitingZones?: number[];
    straightWaitingZones?: number[];
    yellow?: number;
    allRed?: number;
  } = { phases: plan.phases.map(clonePhase), offset: plan.offset };
  if (plan.actuated !== undefined) out.actuated = plan.actuated;
  if (plan.yellow !== undefined) out.yellow = plan.yellow;
  if (plan.allRed !== undefined) out.allRed = plan.allRed;
  if (plan.controlledRight !== undefined) out.controlledRight = [...plan.controlledRight];
  if (plan.waitingZones !== undefined) out.waitingZones = [...plan.waitingZones];
  if (plan.straightWaitingZones !== undefined) out.straightWaitingZones = [...plan.straightWaitingZones];
  return out;
}

export function cloneControl(c: JunctionControl): JunctionControl {
  if (c.kind === 'unsignalized') return { kind: 'unsignalized', signs: c.signs.map((s) => ({ approach: s.approach, sign: s.sign })) };
  return c.plan ? { kind: 'signal', plan: clonePlan(c.plan) } : { kind: 'signal' };
}

/** 两边都没有值也算相同。复制后的对象键顺序固定，所以按 JSON 比较就是逐字段比较。 */
export function sameControl(a: JunctionControl | undefined, b: JunctionControl | undefined): boolean {
  if (!a || !b) return a === b;
  return JSON.stringify(cloneControl(a)) === JSON.stringify(cloneControl(b));
}
