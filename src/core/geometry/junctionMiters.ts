import { dot, neg, normalize, rightNormal } from '../math/vec';
import { endFrame } from './frames';
import type { ArmContext } from './junctionArms';
import type { RampRoles } from './laneConnections';
import type { TransitionRoles } from './transition';
import type { Miter } from './types';

/** 延续节点的斜接：端点横向点落在两条路段的角平分线上。 */
export function continuationMiters(a: ArmContext, b: ArmContext): [Miter, Miter] {
  const uIn = neg(a.outward);
  const uOut = b.outward;
  let avg = normalize({ x: uIn.x + uOut.x, y: uIn.y + uOut.y });
  if (avg.x === 0 && avg.y === 0) avg = uOut;
  const m = rightNormal(avg);
  const scale = 1 / Math.max(1e-6, Math.abs(dot(avg, uOut)));
  const forArm = (arm: ArmContext): Miter => {
    const segDir = arm.end === 'start' ? arm.outward : neg(arm.outward);
    const segRight = rightNormal(segDir);
    const normal = dot(m, segRight) >= 0 ? m : neg(m);
    return { normal, scale };
  };
  return [forArm(a), forArm(b)];
}

/**
 * 变宽点的斜接。中心对齐时与延续节点相同（角平分线）。较窄一条带偏移时，它的端点按切点规则落在"过节点、垂直于它的切向"的直线上，
 * 较宽一条的端口也取这条线（比例 1），两条路的元素边缘在节点处逐个重合（与分合流节点主线臂的斜接同理，见 rampMiters）。
 */
export function transitionMiters(arms: readonly ArmContext[], t: TransitionRoles): (Miter | null)[] {
  if (t.align === 'center') return continuationMiters(arms[0]!, arms[1]!);
  const N = arms[t.narrow]!;
  const W = arms[t.wide]!;
  const n = rightNormal(endFrame(N.curve, N.end, 0).tangent);
  const wDir = W.end === 'start' ? W.outward : neg(W.outward);
  const out: (Miter | null)[] = [null, null];
  out[t.wide] = { normal: dot(n, rightNormal(wDir)) >= 0 ? n : neg(n), scale: 1 };
  return out;
}

/**
 * 分合流节点主线两臂的斜接：端口都落在过节点、垂直于匝道切向的直线上（比例 1）。
 * 匝道端点按切点规则在这条线上（view.ts 的 segmentBezier），附加车道和匝道车道、两条主线臂的基本车道端点因此逐个重合；
 * 主线直通时这条线就是延续节点的斜接线。
 */
export function rampMiters(arms: readonly ArmContext[], r: RampRoles): (Miter | null)[] {
  const ramp = arms[r.ramp]!;
  const rampDir = ramp.end === 'start' ? ramp.outward : neg(ramp.outward);
  const n = rightNormal(rampDir);
  return arms.map((arm, i) => {
    if (i === r.ramp) return null;
    const segDir = arm.end === 'start' ? arm.outward : neg(arm.outward);
    return { normal: dot(n, rightNormal(segDir)) >= 0 ? n : neg(n), scale: 1 };
  });
}
