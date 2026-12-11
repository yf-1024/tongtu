import { planGap } from '../core/network/signals';
import type { NodeId, SegmentId } from '../core/network/types';
import { weightedDelay } from '../sim/engine/junctionStats';
import { segmentLabel } from './labels';
import { type Direction, round } from './laneStats';
import { got } from './simBackend';
import type { ApiWorld } from './types';

export interface ApproachStatsInfo {
  readonly segment: SegmentId;
  readonly label: string;
  /** forward：驶入方向是 start → end。 */
  readonly direction: Direction;
  /** 进口车道上车速低于 1 m/s 的车数。 */
  readonly queuedVehicles: number;
  /** 排队长度（米）：车尾离停止线最远的距离。 */
  readonly queueMeters: number;
  /** 平均延误（秒/车）；没有观测为 null。 */
  readonly delaySeconds: number | null;
  /** 各转向流量（辆/小时）。 */
  readonly flowPerHour: { readonly left: number; readonly straight: number; readonly right: number; readonly uturn: number };
}

export interface JunctionRunStats {
  readonly time: number;
  /** 路口平均延误（秒/车），各进口按流量加权；没有观测为 null。 */
  readonly delaySeconds: number | null;
  /** 信号路口当前的相位；不是信号路口为 null。 */
  readonly signal: {
    readonly phase: number;
    readonly stage: 'green' | 'yellow' | 'allRed';
    /** 当前相位绿灯开始以来的秒数。 */
    readonly elapsedSeconds: number;
    /** 当前阶段还剩的秒数；感应控制的绿灯长度不定，为 null。 */
    readonly remainingSeconds: number | null;
  } | null;
  readonly approaches: readonly ApproachStatsInfo[];
}

/** 路口的运行统计：各进口排队、延误、转向流量，信号路口另有当前相位。 */
export async function junctionRunStats(world: ApiWorld, id: NodeId, time: number): Promise<JunctionRunStats> {
  const sim = world.sim!;
  const stats = got(await sim.junction(id), '路口统计');
  const now = sim.signal(id);
  const control = world.geometry.getJunction(id)?.control;
  let signal: JunctionRunStats['signal'] = null;
  if (now && control?.kind === 'signal') {
    const plan = control.plan;
    const gap = planGap(plan);
    const green = plan.phases[now.phase]?.green ?? 0;
    const end = now.stage === 'green' ? green : now.stage === 'yellow' ? green + gap.yellow : green + gap.yellow + gap.allRed;
    signal = {
      phase: now.phase,
      stage: now.stage,
      elapsedSeconds: round(now.elapsed, 1),
      remainingSeconds: plan.actuated ? null : round(Math.max(0, end - now.elapsed), 1),
    };
  }
  return {
    time,
    delaySeconds: orNullDelay(weightedDelay(stats.approaches)),
    signal,
    approaches: stats.approaches.map((a) => ({
      segment: a.segment,
      label: segmentLabel(world.network, a.segment),
      direction: a.direction === 0 ? 'forward' : 'backward',
      queuedVehicles: a.queueCount,
      queueMeters: round(a.queueLength, 1),
      delaySeconds: a.delay === null ? null : round(a.delay, 1),
      flowPerHour: { left: round(a.left, 1), straight: round(a.straight, 1), right: round(a.right, 1), uturn: round(a.uturn, 1) },
    })),
  };
}

const orNullDelay = (d: number | null): number | null => (d === null ? null : round(d, 1));
