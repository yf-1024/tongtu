import { type Changeset, cloneNode, sameNode } from '../commands/Changeset';
import { buildJunctionGeometry } from '../geometry/junction';
import { signalPlanProblems } from '../geometry/signalPlanCheck';
import type { JunctionGeometry } from '../geometry/types';
import type { ControlEditResult } from './controlOperations';
import { junctionSettingsProblems } from './controlRules';
import type { RoadNetwork } from './RoadNetwork';
import { SIGNAL_GREEN_MAX, type SignalGap, clonePlan, cycleLength, planGap } from './signals';
import type { Movement, NodeId, RoadNode, SegmentId, SignalPhase, SignalPlan } from './types';
import type { NetworkView } from './view';

// 绿波（docs/modules/junction-settings.md"修改操作"）：沿一串相邻的信号路口，按车速协调相位差，只协调一个方向。

/** 绿波车速的范围（km/h）。 */
export const GREEN_WAVE_SPEED_MIN = 10;
export const GREEN_WAVE_SPEED_MAX = 120;

/** 绿波经过的一个路口。 */
export interface GreenWaveStop {
  readonly nodeId: NodeId;
  /** 离第一个路口的沿线距离（米，节点到节点、沿路段中心线）。 */
  readonly distance: number;
  /** 沿协调方向直行的流向。 */
  readonly movement: Movement;
}

interface Link {
  /** 从 a 出发的路段。 */
  readonly depart: SegmentId;
  /** 到达 b 的路段。 */
  readonly arrive: SegmentId;
  readonly length: number;
}

/**
 * a、b 是否沿路相邻：由一条路段、或只隔着 2 条路段的节点（道路延续）的一串路段相连。几条都通时取最短的。
 */
function linkBetween(view: NetworkView, a: NodeId, b: NodeId): Link | null {
  let best: Link | null = null;
  for (const depart of view.getNode(a)?.segments ?? []) {
    let cur = a;
    let seg = depart;
    let length = 0;
    for (let guard = 0; guard < 10000; guard++) {
      const s = view.getSegment(seg);
      if (!s) break;
      length += view.getCurve(seg)?.length ?? 0;
      const far = s.start === cur ? s.end : s.start;
      if (far === b) {
        if (!best || length < best.length) best = { depart, arrive: seg, length };
        break;
      }
      const node = view.getNode(far);
      if (!node || far === a || node.segments.length !== 2) break;
      const next = node.segments.find((x) => x !== seg);
      if (next === undefined) break;
      cur = far;
      seg = next;
    }
  }
  return best;
}

type Corridor = { readonly stops: GreenWaveStop[]; readonly junctions: JunctionGeometry[] };

/**
 * 绿波经过的路口和每个路口沿协调方向直行的流向。nodeIds 从第一个往最后一个方向协调。
 * 不满足条件时给出原因：不到 2 个、重复、不是信号路口、不相邻、方向上没有直行。界面画时距图也用它。
 */
export function greenWaveCorridor(view: NetworkView, nodeIds: readonly NodeId[]): Corridor | string {
  if (nodeIds.length < 2) return '绿波至少要选 2 个相邻的信号路口';
  if (new Set(nodeIds).size !== nodeIds.length) return '同一个路口选了两次';
  const junctions: JunctionGeometry[] = [];
  for (let i = 0; i < nodeIds.length; i++) {
    const j = buildJunctionGeometry(view, nodeIds[i]!);
    if (!j || j.control?.kind !== 'signal') return `第 ${i + 1} 个路口不是信号路口`;
    junctions.push(j);
  }
  const links: Link[] = [];
  for (let i = 0; i + 1 < nodeIds.length; i++) {
    const l = linkBetween(view, nodeIds[i]!, nodeIds[i + 1]!);
    if (!l) return `第 ${i + 1} 个路口和第 ${i + 2} 个路口不沿路相邻`;
    links.push(l);
  }
  const stops: GreenWaveStop[] = [];
  let distance = 0;
  for (let i = 0; i < junctions.length; i++) {
    const j = junctions[i]!;
    const from = i > 0 ? links[i - 1]!.arrive : null;
    const to = i + 1 < junctions.length ? links[i]!.depart : null;
    const m = j.movements.find((x) => x.turn === 'straight' && (from === null || x.from === from) && (to === null || x.to === to));
    if (!m) return `第 ${i + 1} 个路口沿绿波方向没有直行`;
    if (i > 0) distance += links[i - 1]!.length;
    stops.push({ nodeId: nodeIds[i]!, distance, movement: { from: m.from, to: m.to } });
  }
  return { stops, junctions };
}

/** 第 k 个相位的绿灯在周期里开始的时刻（相对第一个相位的绿灯开始）。 */
export function phaseGreenStart(plan: SignalPlan, k: number): number {
  const gap = planGap(plan);
  let t = 0;
  for (let p = 0; p < k; p++) t += plan.phases[p]!.green + gap.yellow + gap.allRed;
  return t;
}

/** 按比例拉长绿灯到周期 cycle：取整到 1 s，余数加到最长的相位（相同时取前一个）上。 */
function stretch(phases: readonly SignalPhase[], cycle: number, gap: SignalGap): SignalPhase[] {
  const total = phases.reduce((s, p) => s + p.green, 0);
  const target = cycle - phases.length * (gap.yellow + gap.allRed);
  const greens = phases.map((p) => Math.floor((p.green * target) / total));
  let longest = 0;
  phases.forEach((p, i) => {
    if (p.green > phases[longest]!.green) longest = i;
  });
  greens[longest] = greens[longest]! + target - greens.reduce((s, g) => s + g, 0);
  return phases.map((p, i) => ({ ...p, green: greens[i]! }));
}

const fail = (...errors: string[]): ControlEditResult => ({ ok: false, errors, warnings: [] });

/**
 * 沿 nodeIds（依次相邻的信号路口）从第一个往最后一个方向生成绿波：
 * 公共周期取最长的周期，其余路口按比例拉长绿灯；相位差使每个路口协调方向直行的绿灯开始时刻
 * = 第一个路口这个时刻 + 沿线距离 / 车速（取整到 1 s）。第一个路口的相位差不变。
 * 自动配时、感应控制的路口先转为定时方案。
 */
export function planGreenWave(net: RoadNetwork, nodeIds: readonly NodeId[], speedKmh: number): ControlEditResult {
  if (!(speedKmh >= GREEN_WAVE_SPEED_MIN && speedKmh <= GREEN_WAVE_SPEED_MAX)) {
    return fail(`绿波车速要在 ${GREEN_WAVE_SPEED_MIN}–${GREEN_WAVE_SPEED_MAX} km/h 之间`);
  }
  const corridor = greenWaveCorridor(net, nodeIds);
  if (typeof corridor === 'string') return fail(corridor);
  const { stops, junctions } = corridor;
  const plans = junctions.map((j) => {
    const p = clonePlan((j.control as { plan: SignalPlan }).plan) as { -readonly [K in keyof SignalPlan]: SignalPlan[K] };
    delete p.actuated;
    return p;
  });
  const cycle = Math.max(...plans.map(cycleLength));
  for (let i = 0; i < plans.length; i++) {
    const p = plans[i]!;
    if (cycleLength(p) === cycle) continue;
    p.phases = stretch(p.phases, cycle, planGap(p));
    if (p.phases.some((ph) => ph.green > SIGNAL_GREEN_MAX)) {
      return fail(`第 ${i + 1} 个路口的绿灯拉长到公共周期 ${cycle} s 后超过 ${SIGNAL_GREEN_MAX} s`);
    }
  }
  const greenStart = plans.map((p, i) => {
    const m = stops[i]!.movement;
    const k = p.phases.findIndex((ph) => ph.movements.some((x) => x.from === m.from && x.to === m.to));
    return k < 0 ? null : phaseGreenStart(p, k);
  });
  const missing = greenStart.findIndex((t) => t === null);
  if (missing >= 0) return fail(`第 ${missing + 1} 个路口沿绿波方向的直行没有绿灯`);
  const speed = speedKmh / 3.6;
  const anchor = plans[0]!.offset + greenStart[0]!;
  for (let i = 1; i < plans.length; i++) {
    const x = anchor + stops[i]!.distance / speed - greenStart[i]!;
    let o = Math.round(((x % cycle) + cycle) % cycle);
    if (o >= cycle) o -= cycle;
    plans[i]!.offset = o;
  }
  const modified: { before: RoadNode; after: RoadNode }[] = [];
  for (let i = 0; i < plans.length; i++) {
    const id = stops[i]!.nodeId;
    const before = cloneNode(net.getNode(id)! as RoadNode);
    const after = cloneNode(before);
    after.control = { kind: 'signal', plan: plans[i]! };
    const problems = [...junctionSettingsProblems(net, id, after.control), ...signalPlanProblems(junctions[i]!, plans[i]!)];
    if (problems.length) return fail(`第 ${i + 1} 个路口：${problems[0]}`);
    if (!sameNode(before, after)) modified.push({ before, after });
  }
  const changeset: Changeset = { nodes: { added: [], removed: [], modified }, segments: { added: [], removed: [], modified: [] } };
  return { ok: true, changeset, warnings: [] };
}
