import { bezierTangent } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { dot, neg } from '../math/vec';
import type { NodeId, SegmentId } from './types';
import type { NetworkView } from './view';

// 路链（docs/modules/road-planning.md"路链"）：度数为 2（不是分段点）、两侧横断面相同、切向连续的连续路段。
// 重画、拖动都以路链为单位。

/** 相邻两段在公共节点处切向夹角不超过它（弧度，约 3°）才算连续。 */
export const CHAIN_TANGENT_EPS = 0.05;

export interface RoadChain {
  /** 路段，沿路链方向排列。 */
  readonly segments: readonly SegmentId[];
  /** 节点，沿路链方向，个数 = 路段数 + 1；首尾是路链两端。 */
  readonly nodes: readonly NodeId[];
  /** 第 i 段的方向是否与路链方向相同（start → end 沿路链方向）。 */
  readonly forward: readonly boolean[];
}

/** 节点处路段 sid 沿路链"离开节点"的单位切向。 */
function leaving(view: NetworkView, sid: SegmentId, nid: NodeId): Vec2 {
  const seg = view.getSegment(sid)!;
  const bz = view.getCurve(sid)!.bezier;
  return seg.start === nid ? bezierTangent(bz, 0) : neg(bezierTangent(bz, 1));
}

/** 从节点 nid 沿路段 sid 到达后，路链能否继续走 next（节点度数 2、横断面相同、切向连续）。 */
function continues(view: NetworkView, nid: NodeId, sid: SegmentId, sameCrossSection: boolean): SegmentId | null {
  const node = view.getNode(nid);
  // 分段点把一条路分成两条：路链到这里为止
  if (!node || node.segments.length !== 2 || node.splitPoint) return null;
  const nextId = node.segments[0] === sid ? node.segments[1]! : node.segments[0]!;
  if (nextId === sid) return null;
  const a = view.getSegment(sid)!;
  const b = view.getSegment(nextId)!;
  if (sameCrossSection && a.crossSectionId !== b.crossSectionId) return null;
  // 到达节点的方向（沿路链）与离开节点的方向同向：离开方向取 a 在这里的反向
  if (dot(leaving(view, nextId, nid), neg(leaving(view, sid, nid))) < Math.cos(CHAIN_TANGENT_EPS)) return null;
  return nextId;
}

/** 以 seed 为种子向两端延伸出路链（sameCrossSection 为 false 时不要求横断面相同，匝道近主线一段换单车道用）；路链方向取 seed 的 start → end。环形路链（回到自己）在回到种子时停止。 */
export function findRoadChain(view: NetworkView, seed: SegmentId, sameCrossSection = true): RoadChain | null {
  const seedSeg = view.getSegment(seed);
  if (!seedSeg) return null;
  const segments: SegmentId[] = [seed];
  const forward: boolean[] = [true];
  const nodes: NodeId[] = [seedSeg.start, seedSeg.end];
  const seen = new Set<SegmentId>([seed]);
  // 向后（终点方向）
  for (;;) {
    const tail = nodes[nodes.length - 1]!;
    const next = continues(view, tail, segments[segments.length - 1]!, sameCrossSection);
    if (next === null || seen.has(next)) break;
    const seg = view.getSegment(next)!;
    seen.add(next);
    segments.push(next);
    forward.push(seg.start === tail);
    nodes.push(seg.start === tail ? seg.end : seg.start);
  }
  // 向前（起点方向）
  for (;;) {
    const head = nodes[0]!;
    const next = continues(view, head, segments[0]!, sameCrossSection);
    if (next === null || seen.has(next)) break;
    const seg = view.getSegment(next)!;
    seen.add(next);
    segments.unshift(next);
    forward.unshift(seg.end === head);
    nodes.unshift(seg.end === head ? seg.start : seg.end);
  }
  return { segments, nodes, forward };
}

/** 路链沿方向的曲线：每段按路链方向排列的贝塞尔（逆向的段反转）。 */
export function chainBeziers(view: NetworkView, chain: RoadChain) {
  return chain.segments.map((sid, i) => {
    const bz = view.getCurve(sid)!.bezier;
    return chain.forward[i] ? bz : { p0: bz.p3, p1: bz.p2, p2: bz.p1, p3: bz.p0 };
  });
}
