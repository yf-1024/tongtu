import { distance } from '../math/vec';
import type { Vec2 } from '../math/types';
import { splitBackRun } from './autoCombine';
import { type MoveNodeResult, planMoveNode, slideTarget } from './moveNode';
import { type PlanBase, checkPlannedChange, toPlanBase } from './planBase';
import { dualSplitNode } from './rampRules';
import type { RoadNetwork } from './RoadNetwork';
import type { NodeId } from './types';

// 编辑模式里拖合幅点（#165）：沿组合路段滑动改合幅范围（planMoveNode）；拖到与组合路段另一端的合幅点（或断头）重合时，整段拆回各条平行路。

/** 拖到离组合路段另一端不到这个距离（米）算重合。 */
export const COMBINE_MERGE_DISTANCE = 10;

/** 节点是组合路段一端的合幅点时，拖到 position 的规划；不是合幅点返回 null（按普通节点处理）。 */
export function planDragCombinePoint(network: RoadNetwork | PlanBase, nodeId: NodeId, position: Vec2): MoveNodeResult | null {
  const base = toPlanBase(network);
  const split = dualSplitNode(base, nodeId);
  if (!split) return null;
  const trunk = base.getSegment(split.trunk)!;
  const otherId = trunk.start === nodeId ? trunk.end : trunk.start;
  const other = base.getNode(otherId)!;
  const otherIsOpenEnd = other.segments.length === 1 || dualSplitNode(base, otherId)?.trunk === split.trunk;
  // 落到滑动路径上后与另一端的直线距离近似沿路距离（组合路段短而缓）
  if (otherIsOpenEnd && distance(slideTarget(base, nodeId, position), other.position) <= COMBINE_MERGE_DISTANCE) {
    const cs = splitBackRun(base, split.trunk);
    if (cs) {
      const errors: string[] = [];
      const warnings: string[] = [];
      checkPlannedChange(base, cs, [], errors, warnings);
      return errors.length > 0 ? { ok: false, errors, warnings } : { ok: true, changeset: cs, warnings, segmentIds: [] };
    }
  }
  return planMoveNode(base, { nodeId, position });
}
