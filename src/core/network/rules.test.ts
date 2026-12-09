import { describe, expect, it } from 'vitest';
import { clearanceBelowStandardText, clearanceShortText } from './rules';

describe('净空文字', () => {
  it('四舍五入后等于界限的不足值多写一位，不出现"4.5 m 低于 4.5 m"', () => {
    expect(clearanceBelowStandardText(5.46)).toContain('净高约 4.46 m，低于规范的 4.5 m');
    expect(clearanceBelowStandardText(5.3)).toContain('净高约 4.3 m，低于规范的 4.5 m');
    expect(clearanceShortText(4.97)).toContain('路面高差 4.97 m');
  });
});
