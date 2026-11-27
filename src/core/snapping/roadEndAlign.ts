import { type TransitionAlign, TRANSITION_SHIFT_TOLERANCE, transitionMatches } from '../geometry/transition';
import { bezierTangent } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { distance, dot, neg, rightNormal, sub } from '../math/vec';
import { totalWidth } from '../network/crossSections';
import { alignedEndPoint } from '../network/operations';
import type { RoadNetwork } from '../network/RoadNetwork';
import { AT_GRADE_MAX_DZ } from '../network/rules';
import type { NodeId } from '../network/types';
import type { SnapQuery, SnapResult } from './types';

// 路端的三个吸附点（docs/modules/snapping.md"语义"，决策记录"变宽相接"）：从宽度不同的路端续画，或终点落在这样的路端时，
// 中心、左侧红线、右侧红线各一个点，吸到哪个就按哪种方式对齐，不另设开关。两条路一样宽时只有中心点（按普通节点吸附）。

/** 路端的一个吸附点：新路这一端的中心线端点和对齐方式（左右按新路的画线方向）。 */
export interface RoadEndAlignPoint {
  readonly align: TransitionAlign;
  readonly position: Vec2;
}

/** 浮动标签上的说明。 */
export const ALIGN_NOTES: Readonly<Record<TransitionAlign, string>> = {
  center: '中心对齐',
  left: '左侧边缘对齐',
  right: '右侧边缘对齐',
};

/** 搜索断头时在吸附半径外再放宽的距离（米）：边缘对齐点离节点最多是两条路总宽之差的一半。 */
const ALIGN_REACH = 30;

/**
 * 断头节点 nodeId 上给新路（横断面 crossSectionId，这一端是新路的 role）的吸附点：中心总有；
 * 左、右红线对齐点只在两条路宽度不同、接得成变宽点（元素对应得上）时给。不是断头、一样宽、
 * 已有路段在这一端带偏移或带附加车道时返回空数组（按普通节点吸附）。
 */
export function roadEndAlignPoints(net: RoadNetwork, nodeId: NodeId, crossSectionId: string, role: 'start' | 'end'): RoadEndAlignPoint[] {
  const node = net.getNode(nodeId);
  const cs = net.getCrossSection(crossSectionId);
  if (!node || !cs || node.segments.length !== 1) return [];
  const old = net.getSegment(node.segments[0]!)!;
  if (old.start === old.end || old.auxLanes?.length) return [];
  const oldEnd: 'start' | 'end' = old.start === nodeId ? 'start' : 'end';
  const shift = oldEnd === 'start' ? old.startShift : old.endShift;
  if (shift !== undefined && shift !== 0) return [];
  const ocs = net.getCrossSection(old.crossSectionId);
  if (!ocs) return [];
  const half = (totalWidth(ocs) - totalWidth(cs)) / 2;
  if (Math.abs(half) <= TRANSITION_SHIFT_TOLERANCE) return [];

  const c = net.getCurve(old.id)!;
  const tangent = bezierTangent(c.bezier, oldEnd === 'start' ? 0 : 1);
  const endPoint = oldEnd === 'start' ? c.bezier.p0 : c.bezier.p3;
  // 新路的画线方向（与 alignedEndPoint 相同）：从路端画出去时与已有路段离开节点的方向相反
  const away = oldEnd === 'start' ? tangent : neg(tangent);
  const draw = role === 'start' ? neg(away) : away;
  // 一条从节点出发、另一条驶向节点时两条路朝向相同（TransitionRoles.sameDirection）
  const sameDirection = oldEnd !== role;

  const out: RoadEndAlignPoint[] = [{ align: 'center', position: node.position }];
  for (const align of ['left', 'right'] as const) {
    const p = alignedEndPoint(net, nodeId, crossSectionId, align, role);
    if (!p) continue;
    // 换到较宽一条的坐标系（面向它的 start → end）判断是哪一侧红线对齐，再看元素对应不对应得上
    const offset = half > 0 ? dot(sub(p, endPoint), rightNormal(tangent)) : dot(sub(endPoint, p), rightNormal(draw));
    const wideAlign: TransitionAlign = offset > 0 ? 'right' : 'left';
    const ok = half > 0 ? transitionMatches(ocs, cs, sameDirection, wideAlign) : transitionMatches(cs, ocs, sameDirection, wideAlign);
    if (ok) out.push({ align, position: p });
  }
  return out;
}

/**
 * 光标附近（吸附半径内）宽度不同的路端吸附点，取离光标最近的一个；没有时返回 null，交给普通的已有道路吸附。
 * 距离相同时中心优先，再按节点 id。曲线控制点不吸附路端。
 */
export function findRoadEndAlign(net: RoadNetwork, q: SnapQuery): SnapResult | null {
  if (q.role === 'control') return null;
  const role = q.role;
  const reach = q.radius + ALIGN_REACH;
  const box = { minX: q.cursor.x - reach, minY: q.cursor.y - reach, maxX: q.cursor.x + reach, maxY: q.cursor.y + reach };
  const startNode = q.role === 'end' && q.start?.target.kind === 'node' ? q.start.target.nodeId : null;
  const seen = new Set<NodeId>();
  let best: { node: NodeId; point: RoadEndAlignPoint; d: number; order: number } | null = null;
  for (const sid of net.querySegments(box)) {
    const seg = net.getSegment(sid)!;
    for (const nid of [seg.start, seg.end]) {
      if (seen.has(nid) || nid === startNode) continue;
      seen.add(nid);
      const n = net.getNode(nid)!;
      if (n.segments.length !== 1 || Math.abs(n.elevation - q.elevation) > AT_GRADE_MAX_DZ || distance(n.position, q.cursor) > reach) continue;
      roadEndAlignPoints(net, nid, q.crossSectionId, role).forEach((point, order) => {
        const d = distance(point.position, q.cursor);
        if (d > q.radius) return;
        const better = !best || d < best.d - 1e-9 || (Math.abs(d - best.d) <= 1e-9 && (order < best.order || (order === best.order && nid < best.node)));
        if (better) best = { node: nid, point, d, order };
      });
    }
  }
  if (!best) return null;
  const b: { node: NodeId; point: RoadEndAlignPoint } = best;
  const n = net.getNode(b.node)!;
  return {
    position: b.point.position,
    elevation: n.elevation,
    kind: 'node',
    target: { kind: 'node', nodeId: b.node },
    guides: [],
    notes: [ALIGN_NOTES[b.point.align]],
    align: b.point.align,
  };
}
