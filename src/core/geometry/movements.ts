import type { Vec2 } from '../math/types';
import { type ChunkBoxes, chunkBoxes, forEachNearSegmentPair, segmentIntersection } from '../math/polyline';
import { normalizeAngle } from '../math/vec';
import type { SegmentId } from '../network/types';
import type { JunctionMovement, LaneConnection, OppositePair } from './types';

// 路口的流向、相对的臂、流向冲突（docs/modules/junction-control.md"流向、相对的臂、流向冲突"）。

/** 相对的臂：方位角之差与 180° 相差不超过此值。 */
export const OPPOSITE_TOLERANCE = (30 * Math.PI) / 180;

interface ArmAngle {
  readonly segmentId: SegmentId;
  readonly angle: number;
}

/**
 * 相对的臂。所有方位角之差在 180° ± 30° 以内的臂对按偏差从小到大贪心配对，每条臂最多一对；
 * 偏差相同时按臂的顺序（先比第一条臂、再比第二条臂），结果确定。
 * 首尾都在这个节点的路段（环）有两条臂，不参与配对。
 */
export function findOppositePairs(arms: readonly ArmAngle[]): OppositePair[] {
  const count = new Map<SegmentId, number>();
  for (const a of arms) count.set(a.segmentId, (count.get(a.segmentId) ?? 0) + 1);
  const cands: { dev: number; i: number; j: number }[] = [];
  for (let i = 0; i < arms.length; i++) {
    for (let j = i + 1; j < arms.length; j++) {
      const a = arms[i]!;
      const b = arms[j]!;
      if (count.get(a.segmentId) !== 1 || count.get(b.segmentId) !== 1) continue;
      const dev = Math.abs(normalizeAngle(b.angle - a.angle) - Math.PI);
      if (dev <= OPPOSITE_TOLERANCE + 1e-9) cands.push({ dev, i, j });
    }
  }
  cands.sort((x, y) => x.dev - y.dev || x.i - y.i || x.j - y.j);
  const used = new Set<number>();
  const pairs: { i: number; j: number }[] = [];
  for (const c of cands) {
    if (used.has(c.i) || used.has(c.j)) continue;
    used.add(c.i);
    used.add(c.j);
    pairs.push(c);
  }
  pairs.sort((x, y) => x.i - y.i);
  return pairs.map((p) => [arms[p.i]!.segmentId, arms[p.j]!.segmentId] as const);
}

/**
 * 把机动车道连接按（驶入臂，驶出臂）归成流向，按两条臂在 arms 里的顺序排列。
 * isMotor(k)：connections[k] 是不是机动车道的连接（非机动车道不受信号灯控制，不归入流向）。
 */
export function buildMovements(
  connections: readonly LaneConnection[],
  isMotor: (k: number) => boolean,
  arms: readonly ArmAngle[],
): JunctionMovement[] {
  const order = new Map<SegmentId, number>();
  arms.forEach((a, i) => {
    if (!order.has(a.segmentId)) order.set(a.segmentId, i);
  });
  const groups = new Map<string, { from: SegmentId; to: SegmentId; turn: LaneConnection['turn']; conns: number[]; lanes: Set<number> }>();
  connections.forEach((c, k) => {
    if (!isMotor(k)) return;
    const key = `${c.from.segment}>${c.to.segment}`;
    let g = groups.get(key);
    if (!g) {
      g = { from: c.from.segment, to: c.to.segment, turn: c.turn, conns: [], lanes: new Set() };
      groups.set(key, g);
    }
    g.conns.push(k);
    g.lanes.add(c.from.laneIndex);
  });
  const rank = (s: SegmentId) => order.get(s) ?? Number.MAX_SAFE_INTEGER;
  return [...groups.values()]
    .sort((a, b) => rank(a.from) - rank(b.from) || rank(a.to) - rank(b.to) || a.from - b.from || a.to - b.to)
    .map((g) => ({
      from: g.from,
      to: g.to,
      turn: g.turn,
      connections: g.conns.sort((a, b) => a - b),
      fromLanes: [...g.lanes].sort((a, b) => a - b),
    }));
}

/** 两条路径（不同的驶入臂，起点不同）在平面上是否相交；共线重叠也算。 */
function pathsCross(a: readonly Vec2[], ba: ChunkBoxes, b: readonly Vec2[], bb: ChunkBoxes): boolean {
  let hit = false;
  forEachNearSegmentPair(ba, bb, (i, j) => {
    if (segmentIntersection(a[i]!, a[i + 1]!, b[j]!, b[j + 1]!) === null) return;
    hit = true;
    return true;
  });
  return hit;
}

/**
 * 流向冲突：两个流向的任意两条连接路径在平面上相交，或驶入同一条出口车道。
 * 只比较驶入臂不同、都不是掉头的流向：同一进口道的车流由车道和跟车解决，不是信号灯要分开的；
 * 掉头不进相位（跟随左转或直行的灯），它的冲突由模拟的让行规则处理。
 * connections 只含主连接（laneRules.ts）：左转的额外落点不计冲突，配时不因它变；它与同时放行的车流合流由模拟按让行规则处理。
 */
export function computeMovementConflicts(movements: readonly JunctionMovement[], connections: readonly LaneConnection[]): number[][] {
  const out: number[][] = movements.map(() => []);
  const boxes = new Map<number, { pts: readonly Vec2[]; boxes: ChunkBoxes; to: string }>();
  const pathOf = (k: number) => {
    let e = boxes.get(k);
    if (!e) {
      const c = connections[k]!;
      const pts: readonly Vec2[] = c.path.points;
      e = { pts, boxes: chunkBoxes(pts, 0), to: `${c.to.segment}:${c.to.laneIndex}` };
      boxes.set(k, e);
    }
    return e;
  };
  for (let i = 0; i < movements.length; i++) {
    const mi = movements[i]!;
    if (mi.turn === 'uturn') continue;
    for (let j = i + 1; j < movements.length; j++) {
      const mj = movements[j]!;
      if (mj.turn === 'uturn' || mj.from === mi.from) continue;
      let conflict = false;
      for (const a of mi.connections) {
        const pa = pathOf(a);
        for (const b of mj.connections) {
          const pb = pathOf(b);
          if (pa.to === pb.to || pathsCross(pa.pts, pa.boxes, pb.pts, pb.boxes)) {
            conflict = true;
            break;
          }
        }
        if (conflict) break;
      }
      if (conflict) {
        out[i]!.push(j);
        out[j]!.push(i);
      }
    }
  }
  for (const xs of out) xs.sort((a, b) => a - b);
  return out;
}
