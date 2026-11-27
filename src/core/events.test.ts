import { describe, expect, it } from 'vitest';
import { Emitter } from './events';

describe('Emitter', () => {
  it('订阅、发送、取消订阅', () => {
    const e = new Emitter<{ a: number; b: string }>();
    const got: unknown[] = [];
    const off = e.on('a', (x) => got.push(x));
    e.on('b', (x) => got.push(x));
    e.emit('a', 1);
    e.emit('b', 'x');
    off();
    e.emit('a', 2);
    expect(got).toEqual([1, 'x']);
    expect(e.listenerCount('a')).toBe(0);
  });

  it('处理函数里取消订阅不影响本次分发', () => {
    const e = new Emitter<{ a: number }>();
    const got: string[] = [];
    const off1 = e.on('a', () => {
      got.push('1');
      off1();
    });
    e.on('a', () => got.push('2'));
    e.emit('a', 0);
    e.emit('a', 0);
    expect(got).toEqual(['1', '2', '2']);
  });
});
