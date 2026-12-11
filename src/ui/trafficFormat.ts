// 交通子面板里的数字格式。

import type { LegendBand } from '../app/trafficLayer';

/** 整体路况的文字：有档位写档位名；路网上有车但车速比还没查回来写"暂无统计"；没车写"没有车"。概览页和右上路况条共用。 */
export function congestionText(band: LegendBand | null, vehicles: number): string {
  return band ? band.label : vehicles > 0 ? '暂无统计' : '没有车';
}

/** 数字颜色（0xRRGGBB）写成 CSS 的 #rrggbb。 */
export function hexColor(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

/** 出行率："每分钟 60 次"；0 是"不生成新车"。 */
export function demandText(perMinute: number): string {
  return perMinute === 0 ? '不生成新车' : `每分钟 ${perMinute.toLocaleString('en-US')} 次`;
}

/** 分:秒，如 3:07。 */
export function minSecText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 时:分:秒，如 1:02:07。 */
export function hourMinSecText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** 滑块档位里离 perMinute 最近的一档的序号（?demand=N 可能不在档位上）。 */
export function nearestStep(steps: readonly number[], perMinute: number): number {
  let best = 0;
  for (let i = 1; i < steps.length; i++) {
    if (Math.abs(steps[i]! - perMinute) < Math.abs(steps[best]! - perMinute)) best = i;
  }
  return best;
}

/** 剩余路程：不到 1 km 写米（整数），否则写公里（一位小数）。 */
export function distanceText(meters: number): string {
  return Math.round(meters) < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

/** 通勤时间：不到 1 分钟写秒，不到 10 分钟写"2 分 10 秒"，再长写"14 分钟"。 */
export function commuteText(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s} 秒`;
  if (s >= 600) return `${Math.round(s / 60)} 分钟`;
  const sec = s % 60;
  return sec === 0 ? `${Math.floor(s / 60)} 分钟` : `${Math.floor(s / 60)} 分 ${sec} 秒`;
}

export interface CommutePart {
  readonly value: string;
  readonly unit: string;
}

/** 通勤时间拆成数字和单位：概览页结论块用大字写数字、小字写单位，长值不会撑破卡片。 */
export function commuteParts(seconds: number): CommutePart[] {
  const s = Math.round(seconds);
  if (s < 60) return [{ value: String(s), unit: '秒' }];
  if (s >= 600) return [{ value: String(Math.round(s / 60)), unit: '分钟' }];
  const sec = s % 60;
  const minutes = Math.floor(s / 60);
  return sec === 0 ? [{ value: String(minutes), unit: '分钟' }] : [
    { value: String(minutes), unit: '分' },
    { value: String(sec), unit: '秒' },
  ];
}

/** 和 5 分钟前相比的变化：good 好转、bad 变差、flat 差不多；差在 flat 以内算差不多。 */
export type TrendTone = 'good' | 'bad' | 'flat';

export interface Trend {
  readonly tone: TrendTone;
  /** ▲ 变大、▼ 变小、— 差不多。 */
  readonly arrow: '▲' | '▼' | '—';
}

/** delta = 现在 − 5 分钟前；higherIsBetter 为真时变大是好转（车速、路况），否则变大是变差（通勤时间）。 */
export function trendOf(delta: number, flat: number, higherIsBetter: boolean): Trend {
  if (Math.abs(delta) < flat) return { tone: 'flat', arrow: '—' };
  const up = delta > 0;
  return { tone: up === higherIsBetter ? 'good' : 'bad', arrow: up ? '▲' : '▼' };
}

/** 整体车速比变化小于它算差不多。 */
export const RATIO_FLAT = 0.03;
/** 平均车速变化小于它（km/h）算差不多。 */
export const SPEED_FLAT = 1;
/** 通勤时间变化小于它（秒）算差不多。 */
export const TRIP_FLAT = 10;
