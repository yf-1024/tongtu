import type { JunctionPanel } from '../app/roadAnalysisPanel';

// 路口面板顶上的一句结论：按平均延误分级，再点出排队最长的进口。

export type JunctionLevel = 'unknown' | 'free' | 'light' | 'medium' | 'heavy';

/** 平均延误（秒/车）的分级上限：不超过 20 畅通、35 轻度、55 中度，更高为严重（信号交叉口服务水平 A–B、C、D、E–F 的界线）。 */
const LEVEL_LIMITS: readonly [number, JunctionLevel][] = [
  [20, 'free'],
  [35, 'light'],
  [55, 'medium'],
];

const LEVEL_NAMES: Record<JunctionLevel, string> = {
  unknown: '暂无统计',
  free: '畅通',
  light: '轻度拥堵',
  medium: '中度拥堵',
  heavy: '严重拥堵',
};

export interface JunctionVerdict {
  readonly level: JunctionLevel;
  /** 一句结论，如"中度拥堵：南进口排队最长"。 */
  readonly text: string;
  /** 平均等待的说明，如"平均等待 42 秒/车"；没有数据时为 null。 */
  readonly wait: string | null;
}

export function levelOfDelay(seconds: number | null): JunctionLevel {
  if (seconds === null) return 'unknown';
  for (const [limit, level] of LEVEL_LIMITS) if (seconds <= limit) return level;
  return 'heavy';
}

export function junctionVerdict(approaches: readonly JunctionPanel['approaches'][number][], delay: number | null): JunctionVerdict {
  const level = levelOfDelay(delay);
  if (level === 'unknown') return { level, text: approaches.length === 0 ? '暂无统计' : '还没有车通过，暂无统计', wait: null };
  const worst = approaches.find((a) => a.worst);
  const wait = `平均等待 ${Math.round(delay!)} 秒/车`;
  if (level === 'free' || !worst) return { level, text: LEVEL_NAMES[level], wait };
  return { level, text: `${LEVEL_NAMES[level]}：${worst.name}排队最长`, wait };
}
