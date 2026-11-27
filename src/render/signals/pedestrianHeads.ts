import type { CrossingBand } from '../../core/geometry/crossings';
import type { Crosswalk } from '../../core/geometry/crosswalkFlow';
import type { SegmentId } from '../../core/network/types';
import type { SegmentEnd } from '../../core/geometry/types';
import { bandCurbs, curbsAt } from '../../core/geometry/crossingCurbs';

// 人行横道信号灯的位置（GB 14886-2016 第 7.4.3.1 条）：装在横道两端内沿或外沿线的延长线上、距路缘 0.8～2 m 的人行道上，对向安装。
// 取外沿（横道近边，靠路段一侧）：内沿的延长线落在转角圆弧处，可能不在人行道上，也更靠近右转车。
// 每条横道两个灯头，各在一端，面向对端：给站在对端等候的人看。

/** 灯杆离路缘的距离（米），条文 0.8～2 m。 */
export const PED_HEAD_CURB_OFFSET = 1.0;

/** 一个行人灯头：立杆位置（core 坐标，z 为路面高程，不含人行道抬高）和朝向（灯面朝的方向角）。 */
export interface PedestrianHeadPlacement {
  readonly segmentId: SegmentId;
  readonly end: SegmentEnd;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
}

/**
 * 一个路口里过街流量 > 0 的横道的行人灯头，每条两个。bands 与 crosswalks 同序（GeometryCache.getCrossingBands、getCrosswalks）。
 * 路缘按横道带轮廓在近边深度处取（bandCurbs），左向 = (−inward.y, inward.x)；x = 0 一端在左向的反方向。
 */
export function pedestrianHeadPlacements(bands: readonly CrossingBand[], crosswalks: readonly Crosswalk[], z: number): PedestrianHeadPlacement[] {
  const out: PedestrianHeadPlacement[] = [];
  bands.forEach((b, i) => {
    const c = crosswalks[i]!;
    if (c.flow <= 0) return;
    const leftX = -b.inward.y;
    const leftY = b.inward.x;
    const baseX = b.origin.x + b.inward.x * b.near;
    const baseY = b.origin.y + b.inward.y * b.near;
    const curbs: [number, number] = [0, 0];
    curbsAt(bandCurbs(b, c.length / 2), b.near, curbs);
    // x = 0 一端外侧的灯头面向左向（对端），x = 长度一端外侧的面向右向
    for (const side of [-1, 1] as const) {
      const lateral = (side < 0 ? curbs[0] : curbs[1]) + PED_HEAD_CURB_OFFSET;
      out.push({
        segmentId: c.segmentId,
        end: c.end,
        x: baseX + leftX * lateral * side,
        y: baseY + leftY * lateral * side,
        z,
        heading: Math.atan2(-leftY * side, -leftX * side),
      });
    }
  });
  return out;
}
