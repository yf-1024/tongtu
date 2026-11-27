import { describe, expect, it } from 'vitest';
import { NORTH_ANGLE_STEP, NorthAnglePush } from './northAngle';

const DEG = Math.PI / 180;

describe('指北针朝向的推送', () => {
  it('第一帧总是推送，之后变化不超过约 0.5° 时不推送', () => {
    const p = new NorthAnglePush();
    expect(p.frame(0)).toBe(0);
    expect(p.frame(0)).toBeNull();
    expect(p.frame(0.3 * DEG)).toBeNull();
    expect(p.frame(0.6 * DEG)).toBeCloseTo(0.6 * DEG, 12);
  });

  it('慢慢转动时按上次推送的角度累计，不会因为每帧变化小而一直不推送', () => {
    const p = new NorthAnglePush();
    p.frame(0);
    let pushes = 0;
    for (let i = 1; i <= 100; i++) if (p.frame(i * 0.1 * DEG) !== null) pushes++;
    // 共转 10°，每次推送间隔略大于 0.5°
    expect(pushes).toBeGreaterThanOrEqual(15);
    expect(pushes).toBeLessThanOrEqual(20);
  });

  it('跨过 ±180° 时按实际相差的角度判断', () => {
    const p = new NorthAnglePush();
    p.frame(179.9 * DEG);
    expect(p.frame(-179.9 * DEG)).toBeNull();
    expect(p.frame(-179 * DEG)).not.toBeNull();
    expect(NORTH_ANGLE_STEP).toBeCloseTo(0.5 * DEG, 12);
  });
});
