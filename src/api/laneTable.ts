import { EDGE_CONNECTION, EDGE_LANE, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from '../sim/graph/types';
import type { LaneGraph } from '../sim/graph/types';

// 车道图的机动车道边和路网车道的对应：车道图转移给 Worker 之前在主线程抽出，Worker 返回的按边编号排列的数组靠它解读。

export const TURN_BIT_LEFT = 1;
export const TURN_BIT_STRAIGHT = 2;
export const TURN_BIT_RIGHT = 4;
export const TURN_BIT_UTURN = 8;

/** 下标 i 是第 i 条机动车道边（按车道图边编号升序），共 count 条。 */
export interface LaneTable {
  /** 车道图机动车边的总数（bikeEdgeStart）：Worker 返回的数组长度等于它，下标是车道图边编号。 */
  readonly edgeCount: number;
  /** 车道边的车道图边编号。 */
  readonly edge: Int32Array;
  readonly segment: Int32Array;
  /** 0 从 start 到 end，1 反向。 */
  readonly direction: Uint8Array;
  /** 车道在路段里的 laneIndex（从左到右，面向 start → end）。 */
  readonly laneIndex: Int32Array;
  /** 边长（米）。 */
  readonly length: Float64Array;
  /** 限速（m/s）。 */
  readonly speedLimit: Float64Array;
  /** 这条边驶出的路口连接里有哪些转向：TURN_BIT_* 的按位或；进接入口直连没有连接边，为 0。 */
  readonly turns: Uint8Array;
  /** 路段 id → 它的车道边在本表里的下标。 */
  readonly bySegment: ReadonlyMap<number, readonly number[]>;
}

const TURN_BITS: Record<number, number> = {
  [TURN_LEFT]: TURN_BIT_LEFT,
  [TURN_STRAIGHT]: TURN_BIT_STRAIGHT,
  [TURN_RIGHT]: TURN_BIT_RIGHT,
  [TURN_UTURN]: TURN_BIT_UTURN,
};

export function buildLaneTable(g: LaneGraph): LaneTable {
  const edges: number[] = [];
  for (let e = 0; e < g.bikeEdgeStart; e++) if (g.edgeKind[e] === EDGE_LANE) edges.push(e);
  const n = edges.length;
  const segment = new Int32Array(n);
  const direction = new Uint8Array(n);
  const laneIndex = new Int32Array(n);
  const length = new Float64Array(n);
  const speedLimit = new Float64Array(n);
  const turns = new Uint8Array(n);
  const bySegment = new Map<number, number[]>();
  edges.forEach((e, i) => {
    segment[i] = g.edgeSegment[e]!;
    direction[i] = g.edgeDirection[e]!;
    laneIndex[i] = g.edgeLane[e]!;
    length[i] = g.edgeLength[e]!;
    speedLimit[i] = g.edgeSpeed[e]!;
    let mask = 0;
    for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
      const next = g.succ[k]!;
      if (g.edgeKind[next] === EDGE_CONNECTION) mask |= TURN_BITS[g.edgeTurn[next]!] ?? 0;
    }
    turns[i] = mask;
    const list = bySegment.get(segment[i]!);
    if (list) list.push(i);
    else bySegment.set(segment[i]!, [i]);
  });
  return { edgeCount: g.bikeEdgeStart, edge: Int32Array.from(edges), segment, direction, laneIndex, length, speedLimit, turns, bySegment };
}
