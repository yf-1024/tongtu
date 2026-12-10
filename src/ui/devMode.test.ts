import { describe, expect, it } from 'vitest';
import { readDevParam } from './store';

describe('开发者模式 URL 参数', () => {
  it('只有 dev=1 才打开', () => {
    expect(readDevParam('?dev=1')).toBe(true);
    expect(readDevParam('?scene=x&dev=1')).toBe(true);
    expect(readDevParam('')).toBe(false);
    expect(readDevParam('?dev=0')).toBe(false);
  });
});
