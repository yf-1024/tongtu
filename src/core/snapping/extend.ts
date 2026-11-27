import { lengthAtT } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { signedAngle, sub } from '../math/vec';
import type { RoadNetwork } from '../network/RoadNetwork';
import type { NodeId } from '../network/types';
import { CELL_SIZE } from '../units';
import { outgoingTangent } from './roadWalk';
import type { PlacedPoint } from './types';

// 从路端延长（决策记录"吸附与对齐"的实现约定）：玩家想接着一条路往外修时，起点常点在离断头十几米的路面上，
// 新路沿原路方向画出就与原路最后一段重叠，修路必然失败。

/** 起点沿路离断头不超过此距离（米）时才考虑换到断头：3 格。 */
export const EXTEND_MAX_DISTANCE = 3 * CELL_SIZE;
/** 新路方向与路在断头处向外的方向夹角不超过此值（度）时才换。 */
export const EXTEND_MAX_ANGLE_DEG = 15;

const MAX_ANGLE = (EXTEND_MAX_ANGLE_DEG * Math.PI) / 180;

/**
 * 起点吸附在路段上的点、沿路离这条路段的某个断头不超过 EXTEND_MAX_DISTANCE，
 * 且起点 → toward 的方向与路在断头处向外的方向夹角不超过 EXTEND_MAX_ANGLE_DEG 时，返回换成断头节点的起点；
 * 否则返回 null。toward 是判断方向用的点：没有控制点时是光标，有控制点时是控制点。
 */
export function extendFromRoadEnd(net: RoadNetwork, start: PlacedPoint, toward: Vec2): PlacedPoint | null {
  const d = sub(toward, start.position);
  if (Math.hypot(d.x, d.y) < 1e-6) return null;
  const target = start.target;
  if (target.kind !== 'segment') return null;
  const seg = net.getSegment(target.segmentId);
  const curve = net.getCurve(target.segmentId);
  if (!seg || !curve) return null;

  // 弧长与 planAddRoad 一样由 t 经 lengthAtT 求出
  const s = lengthAtT(curve.table, target.t);
  let best: { node: NodeId; dist: number } | null = null;
  for (const [node, dist] of [
    [seg.start, s],
    [seg.end, curve.length - s],
  ] as const) {
    if (dist > EXTEND_MAX_DISTANCE || net.getNode(node)!.segments.length !== 1) continue;
    const into = outgoingTangent(net, seg.id, node);
    if (Math.abs(signedAngle({ x: -into.x, y: -into.y }, d)) > MAX_ANGLE) continue;
    if (!best || dist < best.dist || (dist === best.dist && node < best.node)) best = { node, dist };
  }
  if (!best) return null;
  const n = net.getNode(best.node)!;
  return { position: n.position, elevation: n.elevation, target: { kind: 'node', nodeId: n.id } };
}
