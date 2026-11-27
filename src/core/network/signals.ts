import type { JunctionControl, Movement, SignalPhase, SignalPlan } from './types';

// 路口控制（docs/modules/junction-settings.md"数据"）的常量，以及控制数据的复制、比较。

/** 每个相位绿灯之后的黄灯时长（秒）。 */
export const SIGNAL_YELLOW = 3;
/** 黄灯之后的全红时长（秒）。 */
export const SIGNAL_ALL_RED = 2;
export const SIGNAL_GREEN_MIN = 5;
export const SIGNAL_GREEN_MAX = 120;

/** 感应控制相位实际用的最短绿灯：方案没写时取 SIGNAL_GREEN_MIN，不超过最长绿灯。模拟、编辑器、测量共用。 */
export function actuatedMinGreen(p: SignalPhase): number {
  return Math.min(p.green, p.minGreen ?? SIGNAL_GREEN_MIN);
}

/** 周期：所有相位的绿灯、黄灯、全红之和。 */
export function cycleLength(plan: SignalPlan): number {
  let c = 0;
  for (const p of plan.phases) c += p.green + SIGNAL_YELLOW + SIGNAL_ALL_RED;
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
  } = { phases: plan.phases.map(clonePhase), offset: plan.offset };
  if (plan.actuated !== undefined) out.actuated = plan.actuated;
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
