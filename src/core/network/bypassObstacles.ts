import type { Bounds } from '../math/curve';
import type { TangentAvoid } from '../math/tangentPath';
import type { Vec2 } from '../math/types';
import { totalWidth } from './crossSections';
import { isRampClass, walkChain } from './rampChain';
import { MIN_CLEARANCE } from './rules';
import type { SegmentId } from './types';
import { type NetworkView, segmentElevationAt } from './view';

// 绕行候选的障碍（M5-P187）：修路笔求外侧匝道的"绕行"线形时，已有匝道上的采样点各当作一个不能进入的圆。

/** 采样间距（米）：小于两条单车道匝道半宽之和，圆连起来不留缝。 */
const SAMPLE_SPACING = 4;
/** 两条路路面外缘之间至少留的距离（米）：贝塞尔近似圆弧的误差和"路面重叠"检查的余量都在它以内。 */
export const BYPASS_GAP = 2;

export interface BypassQuery {
  /** 这一笔的起点、终点。 */
  readonly start: Vec2;
  readonly end: Vec2;
  /** 这一笔两端的高程：已有匝道高程在这个范围外再差 MIN_CLEARANCE 以上的部分能上跨或下穿，不算障碍。 */
  readonly startElevation: number;
  readonly endElevation: number;
  /** 新匝道的总宽（米）。 */
  readonly width: number;
  /** 新匝道接的路段（出入口所在主线、分岔的主干等）。 */
  readonly attached: Iterable<SegmentId>;
  /** 绕行半径（米）。 */
  readonly radius: number;
}

/** 在两端包围盒外再找多远：绕行半径的倍数。绕行线形的中间圆心最远在两端包围盒外 3R，线形再外放 R。 */
const REACH = 4;
/**
 * 接的主线链上离这一笔两端不到"绕行半径 × 它 + 圆的半径"的采样点不算障碍：匝道要从这里离开主线，起点离主线中心线只有
 * 两路半宽之和左右，沿圆弧走出这段距离才离开到圆外。
 */
const END_FREE = 0.5;

/**
 * 新匝道不能进入的圆：圆心是中心线采样点，半径是两条路半宽之和加 BYPASS_GAP。取已有匝道（匝道类横断面的路段），以及新匝道
 * 接的路段所在的主线链（任何等级）上离两端较远的部分：匝道离开主线后不能再贴着主线走，否则三角区放不下（样例试修卡点 4）。
 */
export function bypassObstacles(view: NetworkView & { querySegments(b: Bounds): readonly SegmentId[] }, q: BypassQuery): TangentAvoid[] {
  const chain = new Set<SegmentId>();
  for (const sid of q.attached) for (const piece of walkChain(view, sid).pieces) chain.add(piece.seg.id);
  const nearEnd = (p: Vec2, r: number) => {
    const free = q.radius * END_FREE + r;
    return Math.hypot(p.x - q.start.x, p.y - q.start.y) < free || Math.hypot(p.x - q.end.x, p.y - q.end.y) < free;
  };
  const reach = q.radius * REACH;
  const zLo = Math.min(q.startElevation, q.endElevation) - MIN_CLEARANCE;
  const zHi = Math.max(q.startElevation, q.endElevation) + MIN_CLEARANCE;
  const box: Bounds = {
    minX: Math.min(q.start.x, q.end.x) - reach,
    minY: Math.min(q.start.y, q.end.y) - reach,
    maxX: Math.max(q.start.x, q.end.x) + reach,
    maxY: Math.max(q.start.y, q.end.y) + reach,
  };
  const out: TangentAvoid[] = [];
  for (const sid of view.querySegments(box)) {
    const seg = view.getSegment(sid)!;
    const onChain = chain.has(sid);
    if (!onChain && !isRampClass(view, seg)) continue;
    const curve = view.getCurve(sid)!;
    const radius = q.width / 2 + totalWidth(view.getCrossSection(seg.crossSectionId)!) / 2 + BYPASS_GAP;
    const add = (p: Vec2, s: number) => {
      const z = segmentElevationAt(view, seg, s, curve.length);
      if (z > zLo && z < zHi && !(onChain && nearEnd(p, radius))) out.push({ center: p, radius });
    };
    const { points, stations } = curve;
    add(points[0]!, 0);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / SAMPLE_SPACING));
      for (let k = 1; k <= n; k++) {
        const u = k / n;
        add({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, stations[i - 1]! + (stations[i]! - stations[i - 1]!) * u);
      }
    }
  }
  return out;
}
