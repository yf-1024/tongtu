import { type CurveLimit, type RampDirection, type RampGradeLimit, limitLevel } from '../core/network/alignment';
import { belowLimitText } from '../core/network/rules';
import { INTERCHANGE_LAND, type Interchange } from '../core/network/interchangeFootprint';
import { CELL_SIZE } from '../core/units';
import type { LabelLine, StatusReading } from './EditorContext';

// 浮动标签里的数值写法。

/** 去掉多余的小数：200 → "200"，12.5 → "12.5"。 */
function trim(x: number, digits: number): string {
  return String(Number(x.toFixed(digits)));
}

/** "200 m（25 格）"。 */
export function lengthText(meters: number): string {
  return `${trim(meters, 1)} m（${trim(meters / CELL_SIZE, 1)} 格）`;
}

/**
 * 方位角（正北为 0，顺时针，度）→ "正北"、"北偏东 30°" 之类。
 * 先取整再判断，免得 359.6° 写成"北偏西 0°"。
 */
export function bearingText(bearing: number): string {
  const b = ((Math.round(bearing) % 360) + 360) % 360;
  if (b === 0) return '正北';
  if (b === 90) return '正东';
  if (b === 180) return '正南';
  if (b === 270) return '正西';
  if (b < 90) return `北偏东 ${b}°`;
  if (b < 180) return `南偏东 ${180 - b}°`;
  if (b < 270) return `南偏西 ${b - 180}°`;
  return `北偏西 ${360 - b}°`;
}

/** 转角（左转为正，度）→ "左转 30°" / "右转 15°" / "直行"。 */
export function turnText(deg: number): string {
  const d = Math.round(deg);
  if (d === 0) return '直行';
  return d > 0 ? `左转 ${d}°` : `右转 ${-d}°`;
}

/** 角度（度，非负）→ "90°"。用于圆心角、交角这类不分左右的角度。 */
export function angleText(deg: number): string {
  return `${trim(deg, 1)}°`;
}

/** 红线宽度 → "16 m（2 格）"。单幅快速路、匝道是半格宽，格数取到 0.5。 */
export function widthText(meters: number): string {
  return `${trim(meters, 1)} m（${trim(meters / CELL_SIZE, 1)} 格）`;
}

/** 半径（米）→ "120 m"。 */
export function radiusText(meters: number): string {
  return `${trim(meters, 0)} m`;
}

/** 坡度（%，上坡为正）→ "3.2%"；下坡写负号。 */
export function gradeText(percent: number): string {
  return `${percent.toFixed(1)}%`;
}

/** 净空（米）→ "6.0 m"。低于 limits 里某个界限的值，显示精度要能看出比它小（见 belowLimitText）。 */
export function clearanceText(meters: number, ...limits: number[]): string {
  const limit = limits.find((l) => meters < l && Number(meters.toFixed(1)) >= l);
  return limit === undefined ? `${trim(meters, 1)} m` : `${belowLimitText(meters, limit)} m`;
}

/**
 * 线形与规范对照的一行：把一般值、极限值和查表速度都写出来，低于一般值琥珀、低于极限值红色字。
 * 只提示不拦（P58 问题 5 定 (a)），阈值来自 alignment.ts，规划和标签共用同一份。
 */
export function limitLine(what: string, value: number, unit: string, l: CurveLimit, tolerance = 0): LabelLine {
  const level = limitLevel(value, l, tolerance);
  return {
    text: `${what} ${value.toFixed(1)} ${unit} · 一般值 ${l.general} / 极限值 ${l.limit} ${unit}（限速 ${l.speedKmh} km/h）`,
    tone: level === 'limit' ? 'error' : level === 'general' ? 'warn' : undefined,
  };
}

/**
 * 匝道最大纵坡的对照一行，超过时琥珀色：CJJ 152 表 5.3.3-1 只有一个值；JTG/T D21 表 8.3.1 把出口、入口和上坡、下坡的限值都写出来。
 * 规范只规定了最大纵坡，没有"一般值"，所以不设红色档。
 */
export function gradeLimitLine(grade: number, limit: RampGradeLimit, kind: RampDirection): LabelLine {
  const max = grade >= 0 ? limit.up : limit.down;
  const limits = limit.code === 'city' ? `最大纵坡 ${limit.up}%` : `${kind === 'exit' ? '出口' : '入口'}上坡 ${limit.up}% / 下坡 ${limit.down}%`;
  return {
    text: `纵坡 ${gradeText(grade)} · ${limits}（限速 ${limit.speedKmh} km/h）`,
    tone: Math.abs(grade) > max ? 'warn' : undefined,
  };
}

const INTERCHANGE_NAMES = { hub: '枢纽立交', general: '一般立交' } as const;

/** 状态栏的立交占地："立交占地 9.6 hm²（枢纽立交宜 8～12 hm²）"，超过上限时 warn。 */
export function interchangeReading(ic: Interchange): StatusReading {
  const hm2 = Math.round(ic.area / 1e3) / 10;
  const land = INTERCHANGE_LAND[ic.kind];
  const name = INTERCHANGE_NAMES[ic.kind];
  return {
    text: `立交占地 ${hm2.toFixed(1)} hm²（${name}宜 ${land.min}～${land.max} hm²）`,
    tone: 'info',
    title:
      `GB/T 51328-2018 第 12.4.8 条：城市道路立体交叉用地宜按枢纽立交 ${INTERCHANGE_LAND.hub.min}～${INTERCHANGE_LAND.hub.max} hm²、` +
      `一般立交 ${INTERCHANGE_LAND.general.min}～${INTERCHANGE_LAND.general.max} hm² 控制。` +
      `占地按本座立交全部匝道路面的凸包算，不含主线上的变速车道；匝道接到主干路及以下道路（有平面交叉）的算一般立交。`,
  };
}
