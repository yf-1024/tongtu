import type { JunctionArm } from '../../core/geometry/types';
import type { Vec3 } from '../../core/math/types';

// 进口道路边标志立柱的位置：禁行、让行标志立在这里（docs/modules/junction-signs.md"进口道标志"）。
// 信号灯杆不立在这里，位置按 GB 14886 另算（src/render/signals/signalPoles.ts）。
// 路段上的"注意车道数变少"标志（laneReductionSigns.ts）按同一规则立（curbPostOffset）。

/** 立柱离车行道边缘的距离：有人行道时站在人行道上，没有时站在路面外。 */
const CURB_OFFSET = 0.8;
/** 沿臂往外挪一点，立柱落在停止线后面而不是路口转角里。 */
const BACK_OFFSET = 1.5;
/** 比这窄的人行道站不下立柱，立到人行道外面。 */
const MIN_SIDEWALK = 0.5;

/**
 * 立柱离车行道边缘（没有人行道时是路面外缘）往路外的距离。sidewalk 是这一侧最外面人行道的宽度（没有时为 0）：
 * 站在人行道上，离车行道边缘 0.8 m，人行道窄时站在它的中线上（GB 51038-2015 第 4.3.6 条：离车行道边缘 ≥ 0.25 m）；
 * 人行道太窄或没有时站在车行道边缘外 0.8 m。快速路没有人行道，最外面是护栏，立柱就在护栏外。
 */
export function curbPostOffset(sidewalk: number): number {
  return sidewalk > MIN_SIDEWALK ? Math.min(CURB_OFFSET, sidewalk / 2) : CURB_OFFSET;
}

/**
 * 驶来车辆右侧路边立柱的底部。驶来的车面朝节点，它的右侧就是臂的 portLeft 一侧
 * （portLeft 是面向离开节点的方向看的左侧）。
 */
export function approachPostBase(arm: JunctionArm): Vec3 {
  const edge = arm.carriagewayLeft;
  // 指向路外的水平单位向量
  let ox = edge.x - arm.carriagewayRight.x;
  let oy = edge.y - arm.carriagewayRight.y;
  const len = Math.hypot(ox, oy) || 1;
  ox /= len;
  oy /= len;
  const offset = curbPostOffset(Math.hypot(arm.portLeft.x - edge.x, arm.portLeft.y - edge.y));
  return {
    x: edge.x + ox * offset + arm.direction.x * BACK_OFFSET,
    y: edge.y + oy * offset + arm.direction.y * BACK_OFFSET,
    z: arm.portCenter.z,
  };
}
