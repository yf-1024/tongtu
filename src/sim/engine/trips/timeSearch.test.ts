import { describe, expect, it } from 'vitest';
import { TimeSearch } from './timeSearch';

// 四个顶点：0→1（2 s）、1→2（3 s）、0→2（10 s）、2→3（1 s）；3 没有出边。
const start = [0, 2, 3, 4, 4];
const to = [1, 2, 2, 3];
const weight = [2, 10, 3, 1];

describe('TimeSearch', () => {
  it('一对多最短用时，不可达为 Infinity', () => {
    const s = new TimeSearch(5, start, to, weight);
    s.begin();
    s.seed(0, 0);
    expect(s.run(100)).toBe(true);
    expect([s.get(0), s.get(1), s.get(2), s.get(3), s.get(4)]).toEqual([0, 2, 5, 6, Infinity]);
  });

  it('分批运行：每次处理的顶点数有上限，结果与一次算完相同', () => {
    const s = new TimeSearch(5, start, to, weight);
    s.begin();
    s.seed(0, 0);
    let calls = 0;
    while (!s.run(1)) calls++;
    expect(calls).toBeGreaterThan(1);
    expect(s.popped).toBeLessThanOrEqual(1);
    expect(s.get(3)).toBe(6);
  });

  it('seedArcs：起点自己不算到达，绕回来才算', () => {
    const s = new TimeSearch(3, [0, 1, 2, 3], [1, 2, 0], [1, 1, 1]);
    s.begin();
    s.seedArcs(0, 5);
    s.run(100);
    expect(s.get(1)).toBe(6);
    expect(s.get(0)).toBe(8);
  });

  it('超出 horizon 的顶点读出来是 Infinity；begin 清掉上一次的结果', () => {
    const s = new TimeSearch(5, start, to, weight);
    s.begin(4);
    s.seed(0, 0);
    s.run(100);
    expect(s.get(1)).toBe(2);
    expect(s.get(2)).toBe(Infinity);
    s.begin();
    expect(s.get(1)).toBe(Infinity);
  });
});
