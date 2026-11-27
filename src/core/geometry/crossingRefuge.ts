import { openedMedianRuns } from '../network/crossSections';
import type { ArmContext } from './junctionArms';

// 横道上的画线安全岛（docs/modules/junction-markings.md"画线安全岛"）：长横道在中央分隔带对应的位置画一个方框，
// 行人在红灯时停在里面，分两次过街。依据 GB 51038-2015 第 12.9.5 条第 6 款、CJJ 152-2010 第 4.5.4 条第 4 款（横道长于 16 m 设安全岛）
// 和 CJJ 152-2010 第 2.0.6 条（交通岛可以用路面画线设置）。

/** 横道长于它（米）才画方框。 */
export const REFUGE_MIN_CROSSWALK = 16;
/** 方框宽度（沿横道方向，米）不小于它：规范 2 m，困难 1.5 m，取困难值。 */
export const REFUGE_MIN_WIDTH = 1.5;

/** 方框在横道上的范围：横向位置从横道 x = 0 一端量起（米，约定见 crossingBands.ts 的 ConnectionCrossing），from < to。 */
export interface Refuge {
  readonly from: number;
  readonly to: number;
}

/** 方框中点的横向位置（两段过街的分界）。 */
export function refugeMid(r: Refuge): number {
  return (r.from + r.to) / 2;
}

/**
 * 臂 arm 上长 length 的横道的方框；没有时为 null。
 * 方框就是臂的中央分隔带（两侧最近的车道方向相反、至少一侧是实体分隔的那一串，含路缘带）在横道上占的位置：分隔带止于端口，
 * 横道处这块地是空路面。只有双黄线、没有实体分隔带的臂放不下方框（不压窄车道），不画。
 */
export function refugeOf(arm: ArmContext, length: number): Refuge | null {
  if (length <= REFUGE_MIN_CROSSWALK) return null;
  let best: { left: number; right: number } | null = null;
  for (const run of openedMedianRuns(arm.endElements)) {
    const left = arm.spans[run.first]!.left;
    const right = arm.spans[run.last]!.right;
    if (!best || right - left > best.right - best.left) best = { left, right };
  }
  if (!best || best.right - best.left < REFUGE_MIN_WIDTH) return null;
  // 路段坐标（面向 start → end，右为正）→ 横道 x：面向路口里看向左为正，start 端与路段坐标同向，end 端相反
  const mid = (arm.carriageLeftOffset + arm.carriageRightOffset) / 2;
  const sign = arm.end === 'start' ? 1 : -1;
  const a = sign * (best.left - mid) + length / 2;
  const b = sign * (best.right - mid) + length / 2;
  const from = Math.max(0, Math.min(a, b));
  const to = Math.min(length, Math.max(a, b));
  return to - from < REFUGE_MIN_WIDTH ? null : { from, to };
}

/** 横道里行人不间断步行的最长一段（米）：没有方框时是整条横道，有方框时是方框中点两侧较长的一段。 */
export function walkLengthOf(length: number, refuge: Refuge | null): number {
  if (!refuge) return length;
  const mid = refugeMid(refuge);
  return Math.max(mid, length - mid);
}
