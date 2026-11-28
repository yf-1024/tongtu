import { describe, expect, it } from 'vitest';
import { firstSentence } from './FloatingLabel';

describe('窄窗口的浮动标签', () => {
  it('报错只留第一句（原因），办法放到状态栏', () => {
    const t = '车道变少的渐变段至少要 499.4 m，只够 280.6 m。办法：把路口挪到离变宽点 520 m 以外。';
    expect(firstSentence(t)).toBe('车道变少的渐变段至少要 499.4 m，只够 280.6 m。');
    expect(firstSentence('只有一句。')).toBe('只有一句。');
    expect(firstSentence('没有句号')).toBe('没有句号');
  });
});
