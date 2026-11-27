// 交通子面板里的数字格式。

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
