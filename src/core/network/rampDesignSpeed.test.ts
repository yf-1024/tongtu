import { describe, expect, it } from 'vitest';
import { pickTangentCandidate, tangentCandidates } from '../math/tangentPath';
import { scale } from '../math/vec';
import { planConnectRamp } from './rampConnect';
import { planRampFork } from './rampFork';
import { planRamp } from './rampPlan';
import { apply, applyCs, exitReq, mainNet, v } from './rampPlanTesting';
import { rampChainOf, planRedrawAny } from './rampRedraw';
import { findRampSite, rampDrawStart } from './rampSite';
import { buildNet } from './rampTesting';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

// 匝道设计速度（M5-P144，docs/modules/ramp-data.md"匝道操作"）：所选速度写成匝道各段限速，半径、纵坡按它对照；选预设时不写键。

const speeds = (net: RoadNetwork, ids: readonly number[]) => ids.map((id) => net.getSegment(id)!.speedLimitKmh);

describe('匝道设计速度：规划', () => {
  it('不给或给预设速度时各段不写限速，与不给逐字相同', () => {
    const a = mainNet();
    const b = mainNet();
    const r1 = apply(a, planRamp(a, exitReq(a, 400)));
    const r2 = apply(b, planRamp(b, exitReq(b, 400, undefined, { designSpeedKmh: 40 })));
    // 主线 80、匝道 40 km/h：分流点一侧是 50 km/h 的逐级限速段（M5-P160），其余不写
    expect(speeds(a, r1.rampSegmentIds)).toEqual([50, undefined]);
    expect(JSON.stringify(b.contentJSON())).toBe(JSON.stringify(a.contentJSON()));
    expect(r2.shape.speedKmh).toBe(40);
  });

  it('80 km/h：各段限速 80，半径按 80 km/h 的一般值 280 / 极限值 230 对照；存读档保留', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 400, undefined, { designSpeedKmh: 80 })));
    expect(speeds(net, r.rampSegmentIds)).toEqual([80]);
    expect(r.shape.speedKmh).toBe(80);
    expect(r.shape.minRadius!).toBeLessThan(230);
    expect(r.warnings.some((w) => w.startsWith('最小半径') && w.includes('80 km/h'))).toBe(true);
    expect(validateNetwork(net)).toEqual([]);
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(speeds(back, r.rampSegmentIds)).toEqual([80]);
  });

  it('纵坡按设计速度对照（城市快速路，CJJ 152）：出口上坡 6% 在 40 km/h 不警告（限 8%），80 km/h 警告（限 5%）', () => {
    const probe = mainNet();
    const flat = planRamp(probe, exitReq(probe, 400));
    if (!flat.ok) throw new Error(flat.errors.join('；'));
    const farElevation = flat.shape.length * 0.06;
    const grade = (speed: number) => {
      const net = mainNet();
      const r = planRamp(net, exitReq(net, 400, undefined, { farElevation, designSpeedKmh: speed }));
      if (!r.ok) throw new Error(r.errors.join('；'));
      return r.warnings.filter((w) => w.startsWith('纵坡'));
    };
    expect(grade(40)).toEqual([]);
    expect(grade(80).join()).toContain('5%（限速 80 km/h）');
  });

  it('双车道匝道接单车道出入口：近主线的单车道段也写成所选速度；选预设 50 时远端不写', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1600, 0) }, [{ id: 1, from: 1, to: 2 }]);
    const r = apply(net, planRamp(net, exitReq(net, 400, v(700, -200), { crossSectionId: 'ramp-2-12m', junctionLanes: 'single', designSpeedKmh: 70 })));
    expect(r.rampSegmentIds.length).toBe(2);
    expect(speeds(net, r.rampSegmentIds)).toEqual([70, 70]);
    const net2 = buildNet({ 1: v(0, 0), 2: v(1600, 0) }, [{ id: 1, from: 1, to: 2 }]);
    const d = apply(net2, planRamp(net2, exitReq(net2, 400, v(700, -200), { crossSectionId: 'ramp-2-12m', junctionLanes: 'single', designSpeedKmh: 50 })));
    // 近主线单车道段预设 40 km/h，与主线 80 差 40，按逐级限速写成 50（M5-P160）
    expect(speeds(net2, d.rampSegmentIds)).toEqual([50, undefined]);
  });

  it('连接匝道：出口、入口两半都写成所选速度', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(1200, -500), 4: v(0, -500) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4 },
    ]);
    const a = findRampSite(net, v(300, -5), 10)!;
    const b = findRampSite(net, v(300, -495), 10)!;
    const from = rampDrawStart(net, a, 'exit', 'ramp-1-8m')!;
    const to = rampDrawStart(net, b, 'entry', 'ramp-1-8m')!;
    const cand = pickTangentCandidate(tangentCandidates({ start: from.position, startDirection: from.direction, end: to.position, endDirection: scale(to.direction, -1), minRadius: 150, floorRadius: 6 }))!;
    const r = planConnectRamp(net, {
      exitSegmentId: a.segmentId,
      exitS: a.s,
      entryPosition: b.position,
      strokes: [],
      pieces: cand.pieces,
      startElevation: from.elevation,
      endElevation: to.elevation,
      crossSectionId: 'ramp-1-8m',
      designSpeedKmh: 60,
    });
    if (!r.ok) throw new Error(r.errors.join('；'));
    applyCs(net, r);
    expect(speeds(net, [...r.first.rampSegmentIds, ...r.second.rampSegmentIds]).every((s) => s === 60)).toBe(true);
    expect(r.first.shape.speedKmh).toBe(60);
  });

  it('匝道分岔：两条分支都写成所选速度', () => {
    const net = buildNet({ 1: v(-200, 0), 2: v(0, 0) }, [{ id: 1, from: 1, to: 2, cs: 'ramp-2-12m' }]);
    const branch = (side: 'left' | 'right', y: number) => ({ side, far: { kind: 'point' as const, position: v(800, y) }, farElevation: 0, strokes: [{ type: 'curve' as const }] });
    const r = planRampFork(net, { kind: 'exit', nodeId: 2, branches: [branch('left', 200), branch('right', -200)], designSpeedKmh: 60 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    applyCs(net, r);
    expect(r.branchSegmentIds.flat().map((id) => net.getSegment(id)!.speedLimitKmh)).toEqual(r.branchSegmentIds.flat().map(() => 60));
  });
});

describe('匝道设计速度：调整工具重画', () => {
  it('重画 80 km/h 的出口：速度保留，半径按 80 km/h 对照', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 400, undefined, { designSpeedKmh: 80 })));
    const info = rampChainOf(net, r.rampSegmentIds[0]!)!;
    if ('error' in info) throw new Error(info.error);
    const gore = info.ends[0] ?? info.ends[1]!;
    const redraw = planRedrawAny(net, { segmentId: r.rampSegmentIds[0]!, vias: [], sites: { [gore.node]: v(450, 0) } });
    if (!redraw.ok) throw new Error(redraw.errors.join('；'));
    applyCs(net, redraw);
    const ramps = net.segmentIds().filter((id) => net.getCrossSection(net.getSegment(id)!.crossSectionId)!.roadClass === 'ramp');
    expect(speeds(net, ramps)).toEqual(ramps.map(() => 80));
    expect(redraw.warnings.some((w) => w.startsWith('最小半径') && w.includes('80 km/h'))).toBe(true);
  });
});
