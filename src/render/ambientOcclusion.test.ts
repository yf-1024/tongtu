import { describe, expect, it } from 'vitest';
import { parseAoScale } from './ambientOcclusion';

describe('parseAoScale', () => {
  it('?ao=on 为全分辨率，?ao=half 为半分辨率', () => {
    expect(parseAoScale('?ao=on')).toBe(1);
    expect(parseAoScale('?scene=cross&ao=half')).toBe(0.5);
  });
  it('不带参数或其他值为关', () => {
    expect(parseAoScale('')).toBeNull();
    expect(parseAoScale('?ao=off')).toBeNull();
  });
});
