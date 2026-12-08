import type { NodeId } from './types';
import type { NetworkView, ReadonlyRoadNode, ReadonlyRoadSegment } from './view';

// 沿一条路往两端走：经过 2 条臂的节点（延续、变宽点、进出口、路段人行横道），停在路口、分合流点等 3 条臂以上的节点。

/** 沿路走过的一个节点。 */
export interface RoadWalkStep {
  readonly node: ReadonlyRoadNode;
  /** 从出发节点沿路走过来的距离（米）。 */
  readonly distance: number;
  /** 当前的横断面幅序与出发路段相反：比较幅序时用 n − 1 − i 换算。 */
  readonly reversed: boolean;
}

/**
 * 从节点 from 沿路段 seg 往外走，每到一个节点调一次 visit；visit 返回 true 或到了 3 条臂以上的节点时停。
 * maxDistance 是沿路最远走多远；sameSection 给定时横断面不同就停（进出口的间距只在同一条组合路段上量）。
 */
export function walkAlongRoad(
  view: NetworkView,
  from: NodeId,
  seg: ReadonlyRoadSegment,
  maxDistance: number,
  visit: (step: RoadWalkStep) => boolean | void,
  sameSection?: string,
): void {
  let distance = 0;
  let at = from;
  let cur = seg;
  const startRev = seg.end === from;
  for (;;) {
    distance += view.getCurve(cur.id)!.length;
    if (distance > maxDistance) return;
    const reversed = (cur.start === at) === startRev;
    const next = cur.start === at ? cur.end : cur.start;
    if (next === from) return;
    const node = view.getNode(next)!;
    if (visit({ node, distance, reversed })) return;
    if (node.segments.length !== 2 || node.segments[0] === node.segments[1]) return;
    const other = view.getSegment(node.segments[0] === cur.id ? node.segments[1]! : node.segments[0]!)!;
    if (sameSection !== undefined && other.crossSectionId !== sameSection) return;
    at = next;
    cur = other;
  }
}

/** 沿路找到的一个进出口，from、to 已换算成出发路段的幅序。 */
export interface SideOpeningFound {
  readonly nodeId: NodeId;
  readonly distance: number;
  readonly from: number;
  readonly to: number;
}

/**
 * 从节点 from 沿路段 seg 往外走，在同一条分隔带（幅序 median）上找第一个进出口。
 * 只经过同一个横断面的 2 条臂节点；maxDistance 是沿路最远走多远。
 */
export function walkToSideOpening(
  view: NetworkView,
  from: NodeId,
  seg: ReadonlyRoadSegment,
  csId: string,
  n: number,
  median: number,
  maxDistance: number,
): SideOpeningFound | null {
  let found: SideOpeningFound | null = null;
  walkAlongRoad(
    view,
    from,
    seg,
    maxDistance,
    ({ node, distance, reversed }) => {
      const o = node.sideOpening;
      if (!o) return;
      const map = (i: number) => (reversed ? n - 1 - i : i);
      const f = map(o.from);
      const t = map(o.to);
      if (Math.min(f, t) !== median) return;
      found = { nodeId: node.id, distance, from: f, to: t };
      return true;
    },
    csId,
  );
  return found;
}
