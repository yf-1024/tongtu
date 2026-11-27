import type { EffectiveControl, JunctionGeometry } from '../../core/geometry/types';
import { SIGNAL_ALL_RED, SIGNAL_YELLOW } from '../../core/network/signals';
import type { NodeId, SignalPlan } from '../../core/network/types';
import type { SignalState } from '../../core/geometry/signalState';

// 画面和信号模式看到的控制方式，以及"取信号路口当前状态"的接口（docs/modules/junction-signs.md"信号灯和直行待行区信息牌"）。

/**
 * 取一个信号路口当前的信号状态；不是信号路口、或者还没有模拟时间时为 null。
 * 由 app 提供实现：现在按模拟时间用 fixedTimeState 算，B1 的快照有了信号状态后改成读快照，
 * 渲染和界面都只认这个接口，不用跟着改。
 */
export type SignalStateSource = (nodeId: NodeId) => SignalState | null;

/** 无信号、没有标志：?signals=off 时自动装的灯按它显示。 */
const AUTO_UNSIGNALIZED: EffectiveControl = { kind: 'unsignalized', signs: [], auto: true };

/**
 * 画面和信号模式显示的控制方式。autoSignals 为假（?signals=off）时，自动装的灯（auto 且是信号灯）
 * 按无信号、没有标志显示，与模拟里按先到先走处理一致。
 */
export function displayedControl(j: Pick<JunctionGeometry, 'control'>, autoSignals: boolean): EffectiveControl | null {
  const c = j.control;
  if (!c) return null;
  if (!autoSignals && c.auto && c.kind === 'signal') return AUTO_UNSIGNALIZED;
  return c;
}

/** 状态在周期里的位置（秒，从第一个相位的绿灯开始算）：时间条上的竖线。 */
export function cyclePosition(plan: SignalPlan, state: SignalState): number {
  let t = 0;
  for (let i = 0; i < state.phase && i < plan.phases.length; i++) t += plan.phases[i]!.green + SIGNAL_YELLOW + SIGNAL_ALL_RED;
  return t + state.elapsed;
}
