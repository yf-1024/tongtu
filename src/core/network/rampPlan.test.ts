import { describe, expect, it } from 'vitest';
import { turningAngle } from '../math/curve';
import type { Changeset } from '../commands/Changeset';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { nodeType } from '../geometry/nodeType';
import { planDualCarriageway } from './parallelRoad';
import { RoadNetwork as Net } from './RoadNetwork';
import { buildNet } from './rampTesting';
import { findRampSite } from './rampSite';
import { laneBalanceProblem } from './rampChecks';
import { planRamp } from './rampPlan';
import type { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';
import { v, mainNet, highwayNet, longNet, exitReq, entryReq, apply, applyCs, errorOf, shape, segAt } from './rampPlanTesting';

// 匝道规划（docs/modules/ramp-data.md"匝道操作"）：修出口、修入口、自动贯通、拒绝的情况、线形数据对照。

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net).join('\n')).toBe('');
  expect(checkGeometryInvariants(net, new GeometryCache(net)).join('\n')).toBe('');
}

/** 主线路段（快速路）按起点排列的 "x0-x1"。 */
const net3 = (net: RoadNetwork) =>
  net
    .segmentIds()
    .map((id) => net.getSegment(id)!)
    .filter((s) => s.crossSectionId === 'expressway-1way-3')
    .map((s) => [net.getNode(s.start)!.position.x, net.getNode(s.end)!.position.x])
    .sort((p, q) => p[0]! - q[0]!)
    .map(([x0, x1]) => `${Math.round(x0!)}-${Math.round(x1!)}`);

describe('修出口（直接式）', () => {
  it('在 D − L2 和 D 切开主线，这一段整段是渐变段；匝道从 D 出发、偏移到附加车道中心、与主线相切', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    expectValid(net);
    expect(nodeType(net, r.nodeId)?.kind).toBe('diverge');
    expect(r.length).toBe(80);
    expect(r.through).toBe(false);
    expect(r.auxSegmentIds).toHaveLength(1);
    const aux = net.getSegment(r.auxSegmentIds[0]!)!;
    expect(net.getNode(aux.start)!.position.x).toBeCloseTo(420, 9);
    expect(net.getNode(aux.end)!.position.x).toBeCloseTo(500, 9);
    expect(aux.auxLanes).toEqual([{ width: 4, startTaper: net.getCurve(aux.id)!.length }]);
    const ramp = net.getSegment(r.rampSegmentIds[0]!)!;
    expect(ramp.startShift).toBe(6.5);
    const c = net.getCurve(ramp.id)!;
    expect(c.bezier.p0.x).toBeCloseTo(500, 9);
    expect(c.bezier.p0.y).toBeCloseTo(-6.5, 9);
    expect(c.bezier.p1.y).toBeCloseTo(-6.5, 9);
    // 切分记录：原路段 1 按弧长比例切成三段（模拟据此把主线上的车搬到新路段）
    expect(r.changeset.splits).toHaveLength(1);
    const sp = r.changeset.splits![0]!;
    expect(sp.whole).toBe(1);
    expect(sp.pieces).toHaveLength(3);
    expect(sp.at[0]).toBeCloseTo(420 / 1200, 12);
    expect(sp.at[1]).toBeCloseTo(500 / 1200, 12);
    expect(sp.pieces[1]).toBe(aux.id);
    expect(laneBalanceProblem(net, r.nodeId)).toBeNull();
  });

  it('主线下坡 3% 时减速车道渐变段乘 1.1（摘要表 2.4）', () => {
    const hi = buildNet({ 1: v(0, 0), 2: v(1200, 0) }, [{ id: 1, from: 1, to: 2 }], { 1: { elevation: 36 } });
    const r = apply(hi, planRamp(hi, exitReq(hi, 500, v(700, -120), { farElevation: 20 })));
    expect(r.length).toBeCloseTo(88, 9);
  });

  it('远端吸附到已有路段：切开那条路段，匝道接在切点上', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(600, -200), 4: v(1000, -200) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4, cs: 'collector-4' },
    ]);
    const r = apply(net, planRamp(net, exitReq(net, 500, v(800, -200), { far: { kind: 'segment', segmentId: 2, t: 0.5 } })));
    expect(net.getSegment(2)).toBeUndefined();
    expect(net.getNode(r.farNodeId)!.segments).toHaveLength(3);
    expectValid(net);
  });

  it('双车道匝道：近主线一段换成单车道，过渡节点在鼻端后 40 m，加宽渐变段 70 m', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500, v(700, -120), { crossSectionId: 'ramp-2-12m' })));
    expect(r.rampSegmentIds.map((id) => net.getSegment(id)!.crossSectionId)).toEqual(['ramp-1-8m', 'ramp-2-12m']);
    const nose = computeJunctionLayout(net, r.nodeId)!.gore!.rampClip;
    expect(net.getCurve(r.rampSegmentIds[0]!)!.length).toBeCloseTo(nose + 40, 6);
    const mid = net.getSegment(r.rampSegmentIds[0]!)!.end;
    const widening = computeJunctionLayout(net, mid)!.transition!;
    expect(widening.required).toBe(70);
    expect(widening.taper).toBeCloseTo(70, 6);
    expectValid(net);
  });
});

describe('修入口（平行式）', () => {
  it('在 M 和 M + L 切开主线，这一段加附加车道（终点渐变 L2）；匝道驶入 M、与主线相切', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, entryReq(net, 400)));
    expectValid(net);
    expect(nodeType(net, r.nodeId)?.kind).toBe('merge');
    expect(r.length).toBe(250);
    const aux = net.getSegment(r.auxSegmentIds[0]!)!;
    expect(net.getNode(aux.start)!.position.x).toBeCloseTo(400, 9);
    expect(net.getNode(aux.end)!.position.x).toBeCloseTo(650, 9);
    expect(aux.auxLanes).toEqual([{ width: 4, endTaper: 70 }]);
    const ramp = net.getSegment(r.rampSegmentIds[0]!)!;
    expect(ramp.endShift).toBe(6.5);
    const c = net.getCurve(ramp.id)!;
    expect(c.bezier.p3.y).toBeCloseTo(-6.5, 9);
    expect(c.bezier.p2.y).toBeCloseTo(-6.5, 9);
  });

  it('双车道匝道：过渡在鼻端前至少 60 m 完成', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, entryReq(net, 400, v(200, -120), { crossSectionId: 'ramp-2-12m' })));
    expect(r.rampSegmentIds.map((id) => net.getSegment(id)!.crossSectionId)).toEqual(['ramp-2-12m', 'ramp-1-8m']);
    const nose = computeJunctionLayout(net, r.nodeId)!.gore!.rampClip;
    expect(net.getCurve(r.rampSegmentIds[1]!)!.length).toBeGreaterThanOrEqual(nose + 60 - 1e-6);
    expectValid(net);
  });

  it('修完撤销、重做：contentJSON 逐字相同', () => {
    const net = mainNet();
    const before = JSON.stringify(net.contentJSON());
    const r = apply(net, planRamp(net, entryReq(net, 400)));
    const after = JSON.stringify(net.contentJSON());
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
    net.applyChangeset(r.changeset, 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(after);
  });
});

describe('自动贯通', () => {
  it('新减速车道与上游入口的加速车道重叠：贯通成一条辅助车道，中间的渐变去掉、接缝合掉', () => {
    const net = mainNet();
    const entry = apply(net, planRamp(net, entryReq(net, 300)));
    // 加速车道到 550，新出口 D = 600 的渐变段从 520 开始，重叠
    const exit = apply(net, planRamp(net, exitReq(net, 600)));
    expect(exit.through).toBe(true);
    expectValid(net);
    const id = segAt(net, 300, 600)!;
    expect(id).toBeDefined();
    expect(net.getSegment(id)!.auxLanes).toEqual([{ width: 4 }]);
    expect(net.getNode(entry.nodeId)!.segments).toContain(id);
    expect(net.getNode(exit.nodeId)!.segments).toContain(id);
    expect(exit.warnings).toContain('交织段过短（入口到下游出口 300 m，建议不小于 600 m）');
    expect(exit.warnings.some((w) => w.includes('应贯通辅助车道'))).toBe(false);
  });

  it('新加速车道与下游出口的减速车道重叠：同样贯通', () => {
    const net = mainNet();
    apply(net, planRamp(net, exitReq(net, 600)));
    const entry = apply(net, planRamp(net, entryReq(net, 300)));
    expect(entry.through).toBe(true);
    expectValid(net);
    expect(net.getSegment(segAt(net, 300, 600)!)!.auxLanes).toEqual([{ width: 4 }]);
  });

  it('贯通的距离按主线限速分档（JTG/T D21 表 10.6.3 一般值 800/1000/1100/1200 m）：差 10 m 以内贯通，超出 10 m 各修各的', () => {
    for (const [speed, limit, accel, accelTaper, taper] of [
      [60, 800, 215, 60, 70],
      [80, 1000, 250, 70, 80],
      [100, 1100, 280, 80, 90],
      [120, 1200, 320, 90, 100],
    ] as const) {
      for (const [gap, through] of [
        [limit - 10, true],
        [limit + 10, false],
      ] as const) {
        const net = longNet(2400, speed);
        const entry = apply(net, planRamp(net, entryReq(net, 300)));
        const exit = apply(net, planRamp(net, exitReq(net, 300 + gap)));
        expect(exit.through, `${speed} km/h，${gap} m`).toBe(through);
        expectValid(net);
        if (through) {
          const id = segAt(net, 300, 300 + gap)!;
          expect(net.getSegment(id)!.auxLanes).toEqual([{ width: 4 }]);
          expect(net.getNode(entry.nodeId)!.segments).toContain(id);
          expect(exit.warnings).toEqual([]);
        } else {
          expect(net.getSegment(segAt(net, 300, 300 + accel)!)!.auxLanes).toEqual([{ width: 4, endTaper: accelTaper }]);
          expect(net.getSegment(segAt(net, 300 + gap - taper, 300 + gap)!)!.auxLanes![0]!.startTaper).toBeCloseTo(taper, 6);
        }
      }
    }
  });

  it('先修入口、后修下游出口（分流点落在加速车道上、渐变段内或之后）与反过来修得到同样的路网', () => {
    for (const [m, d] of [
      [300, 450],
      [300, 520],
      [300, 900],
      [540, 600],
    ] as const) {
      const a = mainNet();
      apply(a, planRamp(a, entryReq(a, m)));
      const ra = apply(a, planRamp(a, exitReq(a, d)));
      const b = mainNet();
      apply(b, planRamp(b, exitReq(b, d)));
      const rb = apply(b, planRamp(b, entryReq(b, m)));
      expect(ra.through && rb.through, `${m} → ${d}`).toBe(true);
      expectValid(a);
      expectValid(b);
      expect(shape(a), `${m} → ${d}`).toBe(shape(b));
      // 主线：合流点前、贯通段、分流点后三段
      expect(net3(a)).toEqual([`0-${m}`, `${m}-${d}`, `${d}-1200`]);
    }
  });

  it('重叠但不能贯通：加速车道伸到下游入口的加速车道上、减速车道伸到上游出口的减速车道上，缩短到不重叠并警告，缩到下限也放不下才拒绝', () => {
    const a = mainNet();
    apply(a, planRamp(a, entryReq(a, 500)));
    const shortRes = planRamp(a, entryReq(a, 300));
    expect(shortRes.ok && shortRes.warnings.some((w) => /^加速车道只有 \d+ m，短于规范的 250 m/.test(w))).toBe(true);
    expect(errorOf(planRamp(a, entryReq(a, 400)))).toMatch(/缩短到下限 125 m 也放不下/);
    // 上游出口匝道急转离开（三角区短），新出口 D = 470 的渐变段从 390 开始，伸到上游出口的减速车道上
    const b = mainNet();
    const up = apply(b, planRamp(b, exitReq(b, 400, v(470, -160), { control: v(450, -6.5) })));
    expect(computeJunctionLayout(b, up.nodeId)!.gore!.mainClip).toBeLessThan(70 - 8);
    const shortExit = planRamp(b, exitReq(b, 470));
    expect(shortExit.ok && shortExit.warnings.some((w) => /^减速车道渐变段只有 \d+ m，短于规范的 80 m/.test(w))).toBe(true);
    expect(errorOf(planRamp(b, exitReq(b, 440)))).toMatch(/缩短到下限 40 m 也放不下/);
  });
});

describe('弯道主线：R = 1000 m 的双幅路（每幅约 100 m 一段）', () => {
  it('渐变段跨过接缝时先合掉接缝；三角区一侧的主线臂太短时合掉最近的接缝；结果合法，撤销、重做逐字相同', () => {
    const R = 1000;
    const net = new Net();
    const t = 1.2;
    const d = planDualCarriageway(net, {
      start: v(0, 0),
      end: v(R * Math.sin(t), R * (1 - Math.cos(t))),
      control: v(R * Math.tan(t / 2), 0),
      crossSectionId: 'expressway-1way-3',
      startElevation: 0,
      endElevation: 0,
    });
    applyCs(net, d);
    const steps: { cs: Changeset; before: string }[] = [];
    for (const [kind, ang] of [
      ['exit', 0.15],
      ['entry', 0.66],
      ['exit', 1.09],
    ] as const) {
      // 右幅在中心线右侧 8 m（弯道向左）
      const site = findRampSite(net, v((R + 8) * Math.sin(ang), R - (R + 8) * Math.cos(ang)), 3)!;
      const tg = site.tangent;
      const sgn = kind === 'exit' ? 1 : -1;
      const far = v(site.position.x + sgn * tg.x * 160 + tg.y * 120, site.position.y + sgn * tg.y * 160 - tg.x * 120);
      const before = JSON.stringify(net.contentJSON());
      const r = apply(net, planRamp(net, { kind, segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1' }));
      expect(nodeType(net, r.nodeId)?.kind).toBe(kind === 'exit' ? 'diverge' : 'merge');
      steps.push({ cs: r.changeset, before });
    }
    // 合掉接缝的出口、入口有合并记录和临时路段（先切分、后合并）
    expect(steps.some((s) => (s.cs.merges?.length ?? 0) > 0 && (s.cs.tempSegments?.length ?? 0) > 0)).toBe(true);
    expectValid(net);
    const after = JSON.stringify(net.contentJSON());
    for (const s of [...steps].reverse()) {
      net.applyChangeset(s.cs, 'backward');
      expect(JSON.stringify(net.contentJSON())).toBe(s.before);
    }
    for (const s of steps) net.applyChangeset(s.cs, 'forward');
    expect(JSON.stringify(net.contentJSON())).toBe(after);
  });
});

describe('拒绝的情况', () => {
  it('鼻端超出主线路段：说主线太短和分流点下游还剩多长', () => {
    const net = mainNet();
    const err = errorOf(planRamp(net, exitReq(net, 1150, v(1600, -80))));
    expect(err).toMatch(/^主线太短，放不下三角区/);
    expect(err).toMatch(/分流点下游到主线下一个节点只有 50 m/);
  });

  it('匝道第一笔贴着主线直走：说匝道离主线不够远，提示 Tab 换线形或加中间点，不说主线太短', () => {
    const net = mainNet();
    // 第一笔终点在匝道起点（主线中心线右侧 6.5 m）正前方：这一笔是贴着主线的直线
    const strokes = [{ type: 'curve' as const, end: { position: v(650, -6.5), elevation: 0 } }, { type: 'curve' as const }];
    const err = errorOf(planRamp(net, exitReq(net, 500, v(850, -150), { strokes })));
    expect(err).toMatch(/^匝道到第一个节点为止离主线不够远，放不下三角区/);
    expect(err).toMatch(/按 Tab 换线形，或加一个中间点/);
    expect(err).not.toMatch(/主线太短|下一个节点只有/);
  });

  it('匝道横穿主线（远端在主线左侧）', () => {
    const net = mainNet();
    expect(planRamp(net, exitReq(net, 500, v(700, 120))).ok).toBe(false);
  });

  it('在已有匝道的三角区或附加车道渐变段内再接匝道', () => {
    const net = mainNet();
    apply(net, planRamp(net, exitReq(net, 500)));
    expect(errorOf(planRamp(net, entryReq(net, 520)))).toMatch(/三角区内/);
    expect(errorOf(planRamp(net, exitReq(net, 450)))).toMatch(/渐变段内/);
    // 入口加速车道上再接入口；已贯通的辅助车道上再接出口
    const m = mainNet();
    apply(m, planRamp(m, entryReq(m, 300)));
    expect(errorOf(planRamp(m, entryReq(m, 400)))).toMatch(/落在已有的附加车道上/);
    expect(errorOf(planRamp(m, entryReq(m, 530)))).toMatch(/渐变段内/);
    apply(m, planRamp(m, exitReq(m, 900)));
    expect(errorOf(planRamp(m, exitReq(m, 600)))).toMatch(/落在已有的附加车道上/);
  });

  it('只能接在单幅快速路或单向匝道上', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1200, 0) }, [{ id: 1, from: 1, to: 2, cs: 'arterial-3board-6' }]);
    expect(errorOf(planRamp(net, { ...exitReq(mainNet(), 500), segmentId: 1, s: 500 }))).toMatch(/只能接在单幅快速路或单向匝道上/);
  });
});

describe('匝道线形数据与规范对照（M5-P65）', () => {
  it('shape：长度、转角、最小半径、纵坡与实际修出的匝道一致', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    const sh = r.shape;
    expect(sh.length).toBeCloseTo(237.06, 1);
    expect(sh.turnDeg).toBeCloseTo(48.62, 1);
    expect(sh.minRadius!).toBeCloseTo(176.21, 1);
    expect(sh.grade).toBeCloseTo(0, 9);
    expect(sh.speedKmh).toBe(40);
    expect(sh.junctionLanes).toBe('single');
    // 与实际路段一致：长度是采样弧长之和，转角是各段切向转角之和，最小半径取各段最弯的一处
    const lengths = r.rampSegmentIds.map((id) => net.getCurve(id)!.length);
    expect(sh.length).toBeCloseTo(lengths.reduce((a, b) => a + b, 0), 6);
    const turns = r.rampSegmentIds.map((id) => turningAngle(net.getCurve(id)!));
    expect(sh.turnDeg).toBeCloseTo((turns.reduce((a, b) => a + b, 0) * 180) / Math.PI, 6);
    const radius = Math.min(...r.rampSegmentIds.map((id) => 1 / net.getCurve(id)!.maxCurvature));
    expect(sh.minRadius!).toBeCloseTo(radius, 6);
    // 半径、长度都在一般值以上：没有规范对照的警告
    expect(r.warnings).toEqual([]);
  });

  it('半径低于匝道表极限值：只给警告，匝道照样修成；原来的"半径太小"仍是错误', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500, v(560, -60))));
    expect(r.shape.minRadius!).toBeLessThan(55);
    expect(r.warnings).toContain('最小半径 33.6 m，低于极限值 55 m（限速 40 km/h），车速将降到约 33 km/h');
    expectValid(net);
    // 半径小于半路宽 + 2 m（ramp-1 半宽 4 m）仍然是拦下来的错误
    const tinyNet = mainNet();
    const tiny = planRamp(tinyNet, exitReq(tinyNet, 500, v(504, -4)));
    expect(tiny.ok).toBe(false);
    expect(errorOf(tiny)).toContain('匝道弯道半径太小');
  });

  it('城市快速路的匝道按 CJJ 152 表 5.3.3-1：40 km/h 最大纵坡 8%，不分出入口和上下坡', () => {
    const up = mainNet();
    const r = planRamp(up, exitReq(up, 500, v(700, -120), { farElevation: 20 }));
    expect(r.ok && r.shape.code).toBe('city');
    expect(r.warnings ?? []).toContain('纵坡 8.4%，超过匝道最大纵坡的 8%（限速 40 km/h），上坡车速将降到约 38 km/h');
    const down = mainNet();
    const e = planRamp(down, entryReq(down, 600, v(400, -120), { farElevation: 18 }));
    expect(e.ok && e.shape.grade).toBeLessThan(-7.5);
    expect((e.warnings ?? []).filter((w) => w.startsWith('纵坡'))).toEqual([]);
  });

  it('高速公路的匝道按 JTG/T D21 表 8.3.1：出口上坡、入口下坡各按行车方向对照', () => {
    const up = highwayNet();
    const r = planRamp(up, exitReq(up, 500, v(700, -120), { farElevation: 20 }));
    expect(r.ok).toBe(true);
    expect(r.warnings ?? []).toContain('纵坡 8.4%，超过出口上坡的 5%（限速 40 km/h），上坡车速将降到约 24 km/h');
    if (r.ok) expect(r.shape.grade).toBeCloseTo(8.44, 1);

    const down = highwayNet();
    const e = planRamp(down, entryReq(down, 600, v(400, -120), { farElevation: 20 }));
    expect(e.ok).toBe(true);
    expect(e.warnings ?? []).toContain('纵坡 8.4%，超过入口下坡的 5%（限速 40 km/h）');
    if (e.ok) expect(e.shape.grade).toBeCloseTo(-8.44, 1);
  });

  it('出入口车道数按实际采用的横断面：2 车道匝道双车道变速车道才是 double', () => {
    const twoDouble = mainNet();
    const r1 = planRamp(twoDouble, exitReq(twoDouble, 500, v(700, -120), { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' }));
    expect(r1.ok && r1.shape.junctionLanes).toBe('double');
    expect(r1.ok && r1.shape.speedKmh).toBe(50);
    const twoSingle = mainNet();
    const r2 = planRamp(twoSingle, exitReq(twoSingle, 500, v(700, -120), { crossSectionId: 'ramp-2-12m', junctionLanes: 'single' }));
    expect(r2.ok && r2.shape.junctionLanes).toBe('single');
    // 1 车道匝道没有双车道变速车道，设置被忽略
    const one = mainNet();
    const r3 = planRamp(one, exitReq(one, 500, v(700, -120), { crossSectionId: 'ramp-1', junctionLanes: 'double' }));
    expect(r3.ok && r3.shape.junctionLanes).toBe('single');
  });

  it('匝道横断面不走城市道路的表：城市快速路只按 CJJ 152 的匝道表、高速公路只按 JTG/T D21 的表给警告', () => {
    // 40 km/h 匝道半径 33.6 m：CJJ 37 的城市道路表也低于极限值（70 m），但只应出现匝道表那一句
    const net = mainNet();
    const r = planRamp(net, exitReq(net, 500, v(560, -60)));
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.warnings.filter((w) => w.startsWith('最小半径 '))).toEqual(['最小半径 33.6 m，低于极限值 55 m（限速 40 km/h），车速将降到约 33 km/h']);
    const hw = highwayNet();
    const h = planRamp(hw, exitReq(hw, 500, v(560, -60)));
    if (!h.ok) throw new Error(h.errors.join('；'));
    expect(h.shape.code).toBe('highway');
    expect(h.warnings.filter((w) => w.startsWith('最小半径 '))).toEqual(['最小半径 33.6 m，低于极限值 50 m（限速 40 km/h），车速将降到约 33 km/h']);
  });
});
