import { describe, expect, it } from 'vitest';
import type { JunctionPanel } from '../app/roadAnalysisPanel';
import { junctionVerdict } from './junctionVerdict';

type Approach = JunctionPanel['approaches'][number];
const approach = (name: string, queueLength: number, worst = false): Approach => ({
  name, segment: 1, direction: 0, queueCount: Math.round(queueLength / 7), queueLength, delay: null, left: 0, straight: 0, right: 0, uturn: 0, worst,
});

describe('路口结论', () => {
  it('拥堵时点出排队最长的进口，畅通时不点', () => {
    const list = [approach('北进口', 5), approach('南进口', 40, true)];
    expect(junctionVerdict(list, 42)).toEqual({ level: 'medium', text: '中度拥堵：南进口排队最长', wait: '平均等待 42 秒/车' });
    expect(junctionVerdict(list, 8)).toEqual({ level: 'free', text: '畅通', wait: '平均等待 8 秒/车' });
    expect(junctionVerdict(list, 15).text).toBe('基本畅通');
    expect(junctionVerdict(list, 30).text).toBe('轻度拥堵：南进口排队最长');
  });

  it('没有延误数据时只说暂无统计', () => {
    expect(junctionVerdict([approach('南进口', 0)], null).wait).toBeNull();
    expect(junctionVerdict([], null).text).toBe('暂无统计');
  });
});
