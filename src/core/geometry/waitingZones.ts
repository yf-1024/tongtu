import type { Vec2 } from '../math/types';
import { cumulativeLengths, offsetPolyline, polylineIntersections } from '../math/polyline';
import type { SegmentId, SignalPhase, SignalPlan } from '../network/types';
import { WAITING_ZONE_CHECK_WIDTH, WAITING_ZONE_CLEARANCE, WAITING_ZONE_MIN_LENGTH } from './constants';
import { pointAt } from './controlMarkings';
import { type ZoneBasis, straightWaitingZoneProblem, waitingZoneProblem } from './signalPlanCheck';
import type { JunctionMovement, LaneConnection, StraightZoneIssue } from './types';

// 左转待转区和直行待行区：待行区停在哪里（docs/modules/junction-markings.md"待转区和直行待行区"）。

type Junction = ZoneBasis & { readonly connections: readonly LaneConnection[] };

const xy = (pts: readonly { x: number; y: number }[]): Vec2[] => pts.map((p) => ({ x: p.x, y: p.y }));

/** 第一次亮绿灯的相位（lit 为真）的前一个相位（循环意义上）；没有亮绿灯的相位时为 null。 */
function phaseBefore(plan: SignalPlan, lit: (p: SignalPhase) => boolean): SignalPhase | null {
  const n = plan.phases.length;
  const first = plan.phases.findIndex(lit);
  return first < 0 ? null : plan.phases[(first - 1 + n) % n]!;
}

/** 相位 phase 里亮绿灯、不是从进口道 approach 驶入的流向的全部连接。 */
function otherConnections(j: Junction, phase: SignalPhase, approach: SegmentId): LaneConnection[] {
  const out: LaneConnection[] = [];
  for (const m of phase.movements) {
    if (m.from === approach) continue;
    const jm = j.movements.find((x) => x.from === m.from && x.to === m.to);
    if (jm) for (const k of jm.connections) out.push(j.connections[k]!);
  }
  return out;
}

/** 连接 c 沿路径到 others 的路径第一次相交处之前 WAITING_ZONE_CLEARANCE 的弧长；不相交时为 Infinity。 */
function stopBefore(c: LaneConnection, others: readonly LaneConnection[]): number {
  const a = xy(c.path.points);
  let hit = Infinity;
  for (const o of others) {
    const r = polylineIntersections(a, c.path.lengths, xy(o.path.points), o.path.lengths);
    if (r.crossings.length > 0) hit = Math.min(hit, r.crossings[0]!.sa);
  }
  return hit - WAITING_ZONE_CLEARANCE;
}

/** 待行区不短于最短长度：从驶入臂人行横道的远边（crosswalkExit，没有人行横道时从端口）量起，待行区从那里画起。 */
const longEnough = (c: LaneConnection, stop: number) => stop - (c.crosswalkExit ?? 0) >= WAITING_ZONE_MIN_LENGTH;

/** 每条连接 ks 的 waitStop（stopBefore）；不相交、或不到最短长度的连接不含。 */
function stopsBefore(j: Junction, ks: readonly number[], others: readonly LaneConnection[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const k of ks) {
    const c = j.connections[k]!;
    const stop = stopBefore(c, others);
    if (Number.isFinite(stop) && longEnough(c, stop)) out.set(k, stop);
  }
  return out;
}

/**
 * 方案 plan 在进口道 approach 设待转区时，每条左转连接（connections 里的序号）的 waitStop：
 * 前一个相位里亮绿灯的其他进口流向的路径第一次与它相交处之前 4 m。不满足待转区条件（waitingZoneProblem）时为空。
 * 同一条进口车道的左转连接（几条主连接和额外落点）共用一块待转区、一个等待点（模拟按组合计占用，Holds.zoneSlot）：
 * 取各自等待点的最小值。主连接不相交、或自己的待转区不到 WAITING_ZONE_MIN_LENGTH 时不含它，也不参与取最小值；
 * 额外落点不相交时用共用的等待点，自己的待转区不到最短长度时不含它，设了待转区时这条额外落点去掉（placeWaitingZones）。
 * 一条主连接都不含时这条车道没有待转区。界面用它判断"路口太小，放不下待转区"（结果为空）。
 */
export function waitingZoneStops(j: Junction, plan: SignalPlan, approach: SegmentId): Map<number, number> {
  if (waitingZoneProblem(j, plan, approach) !== null) return new Map();
  const left = j.movements.find((m) => m.from === approach && m.turn === 'left')!;
  const prev = phaseBefore(plan, (p) => p.movements.some((x) => x.from === left.from && x.to === left.to))!;
  const others = otherConnections(j, prev, approach);
  const lanes = new Map<number, { k: number; stop: number }[]>();
  for (const k of left.connections) {
    const c = j.connections[k]!;
    const stop = stopBefore(c, others);
    const fits = Number.isFinite(stop) ? longEnough(c, stop) : c.alternate === true;
    if (fits) lanes.set(c.from.laneIndex, [...(lanes.get(c.from.laneIndex) ?? []), { k, stop }]);
  }
  const out = new Map<number, number>();
  for (const group of lanes.values()) {
    if (group.every(({ k }) => j.connections[k]!.alternate)) continue;
    const stop = Math.min(...group.map((x) => x.stop));
    for (const { k } of group) if (longEnough(j.connections[k]!, stop)) out.set(k, stop);
  }
  return out;
}

const laneKey = (l: LaneConnection['to']) => `${l.segment}:${l.laneIndex}`;
/** 同一条进口车道驶向同一出口路段的连接（共用一块左转待转区）。 */
const groupKey = (c: LaneConnection) => `${c.from.segment}:${c.from.laneIndex}>${c.to.segment}`;
/** 一条连接：驶入车道到驶出车道。 */
const connectionKey = (c: LaneConnection) => `${c.from.segment}:${c.from.laneIndex}>${laneKey(c.to)}`;

/** 进口道 approach 的专用直行车道（驶入车道的连接都是直行）上的直行连接，按 connections 的顺序。 */
function dedicatedStraights(j: Junction, approach: SegmentId): number[] {
  const turnsOf = new Map<number, Set<string>>();
  j.connections.forEach((c) => {
    if (c.from.segment !== approach) return;
    const set = turnsOf.get(c.from.laneIndex) ?? new Set<string>();
    set.add(c.turn);
    turnsOf.set(c.from.laneIndex, set);
  });
  const out: number[] = [];
  for (const m of j.movements) {
    if (m.from !== approach || m.turn !== 'straight') continue;
    for (const k of m.connections) {
      const turns = turnsOf.get(j.connections[k]!.from.laneIndex)!;
      if (turns.size === 1) out.push(k);
    }
  }
  return out.sort((a, b) => a - b);
}

/**
 * 不看与其他待行区交叉时，方案 plan 在进口道 approach 设直行待行区的 waitStop：只给专用直行车道上的直行连接，
 * 沿路径到前一个相位（横向左转）里亮绿灯的流向路径第一次相交处之前 4 m，算法与左转待转区相同。
 */
function straightCandidates(j: Junction, plan: SignalPlan, approach: SegmentId): { stops: Map<number, number>; issue: StraightZoneIssue | null } {
  const ks = dedicatedStraights(j, approach);
  if (ks.length === 0) return { stops: new Map(), issue: 'noLane' };
  const straights = j.movements.filter((m) => m.from === approach && m.turn === 'straight');
  const prev = phaseBefore(plan, (p) => p.movements.some((x) => straights.some((m) => m.from === x.from && m.to === x.to)))!;
  const others = otherConnections(j, prev, approach);
  const stops = stopsBefore(j, ks, others);
  return { stops, issue: stops.size === 0 ? 'tooSmall' : null };
}

/**
 * 待行区在平面上的轮廓（闭合折线）：路径从人行横道远边（crosswalkExit，没有人行横道时从端口）到 waitStop，两侧各半个车道宽。
 * 待行区标线从人行横道远边画起，人行横道里的路径段不属于待行区，不参与交叉判断。
 */
function outline(c: LaneConnection, stop: number): { pts: Vec2[]; cum: number[] } {
  const path = c.path;
  const from = c.crosswalkExit ?? 0;
  const pts: Vec2[] = [xy([pointAt(path, from)])[0]!];
  for (let i = 0; i < path.points.length && path.lengths[i]! < stop; i++) if (path.lengths[i]! > from) pts.push(xy([path.points[i]!])[0]!);
  pts.push(xy([pointAt(path, stop)])[0]!);
  const half = WAITING_ZONE_CHECK_WIDTH / 2;
  const left = offsetPolyline(pts, -half);
  const right = offsetPolyline(pts, half).reverse();
  const ring = [...left, ...right, left[0]!];
  return { pts: ring, cum: cumulativeLengths(ring) };
}

/** 两个轮廓的边线相交或重叠。 */
function outlinesCross(a: { pts: Vec2[]; cum: number[] }, b: { pts: Vec2[]; cum: number[] }): boolean {
  const r = polylineIntersections(a.pts, a.cum, b.pts, b.cum);
  return r.crossings.length > 0 || r.overlap;
}

export interface ZoneLayout {
  /** 设了待行区、放得下的连接（connections 里的序号）的 waitStop。 */
  readonly stops: ReadonlyMap<number, number>;
  /** 方案里设了直行待行区、满足条件（straightWaitingZoneProblem 为 null）但放不出来的进口道和原因。 */
  readonly straightIssues: ReadonlyMap<SegmentId, StraightZoneIssue>;
}

/**
 * 方案里全部待行区的 waitStop。左转待转区见 waitingZoneStops；直行待行区按 straightCandidates，
 * 轮廓与同一路口别的进口道的左转待转区、直行待行区相交时整个进口道不生成（第 12.6.6 条：待行区标线不得交叉），
 * 两个直行待行区互相交叉时两个都不生成。同一进口道的待行区从停止线并排出发，不算交叉。
 */
function zoneLayout(j: Junction, plan: SignalPlan): ZoneLayout {
  const stops = new Map<number, number>();
  const straightIssues = new Map<SegmentId, StraightZoneIssue>();
  for (const approach of plan.waitingZones ?? []) for (const [k, s] of waitingZoneStops(j, plan, approach)) stops.set(k, s);
  const straight = plan.straightWaitingZones ?? [];
  if (straight.length === 0) return { stops, straightIssues };
  const candidates = new Map<SegmentId, Map<number, number>>();
  for (const approach of straight) {
    const r = straightCandidates(j, plan, approach);
    if (r.issue) straightIssues.set(approach, r.issue);
    else candidates.set(approach, r.stops);
  }
  // 额外落点的待转区不单独画（共用默认落点的），不参与交叉判断
  const shapes = (m: ReadonlyMap<number, number>) =>
    [...m].filter(([k]) => !j.connections[k]!.alternate).map(([k, s]) => ({ seg: j.connections[k]!.from.segment, shape: outline(j.connections[k]!, s) }));
  const placed = shapes(stops);
  const pending = [...candidates].map(([approach, m]) => ({ approach, m, shapes: shapes(m) }));
  for (const c of pending) {
    const others = [...placed, ...pending.filter((o) => o !== c).flatMap((o) => o.shapes)].filter((o) => o.seg !== c.approach);
    if (c.shapes.some((a) => others.some((b) => outlinesCross(a.shape, b.shape)))) straightIssues.set(c.approach, 'crossing');
  }
  for (const c of pending) if (!straightIssues.has(c.approach)) for (const [k, s] of c.m) stops.set(k, s);
  return { stops, straightIssues };
}

export interface WaitingZonePlacement {
  /** all 去掉驶入生效的直行待行区直行出口车道的额外落点，设了待行区、放得下的连接加上 waitStop。 */
  readonly connections: readonly LaneConnection[];
  /** connections 的流向。 */
  readonly movements: readonly JunctionMovement[];
  /** 方案里设了直行待行区、满足条件但放不出来的进口道和原因。 */
  readonly straightIssues: ReadonlyMap<SegmentId, StraightZoneIssue>;
}

/**
 * 生效的待行区：all 是含额外落点的全部连接，movementsOf 给出一组连接的流向。
 * 设了直行待行区、满足 straightWaitingZoneProblem 的进口道先按生效算：横向左转驶入它直行出口车道的额外落点去掉
 * （laneRules.ts"额外落点"），再判放不放得下；放不下的进口道移出、额外落点放回后重判。生效的集合只减不增，最多判进口道数轮。
 * 都放得下后，设了左转待转区的车道上自己的待转区太短的额外落点去掉（待转区优先），去掉后再重判一次全部待行区。
 */
export function placeWaitingZones(
  input: readonly LaneConnection[],
  movementsOf: (connections: readonly LaneConnection[]) => JunctionMovement[],
  basis: ZoneBasis,
  plan: SignalPlan | null,
): WaitingZonePlacement {
  const straightIssues = new Map<SegmentId, StraightZoneIssue>();
  let all = input;
  let placed = plan ? (plan.straightWaitingZones ?? []).filter((s) => straightWaitingZoneProblem(basis, plan, s) === null) : [];
  for (;;) {
    const exits = new Set(all.filter((c) => c.turn === 'straight' && placed.includes(c.from.segment)).map((c) => laneKey(c.to)));
    const connections = exits.size === 0 ? all : all.filter((c) => !(c.alternate && exits.has(laneKey(c.to))));
    const movements = movementsOf(connections);
    if (!plan || ((plan.waitingZones ?? []).length === 0 && placed.length === 0)) return { connections, movements, straightIssues };
    const lay = zoneLayout({ arms: basis.arms, movements, connections }, { ...plan, straightWaitingZones: placed });
    const failed = placed.filter((s) => lay.straightIssues.has(s));
    if (failed.length === 0) {
      const out = [...connections];
      for (const [k, waitStop] of lay.stops) out[k] = { ...out[k]!, waitStop };
      // 设了左转待转区的车道：自己的待转区不到最短长度的额外落点去掉（待转区优先）
      const zoned = new Set(out.filter((c) => c.turn === 'left' && !c.alternate && c.waitStop !== undefined).map(groupKey));
      const dropped = new Set(out.filter((c) => c.alternate && c.waitStop === undefined && zoned.has(groupKey(c))).map(connectionKey));
      if (dropped.size === 0) return { connections: out, movements, straightIssues };
      // 去掉的额外落点不再挡其他进口的待行区，重算
      all = all.filter((c) => !(c.alternate && dropped.has(connectionKey(c))));
      continue;
    }
    for (const s of failed) straightIssues.set(s, lay.straightIssues.get(s)!);
    placed = placed.filter((s) => !failed.includes(s));
  }
}
