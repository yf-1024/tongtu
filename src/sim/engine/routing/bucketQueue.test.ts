import { describe, expect, it } from 'vitest';
import { BucketQueue } from './bucketQueue';

// 带种子的简单随机数，测试只要可复现
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('BucketQueue', () => {
  it('出队顺序与按键排序一致（键单调：新入队的键不小于上一次出队的键）', () => {
    const rnd = lcg(7);
    const q = new BucketQueue(8);
    for (let round = 0; round < 3; round++) {
      q.clear();
      const ref: { node: number; key: number }[] = [];
      let last = 0;
      let nextNode = 0;
      q.push(nextNode, 0);
      ref.push({ node: nextNode++, key: 0 });
      while (q.size > 0) {
        ref.sort((a, b) => a.key - b.key);
        const expected = ref.shift()!;
        // 键互不相同，出队的顶点必须是最小键的那个
        expect(q.pop()).toBe(expected.node);
        last = expected.key;
        if (nextNode < 3000) {
          for (let i = Math.floor(rnd() * 4); i > 0; i--) {
            const key = last + rnd() * (round === 2 ? 5000 : 30);
            q.push(nextNode, key);
            ref.push({ node: nextNode++, key });
          }
        }
      }
      expect(ref.length).toBe(0);
    }
  });

  it('键略小于已出队的键时下一次就出队；超大的键最后出队', () => {
    const q = new BucketQueue(8);
    q.push(1, 100);
    q.push(2, 1e12);
    expect(q.pop()).toBe(1);
    q.push(3, 100 - 1e-9);
    expect(q.pop()).toBe(3);
    expect(q.pop()).toBe(2);
    expect(q.size).toBe(0);
  });
});
