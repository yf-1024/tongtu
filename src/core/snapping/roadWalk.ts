import { bezierTangent } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { signedAngle } from '../math/vec';
import type { NodeId, SegmentId } from '../network/types';
import { isIntersectionNode } from '../network/laneLinks';
import type { NetworkView } from '../network/view';

// 沿一条"道路"（由延续节点串起来的路段链）行走：吸附引擎用它找路口对位的候选节点、
// 算到相邻路口的距离。道路在路口处取最直的那条臂继续，所以十字路口不会把道路截断。

/** 路口处继续沿同一条道路走的最大折角：超过它就认为道路到此为止（例如丁字路口的竖边）。 */
const CONTINUE_MAX_DEVIATION = (30 * Math.PI) / 180;
/** 单次行走最多经过的路段数（防止环路和超长道路拖慢每帧的吸附）。 */
const MAX_STEPS = 64;

/** 路段在节点处"离开节点"的单位方向。 */
export function outgoingTangent(view: NetworkView, sid: SegmentId, nid: NodeId): Vec2 {
  const seg = view.getSegment(sid)!;
  const c = view.getCurve(sid)!;
  if (seg.start === nid) return bezierTangent(c.bezier, 0);
  const t = bezierTangent(c.bezier, 1);
  return { x: -t.x, y: -t.y };
}

export interface WalkStop {
  readonly node: NodeId;
  /** 从出发点沿道路到该节点的弧长。 */
  readonly dist: number;
  /** 到达节点时的行进方向（单位向量）。 */
  readonly tangent: Vec2;
  /** 到达节点所经过的路段。 */
  readonly inSeg: SegmentId;
  /** 从该节点继续沿道路走的路段；道路到此为止时为 null。 */
  readonly nextSeg: SegmentId | null;
}

/**
 * 从路段 sid 上弧长 s 处出发，沿道路朝 end（forward）或 start 方向走，依次返回经过的节点。
 * 超过 maxDist 的第一个节点也会返回（调用方自己按距离筛选），之后停止。
 */
export function walkRoad(view: NetworkView, sid: SegmentId, s: number, forward: boolean, maxDist: number): WalkStop[] {
  const out: WalkStop[] = [];
  const visited = new Set<SegmentId>([sid]);
  let seg = view.getSegment(sid)!;
  let towardEnd = forward;
  const L = view.getCurve(sid)!.length;
  let dist = towardEnd ? L - s : s;
  for (let step = 0; step < MAX_STEPS; step++) {
    const node = towardEnd ? seg.end : seg.start;
    const back = outgoingTangent(view, seg.id, node);
    const tangent = { x: -back.x, y: -back.y };
    let next: SegmentId | null = null;
    let bestDev = CONTINUE_MAX_DEVIATION;
    const n = view.getNode(node)!;
    for (const o of n.segments) {
      if (o === seg.id) continue;
      const dev = Math.abs(signedAngle(tangent, outgoingTangent(view, o, node)));
      if (dev < bestDev || (dev === bestDev && next !== null && o < next)) {
        bestDev = dev;
        next = o;
      }
    }
    out.push({ node, dist, tangent, inSeg: seg.id, nextSeg: next });
    if (next === null || dist >= maxDist || visited.has(next)) break;
    visited.add(next);
    seg = view.getSegment(next)!;
    towardEnd = seg.start === node;
    dist += view.getCurve(next)!.length;
  }
  return out;
}

/** 路口（geometry/types.ts 的 isIntersection）：分合流点、分幅点不算，"距相邻路口"和路口对位都不认它们。 */
export function isJunctionNode(view: NetworkView, nid: NodeId): boolean {
  // 先按路段数排除，绝大多数节点不用求节点类型（每帧吸附都要调用）
  return view.getNode(nid)!.segments.length >= 3 && isIntersectionNode(view, nid);
}
