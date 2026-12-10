import { ringSpeedKmh, type RingLanes, type RoundaboutPlanResult } from '../core/network/roundabout';
import type { LabelLine } from './EditorContext';

/**
 * 环岛工具光标旁的标签：第一行是中心岛半径、车道数和环道设计速度；
 * 有错误（红）时逐条列出错误；没有错误时逐条列出警告（黄）；两者都没有时写"点击放下"（绿）。
 * placed 为假时（还没点圆心）提示先点圆心。
 */
export function roundaboutLabelLines(plan: RoundaboutPlanResult, islandRadius: number, lanes: RingLanes, placed: boolean): LabelLine[] {
  const lines: LabelLine[] = [{ text: `环岛 · 中心岛半径 ${islandRadius.toFixed(0)} m · ${lanes} 车道 · 环道 ${ringSpeedKmh(islandRadius)} km/h` }];
  if (!plan.ok) {
    for (const e of plan.errors) lines.push({ text: e, tone: 'error' });
    return lines;
  }
  for (const w of plan.warnings) lines.push({ text: w, tone: 'warn' });
  lines.push({ text: placed ? '点击放下环岛' : '点击确定圆心，再移动鼠标定半径', tone: 'ok' });
  return lines;
}
