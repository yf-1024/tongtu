import { describe, expect, it } from 'vitest';
import { SIGN_FULL_DISTANCE, TURN_BAN_SIGN_MIN, TURN_BAN_SIGN_SIZE, turnBanSignSize } from './signScale';

describe('标志随镜头距离的大小', () => {
  it('默认距离及更远时与原来一样', () => {
    for (const d of [SIGN_FULL_DISTANCE, 1000, 3000]) expect(turnBanSignSize(d)).toBe(TURN_BAN_SIGN_SIZE);
  });

  it('拉近时缩小，禁行圆牌最小接近实物', () => {
    let prev = Infinity;
    for (let d = SIGN_FULL_DISTANCE; d >= 15; d -= 0.5) {
      const ban = turnBanSignSize(d);
      expect(ban).toBeLessThanOrEqual(prev);
      expect(ban).toBeGreaterThanOrEqual(TURN_BAN_SIGN_MIN);
      prev = ban;
    }
    expect(turnBanSignSize(15)).toBe(TURN_BAN_SIGN_MIN);
  });
});
