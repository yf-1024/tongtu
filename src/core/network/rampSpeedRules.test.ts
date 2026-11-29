import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { bezierPoint, tAtLength } from '../math/bezier';
import { checkGeometryInvariants } from '../geometry/invariants';
import { mainRadiusWarnings, rampSpacingWarnings, speedStepWarnings } from './rampChecks';
import { rampDesignSpeed } from './rampChain';
import { speedOf } from './segmentSpeed';
import { rampSpacing, speedStepLength, speedSteps } from './rampConstants';
import { planRamp } from './rampPlan';
import { rampChainOf, planRedrawAny } from './rampRedraw';
import { findRampSite } from './rampSite';
import { buildNet } from './rampTesting';
import type { RoadNetwork } from './RoadNetwork';
import type { SegmentId } from './types';
import { validateNetwork } from './validate';
import { apply, applyCs, entryReq, exitReq, longNet, shape, v } from './rampPlanTesting';
import { planRemoveRoad, planRemoveRoads, removalGroup } from './operations';
import { UndoStack } from '../commands/UndoStack';

// 匝道规则按主线速度分档（M5-P160）：出入口间距分档、主线与匝道逐级限速（GB 5768.5-2017 第 6.13 条）、主线半径警告。

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net).join('\n')).toBe('');
  expect(checkGeometryInvariants(net, new GeometryCache(net)).join('\n')).toBe('');
}

const limits = (net: RoadNetwork, ids: readonly SegmentId[]) => ids.map((id) => speedOf(net, net.getSegment(id)!));
const lengths = (net: RoadNetwork, ids: readonly SegmentId[]) => ids.map((id) => net.getCurve(id)!.length);

describe('逐级限速档位', () => {
  it('取主线 − 30、− 60……中高于匝道的值，不高于 80', () => {
    expect(speedSteps(120, 40)).toEqual([80, 60]);
    expect(speedSteps(120, 60)).toEqual([80]);
    expect(speedSteps(120, 80)).toEqual([]);
    expect(speedSteps(100, 40)).toEqual([70]);
    expect(speedSteps(80, 40)).toEqual([50]);
    expect(speedSteps(80, 50)).toEqual([]);
  });

  it('每档长度：按 1.5 m/s² 减到下一档，不短于 50 m，取整到 10 m', () => {
    expect(speedStepLength(80, 60)).toBe(80);
    expect(speedStepLength(60, 40)).toBe(60);
    expect(speedStepLength(70, 40)).toBe(90);
    expect(speedStepLength(50, 40)).toBe(50);
  });
});

describe('修匝道时自动设逐级限速', () => {
  it('主线 120 的出口：分流点一侧 80、60，之后 40；各档长度为鼻端 + 80 m、60 m；设计速度仍是 40', () => {
    const net = longNet(2000, 120);
    const r = apply(net, planRamp(net, exitReq(net, 600, v(1100, -300))));
    expectValid(net);
    expect(limits(net, r.rampSegmentIds)).toEqual([80, 60, 40]);
    const [first, second] = lengths(net, r.rampSegmentIds);
    expect(first! - 80).toBeGreaterThan(20);
    expect(first! - 80).toBeLessThan(80);
    expect(second!).toBeCloseTo(60, 6);
    expect(r.warnings.filter((w) => w.includes('逐级限速'))).toEqual([]);
    expect(rampDesignSpeed(net, r.rampSegmentIds)).toBe(40);
  });

  it('主线 120 的入口：不设、不警告（车在加速车道上本来就要加速）', () => {
    const net = longNet(2000, 120);
    const r = apply(net, planRamp(net, entryReq(net, 1200, v(700, -300))));
    expectValid(net);
    expect(limits(net, r.rampSegmentIds)).toEqual([40]);
    expect(speedStepWarnings(net, r.nodeId)).toEqual([]);
  });

  it('主线 100、匝道 40：一档 70；主线 120、匝道 80：不设', () => {
    const a = longNet(2000, 100);
    const ra = apply(a, planRamp(a, exitReq(a, 600, v(1100, -300))));
    expect(limits(a, ra.rampSegmentIds)).toEqual([70, 40]);
    const b = longNet(2000, 120);
    const rb = apply(b, planRamp(b, exitReq(b, 600, v(1100, -300), { designSpeedKmh: 80 })));
    expect(limits(b, rb.rampSegmentIds)).toEqual([80]);
    expect(speedStepWarnings(b, rb.nodeId)).toEqual([]);
  });

  it('匝道短：从低档往上去掉并警告；一档都放不下时不切段，不合规清单提示限速差', () => {
    const net = longNet(2000, 120);
    const mid = planRamp(net, exitReq(net, 600, v(760, -60)));
    if (!mid.ok) throw new Error(mid.errors.join());
    const short = planRamp(net, exitReq(net, 600, v(700, -30)));
    if (!short.ok) throw new Error(short.errors.join());
    // 长度刚够第一档的出口只设 80；更短的不设
    const view = (r: typeof mid) => {
      const n = longNet(2000, 120);
      apply(n, planRamp(n, exitReq(n, 600, r === mid ? v(760, -60) : v(700, -30))));
      return n;
    };
    const nMid = view(mid);
    expect(limits(nMid, mid.rampSegmentIds)).toEqual([80, 40]);
    expect(mid.warnings).toContain('匝道太短，逐级限速只设了 80 km/h（主线 120 km/h、匝道 40 km/h，GB 5768.5-2017 第 6.13 条）');
    const nShort = view(short);
    expect(limits(nShort, short.rampSegmentIds)).toEqual([40]);
    expect(short.warnings).toContain('主线限速 120 km/h 到匝道 40 km/h，差超过 30 km/h，宜逐级限速（GB 5768.5-2017 第 6.13 条）');
  });

  it('匝道之间的分合流不设（不是主线和匝道）', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(2400, 0) }, [{ id: 1, from: 1, to: 2, cs: 'ramp-1', extra: { speedLimitKmh: 80 } }]);
    // 匝道等级的路段上修出口：主线就是匝道，不切段
    const r = apply(net, planRamp(net, exitReq(net, 600, v(1100, -300))));
    expect(r.rampSegmentIds).toHaveLength(1);
    expect(speedStepWarnings(net, r.nodeId)).toEqual([]);
  });

  it('玩家把逐级限速段改低后，不合规清单提示', () => {
    const net = longNet(2000, 120);
    const r = apply(net, planRamp(net, exitReq(net, 600, v(1100, -300))));
    const first = net.getSegment(r.rampSegmentIds[0]!)!;
    net.applyChangeset({ nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before: { ...first }, after: { ...first, speedLimitKmh: 40 } }] } }, 'forward');
    expect(speedStepWarnings(net, r.nodeId)).toEqual(['主线限速 120 km/h 到匝道 40 km/h，差超过 30 km/h，宜逐级限速（GB 5768.5-2017 第 6.13 条）']);
  });

  it('双车道匝道：逐级限速段不切在车道数过渡处，路网合法', () => {
    const net = longNet(2400, 120);
    const r = apply(net, planRamp(net, exitReq(net, 600, v(1300, -400), { crossSectionId: 'ramp-2-12m', junctionLanes: 'single' })));
    expectValid(net);
    const ls = limits(net, r.rampSegmentIds);
    expect(ls[0]).toBe(80);
    expect(ls).toContain(60);
    expect(rampDesignSpeed(net, r.rampSegmentIds)).toBe(net.getCrossSection('ramp-2-12m')!.speedLimitKmh);
  });

  it('双车道匝道接单车道出口、主线 80：按近主线单车道段的 40 km/h 切出 50 km/h 段，修完不报限速差', () => {
    const net = longNet(2400, 80);
    const r = apply(net, planRamp(net, exitReq(net, 600, v(1300, -400), { crossSectionId: 'ramp-2-12m', junctionLanes: 'single' })));
    expectValid(net);
    expect(limits(net, r.rampSegmentIds)[0]).toBe(50);
    expect(speedStepWarnings(net, r.nodeId)).toEqual([]);
    expect(r.warnings.some((w) => w.includes('宜逐级限速'))).toBe(false);
  });

  it('重画：设计速度不变，逐级限速段按新线形重新切', () => {
    const net = longNet(2000, 120);
    const r = apply(net, planRamp(net, exitReq(net, 600, v(1100, -300), { designSpeedKmh: 50 })));
    expect(limits(net, r.rampSegmentIds)).toEqual([80, 60, 50]);
    const info = rampChainOf(net, r.rampSegmentIds[2]!)!;
    if ('error' in info) throw new Error(info.error);
    const gore = info.ends[0] ?? info.ends[1]!;
    const redraw = planRedrawAny(net, { segmentId: r.rampSegmentIds[2]!, vias: [], sites: { [gore.node]: v(650, 0) } });
    if (!redraw.ok) throw new Error(redraw.errors.join('；'));
    applyCs(net, redraw);
    expectValid(net);
    const ramps = net.segmentIds().filter((id) => net.getCrossSection(net.getSegment(id)!.crossSectionId)!.roadClass === 'ramp');
    const chain = rampChainOf(net, ramps[0]!)!;
    if ('error' in chain) throw new Error(chain.error);
    const ls = limits(net, chain.chain.segments);
    expect(ls.slice(0, 2)).toEqual([80, 60]);
    expect(ls.slice(2).every((x) => x === 50)).toBe(true);
    expect(rampDesignSpeed(net, chain.chain.segments)).toBe(50);
  });
});

describe('出入口间距按主线限速分档', () => {
  it('分档表：120 400/350、200/150；100 350/300、150/150；80 310/260、150/120', () => {
    expect(rampSpacing(120)).toMatchObject({ sameType: { normal: 400, min: 350 }, exitToEntry: { normal: 200, min: 150 } });
    expect(rampSpacing(100)).toMatchObject({ sameType: { normal: 350, min: 300 }, exitToEntry: { normal: 150, min: 150 } });
    expect(rampSpacing(80)).toMatchObject({ sameType: { normal: 310, min: 260 }, exitToEntry: { normal: 150, min: 120 } });
    expect(rampSpacing(60).sameType).toEqual({ normal: 270, min: 220 });
  });

  it('主线 120 的相邻出口：380 m 小于一般值 400 m，340 m 小于最小值 350 m', () => {
    const at = (d: number) => {
      const net = longNet(3000, 120);
      const a = apply(net, planRamp(net, exitReq(net, 600, v(1100, -300))));
      apply(net, planRamp(net, exitReq(net, 600 + d, v(1100 + d, -300))));
      return rampSpacingWarnings(net, a.nodeId);
    };
    expect(at(380)).toEqual(['与相邻出口间距 380 m，小于一般值 400 m（主线 120 km/h）']);
    expect(at(340)).toEqual(['与相邻出口间距 340 m，小于最小值 350 m（主线 120 km/h）']);
    expect(at(410)).toEqual([]);
  });
});

describe('设变速车道路段的主线半径（JTG/T D21 表 5.5.1）', () => {
  /** 主线是一段向北弯的曲线：(0,0)→(2000,0)，控制点上抬 bulge 米。 */
  const curved = (speed: number, bulge: number) =>
    buildNet({ 1: v(0, 0), 2: v(2000, 0) }, [{ id: 1, from: 1, to: 2, c1: v(667, bulge), c2: v(1333, bulge), extra: { speedLimitKmh: speed } }]);
  /** 在弯曲主线弧长 s 处修出口，远端在路右侧（南）。 */
  const exitOnCurve = (net: RoadNetwork, s: number) => {
    const c = net.getCurve(1)!;
    const p = bezierPoint(c.bezier, tAtLength(c.table, s));
    const site = findRampSite(net, v(p.x, p.y - 1), 2)!;
    return planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: v(p.x + 400, p.y - 300) }, farElevation: 0, crossSectionId: 'ramp-1' });
  };

  it('主线 120：半径小于极限值 1500 m 时警告；直线主线不警告', () => {
    const net = curved(120, 600);
    const r = apply(net, exitOnCurve(net, 700));
    expect(mainRadiusWarnings(net, r.nodeId).join()).toMatch(/^减速车道所在主线圆曲线半径 \d+ m，小于极限值 1500 m（主线 120 km\/h，JTG\/T D21 表 5\.5\.1）$/);
    const flat = longNet(2000, 120);
    const r2 = apply(flat, planRamp(flat, exitReq(flat, 900, v(1300, -300))));
    expect(mainRadiusWarnings(flat, r2.nodeId)).toEqual([]);
  });

  it('主线 80：不查', () => {
    const net = curved(80, 500);
    const r = apply(net, exitOnCurve(net, 700));
    expect(mainRadiusWarnings(net, r.nodeId)).toEqual([]);
  });
});

describe('拆路工具一次拆掉逐级限速段（M5-P183）', () => {
  it('主线 80/100/120 的单笔出口：点任一段都一个变更集拆光，主线复原；撤销逐字还原、重做再拆；撤销后修路用新 id', () => {
    for (const speed of [80, 100, 120]) {
      const net = longNet(2000, speed);
      const before = shape(net);
      const r = apply(net, planRamp(net, exitReq(net, 600, v(1100, -300))));
      expect(r.rampSegmentIds.length, `${speed}`).toBeGreaterThan(1);
      const withRamp = JSON.stringify(net.contentJSON());
      let used = Math.max(...net.segmentIds());
      for (const sid of r.rampSegmentIds) {
        expect(removalGroup(net, sid)).toEqual(r.rampSegmentIds);
        const undo = new UndoStack(net);
        const rm = planRemoveRoad(net, sid);
        if (!rm.ok) throw new Error(rm.errors.join());
        undo.execute('删除道路', rm.changeset);
        used = Math.max(used, ...rm.changeset.segments.added.map((x) => x.id));
        expect(shape(net), `${speed} ${sid}`).toBe(before);
        expectValid(net);
        undo.undo();
        expect(JSON.stringify(net.contentJSON())).toBe(withRamp);
        undo.redo();
        expect(shape(net)).toBe(before);
        undo.undo();
      }
      const again = planRamp(net, exitReq(net, 1200, v(1700, -300)));
      if (!again.ok) throw new Error(again.errors.join());
      expect(Math.min(...again.changeset.segments.added.map((s) => s.id))).toBeGreaterThan(used);
    }
  });

  it('多笔出口：逐级限速段和第一笔一起拆，后面各笔单独拆；入口、主线按路段拆', () => {
    const net = longNet(2000, 80);
    const site = findRampSite(net, v(400, -1), 2)!;
    const r = apply(
      net,
      planRamp(net, {
        kind: 'exit',
        segmentId: site.segmentId,
        s: site.s,
        far: { kind: 'point', position: v(900, -400) },
        farElevation: 0,
        crossSectionId: 'ramp-1',
        strokes: [{ type: 'curve', end: { position: v(700, -60), elevation: 0 } }, { type: 'arc' }],
      }),
    );
    const ls = limits(net, r.rampSegmentIds);
    expect(ls[0]).toBe(50);
    const group = removalGroup(net, r.rampSegmentIds[0]!);
    expect(group).toEqual(r.rampSegmentIds.slice(0, 2));
    for (const sid of r.rampSegmentIds.slice(2)) expect(removalGroup(net, sid)).toEqual([sid]);
    applyCs(net, planRemoveRoad(net, r.rampSegmentIds[1]!));
    expectValid(net);
    expect(r.rampSegmentIds.slice(2).every((id) => net.getSegment(id))).toBe(true);
    const entry = apply(net, planRamp(net, entryReq(net, 1500, v(1000, -300))));
    expect(removalGroup(net, entry.rampSegmentIds[0]!)).toEqual([entry.rampSegmentIds[0]]);
    const main = net.segmentIds().find((id) => net.getCrossSection(net.getSegment(id)!.crossSectionId)!.roadClass !== 'ramp')!;
    expect(removalGroup(net, main)).toEqual([main]);
  });
});

describe('拖选拆除多段（planRemoveRoads）与单击拆除结果一致', () => {
  it('逐级限速段整组都选中：和点其中一段（planRemoveRoad）得到同样的路网，主线接缝照常合并', () => {
    const build = () => {
      const net = longNet(2000, 100);
      const r = apply(net, planRamp(net, exitReq(net, 600, v(1100, -300))));
      return { net, ramp: r.rampSegmentIds };
    };
    const a = build();
    expect(a.ramp.length).toBeGreaterThan(1);
    applyCs(a.net, planRemoveRoad(a.net, a.ramp[0]!));
    const b = build();
    applyCs(b.net, planRemoveRoads(b.net, b.ramp));
    expectValid(b.net);
    expect(shape(b.net)).toBe(shape(a.net));
    expect(b.net.segmentCount).toBe(a.net.segmentCount);
  });
});
