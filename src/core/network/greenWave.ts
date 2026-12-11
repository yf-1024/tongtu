import { type Changeset, cloneNode, combineChangesets, emptyChangeset, sameNode } from '../commands/Changeset';
import { buildJunctionGeometry } from '../geometry/junction';
import { signalPlanProblems } from '../geometry/signalPlanCheck';
import type { JunctionGeometry } from '../geometry/types';
import { compassName } from '../geometry/directions';
import { type ControlEditResult, planSetJunctionControl } from './controlOperations';
import { junctionSettingsProblems } from './controlRules';
import type { RoadNetwork } from './RoadNetwork';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { SIGNAL_GREEN_MAX, type SignalGap, clonePlan, cycleLength, planGap } from './signals';
import { settingsChange, withGreenWaves } from './trafficSettings';
import type { GreenWaveId, GreenWaveRecord, Movement, NodeId, RoadNode, RoadSegment, SegmentId, SignalPhase, SignalPlan } from './types';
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

const fail = (...errors: string[]): { readonly ok: false; readonly errors: string[]; readonly warnings: string[] } => ({ ok: false, errors, warnings: [] });

function sameNodes(a: readonly NodeId[], b: readonly NodeId[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** 生成绿波的结果：成功时带这条记录的 id（新建时是刚分配的）。 */
export type GreenWavePlanResult =
  | { readonly ok: true; readonly changeset: Changeset; readonly warnings: string[]; readonly waveId: GreenWaveId }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

/** 配时方案的指纹：clonePlan 的 JSON，与生成时存的比较判断配时有没有被单独改过。 */
export function planSignature(plan: SignalPlan): string {
  return JSON.stringify(clonePlan(plan));
}

/**
 * 沿 nodeIds（依次相邻的信号路口）从第一个往最后一个方向生成绿波：
 * 公共周期取最长的周期，其余路口按比例拉长绿灯；相位差使每个路口协调方向直行的绿灯开始时刻
 * = 第一个路口这个时刻 + 沿线距离 / 车速（取整到 1 s）。第一个路口的相位差不变。
 * 自动配时、感应控制的路口先转为定时方案。
 * waveId 为 null 时新建一条绿波记录，否则更新这条记录；两种情况下变更集里都带上设定的修改，撤销时记录一起回退。
 */
export function planGreenWave(net: RoadNetwork, nodeIds: readonly NodeId[], speedKmh: number, waveId: GreenWaveId | null = null): GreenWavePlanResult {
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
  const before = net.settings;
  // 同样的一串路口再生成一次（比如改了车速）是更新原来那条，不是又建一条
  const same = before.greenWaves?.find((w) => sameNodes(w.nodes, nodeIds));
  const id = waveId ?? same?.id ?? net.peekNextGreenWaveId();
  const record: GreenWaveRecord = {
    id,
    nodes: [...nodeIds],
    speedKmh,
    stops: plans.map((p, i) => ({ node: stops[i]!.nodeId, signature: planSignature(p) })),
  };
  const waves = [...(before.greenWaves ?? [])];
  const at = waves.findIndex((w) => w.id === id);
  if (at >= 0) waves[at] = record;
  else waves.push(record);
  const change = settingsChange(before, withGreenWaves(before, waves));
  const changeset: Changeset = {
    nodes: { added: [], removed: [], modified },
    segments: { added: [], removed: [], modified: [] },
    ...(change ?? {}),
  };
  return { ok: true, changeset, warnings: [], waveId: id };
}

/** 删除一条绿波记录；各路口配时不变。 */
export function planRemoveGreenWave(net: RoadNetwork, waveId: GreenWaveId): ControlEditResult {
  const before = net.settings;
  const waves = before.greenWaves ?? [];
  if (!waves.some((w) => w.id === waveId)) return fail('这条绿波不存在');
  const change = settingsChange(before, withGreenWaves(before, waves.filter((w) => w.id !== waveId)));
  return { ok: true, changeset: { ...emptyChangeset(), ...(change ?? {}) }, warnings: [] };
}

/** 存档里一条绿波记录的结构检查；不要求路口还存在（路口被拆后记录保留为失效）。 */
export function greenWaveRecordProblems(w: GreenWaveRecord): string[] {
  const out: string[] = [];
  if (!Number.isInteger(w.id) || w.id <= 0) out.push('id 不是正整数');
  if (w.nodes.length < 2) out.push('至少要有 2 个路口');
  if (new Set(w.nodes).size !== w.nodes.length) out.push('路口有重复');
  if (!(w.speedKmh >= GREEN_WAVE_SPEED_MIN && w.speedKmh <= GREEN_WAVE_SPEED_MAX)) {
    out.push(`车速 ${w.speedKmh} 不在 ${GREEN_WAVE_SPEED_MIN}–${GREEN_WAVE_SPEED_MAX} km/h 之间`);
  }
  if (w.stops.length !== w.nodes.length) out.push('配时指纹的个数与路口数不一致');
  else if (w.stops.some((s, i) => s.node !== w.nodes[i])) out.push('配时指纹与路口对不上');
  return out;
}

/** 绿波在列表里的状态和说法。路口被拆、不再是信号路口是失效；配时被单独改过是"配时已改"。 */
export interface GreenWaveStatus {
  readonly state: 'ok' | 'changed' | 'broken';
  /** broken、changed 的原因；ok 时为 null。 */
  readonly reason: string | null;
  /** 所在道路：有路名用路名，没有用道路等级名，取不到时"道路"。 */
  readonly road: string;
  /** 协调方向，如"东向"；节点都没了时"–"。 */
  readonly direction: string;
}

/** 节点还在的绿波节点，按原顺序。 */
function liveNodes(view: NetworkView, nodes: readonly NodeId[]): NodeId[] {
  return nodes.filter((id) => view.getNode(id) !== undefined);
}

function roadText(view: NetworkView, seg: Readonly<RoadSegment> | undefined): string {
  if (!seg) return '道路';
  if (seg.name) return seg.name;
  const cls = view.getCrossSection(seg.crossSectionId)?.roadClass;
  return cls ? ROAD_CLASS_NAMES[cls] : '道路';
}

/** 两个节点之间直接相连的那条路段。 */
function segmentBetween(view: NetworkView, a: NodeId, b: NodeId): SegmentId | null {
  for (const sid of view.getNode(a)?.segments ?? []) {
    const seg = view.getSegment(sid);
    if (seg && (seg.start === b || seg.end === b)) return sid;
  }
  return null;
}

/** 前两个还在的节点之间的路（失效记录也要给个所在道路）；找不到时返回 null。 */
function firstSegment(view: NetworkView, nodes: readonly NodeId[]): SegmentId | null {
  for (let i = 0; i + 1 < nodes.length; i++) {
    const link = linkBetween(view, nodes[i]!, nodes[i + 1]!);
    if (link) return link.depart;
    const direct = segmentBetween(view, nodes[i]!, nodes[i + 1]!);
    if (direct !== null) return direct;
  }
  return view.getNode(nodes[0] ?? -1)?.segments[0] ?? null;
}

function describe(view: NetworkView, wave: GreenWaveRecord): { road: string; direction: string } {
  const live = liveNodes(view, wave.nodes);
  const seg = view.getSegment(firstSegment(view, live) ?? -1);
  let direction = '–';
  if (live.length >= 2) {
    const a = view.getNode(live[0]!)!.position;
    const b = view.getNode(live[live.length - 1]!)!.position;
    if (a.x !== b.x || a.y !== b.y) direction = `${compassName(Math.atan2(b.y - a.y, b.x - a.x))}向`;
  }
  return { road: roadText(view, seg), direction };
}

/** 依次相邻：有一对不相邻时返回说法。 */
function adjacencyProblem(view: NetworkView, nodes: readonly NodeId[]): string | null {
  for (let i = 0; i + 1 < nodes.length; i++) {
    if (!linkBetween(view, nodes[i]!, nodes[i + 1]!)) return `第 ${i + 1} 个路口和第 ${i + 2} 个路口不沿路相邻`;
  }
  return null;
}

/**
 * 绿波现在还能不能用：路口都在、都是信号路口、仍然沿路相邻，且各路口配时与生成时一致。
 * 路口被拆、不再是信号路口时 state 为 broken；配时被单独改过（含改为自动方式）时 state 为 changed。
 * junctionOf 默认现算路口几何；界面传几何缓存里的那一份，免得每 2 秒重算。
 */
export function greenWaveStatus(
  view: NetworkView,
  wave: GreenWaveRecord,
  junctionOf: (id: NodeId) => JunctionGeometry | null = (id) => buildJunctionGeometry(view, id),
): GreenWaveStatus {
  const info = describe(view, wave);
  const broken = (reason: string): GreenWaveStatus => ({ state: 'broken', reason, road: info.road, direction: info.direction });
  for (let i = 0; i < wave.nodes.length; i++) {
    const id = wave.nodes[i]!;
    if (!view.getNode(id)) return broken(`第 ${i + 1} 个路口已不存在`);
    const j = junctionOf(id);
    if (!j || j.control === null) return broken(`第 ${i + 1} 个路口已不是路口`);
    if (j.control.kind !== 'signal') return broken(`第 ${i + 1} 个路口不是信号路口`);
  }
  const adjacent = adjacencyProblem(view, wave.nodes);
  if (adjacent) return broken(adjacent);
  for (let i = 0; i < wave.nodes.length; i++) {
    const control = junctionOf(wave.nodes[i]!)!.control;
    const plan = control?.kind === 'signal' ? control.plan : null;
    if (!plan || wave.stops[i]?.node !== wave.nodes[i] || wave.stops[i]?.signature !== planSignature(plan)) {
      return { state: 'changed', reason: `第 ${i + 1} 个路口的配时改过`, road: info.road, direction: info.direction };
    }
  }
  return { state: 'ok', reason: null, road: info.road, direction: info.direction };
}


/**
 * 给信号路口设定配时方案；nodeId 是绿波记录 waveId 的一个路口时，把新方案的指纹一起存进记录，
 * 这条记录才不会立刻变成"配时已改"。记录和路口的修改在同一个变更集里，撤销一次全部退回。
 */
export function planSetPlanInWave(net: RoadNetwork, nodeId: NodeId, plan: SignalPlan, waveId: GreenWaveId | null): ControlEditResult {
  const r = planSetJunctionControl(net, nodeId, { kind: 'signal', plan });
  if (!r.ok || waveId === null) return r;
  const wave = net.settings.greenWaves?.find((w) => w.id === waveId);
  const index = wave ? wave.stops.findIndex((s) => s.node === nodeId) : -1;
  const after = r.changeset.nodes.modified[0]?.after;
  const newPlan = after?.control?.kind === 'signal' ? after.control.plan : undefined;
  if (!wave || index < 0 || !newPlan) return r;
  const stops = wave.stops.map((s, i) => (i === index ? { node: nodeId, signature: planSignature(newPlan) } : s));
  const afterSettings = withGreenWaves(net.settings, (net.settings.greenWaves ?? []).map((w) => (w.id === wave.id ? { ...wave, stops } : w)));
  const change = settingsChange(net.settings, afterSettings);
  if (!change) return r;
  return { ...r, changeset: combineChangesets(r.changeset, { ...emptyChangeset(), ...change }) };
}
