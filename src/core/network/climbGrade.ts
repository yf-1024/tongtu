import { rampMaxGrade, urbanMaxGrade } from './alignment';
import { rampCodeOf } from './rampCode';
import { isRampClass, walkChain } from './rampChain';
import { speedOf } from './segmentSpeed';
import { rampJunction } from './rampRules';
import type { NetworkView, ReadonlyRoadSegment } from './view';

/**
 * 路段上坡的最大纵坡（%），超过它车速要降（comfortSpeed.ts 的 gradeComfortSpeed）。与修路时的纵坡警告同一阈值：
 * 匝道按它连到的道路选规范（rampCode.ts），出口、入口沿匝道整条链判定：链起点是分流节点按出口，否则链终点是合流节点按入口，都不是时按出口；
 * 其余路段取城市道路最大纵坡的一般值（alignment.ts 的 urbanMaxGrade）。
 */
export function climbGradeLimit(view: NetworkView, seg: ReadonlyRoadSegment): number {
  const speedKmh = speedOf(view, seg);
  if (!isRampClass(view, seg)) return urbanMaxGrade(speedKmh).general;
  const { pieces } = walkChain(view, seg.id);
  const head = pieces[0]!.seg;
  const tail = pieces[pieces.length - 1]!.seg;
  const diverge = rampJunction(view, head.start);
  const merge = rampJunction(view, tail.end);
  const exit = diverge?.kind === 'diverge' && diverge.ramp === head.id;
  const entry = !exit && merge?.kind === 'merge' && merge.ramp === tail.id;
  return rampMaxGrade(speedKmh, entry ? 'entry' : 'exit', rampCodeOf(view, [seg.id])).up;
}
