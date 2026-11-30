import { describe, expect, it } from 'vitest';
import { FLAT_GROUND } from '../../core/ground';
import { RoadClearance, treesIn } from './treePlan';

describe('treesIn', () => {
  it('同样的范围每次得到同样的树，且分块拼起来等于整块', () => {
    const clearance = new RoadClearance();
    const whole = treesIn(0, 0, 1024, 512, FLAT_GROUND, clearance);
    expect(whole.length).toBeGreaterThan(100);
    expect(treesIn(0, 0, 1024, 512, FLAT_GROUND, clearance)).toEqual(whole);
    const parts = [...treesIn(0, 0, 512, 512, FLAT_GROUND, clearance), ...treesIn(512, 0, 1024, 512, FLAT_GROUND, clearance)];
    expect(parts.length).toBe(whole.length);
  });

  it('占地圆内没有树，撤掉占地后原位置又有树', () => {
    const clearance = new RoadClearance();
    const before = treesIn(0, 0, 512, 512, FLAT_GROUND, clearance);
    const target = before[0]!;
    clearance.add(1, target.x, target.y, 5);
    const during = treesIn(0, 0, 512, 512, FLAT_GROUND, clearance);
    expect(during.every((t) => Math.hypot(t.x - target.x, t.y - target.y) > 5)).toBe(true);
    expect(during.length).toBeLessThan(before.length);
    clearance.remove(1);
    expect(treesIn(0, 0, 512, 512, FLAT_GROUND, clearance)).toEqual(before);
  });

  it('保留到远处的树排在前面', () => {
    const trees = treesIn(0, 0, 512, 512, FLAT_GROUND, new RoadClearance());
    const firstDropped = trees.findIndex((t) => !t.keepFar);
    expect(trees.slice(firstDropped).some((t) => t.keepFar)).toBe(false);
  });
});
