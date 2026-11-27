import { describe, expect, it } from 'vitest';
import type { Changeset } from '../commands/Changeset';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { planAddRoad, planRemoveSegment } from './operations';
import { checkPlannedChange, networkBase } from './planBase';
import { buildNet } from './rampTesting';
import { planRamp } from './rampPlan';
import type { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';
import { tangentControlPoint } from './view';
import { v, mainNet, exitReq, entryReq, apply, applyCs, shape, segAt, removeRamp, undoAll } from './rampPlanTesting';

// 拆匝道、拆主线、拆分幅点时的修补（docs/modules/ramp-data.md"匝道操作"）。

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net).join('\n')).toBe('');
  expect(checkGeometryInvariants(net, new GeometryCache(net)).join('\n')).toBe('');
}

describe('拆匝道、拆主线', () => {
  it('拆出口匝道：附加车道去掉、接缝合回去，主线与修之前相同（路段 id 除外）；撤销逐字恢复', () => {
    const net = mainNet();
    const before = shape(net);
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    const withRamp = JSON.stringify(net.contentJSON());
    const rm = removeRamp(net, r);
    expect(shape(net)).toBe(before);
    expect(net.segmentIds()).toHaveLength(1);
    expectValid(net);
    undoAll(net, rm);
    expect(JSON.stringify(net.contentJSON())).toBe(withRamp);
  });

  it('拆入口匝道：主线与修之前相同', () => {
    const net = mainNet();
    const before = shape(net);
    const r = apply(net, planRamp(net, entryReq(net, 400)));
    applyCs(net, planRemoveSegment(net, r.rampSegmentIds[0]!));
    expect(shape(net)).toBe(before);
    expectValid(net);
  });

  it('拆贯通辅助车道一端的出口：入口恢复成自己的加速车道，主线与只修入口时相同；撤销逐字恢复', () => {
    for (const d of [450, 600, 900]) {
      const only = mainNet();
      const entryOnly = apply(only, planRamp(only, entryReq(only, 300)));
      const net = mainNet();
      const entry = apply(net, planRamp(net, entryReq(net, 300)));
      const exit = apply(net, planRamp(net, exitReq(net, d)));
      const withRamps = JSON.stringify(net.contentJSON());
      const rm = removeRamp(net, exit);
      expectValid(net);
      expect(shape(net), `${d}`).toBe(shape(only));
      expect(net.getSegment(segAt(net, 300, 550)!)!.auxLanes).toEqual(only.getSegment(entryOnly.auxSegmentIds[0]!)!.auxLanes);
      expect(net.getNode(entry.nodeId)!.segments).toHaveLength(3);
      undoAll(net, rm);
      expect(JSON.stringify(net.contentJSON())).toBe(withRamps);
    }
  });

  it('拆贯通辅助车道一端的入口：出口恢复成自己的减速车道，主线与只修出口时相同', () => {
    for (const m of [300, 540]) {
      const only = mainNet();
      apply(only, planRamp(only, exitReq(only, 600)));
      const net = mainNet();
      const entry = apply(net, planRamp(net, entryReq(net, m)));
      apply(net, planRamp(net, exitReq(net, 600)));
      applyCs(net, planRemoveSegment(net, entry.rampSegmentIds[0]!));
      expectValid(net);
      expect(shape(net), `${m}`).toBe(shape(only));
    }
  });

  it('拆分流点下游的主线：匝道脱钩成断头、形状不变，上游失去去向的附加车道去掉', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    const rampId = r.rampSegmentIds[0]!;
    const bez = net.getCurve(rampId)!.bezier;
    const down = segAt(net, 500, 1200)!;
    applyCs(net, planRemoveSegment(net, down));
    const ramp = net.getSegment(rampId)!;
    expect(ramp.startShift).toBeUndefined();
    expect(ramp.start).not.toBe(r.nodeId);
    expect(net.getNode(ramp.start)!.segments).toEqual([rampId]);
    expect(net.getCurve(rampId)!.bezier).toEqual(bez);
    for (const id of net.segmentIds()) if (id !== rampId) expect(net.getSegment(id)!.auxLanes).toBeUndefined();
    // 主线剩下 0–500 m 一段（接缝合掉）
    expect(segAt(net, 0, 500)).toBeDefined();
    expectValid(net);
  });

  it('拆带附加车道的那段主线（分流点上游）：匝道脱钩', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    const bez = net.getCurve(r.rampSegmentIds[0]!)!.bezier;
    applyCs(net, planRemoveSegment(net, r.auxSegmentIds[0]!));
    expect(net.getSegment(r.rampSegmentIds[0]!)!.startShift).toBeUndefined();
    expect(net.getCurve(r.rampSegmentIds[0]!)!.bezier).toEqual(bez);
    // 匝道形状不变，起点仍压在下游主线的路面上（几何不变量会报重叠，留给玩家接着处理），路网数据本身合法
    expect(validateNetwork(net)).toEqual([]);
  });

  it('拆合流点上游的主线：入口匝道脱钩，下游附加车道去掉', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, entryReq(net, 400)));
    applyCs(net, planRemoveSegment(net, segAt(net, 0, 400)!));
    const ramp = net.getSegment(r.rampSegmentIds[0]!)!;
    expect(ramp.endShift).toBeUndefined();
    expect(net.getNode(ramp.end)!.segments).toHaveLength(1);
    for (const id of net.segmentIds()) expect(net.getSegment(id)!.auxLanes).toBeUndefined();
    expectValid(net);
  });
});

describe('拆分幅点', () => {
  it('拆分幅点的双向路：两幅都脱钩成断头，形状不变', () => {
    const N = v(300, 0);
    const net = buildNet({ 1: v(0, 0), 2: N, 3: v(700, -8), 4: v(700, 8) }, [
      { id: 1, from: 1, to: 2, cs: 'expressway-6' },
      { id: 2, from: 2, to: 3, c1: tangentControlPoint(N, v(1, 0), 8, 100, 'start'), c2: v(550, -8), startShift: 8 },
      { id: 3, from: 4, to: 2, c1: v(550, 8), c2: tangentControlPoint(N, v(-1, 0), 8, 100, 'end'), endShift: 8 },
    ]);
    expect(validateNetwork(net)).toEqual([]);
    const b2 = net.getCurve(2)!.bezier;
    const b3 = net.getCurve(3)!.bezier;
    applyCs(net, planRemoveSegment(net, 1));
    expect(net.getNode(2)).toBeUndefined();
    expect(net.getSegment(2)!.startShift).toBeUndefined();
    expect(net.getSegment(3)!.endShift).toBeUndefined();
    expect(net.getCurve(2)!.bezier).toEqual(b2);
    expect(net.getCurve(3)!.bezier).toEqual(b3);
    expectValid(net);
  });
});

describe('分幅点和修路的配合', () => {
  it('规划校验放行分幅点：在双向快速路尽头接上第二幅，不报禁止平交和夹角太小', () => {
    const N = v(300, 0);
    const base = buildNet({ 1: v(0, 0), 2: N, 3: v(700, -8) }, [
      { id: 1, from: 1, to: 2, cs: 'expressway-6' },
      { id: 2, from: 2, to: 3, c1: tangentControlPoint(N, v(1, 0), 8, 100, 'start'), c2: v(550, -8), startShift: 8 },
    ]);
    const n2 = base.getNode(2)!;
    const cs: Changeset = {
      nodes: {
        added: [{ id: 4, position: v(700, 8), elevation: 0, segments: [3] }],
        removed: [],
        modified: [{ before: { id: 2, position: n2.position, elevation: 0, segments: [...n2.segments] }, after: { id: 2, position: n2.position, elevation: 0, segments: [1, 2, 3] } }],
      },
      segments: {
        added: [{ id: 3, start: 4, end: 2, c1: v(550, 8), c2: tangentControlPoint(N, v(-1, 0), 8, 100, 'end'), crossSectionId: 'expressway-1way-3', endShift: 8 }],
        removed: [],
        modified: [],
      },
    };
    const errors: string[] = [];
    checkPlannedChange(networkBase(base), cs, [3], errors, []);
    expect(errors).toEqual([]);
  });

  it('修路吸附到匝道中间：切分路段时按附加车道和偏移的规则拒绝，报规划错误', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 500)));
    const rampId = r.rampSegmentIds[0]!;
    const res = planAddRoad(net, {
      start: { kind: 'point', position: v(800, -300) },
      end: { kind: 'segment', segmentId: rampId, t: 0.7 },
      crossSectionId: 'local-2',
      startElevation: 0,
      endElevation: 0,
    });
    expect(res.ok).toBe(false);
    expect(!res.ok && res.errors.join()).toMatch(/不能在中间切开/);
  });
});

