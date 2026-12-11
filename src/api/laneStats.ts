import { TURN_BIT_LEFT, TURN_BIT_RIGHT, TURN_BIT_STRAIGHT, TURN_BIT_UTURN } from './laneTable';
import type { LaneData } from './simBackend';

// 把按车道边排列的负载数组汇总成车道、方向两级。车道 = 同一路段、同一方向、同一 laneIndex 的车道边
// （进口道展宽、掉头区会把一条车道切成几段边）。

export type Direction = 'forward' | 'backward';

export const round = (v: number, digits = 2): number => Math.round(v * 10 ** digits) / 10 ** digits;
/** NaN（没有观测）转 null。 */
export const orNull = (v: number): number | null => (Number.isNaN(v) ? null : v);

export interface LaneAgg {
  readonly direction: Direction;
  readonly laneIndex: number;
  readonly turns: readonly ('left' | 'straight' | 'right' | 'uturn')[];
  /** 流量（辆/小时）：这条车道各段边里最大的一个。 */
  readonly flow: number;
  /** 平均车速（m/s）和车速比：有观测的边按边长加权；都没有观测时为 null。 */
  readonly speed: number | null;
  readonly speedRatio: number | null;
  readonly speedLimit: number;
  readonly vehicles: number;
  readonly queued: number;
}

/** 路段 segment 的各条机动车道。 */
export function laneAggregates(data: LaneData, segment: number): LaneAgg[] {
  const { table, load } = data;
  const byLane = new Map<number, number[]>();
  for (const i of table.bySegment.get(segment) ?? []) {
    const key = table.direction[i]! * 1000 + table.laneIndex[i]!;
    const list = byLane.get(key);
    if (list) list.push(i);
    else byLane.set(key, [i]);
  }
  const out: LaneAgg[] = [];
  for (const [key, items] of [...byLane].sort((a, b) => a[0] - b[0])) {
    const first = items[0]!;
    const turnMask = items.reduce((m, i) => m | table.turns[i]!, 0);
    const turns: LaneAgg['turns'][number][] = [];
    if (turnMask & TURN_BIT_LEFT) turns.push('left');
    if (turnMask & TURN_BIT_STRAIGHT) turns.push('straight');
    if (turnMask & TURN_BIT_RIGHT) turns.push('right');
    if (turnMask & TURN_BIT_UTURN) turns.push('uturn');
    const w = weighted(data, items);
    out.push({
      direction: table.direction[first] === 0 ? 'forward' : 'backward',
      laneIndex: key % 1000,
      turns,
      flow: Math.max(...items.map((i) => load.flow[table.edge[i]!]!)),
      speed: w.speed,
      speedRatio: w.speedRatio,
      speedLimit: table.speedLimit[first]!,
      vehicles: items.reduce((s, i) => s + load.count[table.edge[i]!]!, 0),
      queued: items.reduce((s, i) => s + load.queued[table.edge[i]!]!, 0),
    });
  }
  return out;
}

function weighted(data: LaneData, items: readonly number[]): { speed: number | null; speedRatio: number | null } {
  const { table, load } = data;
  let length = 0;
  let speed = 0;
  let ratio = 0;
  for (const i of items) {
    const e = table.edge[i]!;
    const v = load.speed[e]!;
    if (Number.isNaN(v)) continue;
    length += table.length[i]!;
    speed += v * table.length[i]!;
    ratio += load.speedRatio[e]! * table.length[i]!;
  }
  return length > 0 ? { speed: speed / length, speedRatio: ratio / length } : { speed: null, speedRatio: null };
}

export interface DirectionAgg {
  readonly direction: Direction;
  /** 各车道流量之和（辆/小时）。 */
  readonly flow: number;
  readonly speed: number | null;
  readonly speedRatio: number | null;
  readonly vehicles: number;
  readonly queued: number;
  readonly lanes: number;
}

/** 路段各方向的汇总；没有机动车道的方向不列。 */
export function directionAggregates(data: LaneData, segment: number): DirectionAgg[] {
  const lanes = laneAggregates(data, segment);
  const { table } = data;
  const items = table.bySegment.get(segment) ?? [];
  return (['forward', 'backward'] as const).flatMap((direction) => {
    const mine = lanes.filter((l) => l.direction === direction);
    if (mine.length === 0) return [];
    const w = weighted(data, items.filter((i) => (table.direction[i] === 0) === (direction === 'forward')));
    return [
      {
        direction,
        flow: mine.reduce((s, l) => s + l.flow, 0),
        speed: w.speed,
        speedRatio: w.speedRatio,
        vehicles: mine.reduce((s, l) => s + l.vehicles, 0),
        queued: mine.reduce((s, l) => s + l.queued, 0),
        lanes: mine.length,
      },
    ];
  });
}
