import { describe, expect, it } from 'vitest';
import { CROSSING_CLEARANCE, crossingProfile } from './crossingProfile';

const base = { length: 600, startElevation: 0, endElevation: 0, grade: 0.045, tangent: 20 };

describe('crossingProfile', () => {
  it('没有约束时只有两端', () => {
    const r = crossingProfile({ ...base, kind: 'under', constraints: [] });
    expect(r.ok && r.points).toEqual([
      { s: 0, z: 0 },
      { s: 600, z: 0 },
    ]);
  });

  it('下穿一个交点：降坡、平段、升坡，平段盖住约束区间并外扩一个切线长', () => {
    const r = crossingProfile({ ...base, kind: 'under', constraints: [{ s: 300, half: 20, elevation: 0 }] });
    if (!r.ok) throw new Error('应放得下');
    // 平段 [260, 340]，高程 −5.5；坡度 4.5%，降坡长 5.5 / 0.045 ≈ 122 m
    const plateau = r.points.filter((p) => Math.abs(p.z + CROSSING_CLEARANCE) < 1e-9);
    expect(plateau).toHaveLength(2);
    expect(plateau[0]!.s).toBeCloseTo(260, 6);
    expect(plateau[1]!.s).toBeCloseTo(340, 6);
    expect(r.points[1]!.s).toBeCloseTo(260 - CROSSING_CLEARANCE / 0.045, 6);
    expect(r.at(300)).toBeCloseTo(-CROSSING_CLEARANCE, 9);
    expect(r.at(0)).toBe(0);
    expect(r.at(600)).toBeCloseTo(0, 6);
  });

  it('上跨取镜像：抬到被交路上方', () => {
    const r = crossingProfile({ ...base, kind: 'over', constraints: [{ s: 300, half: 20, elevation: 0 }] });
    if (!r.ok) throw new Error('应放得下');
    expect(r.at(300)).toBeCloseTo(CROSSING_CLEARANCE, 9);
    expect(r.at(0)).toBe(0);
  });

  it('两个交点靠得近时连成一段，中间不升回基准线', () => {
    const r = crossingProfile({
      ...base,
      kind: 'under',
      constraints: [
        { s: 260, half: 20, elevation: 0 },
        { s: 340, half: 20, elevation: 0 },
      ],
    });
    if (!r.ok) throw new Error('应放得下');
    for (let s = 240; s <= 360; s += 5) expect(r.at(s)).toBeLessThanOrEqual(-CROSSING_CLEARANCE + 1e-9);
  });

  it('两个交点相距很远时各下穿各的，中间回到基准线', () => {
    const r = crossingProfile({
      ...base,
      length: 1200,
      kind: 'under',
      constraints: [
        { s: 300, half: 20, elevation: 0 },
        { s: 900, half: 20, elevation: 0 },
      ],
    });
    if (!r.ok) throw new Error('应放得下');
    expect(r.at(600)).toBeCloseTo(0, 6);
  });

  it('交点离笔端太近：报哪一端、差多少米、还要延长多少米', () => {
    const r = crossingProfile({ ...base, kind: 'under', constraints: [{ s: 60, half: 20, elevation: 0 }] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.end).toBe('start');
    expect(r.constraint).toBe(0);
    expect(r.deficit).toBeCloseTo(CROSSING_CLEARANCE - 0.045 * (60 - 20 - 20), 6);
    expect(r.extraLength).toBeCloseTo(r.deficit / 0.045, 6);
  });

  it('并成一段的几个交点放不下时，报离这一端最近的那个交点的下标', () => {
    const r = crossingProfile({
      ...base,
      kind: 'under',
      constraints: [
        { s: 60, half: 10, elevation: 0 },
        { s: 80, half: 10, elevation: 0 },
      ],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.constraint).toBe(0);
  });

  it('凹点离邻点太近时去掉，路段不短于最小长度', () => {
    const r = crossingProfile({
      ...base,
      kind: 'under',
      constraints: [
        { s: 200, half: 10, elevation: 0 },
        { s: 262, half: 10, elevation: 0 },
      ],
    });
    if (!r.ok) throw new Error('应放得下');
    for (let i = 1; i < r.points.length; i++) expect(r.points[i]!.s - r.points[i - 1]!.s).toBeGreaterThanOrEqual(8.5);
  });
});
