import { isBusyLevel, levelOfDelay, levelStyle, type JunctionLevel } from '../app/junctionLevels';
import type { JunctionPanel } from '../app/roadAnalysisPanel';

// 路口面板顶上的一句结论：按平均延误分级，再点出排队最长的进口。

export interface JunctionVerdict {
  readonly level: JunctionLevel;
  /** 一句结论，如"中度拥堵：南进口排队最长"。 */
  readonly text: string;
  /** 平均等待的说明，如"平均等待 42 秒/车"；没有数据时为 null。 */
  readonly wait: string | null;
}

export function junctionVerdict(approaches: readonly JunctionPanel['approaches'][number][], delay: number | null): JunctionVerdict {
  const level = levelOfDelay(delay);
  if (level === 'unknown') return { level, text: approaches.length === 0 ? '暂无统计' : '还没有车通过，暂无统计', wait: null };
  const worst = approaches.find((a) => a.worst);
  const wait = `平均等待 ${Math.round(delay!)} 秒/车`;
  const label = levelStyle(level)!.label;
  if (!isBusyLevel(level) || !worst) return { level, text: label, wait };
  return { level, text: `${label}：${worst.name}排队最长`, wait };
}
