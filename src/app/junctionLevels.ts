import { TRAFFIC_LEVELS, type LegendBand } from './trafficLayer';

// 路口按平均延误分档，名称和颜色与路段五档路况色同一套（docs/design/ui-style.md"路况色"）。
// 概览页最堵路口列表和右侧路口面板都用这里的分档，不再各自定界线。

/** 路口按平均延误（秒/车）分的档；unknown 表示还没有统计。 */
export type JunctionLevel = 'unknown' | 'free' | 'smooth' | 'light' | 'medium' | 'heavy';

/**
 * 各档的平均延误上限（秒/车），按 HCM 信号交叉口服务水平的控制延误分界，把 E、F 合成"严重拥堵"：
 * ≤10 畅通（A）、≤20 基本畅通（B）、≤35 轻度拥堵（C）、≤55 中度拥堵（D）、更高严重拥堵（E–F）。
 * 国内 CJJ 37-2012 表 4.3.3 只分四级（30、50、60 s/车），档数和路段五档对不上，取舍见决策记录。
 */
const LEVEL_LIMITS: readonly [number, Exclude<JunctionLevel, 'unknown'>][] = [
  [10, 'free'],
  [20, 'smooth'],
  [35, 'light'],
  [55, 'medium'],
];

/** 各档在 TRAFFIC_LEVELS 里的位置。 */
const LEVEL_INDEX: Record<Exclude<JunctionLevel, 'unknown'>, number> = { free: 0, smooth: 1, light: 2, medium: 3, heavy: 4 };

export function levelOfDelay(seconds: number | null): JunctionLevel {
  if (seconds === null) return 'unknown';
  for (const [limit, level] of LEVEL_LIMITS) if (seconds <= limit) return level;
  return 'heavy';
}

/** 档位的名称和颜色；没有统计（unknown）时为 null。 */
export function levelStyle(level: JunctionLevel): LegendBand | null {
  return level === 'unknown' ? null : TRAFFIC_LEVELS[LEVEL_INDEX[level]]!;
}

/** 轻度拥堵及以上。 */
export function isBusyLevel(level: JunctionLevel): boolean {
  return level === 'light' || level === 'medium' || level === 'heavy';
}
