// 线形规范对照（M5-P65；取值依据是道路与匝道修建操作调查第 2.1、2.3 节，`git log --grep M5-P58`）：按设计速度查
// 圆曲线最小半径、平曲线最小长度、匝道最大纵坡，并给出"不低于一般值 / 低于一般值 / 低于极限值"的档位。
// 规划和浮动标签共用这里，阈值只有一份。
//
// 数值出处：城市道路 CJJ 37-2012（2016 年版）表 6.2.2（圆曲线最小半径，设超高）、表 6.2.3（平曲线最小长度），
// PDF 第 28–29 页；匝道分两本（M5-P186）：城市道路的立交用 CJJ 152-2010 表 5.3.2-1（匝道圆曲线最小半径）、
// 表 5.3.3-1（匝道最大纵坡），PDF 第 42、44 页；公路与公路的立交用 JTG/T D21-2014 表 8.2.1、表 8.3.1，PDF 第 54–55 页。
// 一条匝道用哪本由 rampCode.ts 按它连到的道路判定，见 docs/standards/摘要/立交与匝道.md 第 10 节。

import { curveComfortSpeed, gradeComfortSpeed } from '../geometry/comfortSpeed';

/** 规范对照的档位：不低于一般值 / 低于一般值（仍不低于极限值）/ 低于极限值。 */
export type LimitLevel = 'ok' | 'general' | 'limit';

/** 一档速度的线形限值（米）。 */
export interface CurveLimit {
  /** 一般值：正常情况下的采用值。 */
  readonly general: number;
  /** 极限值：条件受限时才能用的值。 */
  readonly limit: number;
  /** 实际查表用的速度档（km/h）：取表中不低于设计速度的最小一档。 */
  readonly speedKmh: number;
}

/**
 * 匝道指标用哪本规范：city 是 CJJ 152-2010（城市道路立交），highway 是 JTG/T D21-2014（公路与公路立交）。
 * 竖曲线不分，都按 JTG/T D21（verticalCurveLimit）。
 */
export type RampCode = 'city' | 'highway';

/** 匝道纵坡的方向：出口（驶离主线）或入口（驶入主线）。 */
export type RampDirection = 'exit' | 'entry';

/** 匝道最大纵坡（%）：上坡、下坡各一个限值。CJJ 152 不分出入口和上下坡，up、down 相同。 */
export interface RampGradeLimit {
  readonly up: number;
  readonly down: number;
  readonly speedKmh: number;
  readonly code: RampCode;
}

// ---- 查表 ----

const URBAN_SPEEDS = [20, 30, 40, 50, 60, 80, 100] as const;
const RAMP_SPEEDS = [30, 35, 40, 50, 60, 70, 80] as const;

/** CJJ 37-2012（2016 年版）表 6.2.2 的设超高最小半径，一般值 / 极限值（米），按 URBAN_SPEEDS 排列。 */
const URBAN_RADIUS: readonly (readonly [number, number])[] = [
  [40, 20],
  [85, 40],
  [150, 70],
  [200, 100],
  [300, 150],
  [400, 250],
  [650, 400],
];

/** CJJ 37-2012（2016 年版）表 6.2.3 的平曲线最小长度，一般值 / 极限值（米），按 URBAN_SPEEDS 排列。 */
const URBAN_CURVE_LENGTH: readonly (readonly [number, number])[] = [
  [60, 40],
  [80, 50],
  [110, 70],
  [130, 85],
  [150, 100],
  [210, 140],
  [260, 170],
];

/** JTG/T D21-2014 表 8.2.1 的匝道圆曲线最小半径，一般值 / 极限值（米），按 RAMP_SPEEDS 排列。 */
const RAMP_RADIUS: readonly (readonly [number, number])[] = [
  [30, 25],
  [40, 35],
  [60, 50],
  [100, 80],
  [150, 120],
  [210, 175],
  [280, 230],
];

const CITY_RAMP_SPEEDS = [20, 25, 30, 35, 40, 50, 60, 70, 80] as const;

/**
 * CJJ 152-2010 表 5.3.2-1 的匝道圆曲线最小半径（一般地区），一般值 / 极限值（米），按 CITY_RAMP_SPEEDS 排列。
 * 表里按最大超高分行，没有"一般值、极限值"的名称；第 5.3.2 条条文说明（PDF 第 97 页）写明一般最小半径对应
 * 最大超高 ≤ 4%、极限最小半径对应 6%，所以一般值取 4% 一行，极限值取 6% 一行。
 */
const CITY_RAMP_RADIUS: readonly (readonly [number, number])[] = [
  [15, 15],
  [25, 25],
  [35, 30],
  [45, 40],
  [60, 55],
  [95, 90],
  [145, 130],
  [205, 185],
  [280, 255],
];

/** CJJ 152-2010 表 5.3.3-1 的匝道最大纵坡（%，一般地区），按 CITY_RAMP_SPEEDS 排列；不分出入口和上下坡。 */
const CITY_RAMP_GRADE: readonly number[] = [8, 8, 8, 8, 8, 7, 6, 5.5, 5];

/**
 * JTG/T D21-2014 表 8.3.1 的匝道最大纵坡（%），按"80、70 / 60、50 / 40、35、30"三档速度分组，
 * 每组依次是出口上坡、出口下坡、入口上坡、入口下坡。
 */
const RAMP_GRADE: readonly { readonly speeds: readonly number[]; readonly exit: readonly [number, number]; readonly entry: readonly [number, number] }[] = [
  { speeds: [70, 80], exit: [3, 3], entry: [3, 3] },
  { speeds: [50, 60], exit: [4, 3], entry: [3, 4] },
  { speeds: [30, 35, 40], exit: [5, 4], entry: [4, 5] },
];

/**
 * 查表用的速度档：表里不低于设计速度的最小一档，超过表头取最高档，低于表头取最低档。
 * 就高不就低，宁可对照得严一点（速度越高，半径和长度要求越大、纵坡越小）。
 */
function tableSpeed(speeds: readonly number[], speedKmh: number): number {
  for (const v of speeds) if (speedKmh <= v) return v;
  return speeds[speeds.length - 1]!;
}

function curveLimit(speeds: readonly number[], rows: readonly (readonly [number, number])[], speedKmh: number): CurveLimit {
  const v = tableSpeed(speeds, speedKmh);
  const row = rows[speeds.indexOf(v)] ?? rows[rows.length - 1]!;
  return { general: row[0], limit: row[1], speedKmh: v };
}

/** 城市道路圆曲线最小半径（CJJ 37 表 6.2.2 的设超高值；不设超高最小半径更大，只用于是否设超高的判断，这里不用）。 */
export function urbanCurveRadius(speedKmh: number): CurveLimit {
  return curveLimit(URBAN_SPEEDS, URBAN_RADIUS, speedKmh);
}

/** 城市道路平曲线最小长度（CJJ 37 表 6.2.3）。游戏里的曲线不分圆曲线和缓和曲线，只能对照整条平曲线。 */
export function urbanCurveLength(speedKmh: number): CurveLimit {
  return curveLimit(URBAN_SPEEDS, URBAN_CURVE_LENGTH, speedKmh);
}

/** 匝道圆曲线最小半径：city 按 CJJ 152 表 5.3.2-1，highway 按 JTG/T D21 表 8.2.1。 */
export function rampCurveRadius(speedKmh: number, code: RampCode): CurveLimit {
  return code === 'city' ? curveLimit(CITY_RAMP_SPEEDS, CITY_RAMP_RADIUS, speedKmh) : curveLimit(RAMP_SPEEDS, RAMP_RADIUS, speedKmh);
}

/** 匝道最大纵坡：city 按 CJJ 152 表 5.3.3-1（一个值），highway 按 JTG/T D21 表 8.3.1（出口、入口和上坡、下坡各一个限值）。 */
export function rampMaxGrade(speedKmh: number, kind: RampDirection, code: RampCode): RampGradeLimit {
  if (code === 'city') {
    const v = tableSpeed(CITY_RAMP_SPEEDS, speedKmh);
    const g = CITY_RAMP_GRADE[CITY_RAMP_SPEEDS.indexOf(v as (typeof CITY_RAMP_SPEEDS)[number])]!;
    return { up: g, down: g, speedKmh: v, code };
  }
  const v = tableSpeed(RAMP_SPEEDS, speedKmh);
  const group = RAMP_GRADE.find((g) => g.speeds.includes(v)) ?? RAMP_GRADE[RAMP_GRADE.length - 1]!;
  const [up, down] = kind === 'exit' ? group.exit : group.entry;
  return { up, down, speedKmh: v, code };
}

/** 纵坡超限时说的限值名：CJJ 152 只有一个最大纵坡，JTG/T D21 分出入口和上下坡。 */
export function rampGradeName(limit: RampGradeLimit, kind: RampDirection, uphill: boolean): string {
  if (limit.code === 'city') return '匝道最大纵坡';
  return `${kind === 'exit' ? '出口' : '入口'}${uphill ? '上坡' : '下坡'}`;
}

/** CJJ 37-2012（2016 年版）表 6.3.1 的机动车道最大纵坡（%），一般值 / 极限值，按 URBAN_SPEEDS 排列。 */
const URBAN_GRADE: readonly (readonly [number, number])[] = [
  [8, 8],
  [7, 8],
  [6, 7],
  [5.5, 6],
  [5, 6],
  [4, 5],
  [3, 4],
];

/**
 * 竖曲线最小半径、最小长度，一般值 / 极限值（米）。凸形（顶点）、凹形（谷底）各一组。
 * 城市道路：CJJ 37-2012（2016 年版）表 6.3.6，按 URBAN_SPEEDS 排列。
 * 匝道：JTG/T D21-2014 表 8.3.3，按 RAMP_SPEEDS 排列。原文 OCR 的行列错乱，数值按"每档速度依次是
 * 凸形一般、凸形极限、凹形一般、凹形极限"和"长度一般、长度极限"还原。
 */
const URBAN_CREST: readonly (readonly [number, number])[] = [[150, 100], [400, 250], [600, 400], [1350, 900], [1800, 1200], [4500, 3000], [10000, 6500]];
const URBAN_SAG: readonly (readonly [number, number])[] = [[150, 100], [400, 250], [700, 450], [1050, 700], [1500, 1000], [2700, 1800], [4500, 3000]];
const URBAN_VERTICAL_LENGTH: readonly (readonly [number, number])[] = [[50, 20], [60, 25], [90, 35], [100, 40], [120, 50], [170, 70], [210, 85]];
const RAMP_CREST: readonly (readonly [number, number])[] = [[500, 250], [700, 350], [900, 450], [1600, 800], [2000, 1500], [3500, 2000], [4500, 3000]];
const RAMP_SAG: readonly (readonly [number, number])[] = [[400, 300], [700, 350], [900, 450], [1400, 700], [1500, 1000], [2000, 1400], [3000, 2000]];
const RAMP_VERTICAL_LENGTH: readonly (readonly [number, number])[] = [[30, 25], [35, 30], [40, 35], [60, 40], [60, 50], [90, 70], [100, 75]];

/** 竖曲线的形状：凸形（坡度由陡变缓或由上坡变下坡）、凹形。 */
export type VerticalShape = 'crest' | 'sag';

/** 竖曲线的限值：最小半径和最小长度（米）。 */
export interface VerticalLimit {
  readonly radius: CurveLimit;
  readonly length: CurveLimit;
}

/** 城市道路最大纵坡（CJJ 37 表 6.3.1，%）：一般值、极限值。 */
export function urbanMaxGrade(speedKmh: number): CurveLimit {
  return curveLimit(URBAN_SPEEDS, URBAN_GRADE, speedKmh);
}

/**
 * 竖曲线限值：匝道按 JTG/T D21 表 8.3.3（城市匝道也用它，不按 CJJ 152 表 5.3.3-2：竖曲线长度进路面几何，
 * 按连到的道路换表会让一个节点的几何取决于远处的路，见 M5-P186 决策记录），其余按 CJJ 37 表 6.3.6。
 */
export function verticalCurveLimit(kind: 'ramp' | 'urban', shape: VerticalShape, speedKmh: number): VerticalLimit {
  if (kind === 'ramp') {
    return {
      radius: curveLimit(RAMP_SPEEDS, shape === 'crest' ? RAMP_CREST : RAMP_SAG, speedKmh),
      length: curveLimit(RAMP_SPEEDS, RAMP_VERTICAL_LENGTH, speedKmh),
    };
  }
  return {
    radius: curveLimit(URBAN_SPEEDS, shape === 'crest' ? URBAN_CREST : URBAN_SAG, speedKmh),
    length: curveLimit(URBAN_SPEEDS, URBAN_VERTICAL_LENGTH, speedKmh),
  };
}

// ---- 对照 ----

/** 半径对照的相对容差：圆弧用贝塞尔近似，采样出的最小半径比名义半径小一点点，正好等于限值的圆弧不应被报低于限值。 */
export const RADIUS_TOLERANCE = 0.01;

/** 实际值对限值的档位。等于极限值算通过（规范写"不应小于"，取等号合法）；tolerance 是相对容差。 */
export function limitLevel(value: number, l: Pick<CurveLimit, 'general' | 'limit'>, tolerance = 0): LimitLevel {
  const v = value * (1 + tolerance);
  if (v >= l.general) return 'ok';
  if (v >= l.limit) return 'general';
  return 'limit';
}

/**
 * 低于一般值时的提示句子，不低于一般值时返回 null。规划和标签共用：工具标签显示同一句，玩家在预览里
 * 看到的就是修完后的提示。只提示、不拦，见 M5-P58 调查问题 5 定 (a)。
 */
export function lowLimitText(what: string, value: number, unit: string, l: CurveLimit, tolerance = 0): string | null {
  const level = limitLevel(value, l, tolerance);
  if (level === 'ok') return null;
  const fixed = value.toFixed(1);
  if (level === 'limit') return `${what} ${fixed} ${unit}，低于极限值 ${l.limit} ${unit}（限速 ${l.speedKmh} km/h）`;
  return `${what} ${fixed} ${unit}，低于一般值 ${l.general} ${unit}（限速 ${l.speedKmh} km/h）`;
}

/**
 * 半径过小时的车速后果（模拟里车按 sqrt(2.5 × 半径) 过弯，comfortSpeed.ts）：舒适车速低于限速 limitKmh 时返回"，车速将降到约 N km/h"，否则为空串。
 * 车辆沿路径逐点取值，这里按最小半径给出最低车速。
 */
export function curveSpeedNote(radius: number, limitKmh: number): string {
  const kmh = curveComfortSpeed(radius) * 3.6;
  return kmh < limitKmh ? `，车速将降到约 ${Math.round(kmh)} km/h` : '';
}

/** 上坡超过最大纵坡 maxGrade（%）时的车速后果："，上坡车速将降到约 N km/h"；下坡（grade 为负）、没超过时为空串。 */
export function gradeSpeedNote(grade: number, maxGrade: number, limitKmh: number): string {
  const kmh = gradeComfortSpeed(limitKmh / 3.6, grade, maxGrade) * 3.6;
  return kmh < limitKmh ? `，上坡车速将降到约 ${Math.round(kmh)} km/h` : '';
}

/** 普通路（非匝道）新路的线形提示：最小半径、平曲线长度低于一般值时各一句。直线不给。 */
export function urbanLineWarnings(input: { readonly radius: number | null; readonly length: number; readonly speedKmh: number }): string[] {
  if (input.radius === null) return [];
  const out: string[] = [];
  const radiusText = lowLimitText('最小半径', input.radius, 'm', urbanCurveRadius(input.speedKmh), RADIUS_TOLERANCE);
  if (radiusText) out.push(radiusText + curveSpeedNote(input.radius, input.speedKmh));
  const lengthText = lowLimitText('平曲线长度', input.length, 'm', urbanCurveLength(input.speedKmh));
  if (lengthText) out.push(lengthText);
  return out;
}

/**
 * 匝道线形提示：最小半径低于一般值、纵坡超过最大纵坡时各一句，code 选规范。
 * 给了 grades（各路段的纵坡，%，沿行驶方向上坡为正）时逐段检查，超限的每段一句并写明第几段；没给时只查 grade。
 */
export function rampLineWarnings(input: {
  readonly radius: number | null;
  readonly grade: number;
  readonly grades?: readonly number[];
  readonly speedKmh: number;
  readonly kind: RampDirection;
  readonly code: RampCode;
}): string[] {
  const out: string[] = [];
  if (input.radius !== null) {
    const text = lowLimitText('最小半径', input.radius, 'm', rampCurveRadius(input.speedKmh, input.code), RADIUS_TOLERANCE);
    if (text) out.push(text + curveSpeedNote(input.radius, input.speedKmh));
  }
  const limit = rampMaxGrade(input.speedKmh, input.kind, input.code);
  const list = input.grades && input.grades.length > 0 ? input.grades : [input.grade];
  list.forEach((g, i) => {
    const max = g >= 0 ? limit.up : limit.down;
    if (Math.abs(g) <= max) return;
    const at = list.length > 1 ? `（第 ${i + 1} 段）` : '';
    out.push(`纵坡 ${Math.abs(g).toFixed(1)}%${at}，超过${rampGradeName(limit, input.kind, g >= 0)}的 ${max}%（限速 ${limit.speedKmh} km/h）${gradeSpeedNote(g, max, input.speedKmh)}`);
  });
  return out;
}

/**
 * 普通路各路段的纵坡提示：每段超过一般值、极限值各一句，写明第几段；grade 是纵坡（%，上坡为正），speedKmh 是这段的限速。
 * tunnel 为真的路段是隧道（暗埋段不短于 TUNNEL_GRADE_MIN_LENGTH），按 CJJ 221 表 5.2.2，其余按 CJJ 37 表 6.3.1。
 */
export function urbanGradeWarnings(segments: readonly { readonly grade: number; readonly speedKmh: number; readonly tunnel?: boolean }[]): string[] {
  const out: string[] = [];
  segments.forEach(({ grade, speedKmh, tunnel }, i) => {
    const limit = tunnel ? tunnelMaxGrade(speedKmh) : urbanMaxGrade(speedKmh);
    const v = Math.abs(grade);
    if (v <= limit.general) return;
    const at = segments.length > 1 ? `（第 ${i + 1} 段）` : '';
    const level = v > limit.limit ? `极限值 ${limit.limit}%` : `一般值 ${limit.general}%`;
    const what = tunnel ? '地下道路' : '';
    out.push(`纵坡 ${v.toFixed(1)}%${at}，超过${what}${level}（限速 ${limit.speedKmh} km/h）${gradeSpeedNote(grade, limit.general, speedKmh)}`);
  });
  return out;
}

/** CJJ 221-2015 表 5.2.2 的地下道路机动车道最大纵坡（%），一般值 / 最大值，按 TUNNEL_SPEEDS 排列；高于 80 km/h 取 80 一档。 */
const TUNNEL_SPEEDS = [20, 30, 40, 50, 60, 80] as const;
const TUNNEL_GRADE: readonly (readonly [number, number])[] = [
  [8, 8],
  [7, 8],
  [5, 6],
  [4.5, 6],
  [4, 5],
  [3, 5],
];
/** 暗埋段短于此值（米）的地下道路纵坡可与地面道路相同（CJJ 221 第 5.2.2 条第 3 款），仍按 CJJ 37 对照。 */
export const TUNNEL_GRADE_MIN_LENGTH = 100;

/** 地下道路最大纵坡（CJJ 221 表 5.2.2，%）：一般值、最大值。 */
export function tunnelMaxGrade(speedKmh: number): CurveLimit {
  return curveLimit(TUNNEL_SPEEDS, TUNNEL_GRADE, speedKmh);
}

const STOPPING_SPEEDS = [20, 30, 40, 50, 60, 80, 100] as const;
/** CJJ 37-2012（2016 年版）表 6.2.7 的停车视距（米），按 STOPPING_SPEEDS 排列。 */
const STOPPING_DISTANCE = [20, 30, 40, 60, 70, 110, 160] as const;

/** 停车视距（米，CJJ 37 表 6.2.7）；速度按就高不就低查表。 */
export function stoppingDistance(speedKmh: number): number {
  return STOPPING_DISTANCE[STOPPING_SPEEDS.indexOf(tableSpeed(STOPPING_SPEEDS, speedKmh) as (typeof STOPPING_SPEEDS)[number])]!;
}

const PORTAL_MERGE_SPEEDS = [40, 50, 60, 80] as const;
/** CJJ 221-2015 表 6.3.5 的洞口与汇流鼻端最小距离（米），按 PORTAL_MERGE_SPEEDS 排列（40 km/h 一档是"≤ 40"）。 */
const PORTAL_MERGE_DISTANCE = [35, 60, 85, 165] as const;

/** 洞口与汇流鼻端的最小距离（米，CJJ 221 表 6.3.5）；速度按就高不就低查表。 */
export function portalMergeDistance(speedKmh: number): number {
  return PORTAL_MERGE_DISTANCE[PORTAL_MERGE_SPEEDS.indexOf(tableSpeed(PORTAL_MERGE_SPEEDS, speedKmh) as (typeof PORTAL_MERGE_SPEEDS)[number])]!;
}
