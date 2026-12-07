import { solidSeparatorRuns } from '../network/crossSections';
import type { ArmContext } from './junctionArms';

// 横道上的画线安全岛（docs/modules/junction-markings.md"画线安全岛"）：长横道在实体分隔带对应的位置画方框，
// 行人在红灯时停在里面，分几次过街。依据 GB 51038-2015 第 12.9.5 条第 6 款、CJJ 152-2010 第 4.5.4 条第 4 款（横道长于 16 m 设安全岛）
// 和 CJJ 152-2010 第 2.0.6 条（交通岛可以用路面画线设置）。
// 主辅路组合断面上有两条主辅分隔带，横道两侧各一个方框，行人分三段过街（辅路、主幅、辅路），主幅中央分隔带太窄时不画。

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
 * 臂 arm 上长 length 的横道上的方框，按横道 x 从小到大；没有时为空。
 * 方框就是臂的实体分隔带（两侧都是机动车道、至少一侧是实体分隔的那一串，含路缘带）在横道上占的位置：分隔带止于端口，
 * 横道处这块地是空路面。只有双黄线、没有实体分隔带的臂放不下方框（不压窄车道），不画。
 */
export function refugesOf(arm: ArmContext, length: number): Refuge[] {
  if (length <= REFUGE_MIN_CROSSWALK) return [];
  const out: Refuge[] = [];
  for (const run of solidSeparatorRuns(arm.endElements)) {
    const left = arm.spans[run.first]!.left;
    const right = arm.spans[run.last]!.right;
    if (right - left < REFUGE_MIN_WIDTH) continue;
    // 路段坐标（面向 start → end，右为正）→ 横道 x：面向路口里看向左为正，start 端与路段坐标同向，end 端相反
    const mid = (arm.carriageLeftOffset + arm.carriageRightOffset) / 2;
    const sign = arm.end === 'start' ? 1 : -1;
    const a = sign * (left - mid) + length / 2;
    const b = sign * (right - mid) + length / 2;
    const from = Math.max(0, Math.min(a, b));
    const to = Math.min(length, Math.max(a, b));
    if (to - from >= REFUGE_MIN_WIDTH) out.push({ from, to });
  }
  return out.sort((x, y) => x.from - y.from);
}

/** 横道里行人不间断步行的最长一段（米）：没有方框时是整条横道，有方框时是相邻两个方框中点之间（两端从路缘算）最长的一段。 */
export function walkLengthOf(length: number, refuges: readonly Refuge[]): number {
  let longest = 0;
  let at = 0;
  for (const r of refuges) {
    longest = Math.max(longest, refugeMid(r) - at);
    at = refugeMid(r);
  }
  return Math.max(longest, length - at);
}
