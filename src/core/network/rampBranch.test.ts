import { describe, expect, it } from 'vitest';
import { bezierPoint, tAtLength } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { addScaled, distance, normalize, rightNormal } from '../math/vec';
import { bezierDerivative } from '../math/bezier';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { buildNet } from './rampTesting';
import { type RampKind, type RampRequest } from './rampTypes';
import { checkRampSite, findRampSite } from './rampSite';
import { planRamp } from './rampPlan';
import { rampJunction } from './rampRules';
import { speedOf } from './segmentSpeed';
import { RoadNetwork } from './RoadNetwork';
import { planRemoveSegment } from './operations';
import type { SegmentId } from './types';
import { validateNetwork } from './validate';

// 匝道之间的分合流（M5-P30）：在匝道上修分出、汇入的匝道。

const v = (x: number, y: number): Vec2 => ({ x, y });

type Ok = Extract<ReturnType<typeof planRamp>, { ok: true }>;

function apply(net: RoadNetwork, r: ReturnType<typeof planRamp>): Ok {
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return r;
}

function expectHealthy(net: RoadNetwork): void {
  expect(validateNetwork(net)).toEqual([]);
  expect(checkGeometryInvariants(net, new GeometryCache(net)).join('\n')).toBe('');
}

/** 向东的单幅 3 车道快速路 (0,0)→(2400,0)；speed 是路段单独设的限速。 */
function mainNet(speed?: number): RoadNetwork {
  return buildNet({ 1: v(0, 0), 2: v(2400, 0) }, [{ id: 1, from: 1, to: 2, ...(speed ? { extra: { speedLimitKmh: speed } } : {}) }]);
}

/** 在主线 x 处修出口或入口，远端 far，一笔曲线。 */
function mainRamp(net: RoadNetwork, kind: RampKind, x: number, far: Vec2, control?: Vec2, cs = 'ramp-1'): Ok {
  const site = findRampSite(net, v(x, -1), 2)!;
  return apply(net, planRamp(net, { kind, segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: cs, control: control ?? null }));
}

/** 匝道路段串（行车方向）上离起点 s 米处的点，向行车方向右侧挪 1 m（选点用）。 */
function onRamp(net: RoadNetwork, ids: readonly SegmentId[], s: number): Vec2 {
  let left = s;
  for (const id of ids) {
    const c = net.getCurve(id)!;
    if (left <= c.length) {
      const t = tAtLength(c.table, left);
      const p = bezierPoint(c.bezier, t);
      return addScaled(p, rightNormal(normalize(bezierDerivative(c.bezier, t))), 1);
    }
    left -= c.length;
  }
  throw new Error('超出匝道');
}

function branchReq(net: RoadNetwork, kind: RampKind, at: Vec2, far: Vec2, extra: Partial<RampRequest> = {}): RampRequest {
  const site = findRampSite(net, at, 2);
  if (!site) throw new Error('选不中匝道');
  return { kind, segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1', ...extra };
}

describe('在出口匝道上分流', () => {
  it('父匝道接主线的一段切开，偏移留在接主线的一段；附加车道整条是分流渐变段（表 10.4.3，40 km/h 50 m）', () => {
    const net = mainNet();
    const exit = mainRamp(net, 'exit', 500, v(1300, -500));
    const M = exit.nodeId;
    const mainEndBefore = net.getCurve(exit.rampSegmentIds[0]!)!.bezier.p0;
    const r = apply(net, planRamp(net, branchReq(net, 'exit', onRamp(net, exit.rampSegmentIds, 350), v(900, -700))));
    expectHealthy(net);
    const j = rampJunction(net, r.nodeId)!;
    expect(j.kind).toBe('diverge');
    expect(r.auxSegmentIds).toHaveLength(1);
    const aux = net.getSegment(r.auxSegmentIds[0]!)!.auxLanes!;
    expect(aux).toEqual([{ width: 4, startTaper: expect.closeTo(50, 6) }]);
    expect(net.getCurve(r.auxSegmentIds[0]!)!.length).toBeCloseTo(50, 6);
    // 接主线的一段仍带偏移、端点不动，主线出口照常
    const mj = rampJunction(net, M)!;
    const near = net.getSegment(mj.ramp)!;
    expect(near.startShift).toBeDefined();
    expect(distance(net.getCurve(near.id)!.bezier.p0, mainEndBefore)).toBeLessThan(1e-6);
    expect(computeJunctionLayout(net, M)?.gore).toBeTruthy();
    expect(computeJunctionLayout(net, r.nodeId)?.gore).toBeTruthy();
    expect(r.shape.junctionLanes).toBe('single');
  });

  it('双车道匝道分出：近父匝道一端是单车道，出入口车道数设成双车道也不起作用', () => {
    const net = mainNet();
    const exit = mainRamp(net, 'exit', 500, v(1300, -500));
    const r = apply(net, planRamp(net, branchReq(net, 'exit', onRamp(net, exit.rampSegmentIds, 350), v(900, -800), { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' })));
    expectHealthy(net);
    expect(net.getSegment(r.rampSegmentIds[0]!)!.crossSectionId).toBe('ramp-1-8m');
    expect(net.getSegment(r.rampSegmentIds[r.rampSegmentIds.length - 1]!)!.crossSectionId).toBe('ramp-2-12m');
    expect(r.shape.junctionLanes).toBe('single');
  });

  it('分流点落在主线出口沿匝道的三角区里：拒绝', () => {
    const net = mainNet();
    const exit = mainRamp(net, 'exit', 500, v(1300, -500));
    const clip = computeJunctionLayout(net, exit.nodeId)!.gore!.rampClip;
    const res = checkRampSite(net, { ...branchReq(net, 'exit', onRamp(net, exit.rampSegmentIds, clip / 2), v(0, 0)), crossSectionId: 'ramp-1' });
    expect(res.errors.join()).toMatch(/三角区/);
  });
});

describe('在入口匝道上合流', () => {
  it('附加车道满宽 100 m 再渐变 70 m（表 10.4.3 合流，40 km/h）', () => {
    const net = mainNet();
    const entry = mainRamp(net, 'entry', 1800, v(1000, -500));
    const r = apply(net, planRamp(net, branchReq(net, 'entry', onRamp(net, entry.rampSegmentIds, 250), v(1300, -900))));
    expectHealthy(net);
    expect(rampJunction(net, r.nodeId)!.kind).toBe('merge');
    const aux = r.auxSegmentIds.map((id) => net.getSegment(id)!.auxLanes!);
    expect(aux).toHaveLength(1);
    expect(aux[0]).toEqual([{ width: 4, endTaper: expect.closeTo(70, 6) }]);
    expect(net.getCurve(r.auxSegmentIds[0]!)!.length).toBeCloseTo(170, 6);
    expect(computeJunctionLayout(net, entry.nodeId)?.gore).toBeTruthy();
  });
});

/** 主线 x 处修双车道匝道（ramp-2-12m，双车道出入口），作为双车道父匝道。 */
function doubleParent(net: RoadNetwork, kind: RampKind, x: number, far: Vec2): Ok {
  const site = findRampSite(net, v(x, -1), 2)!;
  return apply(
    net,
    planRamp(net, { kind, segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-2-12m', junctionLanes: 'double' }),
  );
}

describe('双车道父匝道上的双车道出入口（JTG/T D21 第 10.4 节）', () => {
  it('分流：父匝道加 2 条附加车道，整条是渐变段（表 10.4.3 分流，50 km/h 55 m），匝道近端不换单车道', () => {
    const net = mainNet();
    const exit = doubleParent(net, 'exit', 500, v(1300, -500));
    const r = apply(net, planRamp(net, branchReq(net, 'exit', onRamp(net, exit.rampSegmentIds, 350), v(900, -800), { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' })));
    expectHealthy(net);
    expect(r.shape.junctionLanes).toBe('double');
    expect(r.rampSegmentIds.map((id) => net.getSegment(id)!.crossSectionId)).toEqual(r.rampSegmentIds.map(() => 'ramp-2-12m'));
    const aux = net.getSegment(r.auxSegmentIds[0]!)!.auxLanes!;
    expect(aux).toEqual([0, 1].map(() => ({ width: 3.75, startTaper: expect.closeTo(55, 6) })));
    expect(rampJunction(net, r.nodeId)!.kind).toBe('diverge');
  });

  it('合流：2 + 2 条合成 2 条车道不平衡，附加车道满宽 150 m 再渐变 80 m（表 10.4.3 合流，50 km/h）', () => {
    const net = mainNet();
    const entry = doubleParent(net, 'entry', 1400, v(600, -500));
    const r = apply(net, planRamp(net, branchReq(net, 'entry', onRamp(net, entry.rampSegmentIds, 300), v(900, -900), { crossSectionId: 'ramp-2-12m', junctionLanes: 'double' })));
    expectHealthy(net);
    expect(r.shape.junctionLanes).toBe('double');
    const aux = r.auxSegmentIds.map((id) => net.getSegment(id)!.auxLanes!);
    expect(aux[aux.length - 1]).toEqual([0, 1].map(() => ({ width: 3.75, endTaper: expect.closeTo(80, 6) })));
    expect(r.auxSegmentIds.reduce((a, id) => a + net.getCurve(id)!.length, 0)).toBeCloseTo(230, 6);
  });

  it('子匝道选单车道出入口、或子匝道是单车道时与以前相同（1 条附加车道）', () => {
    const net = mainNet();
    const exit = doubleParent(net, 'exit', 500, v(1300, -500));
    const at = onRamp(net, exit.rampSegmentIds, 350);
    const single = planRamp(net, branchReq(net, 'exit', at, v(900, -800), { crossSectionId: 'ramp-2-12m', junctionLanes: 'single' }));
    const oneLane = planRamp(net, branchReq(net, 'exit', at, v(900, -800), { crossSectionId: 'ramp-1-8m', junctionLanes: 'double' }));
    for (const r of [single, oneLane]) {
      if (!r.ok) throw new Error(r.errors.join('；'));
      const view = r.changeset.segments.added.find((x) => x.id === r.auxSegmentIds[0])!;
      expect(view.auxLanes).toHaveLength(1);
      expect(r.shape.junctionLanes).toBe('single');
    }
  });
});

/**
 * 在匝道 ids 上离起点 s 米处修分出（exit）或汇入（entry）的匝道：远端在父匝道右侧，分出的在前方、汇入的在后方。
 */
function branch(net: RoadNetwork, ids: readonly SegmentId[], s: number, kind: RampKind, extra: Partial<RampRequest> = {}): ReturnType<typeof planRamp> {
  const at = onRamp(net, ids, s);
  const site = findRampSite(net, at, 2)!;
  const ahead = kind === 'exit' ? 300 : -300;
  const far = addScaled(addScaled(site.position, site.tangent, ahead), rightNormal(site.tangent), 250);
  return planRamp(net, { kind, segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1', ...extra });
}

/** 父匝道（行车方向）现在的路段串：从 first 出发沿延续节点和分合流节点的直通方向走。 */
function rampChain(net: RoadNetwork, startNode: number): SegmentId[] {
  const out: SegmentId[] = [];
  let nid = startNode;
  for (let k = 0; k < 100; k++) {
    const node = net.getNode(nid)!;
    const j = rampJunction(net, nid);
    let next: SegmentId | undefined;
    if (j) next = out.length === 0 ? j.ramp : j.upstream === out[out.length - 1] ? j.downstream : undefined;
    else next = node.segments.find((s) => net.getSegment(s)!.start === nid && !out.includes(s));
    if (next === undefined) break;
    out.push(next);
    nid = net.getSegment(next)!.end;
  }
  return out;
}

/** 主线 x = 300 处的长出口匝道（约 1.7 km），父匝道上的间距、交织用它。 */
function longExit(): { net: RoadNetwork; exit: Ok } {
  const net = mainNet();
  const exit = mainRamp(net, 'exit', 300, v(2000, -400), v(1100, 0));
  return { net, exit };
}

describe('父匝道上的交织段和间距警告（CJJ 152-2010 表 5.3.5-4，匝道 40 km/h：L 一般值 110 m、极限值 55 m）', () => {
  it('合流后接分流不到自动贯通距离：贯通成辅助车道；短于 1.25L（138 m）警告交织段过短', () => {
    for (const [d, warn] of [
      [120, true],
      [400, false],
    ] as const) {
      const { net, exit } = longExit();
      apply(net, branch(net, exit.rampSegmentIds, 400, 'entry'));
      const r = apply(net, branch(net, rampChain(net, exit.nodeId), 400 + d, 'exit'));
      expect(r.through).toBe(true);
      expectHealthy(net);
      const msg = r.warnings.find((w) => w.startsWith('交织段过短'));
      if (warn) expect(msg).toMatch(/匝道上合流点到下游分流点 120 m，建议不小于 138 m/);
      else expect(msg).toBeUndefined();
    }
  });

  it('相邻两个分流点：找得到所接主线时按 JTG/T D21 表 10.5.1（主线 80 km/h 190 m）', () => {
    const { net, exit } = longExit();
    apply(net, branch(net, exit.rampSegmentIds, 400, 'exit'));
    const near = branch(net, rampChain(net, exit.nodeId), 550, 'exit');
    expect(near.warnings).toContain('匝道上与相邻分流点间距 150 m，小于 190 m（JTG/T D21 表 10.5.1）');
    const far = branch(net, rampChain(net, exit.nodeId), 600, 'exit');
    expect(far.warnings.filter((w) => w.includes('相邻'))).toEqual([]);
  });

  it('主线分流点到匝道上第一个分流点（图 (a)，L 按主线 80 km/h）：小于 0.75 × 220 = 165 m 警告', () => {
    // 匝道离开主线较急（三角区沿匝道约 55 m），才放得下 165 m 以内的分流点
    const net = mainNet();
    const exit = mainRamp(net, 'exit', 300, v(2000, -400), v(450, 0));
    const near = branch(net, exit.rampSegmentIds, 150, 'exit');
    if (!near.ok) throw new Error(near.errors.join());
    expect(near.warnings.some((w) => /离上游分流点（匝道从这里分出） 150 m，小于一般值 165 m/.test(w))).toBe(true);
    const far = branch(net, exit.rampSegmentIds, 200, 'exit');
    expect(far.warnings.filter((w) => w.includes('离上游分流点'))).toEqual([]);
  });

  it('图 (a) 看的是父匝道上第一个分流点，前面有合流点也照样警告', () => {
    const net = mainNet();
    const exit = mainRamp(net, 'exit', 300, v(2000, -400), v(450, 0));
    apply(net, branch(net, exit.rampSegmentIds, 120, 'entry'));
    const r = branch(net, rampChain(net, exit.nodeId), 150, 'exit');
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.warnings.some((w) => /离上游分流点（匝道从这里分出） 150 m，小于一般值 165 m/.test(w))).toBe(true);
  });

  it('主线上的间距警告不变：父匝道上的分合流点不算主线上的出入口', () => {
    const { net, exit } = longExit();
    apply(net, branch(net, exit.rampSegmentIds, 400, 'exit'));
    const site = findRampSite(net, v(700, -1), 2)!;
    const r = planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: v(1400, -150) }, farElevation: 0, crossSectionId: 'ramp-1' });
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.warnings.filter((w) => w.includes('相邻出口'))).toEqual([]);
  });
});

describe('拆除、撤销、嵌套、多段匝道', () => {
  it('拆掉分出的匝道：父匝道的附加车道去掉、接缝合回；撤销逐位还原', () => {
    const { net, exit } = longExit();
    const before = JSON.stringify(net.contentJSON());
    const r = apply(net, branch(net, exit.rampSegmentIds, 400, 'exit'));
    const withBranch = JSON.stringify(net.contentJSON());
    const rm = planRemoveSegment(net, r.rampSegmentIds[0]!);
    if (!rm.ok) throw new Error(rm.errors.join('；'));
    net.applyChangeset(rm.changeset, 'forward');
    expectHealthy(net);
    expect(net.segmentIds().some((id) => net.getSegment(id)!.auxLanes && net.getCrossSection(net.getSegment(id)!.crossSectionId)!.roadClass === 'ramp')).toBe(false);
    net.applyChangeset(rm.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(withBranch);
    net.applyChangeset(r.changeset, 'backward');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('拆掉交织段一端的分出匝道：贯通的辅助车道恢复成合流自己的辅助车道和渐变段', () => {
    const { net, exit } = longExit();
    const m = apply(net, branch(net, exit.rampSegmentIds, 400, 'entry'));
    const d = apply(net, branch(net, rampChain(net, exit.nodeId), 700, 'exit'));
    expect(d.through).toBe(true);
    const rm = planRemoveSegment(net, d.rampSegmentIds[0]!);
    if (!rm.ok) throw new Error(rm.errors.join('；'));
    net.applyChangeset(rm.changeset, 'forward');
    expectHealthy(net);
    const j = rampJunction(net, m.nodeId)!;
    const aux = net.getSegment(j.auxSide)!.auxLanes!;
    expect(aux[0]!.endTaper).toBeCloseTo(70, 6);
    expect(net.getCurve(j.auxSide)!.length).toBeCloseTo(170, 6);
  });

  it('分出的匝道上再分（嵌套）', () => {
    const { net, exit } = longExit();
    const b = apply(net, branch(net, exit.rampSegmentIds, 400, 'exit'));
    apply(net, branch(net, b.rampSegmentIds, 250, 'exit'));
    expectHealthy(net);
  });

  it('多段匝道（圆弧）上修分流：渐变段跨过段间节点时合成一段或给出明确的错误', () => {
    const net = mainNet();
    const site = findRampSite(net, v(400, -1), 2)!;
    const exit = apply(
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
    expect(exit.rampSegmentIds.length).toBeGreaterThan(2);
    const len = exit.rampSegmentIds.reduce((a, id) => a + net.getCurve(id)!.length, 0);
    let built = 0;
    for (let s = 150; s < len - 150; s += 25) {
      const r = branch(net, exit.rampSegmentIds, s, 'exit');
      if (r.ok) {
        built++;
        const copy = RoadNetwork.fromJSON(net.toJSON());
        copy.applyChangeset(r.changeset, 'forward');
        expectHealthy(copy);
      } else expect(r.errors[0]).not.toMatch(/undefined|NaN/);
    }
    expect(built).toBeGreaterThan(0);
  });
});

describe('父匝道的逐级限速段附近分出、汇入（M5-P183）', () => {
  /** 父匝道从接主线的分流节点起各段的限速（沿直通方向）。 */
  const parentLimits = (net: RoadNetwork, node: number) => rampChain(net, node).map((id) => speedOf(net, net.getSegment(id)!));

  it('主线 80：50 km/h 段终点（约 109 m）附近能分出、汇入（放不下渐变段的位置拒绝，不缩短），限速逐段不升，50 km/h 段只会变长；撤销逐字还原', () => {
    // 汇入从 120 m 起：更靠前时汇入匝道的三角区伸进主线出口鼻端后的路肩过渡段，被拒（见下面 M5-P193 的用例）；
    // 分出从 140 m 起：更靠前时分流渐变段（55 m）放不下，拒绝并写明还差多少
    for (const kind of ['exit', 'entry'] as const) {
      for (let s = kind === 'exit' ? 140 : 120; s <= 180; s += 20) {
        const net = mainNet();
        const exit = mainRamp(net, 'exit', 300, v(2000, -400), v(450, 0));
        const [step, rest] = exit.rampSegmentIds.map((id) => net.getCurve(id)!.length);
        expect(parentLimits(net, exit.nodeId)).toEqual([50, 40]);
        expect(rest).toBeGreaterThan(1000);
        const before = JSON.stringify(net.contentJSON());
        const r = branch(net, exit.rampSegmentIds, s, kind);
        if (!r.ok) throw new Error(`${kind} ${s}：${r.errors.join()}`);
        net.applyChangeset(r.changeset, 'forward');
        expectHealthy(net);
        const ls = parentLimits(net, exit.nodeId);
        expect(ls.every((x, i) => i === 0 || x <= ls[i - 1]!), `${kind} ${s} ${ls}`).toBe(true);
        expect(ls[0]).toBe(50);
        expect(ls[ls.length - 1]).toBe(40);
        // 50 km/h 一段不比原来短，最多长出渐变段加三角区
        const ids = rampChain(net, exit.nodeId);
        const len50 = ids.filter((id) => speedOf(net, net.getSegment(id)!) === 50).reduce((a, id) => a + net.getCurve(id)!.length, 0);
        expect(len50).toBeGreaterThan(step! - 1);
        expect(len50).toBeLessThan(step! + 150);
        net.applyChangeset(r.changeset, 'backward');
        expect(JSON.stringify(net.contentJSON())).toBe(before);
      }
    }
  });

  it('主线 120：80、60 两档的接缝附近分出也能修（接缝上游放不下分流渐变段的位置拒绝），限速逐段不升', () => {
    const net = mainNet(120);
    const exit = mainRamp(net, 'exit', 300, v(2000, -400), v(500, 0));
    expect(parentLimits(net, exit.nodeId).slice(0, 3)).toEqual([80, 60, 40]);
    const seam = net.getCurve(exit.rampSegmentIds[0]!)!.length;
    for (const s of [seam + 20, seam + 60]) {
      const copy = RoadNetwork.fromJSON(net.toJSON());
      const r = branch(copy, exit.rampSegmentIds, s, 'exit');
      if (!r.ok) throw new Error(`${s}：${r.errors.join()}`);
      copy.applyChangeset(r.changeset, 'forward');
      expectHealthy(copy);
      const ls = parentLimits(copy, exit.nodeId);
      expect(ls.every((x, i) => i === 0 || x <= ls[i - 1]!), `${s} ${ls}`).toBe(true);
    }
  });
});

describe('三角区伸进已有匝道鼻端后的路肩过渡段（M5-P193）', () => {
  /** 规划结果：要么被拒并说明是路肩过渡段，要么修出来路网健康。返回是否被拒。 */
  const rejectedOrHealthy = (net: RoadNetwork, r: ReturnType<typeof planRamp>, what: string, dir: '上游' | '下游'): boolean => {
    if (!r.ok) {
      expect(r.errors.join(), what).toMatch(new RegExp(`鼻端后的路肩过渡段.*往${dir}挪 \\d+ m 以上`));
      return true;
    }
    net.applyChangeset(r.changeset, 'forward');
    expectHealthy(net);
    return false;
  };

  it('出口匝道起点附近汇入（主线 80 时 100～115 m）：拒绝并提示往下游挪，不再修出与加宽路肩重叠的路面', () => {
    const base = mainNet();
    const exit = mainRamp(base, 'exit', 300, v(2000, -400), v(450, 0));
    const json = base.toJSON();
    const rejected: number[] = [];
    for (const s of [100, 105, 110, 115]) {
      const net = RoadNetwork.fromJSON(json);
      if (rejectedOrHealthy(net, branch(net, exit.rampSegmentIds, s, 'entry'), `entry ${s}`, '下游')) rejected.push(s);
    }
    expect(rejected).toEqual(expect.arrayContaining([100, 110]));
  });

  it('入口匝道合流点上游约 140 m 处分出：分流三角区伸进入口鼻端前的路肩过渡段，拒绝并提示往上游挪', () => {
    const base = mainNet();
    const entry = mainRamp(base, 'entry', 1800, v(1000, -500));
    const L = entry.rampSegmentIds.reduce((a, id) => a + base.getCurve(id)!.length, 0);
    const json = base.toJSON();
    for (const d of [145, 140]) {
      const net = RoadNetwork.fromJSON(json);
      expect(rejectedOrHealthy(net, branch(net, entry.rampSegmentIds, L - d, 'exit'), `exit L-${d}`, '上游'), `exit L-${d}`).toBe(true);
    }
  });
});
