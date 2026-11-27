import type { Vec3 } from '../math/types';
import { RAMP_DIVIDER_WIDTH } from '../network/rampConstants';
import { pointAt } from './controlMarkings';
import { SIDE_CLEARANCE, arrowScaleForSpeed, arrowTemplate } from './laneArrows';
import type { AuxLaneRole, LaneArrow, LaneArrowShape, Polyline3 } from './types';

// 出入口变速车道里的导向箭头（docs/modules/ramp-geometry.md"出入口导向箭头"）：
// 减速车道画右转箭头，加速车道画向左合流箭头，主线最外侧车道在减速车道渐变段起点画直行加右转箭头；左侧出入口左右镜像。
// 依据 GB 51038-2015 第 12.11.3 条、JTG D82-2009 第 10.6.4、10.6.5 条。

/** 同一车道里相邻两个箭头尾端之间的距离（JTG D82-2009 第 10.6.5 条：间隔 50 m）。 */
export const RAMP_ARROW_SPACING = 50;
/** 限速达到这个值时减速车道画 3 个箭头，低于它画 2 个（JTG D82-2009 第 10.6.5 条）。 */
const DECEL_THREE_ARROWS_FROM = 60;
/** 间隔收小时，相邻箭头尾端之间至少是箭头长的这个倍数。 */
const MIN_SPACING_RATIO = 3;

export interface RampArrowLane {
  readonly laneIndex: number;
  readonly role: AuxLaneRole;
  /** 行驶路径（沿行驶方向）；变道窗口两端和 widthAt 的参数都沿它量。 */
  readonly path: Polyline3;
  readonly changeFrom: number;
  readonly changeTo: number;
  /** 路径上弧长 s 处的车道宽度。 */
  readonly widthAt: (s: number) => number;
}

/** 主线最外侧基本车道，以及减速车道渐变段起点在它的路径上的弧长；起点不在这条路段上时 taperStart 为 null。 */
export interface MainArrowLane {
  readonly laneIndex: number;
  readonly width: number;
  readonly path: Polyline3;
  readonly taperStart: number | null;
}

export interface RampArrowInput {
  readonly lanes: readonly RampArrowLane[];
  readonly main: MainArrowLane | null;
  readonly speedKmh: number;
  /** 附加车道在左侧（左侧出入口）：箭头左右镜像。 */
  readonly left: boolean;
}

export function buildRampArrows(input: RampArrowInput): LaneArrow[] {
  const out: LaneArrow[] = [];
  const base = arrowScaleForSpeed(input.speedKmh);
  for (const lane of input.lanes) {
    if (lane.role === 'auxiliary') continue;
    const shape: LaneArrowShape = (lane.role === 'decel') !== input.left ? 'right' : 'left';
    const tpl = arrowTemplate(shape);
    for (let k = base; k >= 1; k--) {
      const arrows = laneArrows(lane, shape, k, tpl.width, tpl.length, input.speedKmh);
      if (arrows.length > 0 || k === 1) {
        out.push(...arrows);
        break;
      }
    }
  }
  // 减速车道渐变段起点处的主线箭头：只在最里面一条减速车道有时画一次
  const decel = input.lanes.find((l) => l.role === 'decel');
  if (decel && input.main && input.main.taperStart !== null) out.push(...mainArrows(input.main, base, input.main.taperStart, input.left));
  return out;
}

/** 横向放得下：车道宽（取箭头两端较窄处）减去车道线和余量，再减弯道上刚性箭头两端偏出的量。 */
function fits(path: Polyline3, widthAt: (s: number) => number, tail: number, tip: number, arrowWidth: number): boolean {
  const available = Math.min(widthAt(tail), widthAt((tail + tip) / 2), widthAt(tip)) - RAMP_DIVIDER_WIDTH - 2 * SIDE_CLEARANCE;
  const a = pointAt(path, tail);
  const b = pointAt(path, tip);
  const m = pointAt(path, (tail + tip) / 2);
  const bow = Math.hypot(m.x - (a.x + b.x) / 2, m.y - (a.y + b.y) / 2);
  return arrowWidth + 2 * bow <= available;
}

function laneArrows(lane: RampArrowLane, shape: LaneArrowShape, k: number, width: number, length: number, speedKmh: number): LaneArrow[] {
  const L = length * k;
  const W = width * k;
  const from = lane.changeFrom;
  const to = lane.changeTo;
  // 第一个箭头尾端：变道窗口起点之后第一个放得下的位置（渐变段里车道还窄）
  let tail0 = from;
  while (tail0 + L <= to && !fits(lane.path, lane.widthAt, tail0, tail0 + L, W)) tail0 += 1;
  if (tail0 + L > to) return [];
  const want = lane.role === 'decel' ? (speedKmh >= DECEL_THREE_ARROWS_FROM ? 3 : 2) : 3;
  // 变道窗口放不下 want 个、间隔 50 m 时，把间隔收小到 MIN_SPACING_RATIO 个箭头长；再放不下就少画
  for (let n = want; n >= 1; n--) {
    const spacing = n === 1 ? 0 : Math.min(RAMP_ARROW_SPACING, (to - tail0 - L) / (n - 1));
    if (n > 1 && spacing < MIN_SPACING_RATIO * L) continue;
    const out: LaneArrow[] = [];
    for (let i = 0; i < n; i++) {
      const tail = tail0 + i * spacing;
      if (!fits(lane.path, lane.widthAt, tail, tail + L, W)) break;
      out.push(place(lane.path, lane.laneIndex, shape, k, i, tail, tail + L));
    }
    if (out.length === n) return out;
  }
  return [];
}

function mainArrows(main: MainArrowLane, base: number, taperStart: number, left: boolean): LaneArrow[] {
  const shape: LaneArrowShape = left ? 'straight-left' : 'straight-right';
  const tpl = arrowTemplate(shape);
  const total = main.path.lengths[main.path.lengths.length - 1]!;
  for (let k = base; k >= 1; k--) {
    const L = tpl.length * k;
    const tail1 = Math.max(0, taperStart - L);
    if (tail1 + L > total) continue;
    const constantWidth = () => main.width;
    if (!fits(main.path, constantWidth, tail1, tail1 + L, tpl.width * k)) continue;
    return [place(main.path, main.laneIndex, shape, k, 0, tail1, tail1 + L)];
  }
  return [];
}

/** 把形状模板按路径放到尾端 tail、尖端 tip（路径弧长）；方向取尾端到尖端的弦。 */
function place(path: Polyline3, laneIndex: number, shape: LaneArrowShape, k: number, group: number, tail: number, tip: number): LaneArrow {
  const tpl = arrowTemplate(shape);
  const L = tpl.length * k;
  const a = pointAt(path, tail);
  const b = pointAt(path, tip);
  const mid = pointAt(path, (tail + tip) / 2);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const dir = { x: dx / len, y: dy / len };
  const right = { x: dir.y, y: -dir.x };
  const points: Vec3[] = tpl.outline.map((p) => {
    const u = p.x * k;
    const v = p.y * k - L / 2;
    return {
      x: mid.x + dir.x * v + right.x * u,
      y: mid.y + dir.y * v + right.y * u,
      z: pointAt(path, (tail + tip) / 2 + v).z,
    };
  });
  return { laneIndex, ramp: true, shape, group, tailStation: tail, tipStation: tip, points, triangles: tpl.triangles };
}
