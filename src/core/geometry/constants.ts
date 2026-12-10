// 几何推导用到的常数（单位：米、弧度）。

import type { RoadClass } from '../network/types';
import { VEHICLE_CAR, VEHICLE_SPECS } from '../vehicleTypes';

/** 路段另一端也是路口时，这一端的退让上限 = 路段长度 × 此值（两端都要退让，各留出一部分）。 */
export const CUTBACK_MAX_FRACTION = 0.45;
/**
 * 路段另一端是延续或断头（那一端退让恒为 0）时，这一端的退让最多用到 路段长度 − 此值（再扣掉斜接占去的长度）。
 * 留出的这段路面让路段始终有非零长度的车道和标线，弯道上端口线与另一端的斜接线也不会交叉。
 */
export const CUTBACK_FREE_END_MARGIN = 1;
/** 边界不相交（接近直线或背向）时的退让候选值。 */
export const CUTBACK_SMALL = 2;
/** 接近直线的两条臂宽度不同时，按宽度差乘以此值做渐变段。 */
export const TAPER_RATIO = 1.5;
/** 必需退让在边缘交点之外再留的余量：保证圆角的控制线确实朝向交点。 */
export const ESSENTIAL_MARGIN = 0.5;
/**
 * 两条相邻臂的边缘线夹角小于此值时视为"接近平行"，按宽度差做渐变段；
 * 否则用边缘线（含穿过节点的延长线）的交点确定端口位置。
 * 接近平行时交点会跑到很远处，渐变段长得不合理。
 */
export const TAPER_MAX_ANGLE = (15 * Math.PI) / 180;
/** 延续节点允许的最大折角。 */
export const CONTINUATION_MAX_DEVIATION = (10 * Math.PI) / 180;
/** 转向分类阈值：有符号夹角 > 此值为左转，< -此值为右转。 */
export const TURN_THRESHOLD = (30 * Math.PI) / 180;

/**
 * 路口转角曲线（路缘弧、人行道转角外缘、弯道路口的圆弧）的采样间距与每段最大转角。
 * 街坊红线（blocks/faces.ts）直接取路口几何的转角外缘（JunctionGeometry.cornerEdges），与路面外边界逐点相同。
 */
export const CORNER_SAMPLE_SPACING = 1.5;
export const CORNER_SAMPLE_TURN = (8 * Math.PI) / 180;

/** 2 条臂的路口（转弯、断面过渡）的转角半径：按限速在 4–8 m 之间线性取值。≥ 3 条臂的路口用 curbRadius。 */
export function cornerRadiusForSpeed(speedKmh: number): number {
  return Math.min(8, Math.max(4, 4 + (speedKmh - 30) / 12.5));
}

/**
 * ≥ 3 条臂的路口转角路缘石半径（GB 50647-2011 表 3.5.2-2、CJJ 152-2010 表 4.3.2）：右转设计速度 30/25/20/15 km/h
 * 对应无非机动车道 25/20/15/10 m、有非机动车道 20/15/10/5 m。右转设计速度取相邻两条道路限速较大者的 50%
 *（CJJ 152 第 3.3.3 条：交叉口设计速度取路段的 50%～70%，转弯车取小值）；表外截到 15～30 km/h，两行之间线性插值。
 */
export function curbRadius(maxSpeedKmh: number, bike: boolean): number {
  const v = Math.min(30, Math.max(15, maxSpeedKmh * RIGHT_TURN_SPEED_RATIO));
  return v - (bike ? 10 : 5);
}
export const RIGHT_TURN_SPEED_RATIO = 0.5;
/** 夹角（两条臂离开方向之间，弧度）不小于 π − 此值的转角按直行贯通处理，没有路缘弧，相邻臂也不算人行横道要避让的相交道路。 */
export const CORNER_STRAIGHT_ANGLE = (30 * Math.PI) / 180;

export const MARKING_WIDTH = 0.15;
/** 双黄线两条线的中心各离分界线的距离。 */
export const DOUBLE_LINE_HALF_SPACING = 0.15;

/** 虚线的线段长和间隔（米）。 */
export interface DashPattern {
  readonly length: number;
  readonly gap: number;
}
/** 可跨越对向车行道分界线（黄虚线）：4-6 线（GB 5768.3-2025 第 5.1.2 条）。 */
export const CENTER_DASH: DashPattern = { length: 4, gap: 6 };
/** 可跨越同向车行道分界线（白虚线）：设计速度 ≥ LANE_DASH_FAST_SPEED 用 6-9 线，低于它用 2-4 线（GB 5768.3-2025 第 5.2.2 条）。 */
export const LANE_DASH_FAST: DashPattern = { length: 6, gap: 9 };
export const LANE_DASH_SLOW: DashPattern = { length: 2, gap: 4 };
export const LANE_DASH_FAST_SPEED = 60;

/** 同向车道分界线的虚线样式；没有设计速度，按横断面的限速取。 */
export function laneDash(speedKmh: number): DashPattern {
  return speedKmh >= LANE_DASH_FAST_SPEED ? LANE_DASH_FAST : LANE_DASH_SLOW;
}

/**
 * 进口道实线长度的默认值：从停止线（让行线）往上游这么长，同向车道分界画实线；路段的 approachSolidLength 可以单独设定。
 * 双向两车道的道路，黄色中心线在这一段也画单黄实线（GB 51038-2015 第 13.2.2 条第 2 款）。
 */
export const SOLID_APPROACH_LENGTH = 30;
export const STOP_LINE_WIDTH = 0.4;
/** 停止线中心离端口的距离。 */
export const STOP_LINE_SETBACK = 1;

/** 高程超过此值的路面需要桥墩。 */
export const PIER_MIN_ELEVATION = 3;
export const PIER_MAX_SPACING = 40;
/** 桥面厚度：桥墩顶部 = 路面高程 - 此值。 */
export const DECK_THICKNESS = 1;

/**
 * 默认车道连接是否生成掉头。
 * 车道连接的编辑操作也按它判断"默认规则里有没有掉头"，所以全局只有这一个开关。
 * 测试里可以临时改动，测完改回原值。
 */
export const uturnSetting = { defaultEnabled: true };
/**
 * 是否考虑行人（URL 参数 ?pedestrians=off 时为假）：关掉时自动配时不加行人最短绿灯。
 * 几何缓存不随它失效，要在创建 GeometryCache 之前设好；测试里可以临时改动，测完改回原值。
 */
export const pedestrianSetting = { enabled: true };
/** 掉头路径的转弯半径候选（米，从大到小试，第一个放得下的为准）；不小于 3 m。哪些车型能走由 VehicleSpec.minUturnRadius 决定。 */
export const UTURN_RADII: readonly number[] = [6, 5, 4, 3];
/** 掉头前沿进口方向先直行的距离候选（米，从小到大试）。 */
export const UTURN_LEADS: readonly number[] = [0, 2, 4, 6];
/**
 * 掉头开口每条臂的退让（米），开口全长是它的两倍：取 CJJ 37-2012（2016 年版）第 6.2.8 条分隔带开口长度 20～30 m 的下限。
 * 掉头路径（最大半径 6 m 的灯泡形约 14 m）放得下；横向更宽时用半圆（r = w / 2，见 uturn.ts），不受这个列表限制。
 */
export const UTURN_OPENING_HALF = 10;
/**
 * 路口掉头段（docs/design/lanes.md"掉头有三种"）：允许掉头的进口道在停止线前这么长（米）的一段里掉头，紧贴停止线上游边。
 * 规范没有直接给值，参考 CJJ 37 分隔带开口长度和"导向车道线 30 m + 渐变段 20 m"取 20 m。
 */
export const UTURN_ZONE_LENGTH = 20;
/** 掉头段下游端（停止线上游边）离端口的距离（米）：STOP_LINE_SETBACK + STOP_LINE_WIDTH / 2。 */
export const UTURN_ZONE_NEAR = STOP_LINE_SETBACK + STOP_LINE_WIDTH / 2;
/** 掉头段上游端离端口的距离（米）。掉头路径从这里出发、回到这里。 */
export const UTURN_ZONE_FAR = UTURN_ZONE_NEAR + UTURN_ZONE_LENGTH;
/** 玩家可设的掉头段长度范围（米）。 */
export const UTURN_ZONE_LENGTH_MIN = 10;
export const UTURN_ZONE_LENGTH_MAX = 40;
/** 掉头段长度为 length 时，上游端离端口的距离。 */
export const uturnZoneFar = (length: number): number => UTURN_ZONE_NEAR + length;
/** 掉头段长度为 length 时，路段两端退让之后至少要有的长度。 */
export const uturnZoneMinSegment = (length: number): number => 2 * uturnZoneFar(length) + 5;
/** 路段人行横道（人行横道带）沿臂往路口内移动的最大距离（米）。 */
export const CROSSWALK_SHIFT_MAX = 6;
/** 路段人行横道离路段两端的最小距离（米）：太近会和路口的停止线、掉头段挤在一起。 */
export const MID_CROSSING_END_GAP = 30;
/**
 * 人行横道预告标识线（GB 51038-2015 第 13.5.3 条第 5 款）：菱形纵向 3 m、横向 1.5 m、线宽 20 cm；
 * 第一组在横道前 30～50 m，间隔 10～20 m 再设一组。菱形中心离端口的距离取 35 m 和 50 m（间隔 15 m）。
 */
export const CROSSWALK_WARNING_LENGTH = 3;
export const CROSSWALK_WARNING_WIDTH = 1.5;
export const CROSSWALK_WARNING_LINE_WIDTH = 0.2;
export const CROSSWALK_WARNING_DISTANCES = [35, 50] as const;
/** 路段长于这个值又没有过街设施时提示（米）。CJJ 37-2012（2016 年版）第 9.2.4 条：人行横道间距宜 250～300 m。 */
export const MID_CROSSING_SPACING_MAX = 300;

/** 让行线（减速让行双虚线、停车让行双实线）：每条线宽、两条线之间的净距（GB 5768 均为 20 cm）。 */
export const GIVE_WAY_LINE_WIDTH = 0.2;
export const GIVE_WAY_LINE_GAP = 0.2;
/** 减速让行线的虚线段长和间隔（沿横向）：GB 5768.3-2025 第 6.5.2.2 条、GB 51038-2015 第 13.6.5 条。 */
export const GIVE_WAY_DASH = 0.6;
export const GIVE_WAY_DASH_GAP = 0.2;
/**
 * 减速让行线的倒三角（GB 5768.3-2025 第 6.2.2 条图 77、GB 51038-2015 第 13.6.5 条）：底宽 1.2 m、高 3 m，底线宽 0.4 m、腰线宽 0.15 m，
 * 底线离虚线 2～2.5 m（取 2 m）。只画在机动车道上，尖端朝驶来的车。
 */
export const YIELD_TRIANGLE_BASE = 1.2;
export const YIELD_TRIANGLE_HEIGHT = 3;
export const YIELD_TRIANGLE_BASE_WIDTH = 0.4;
export const YIELD_TRIANGLE_SIDE_WIDTH = 0.15;
export const YIELD_TRIANGLE_GAP = 2;

/** 路口导向线：虚线 2 m / 2 m（GB 5768.3-2025 第 5.6 条），宽 MARKING_WIDTH。 */
export const GUIDE_LINE_DASH = 2;
export const GUIDE_LINE_DASH_GAP = 2;
/** 左转待转区边界：虚线段长、间隔。 */
export const WAITING_ZONE_DASH = 0.5;
export const WAITING_ZONE_DASH_GAP = 0.5;
/** 待转区前端停止线的宽度：GB 51038-2015 第 12.6.2 条取 20 cm 或 30 cm。 */
export const WAITING_ZONE_STOP_WIDTH = 0.3;
/** 待转区末端停在与前一相位放行车流的路径第一次相交处之前这么远。 */
export const WAITING_ZONE_CLEARANCE = 4;
/** 待行区前后的余量（米）：车头停在 waitStop 前这么远（模拟的 holds.ts 同样留 0.5 m），车尾离人行横道远边这么远。 */
export const WAITING_ZONE_END_MARGIN = 0.5;
/**
 * 待行区（从 crosswalkExit 量到 waitStop）短于此值时不生成：放得下一辆小客车加前后余量。
 * 更长的车型放不放得下由模拟按车长判断，放不下的在停止线前等。
 */
export const WAITING_ZONE_MIN_LENGTH = VEHICLE_SPECS[VEHICLE_CAR]!.length + 2 * WAITING_ZONE_END_MARGIN;
/**
 * 判断直行待行区与别的待行区标线交不交叉时，待行区按这个宽度（米）算：路口几何的连接上没有车道宽度，
 * 按标准车道宽 3.5 m（crossSections.ts 的机动车道都是这个宽度）。
 */
export const WAITING_ZONE_CHECK_WIDTH = 3.5;

// ---- 分合流节点的三角区（docs/modules/ramp-geometry.md"分合流节点和分幅点"）----

/** 求鼻端时沿匝道左侧车行道边缘采样的间距。 */
export const GORE_SAMPLE_SPACING = 0.5;
/** 鼻端离主线臂、匝道臂另一端至少留这么长（米），否则报主线太短或匝道离主线不够远（gore.ts）。 */
export const GORE_END_MARGIN = 8;
/** 鼻端之前匝道左缘到主线右车行道边缘的横向距离允许的回落（米）：超过就是匝道与主线交叉。吸收采样和投影的数值误差。 */
export const GORE_MONOTONE_TOLERANCE = 1e-3;
/**
 * 三角区匝道一侧的边缘点离主线车行道边缘不到这个距离（米）时不作顶点（节点那一点除外）：主线弯向匝道时，
 * 节点附近两条边缘贴在一起，两边的折线弦按不同站点采样会互相穿过，多边形自相交。
 */
export const GORE_EDGE_MIN_GAP = 0.01;

// ---- 人行横道（docs/modules/junction-markings.md"人行横道"）----

/** 停止线下游边到人行横道的距离（GB 5768.3-2025 第 6.4.4 条、GB 51038-2015 第 13.5.3 条第 2 款：1～3 m）。 */
export const STOP_LINE_TO_CROSSWALK = 1.5;
/** 端口到人行横道近边（横道画在路口里面）：停止线下游边在端口前 STOP_LINE_SETBACK − 线宽/2，再往后 1.5 m。 */
export const CROSSWALK_OFFSET = STOP_LINE_TO_CROSSWALK - (STOP_LINE_SETBACK - STOP_LINE_WIDTH / 2);
/** 人行横道宽度（CJJ 37-2012 第 9.2.4 条第 3 款：主干路不宜小于 5 m，其他不宜小于 3 m）。 */
export const CROSSWALK_WIDTH_ARTERIAL = 5;
export const CROSSWALK_WIDTH_COLLECTOR = 4;
export const CROSSWALK_WIDTH_LOCAL = 3;
/**
 * 人行横道靠路口一侧的边离相交道路路缘石延长线的距离（GB 50647-2011 第 7.1.4 条第 1 款：后退 1～2 m；
 * 右转车易与行人冲突时 3～4 m，游戏不模拟行人，判断不了，不取）。
 */
export const CROSSWALK_SETBACK = 2;
/** 环岛进口臂：人行横道靠环道一侧的边离环道车行道边缘（路缘石延长线）至少这么远，一辆小客车停在横道与环道之间不压环道（项目负责人 2026-12-10 定）。 */
export const RING_CROSSWALK_SETBACK = 6;

/** 人行横道宽度按道路等级（快速路按主干路，平面路口里的快速路本来就没有人行道）。 */
export function crosswalkWidthFor(c: RoadClass): number {
  if (c === 'arterial' || c === 'expressway' || c === 'highway') return CROSSWALK_WIDTH_ARTERIAL;
  if (c === 'collector') return CROSSWALK_WIDTH_COLLECTOR;
  return CROSSWALK_WIDTH_LOCAL;
}
/** 相邻两条人行横道之间沿转角路缘的长度下限（GB 50647 第 7.1.4 条第 1 款：大于 6 m；CJJ 152 条文说明：停放一辆标准车）。 */
export const CORNER_MIN_LENGTH = 6;
/** 转角部分不足 CORNER_MIN_LENGTH 时，两条臂的后退距离每次加这么多，最多加 CROSSWALK_SETBACK_MAX_EXTRA。 */
export const CROSSWALK_SETBACK_STEP = 0.25;
export const CROSSWALK_SETBACK_MAX_EXTRA = 10;
/** 相邻两条臂的横道带相交时人行横道先收窄到这个宽度（交叉口最小 2 m，本作取 3 m）。 */
export const CROSSWALK_NARROW_WIDTH = 3;
/** 人行横道线：线宽、线间距（GB 5768.3-2025 第 5.8.2 条，间距最大 0.8 m）。 */
export const CROSSWALK_LINE_WIDTH = 0.45;
export const CROSSWALK_LINE_GAP = 0.6;
/** 横道线按转角分界线截断后，短于此值的不画。 */
export const CROSSING_MIN_LINE_LENGTH = 0.5;
/** 截断后人行横道近边两端离路缘的允许误差：超过就不能把两侧人行道连起来。 */
export const CROSSING_NEAR_TOLERANCE = 0.2;

/** 环岛分向岛导流线（第一版只画标线，不做实体岛）：三角形，尖端靠人行横道，底边靠环道边缘；底边宽、尖端离人行横道远边、底边离环道边缘、最长长度（米）。 */
export const RING_ISLAND_WIDTH = 3;
export const RING_ISLAND_TIP_GAP = 0.8;
export const RING_ISLAND_BASE_GAP = 0.3;
export const RING_ISLAND_MAX_LENGTH = 8;
export const RING_ISLAND_MIN_LENGTH = 2.5;
