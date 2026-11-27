import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { exitReq } from './rampPlanTesting';
import { buildNet } from './rampTesting';
import { type RampKind } from './rampTypes';
import { alignRampSiteToOpposite, checkRampSite, findRampSite, rampPreviewGeometry, rampSiteRanges } from './rampSite';
import { planRamp } from './rampPlan';
import type { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

// 选分合流点时的校验和附加车道范围（docs/modules/ramp-data.md"匝道操作"）。

const v = (x: number, y: number): Vec2 => ({ x, y });

/** 一条 1200 m 向东的单幅 3 车道快速路（80 km/h）：行车方向右侧是 y < 0。 */
function mainNet(): RoadNetwork {
  return buildNet({ 1: v(0, 0), 2: v(1200, 0) }, [{ id: 1, from: 1, to: 2 }]);
}

function check(net: RoadNetwork, kind: RampKind, x: number) {
  const site = findRampSite(net, v(x, -1), 2)!;
  return { site, result: checkRampSite(net, { kind, segmentId: site.segmentId, s: site.s, crossSectionId: 'ramp-1' }) };
}

/** 条带外缘的 x 范围（向东的直线主线上 x 就是沿主线的位置）。 */
function xRange(strip: { outer: readonly { x: number }[] }): [number, number] {
  const xs = strip.outer.map((p) => p.x);
  return [Math.min(...xs), Math.max(...xs)];
}

describe('选分合流点时的校验', () => {
  it('入口离主线尽头不够规范长度：缩短到刚好放下并警告；规范长度里放不下的一截标红', () => {
    const net = mainNet();
    const { site, result } = check(net, 'entry', 1000);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual(['加速车道只有 200 m，短于规范的 250 m（主线 80 km/h，参照公路规范 JTG/T D21 表 10.2.5），汇入更难、容易排队']);
    expect(result.length).toBeCloseTo(250, 6);
    const short = result.strips.filter((s) => s.level === 'short');
    const bad = result.strips.filter((s) => s.level === 'blocked');
    expect(short.length).toBe(1);
    expect(bad.length).toBe(1);
    const [f0, f1] = xRange(short[0]!);
    const [b0, b1] = xRange(bad[0]!);
    expect(f0).toBeCloseTo(1000, 3);
    expect(f1).toBeCloseTo(1200, 3);
    expect(b0).toBeCloseTo(1200, 3);
    expect(b1).toBeCloseTo(1250, 3);
    // 条带在主线右侧（南），贴着主线外缘
    for (const p of short[0]!.inner) expect(p.y).toBeLessThan(0);
    // 放远端时规划成功，警告相同
    const plan = planRamp(net, { kind: 'entry', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: v(800, -160) }, farElevation: 0, crossSectionId: 'ramp-1' });
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.warnings).toEqual(expect.arrayContaining(result.warnings));
  });

  it('规范长度只伸出断头不到 8 m：照旧收到断头上，不缩短、不警告', () => {
    const { result } = check(mainNet(), 'exit', 75);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('入口缩到下限（规范长度的一半）也放不下：拒绝，写明下限和现有长度', () => {
    const { result } = check(mainNet(), 'entry', 1100);
    expect(result.errors).toEqual(['合流点下游要有 250 m 主线放加速车道（主线 80 km/h），缩短到下限 125 m 也放不下，合流点下游到障碍只有 100 m']);
    expect(result.strips.some((s) => s.level === 'ok' || s.level === 'short')).toBe(true);
    expect(result.strips.some((s) => s.level === 'blocked')).toBe(true);
  });

  it('出口离主线起点不够规范长度：缩短渐变段并警告；太近时拒绝，渐变段伸出起点的部分标红', () => {
    const near = check(mainNet(), 'exit', 50).result;
    expect(near.errors).toEqual([]);
    expect(near.warnings[0]).toMatch(/^减速车道渐变段只有 50 m，短于规范的 80 m/);
    const { result } = check(mainNet(), 'exit', 30);
    expect(result.errors).toEqual(['分流点上游要有 80 m 主线放减速车道渐变段（主线 80 km/h），缩短到下限 40 m 也放不下，分流点上游到障碍只有 30 m']);
    const bad = result.strips.filter((s) => s.level === 'blocked');
    expect(bad.length).toBe(1);
    const [b0, b1] = xRange(bad[0]!);
    expect(b0).toBeCloseTo(-50, 3);
    expect(b1).toBeCloseTo(0, 3);
    // 渐变段：出口一端宽度为 0，分流点一端满宽
    const fit = result.strips.find((s) => s.level !== 'blocked')!;
    const w = (i: number) => Math.abs(fit.outer[i]!.y - fit.inner[i]!.y);
    expect(w(fit.outer.length - 1)).toBeGreaterThan(w(0));
  });

  it('放得下：没有错误，整段一条正常颜色的条带，入口在末端渐变到 0', () => {
    const { result } = check(mainNet(), 'entry', 400);
    expect(result.errors).toEqual([]);
    expect(result.strips.length).toBe(1);
    const s = result.strips[0]!;
    expect(s.level).toBe('ok');
    expect(xRange(s)).toEqual([expect.closeTo(400, 3), expect.closeTo(650, 3)]);
    const last = s.outer.length - 1;
    expect(Math.abs(s.outer[last]!.y - s.inner[last]!.y)).toBeLessThan(1e-6);
  });

  it('离接缝 5 m 且接缝合不成一段（折角）：分合流点吸附到接缝上并警告，不再拒绝', () => {
    // 节点处有约 1.9° 的折角：是延续节点，但合不成一段
    const net = buildNet({ 1: v(0, 0), 2: v(600, 0), 3: v(1200, 20) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3 },
    ]);
    const { result } = check(net, 'exit', 605);
    expect(result.errors).toEqual([]);
    expect(result.warnings[0]).toBe('分流点离主线上的接缝 5.0 m，已吸附到接缝上');
  });

  it('离看不见的接缝 5 m：接缝能合成一段时照样能选点，修出来时接缝被合掉（docs/modules/ramp-data.md"匝道操作"）', () => {
    for (const [kind, x] of [
      ['exit', 605],
      ['exit', 595],
      ['entry', 605],
      ['entry', 595],
    ] as const) {
      const net = buildNet({ 1: v(0, 0), 2: v(600, 0), 3: v(1200, 0) }, [
        { id: 1, from: 1, to: 2 },
        { id: 2, from: 2, to: 3 },
      ]);
      const { site, result } = check(net, kind, x);
      expect(result.errors).toEqual([]);
      const far = kind === 'exit' ? v(x + 300, -160) : v(x - 300, -160);
      const plan = planRamp(net, { kind, segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1' });
      if (!plan.ok) throw new Error(`${kind} ${x}：${plan.errors.join('；')}`);
      expect(plan.changeset.nodes.removed.map((n) => n.id)).toContain(2);
      const before = JSON.stringify(net.contentJSON());
      net.applyChangeset(plan.changeset, 'forward');
      expect(validateNetwork(net)).toEqual([]);
      expect(net.getNode(2)).toBeUndefined();
      net.applyChangeset(plan.changeset, 'backward');
      expect(JSON.stringify(net.contentJSON())).toBe(before);
    }
  });

  it('下游已有入口挡住加速车道：缩短到入口之前并警告，缩到下限也放不下时拒绝', () => {
    const net = mainNet();
    const entry = planRamp(net, { kind: 'entry', segmentId: 1, s: 700, far: { kind: 'point', position: v(500, -160) }, farElevation: 0, crossSectionId: 'ramp-1' });
    if (!entry.ok) throw new Error(entry.errors.join('；'));
    net.applyChangeset(entry.changeset, 'forward');
    // 新入口 500 m 的加速车道本应到 750 m，伸到下游入口（700 m 起）的加速车道上：缩短到下游入口之前
    const { result } = check(net, 'entry', 500);
    expect(result.errors).toEqual([]);
    const short = result.strips.find((s) => s.level === 'short')!;
    expect(xRange(short)[0]).toBeCloseTo(500, 3);
    expect(xRange(short)[1]).toBeGreaterThan(620);
    expect(xRange(short)[1]).toBeLessThan(700);
    // 只剩约 100 m（低于下限 125 m）时拒绝
    const { result: tight } = check(net, 'entry', 560);
    expect(tight.errors[0]).toMatch(/缩短到下限 125 m 也放不下/);
  });

  it('rampSiteRanges：按档位分段标出主线上各处，够长、偏短、放不下都有', () => {
    const net = mainNet();
    const ranges = rampSiteRanges(net, { kind: 'entry', segmentId: 1, s: 1100, crossSectionId: 'ramp-1' }, 300, 20);
    const levels = new Set(ranges.map((r) => r.level));
    expect(levels).toEqual(new Set(['ok', 'short', 'blocked']));
  });
});

describe('对齐对面一幅的匝道口（M5-T15）', () => {
  /** 双幅：东行一幅 y = −8（向东），西行一幅在 y = gap（向西）；gap = 8 时两幅护栏贴合。西行一幅 x = 600 处有出口。 */
  function dual(gap = 8): { net: RoadNetwork; node: number } {
    const net = buildNet({ 1: v(0, -8), 2: v(1200, -8), 3: v(1200, gap), 4: v(0, gap) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4 },
    ]);
    const site = findRampSite(net, v(600, gap + 1), 2)!;
    const r = planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: v(400, gap + 130) }, farElevation: 0, crossSectionId: 'ramp-1' });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    return { net, node: r.nodeId };
  }

  it('光标在对面分流点的垂直投影附近时吸附到投影上；超出半径不吸附', () => {
    const { net, node } = dual();
    const near = findRampSite(net, v(604, -14), 3)!;
    const a = alignRampSiteToOpposite(net, near, 6)!;
    expect(a.node).toBe(node);
    expect(a.site.position.x).toBeCloseTo(600, 6);
    expect(a.site.position.y).toBeCloseTo(-8, 6);
    expect(a.site.tangent.x).toBeCloseTo(1, 9);
    expect(a.site.rightSide).toBe(true);
    // 吸附后的位置可以直接修入口（对齐的菱形立交）
    const r = planRamp(net, { kind: 'entry', segmentId: a.site.segmentId, s: a.site.s, far: { kind: 'point', position: v(400, -130) }, farElevation: 0, crossSectionId: 'ramp-1' });
    expect(r.ok).toBe(true);
    expect(alignRampSiteToOpposite(net, findRampSite(net, v(608, -14), 3)!, 6)).toBeNull();
  });

  it('只认护栏贴合的一幅：两幅分开 12 m 时不吸附', () => {
    const apart = dual(20);
    expect(alignRampSiteToOpposite(apart.net, findRampSite(apart.net, v(600, -14), 3)!, 6)).toBeNull();
  });
});

describe('选点时预览贯通', () => {
  it('下游 1000 m 以内有出口：入口的附加车道范围一直到出口的分流点，满宽', () => {
    const net = mainNet();
    const exit = planRamp(net, { kind: 'exit', segmentId: 1, s: 900, far: { kind: 'point', position: v(1100, -160) }, farElevation: 0, crossSectionId: 'ramp-1' });
    if (!exit.ok) throw new Error(exit.errors.join('；'));
    net.applyChangeset(exit.changeset, 'forward');
    const { result } = check(net, 'entry', 300);
    expect(result.errors).toEqual([]);
    expect(result.strips.length).toBe(1);
    const s = result.strips[0]!;
    expect(xRange(s)).toEqual([expect.closeTo(300, 3), expect.closeTo(900, 3)]);
    for (let i = 0; i < s.outer.length; i++) expect(Math.abs(s.outer[i]!.y - s.inner[i]!.y)).toBeCloseTo(4, 6);
  });
});

describe('预览和吸附', () => {
  it('findRampSite 找到单幅快速路上的投影点并判断左右；rampPreviewGeometry 给出附加车道和三角区', () => {
    const net = mainNet();
    const site = findRampSite(net, v(500, -12), 20)!;
    expect(site.segmentId).toBe(1);
    expect(site.s).toBeCloseTo(500, 6);
    expect(site.rightSide).toBe(true);
    expect(findRampSite(net, v(500, 12), 20)!.rightSide).toBe(false);
    const r = planRamp(net, { ...exitReq(net, 500), segmentId: site.segmentId, s: site.s });
    if (!r.ok) throw new Error();
    const g = rampPreviewGeometry(net, r.changeset);
    expect(g.junctions.find((j) => j.nodeId === r.nodeId)?.gore).not.toBeNull();
    expect(g.segments.find((s) => s.segmentId === r.auxSegmentIds[0])?.aux).toHaveLength(1);
  });
});
