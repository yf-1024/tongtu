import { GREEN_WAVE_SPEED_MAX, GREEN_WAVE_SPEED_MIN, greenWaveCorridor, phaseGreenStart } from '../core/network/greenWave';
import { cycleLength } from '../core/network/signals';
import type { GreenWaveId, NodeId, SignalPlan } from '../core/network/types';
import { speedOf } from '../core/network/segmentSpeed';
import type { NetworkView } from '../core/network/view';

// 绿波工具（docs/modules/green-wave.md"时距图"）的面板数据：选了哪些路口、时距图。

/** 子面板发回的绿波操作。index 是路口在点选顺序里的序号。edit 打开一条已有的绿波记录。 */
export type GreenWaveAction =
  | { readonly kind: 'enter' }
  | { readonly kind: 'exit' }
  | { readonly kind: 'clear' }
  | { readonly kind: 'removeLast' }
  | { readonly kind: 'edit'; readonly waveId: GreenWaveId }
  | { readonly kind: 'speed'; readonly delta: number }
  | { readonly kind: 'offset'; readonly index: number; readonly delta: number }
  | { readonly kind: 'generate' };

/** 时距图里一个路口的一行。 */
export interface GreenWaveRow {
  readonly nodeId: NodeId;
  /** 离第一个路口的沿线距离（米）。 */
  readonly distance: number;
  readonly cycle: number;
  readonly offset: number;
  /** 沿协调方向直行的绿灯时段（秒，在 [0, window) 内，已裁剪）。 */
  readonly greens: readonly (readonly [number, number])[];
  /** 感应控制：时距图按定时画，生成绿波时会改成定时控制。 */
  readonly actuated: boolean;
}

export interface GreenWaveDiagram {
  /** 横轴长度：两个公共周期（最长的周期）。 */
  readonly window: number;
  readonly rows: readonly GreenWaveRow[];
  /**
   * 绿波带：第一个路口协调直行的绿灯在 start 开始、持续 width 秒，沿线以车速 speed（m/s）推进，
   * 在距离 d 处的时刻是 start + d / speed。按第一个路口的周期 period 重复。
   */
  readonly band: { readonly start: number; readonly width: number; readonly speed: number; readonly period: number } | null;
}

export interface GreenWaveInfo {
  readonly nodeIds: readonly NodeId[];
  readonly speedKmh: number;
  readonly speedMin: number;
  readonly speedMax: number;
  /** 正在编辑已有的绿波记录（生成后更新这条记录）；新建为 false。 */
  readonly editing: boolean;
  /** 正在编辑的记录 id；新建时为 null。 */
  readonly waveId: GreenWaveId | null;
  /** 还不能生成的原因（不到 2 个、不相邻、路网变了以后不再满足条件）；可以生成时为 null。 */
  readonly problem: string | null;
  /** 选了 2 个及以上、满足条件时的时距图。 */
  readonly diagram: GreenWaveDiagram | null;
}

/** 周期为 cycle、在 [start, start + length) 亮绿灯（按周期重复）的时段，裁剪到 [0, window)。 */
export function repeatInWindow(start: number, length: number, cycle: number, window: number): [number, number][] {
  const out: [number, number][] = [];
  let s = start - Math.ceil((start + length) / cycle) * cycle;
  for (; s < window; s += cycle) {
    const a = Math.max(0, s);
    const b = Math.min(window, s + length);
    if (b > a) out.push([a, b]);
  }
  return out;
}

const planOf = (c: unknown): SignalPlan => (c as { plan: SignalPlan }).plan;

/** 绿波默认车速：第一段路（第一个到第二个路口之间到达第二个路口的路段）的限速。 */
export function defaultWaveSpeed(view: NetworkView, nodeIds: readonly NodeId[]): number | null {
  const c = nodeIds.length >= 2 ? greenWaveCorridor(view, nodeIds) : null;
  if (!c || typeof c === 'string') return null;
  const seg = view.getSegment(c.stops[1]!.movement.from);
  if (!seg) return null;
  return speedOf(view, seg);
}

/** 面板数据：nodeIds 是已经点选的路口（按点选顺序），speedKmh 是车速，waveId 是正在编辑的记录（新建时为 null）。 */
export function greenWaveInfo(view: NetworkView, nodeIds: readonly NodeId[], speedKmh: number, waveId: GreenWaveId | null = null): GreenWaveInfo {
  const base = {
    nodeIds,
    speedKmh,
    speedMin: GREEN_WAVE_SPEED_MIN,
    speedMax: GREEN_WAVE_SPEED_MAX,
    editing: waveId !== null,
    waveId,
  };
  if (nodeIds.length < 2) {
    return { ...base, problem: nodeIds.length === 0 ? '依次点选沿一条路相邻的信号路口' : '再点一个相邻的信号路口', diagram: null };
  }
  const c = greenWaveCorridor(view, nodeIds);
  if (typeof c === 'string') return { ...base, problem: c, diagram: null };
  const plans = c.junctions.map((j) => planOf(j.control));
  const window = 2 * Math.max(...plans.map(cycleLength));
  let band: GreenWaveDiagram['band'] = null;
  const rows = c.stops.map((stop, i): GreenWaveRow => {
    const plan = plans[i]!;
    const cycle = cycleLength(plan);
    const lit = (k: number) => plan.phases[k]!.movements.some((m) => m.from === stop.movement.from && m.to === stop.movement.to);
    const greens: [number, number][] = [];
    plan.phases.forEach((p, k) => {
      if (lit(k)) greens.push(...repeatInWindow(plan.offset + phaseGreenStart(plan, k), p.green, cycle, window));
    });
    greens.sort((a, b) => a[0] - b[0]);
    // 绿波带从第一个路口协调直行第一次亮绿灯的相位出发，与 planGreenWave 对齐的是同一个时刻
    const k0 = plan.phases.findIndex((_, k) => lit(k));
    if (i === 0 && k0 >= 0) {
      band = { start: plan.offset + phaseGreenStart(plan, k0), width: plan.phases[k0]!.green, speed: speedKmh / 3.6, period: cycle };
    }
    return { nodeId: stop.nodeId, distance: stop.distance, cycle, offset: plan.offset, greens, actuated: plan.actuated === true };
  });
  return { ...base, problem: null, diagram: { window, rows, band } };
}
