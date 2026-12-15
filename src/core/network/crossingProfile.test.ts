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

  it('给了 vertexTangent、区间比它短：V 形坡底，变坡点深到坡底竖曲线不侵入区间净空（#262）', () => {
    const r = crossingProfile({ ...base, kind: 'under', vertexTangent: 60, constraints: [{ s: 300, half: 20, elevation: 0 }] });
    if (!r.ok) throw new Error('应放得下');
    // 区间端点处路面比变坡点高 g·half + g·(T − half)² / (2T) = 0.9 + 0.6 = 1.5 m
    expect(r.points.map((p) => p.s)).toHaveLength(5);
    expect(r.points[2]!.s).toBeCloseTo(300, 9);
    expect(r.points[2]!.z).toBeCloseTo(-CROSSING_CLEARANCE - 1.5, 9);
    // 区间不短于 vertexTangent 时仍是平底
    const wide = crossingProfile({ ...base, kind: 'under', vertexTangent: 60, constraints: [{ s: 300, half: 60, elevation: 0 }] });
    const plateau = wide.ok ? wide.points.filter((p) => Math.abs(p.z + CROSSING_CLEARANCE) < 1e-9) : [];
    expect(plateau).toHaveLength(2);
    expect(plateau[0]!.s).toBeCloseTo(220, 6);
    expect(plateau[1]!.s).toBeCloseTo(380, 6);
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

  it('同一笔里既有下穿又有上跨：分别满足净空、两端回到端点高程', () => {
    const r = crossingProfile({
      ...base,
      length: 1200,
      grade: 0.05,
      kind: 'under',
      constraints: [
        { s: 300, half: 20, elevation: 0, kind: 'under' },
        { s: 900, half: 20, elevation: 0, kind: 'over' },
      ],
    });
    if (!r.ok) throw new Error('应放得下');
    expect(r.at(300)).toBeLessThanOrEqual(-CROSSING_CLEARANCE + 1e-9);
    expect(r.at(900)).toBeGreaterThanOrEqual(CROSSING_CLEARANCE - 1e-9);
    expect(r.at(0)).toBe(0);
    expect(r.at(1200)).toBe(0);
  });

  it('下穿和上跨的坡道刚好在基准线附近相接时，不留出不到最短路段长度的短段', () => {
    const r = crossingProfile({
      ...base,
      length: 1400,
      grade: 0.05,
      kind: 'under',
      constraints: [
        { s: 402, half: 20, elevation: 0, kind: 'under' },
        { s: 703, half: 20, elevation: 0, kind: 'over' },
      ],
    });
    if (!r.ok) throw new Error('应放得下');
    for (let i = 1; i < r.points.length; i++) expect(r.points[i]!.s - r.points[i - 1]!.s).toBeGreaterThanOrEqual(8.5);
  });

  it('下穿和上跨离得太近、坡度放不下时报冲突', () => {
    const r = crossingProfile({
      ...base,
      kind: 'under',
      constraints: [
        { s: 280, half: 20, elevation: 0, kind: 'under' },
        { s: 340, half: 20, elevation: 0, kind: 'over' },
      ],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.conflict).toBe(true);
  });

  it('基线是直线时与不给基线相同', () => {
    const constraints = [{ s: 300, half: 20, elevation: 6 }];
    const plain = crossingProfile({ ...base, kind: 'under', endElevation: 10, constraints });
    const line = (s: number) => (10 * s) / 600;
    const withBase = crossingProfile({ ...base, kind: 'under', endElevation: 10, constraints, base: line });
    if (!plain.ok || !withBase.ok) throw new Error('应放得下');
    expect(withBase.points.length).toBe(plain.points.length);
    withBase.points.forEach((p, i) => {
      expect(p.s).toBeCloseTo(plain.points[i]!.s, 6);
      expect(p.z).toBeCloseTo(plain.points[i]!.z, 6);
    });
    expect(withBase.at(123)).toBeCloseTo(plain.at(123), 6);
  });

  it('基线是起伏地形：地面一侧跟着基线，交叉处仍压到净空以下', () => {
    // 贴地路面：两端 0、18 m，中间 2 m 的正弦起伏；被交路比基线低 2 m
    const L = 600;
    const base = (s: number) => (18 * s) / L + 2 * Math.sin((Math.PI * s) / L);
    const crossZ = base(300) - 2;
    const r = crossingProfile({
      kind: 'under',
      length: L,
      startElevation: 0,
      endElevation: 18,
      grade: 0.06,
      tangent: 20,
      constraints: [{ s: 300, half: 20, elevation: crossZ }],
      base,
    });
    if (!r.ok) throw new Error('应放得下');
    // 交叉处压到被交路以下一个净空，区间外跟着地形基线
    expect(r.at(300)).toBeCloseTo(crossZ - CROSSING_CLEARANCE, 6);
    expect(r.at(50)).toBeCloseTo(base(50), 6);
    expect(r.at(590)).toBeCloseTo(base(590), 6);
    expect(r.points[0]!.z).toBeCloseTo(0, 9);
    expect(r.points[r.points.length - 1]!.z).toBeCloseTo(18, 9);
    // 坡线落地处是变坡点，地面一侧的包络就在基线上
    const groundSide = r.points.filter((p) => Math.abs(p.z - base(p.s)) < 1e-6);
    expect(groundSide.length).toBeGreaterThanOrEqual(3);
  });

  it('地形基线在约束处已经比净空还低时不硬压：跟着地形走', () => {
    // 笔线中段是一条比被交路低 10 m 的谷：已经在净空以下，包络不用再压
    const L = 600;
    const base = (s: number) => 15 - Math.max(0, 10 - Math.abs(s - 300) / 10);
    const r = crossingProfile({
      kind: 'under',
      length: L,
      startElevation: 15,
      endElevation: 15,
      grade: 0.045,
      tangent: 20,
      constraints: [{ s: 300, half: 20, elevation: 15 }],
      base,
    });
    if (!r.ok) throw new Error('应放得下');
    expect(r.at(300)).toBeCloseTo(base(300), 6);
    expect(base(300)).toBeLessThan(15 - CROSSING_CLEARANCE);
  });
});
