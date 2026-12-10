import { describe, expect, it } from 'vitest';
import type { ApproachStats } from '../sim/engine/junctionStats';
import { weightedDelay } from '../sim/engine/junctionStats';

// 圆盘中心的路口延误：车多的进口占的分量大，车很少的进口偶尔一辆等得久不会把整个路口的延误拉高。

const approach = (delay: number | null, straight: number): ApproachStats => ({
  segment: 1,
  direction: 0,
  queueCount: 0,
  queueLength: 0,
  delay,
  left: 0,
  straight,
  right: 0,
  uturn: 0,
});

describe('weightedDelay', () => {
  it('按流量加权，没有观测的进口不算', () => {
    expect(weightedDelay([approach(10, 900), approach(100, 100), approach(null, 0)])).toBe(19);
  });

  it('都没有观测时为 null', () => {
    expect(weightedDelay([approach(null, 0)])).toBeNull();
  });
});
