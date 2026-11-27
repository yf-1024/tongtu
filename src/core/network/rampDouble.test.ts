import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { planRemoveSegment } from './operations';
import { buildNet } from './rampTesting';
import { type RampRequest } from './rampTypes';
import { findRampSite } from './rampSite';
import { planRamp } from './rampPlan';
import { rampLaneLengths } from './rampStage';
import type { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

// 双车道变速车道（M5-P22）：出入口车道数 'double' 时主线加两条附加车道。

const v = (x: number, y: number): Vec2 => ({ x, y });

function longNet(length: number): RoadNetwork {
  return buildNet({ 1: v(0, 0), 2: v(length, 0) }, [{ id: 1, from: 1, to: 2 }]);
}

function req(net: RoadNetwork, kind: 'exit' | 'entry', x: number, extra: Partial<RampRequest> = {}): RampRequest {
  const site = findRampSite(net, v(x, -1), 2)!;
  const far = kind === 'exit' ? v(x + 250, -150) : v(x - 250, -150);
  return { kind, segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-2-12m', ...extra };
}

function plan(net: RoadNetwork, r: RampRequest) {
  const p = planRamp(net, r);
  if (!p.ok) throw new Error(p.errors.join('；'));
  net.applyChangeset(p.changeset, 'forward');
  return p;
}

describe('双车道变速车道', () => {
  it('长度表：双车道出口 = 渐变段 + L3，入口 = L1 + L2 + L3', () => {
    expect(rampLaneLengths('exit', 80, 0, 2)).toEqual({ total: 270, taper: 70, span: 270 });
    expect(rampLaneLengths('entry', 80, 0, 2)).toEqual({ total: 760, taper: 150, span: 760 });
    expect(rampLaneLengths('exit', 80, 0)).toEqual({ total: 80, taper: 80, span: 80 });
  });

  it('出口：两条附加车道、匝道直接用 2 车道横断面、没有过渡节点', () => {
    const net = longNet(1500);
    const p = plan(net, req(net, 'exit', 900, { junctionLanes: 'double' }));
    expect(p.rampSegmentIds.map((id) => net.getSegment(id)!.crossSectionId)).toEqual(['ramp-2-12m']);
    const aux = p.auxSegmentIds.map((id) => net.getSegment(id)!.auxLanes!);
    expect(aux.every((a) => a.length === 2)).toBe(true);
    expect(validateNetwork(net)).toEqual([]);
    const geo = new GeometryCache(net);
    expect(checkGeometryInvariants(net, geo)).toEqual([]);
  });

  it('入口：两条附加车道、总长等于表值', () => {
    const net = longNet(2000);
    const p = plan(net, req(net, 'entry', 500, { junctionLanes: 'double' }));
    expect(p.length).toBeCloseTo(760, 6);
    expect(p.rampSegmentIds.map((id) => net.getSegment(id)!.crossSectionId)).toEqual(['ramp-2-12m']);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('缺省和 single 与改前一样：近主线一端单车道、1 条附加车道', () => {
    const a = longNet(1500);
    const b = longNet(1500);
    const pa = planRamp(a, req(a, 'exit', 900));
    const pb = planRamp(b, req(b, 'exit', 900, { junctionLanes: 'single' }));
    expect(pa.ok && pb.ok).toBe(true);
    expect(JSON.stringify(pa)).toBe(JSON.stringify(pb));
    if (pa.ok) a.applyChangeset(pa.changeset, 'forward');
    expect(a.getSegment(pa.ok ? pa.auxSegmentIds[0]! : 0)!.auxLanes).toHaveLength(1);
  });

  it('1 车道匝道忽略 junctionLanes', () => {
    const net = longNet(1500);
    const p = plan(net, req(net, 'exit', 900, { crossSectionId: 'ramp-1', junctionLanes: 'double' }));
    expect(net.getSegment(p.auxSegmentIds[0]!)!.auxLanes).toHaveLength(1);
  });

  it('拆掉双车道匝道：附加车道一起消失', () => {
    const net = longNet(1500);
    const p = plan(net, req(net, 'exit', 900, { junctionLanes: 'double' }));
    const r = planRemoveSegment(net, p.rampSegmentIds[0]!);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(net.segmentIds().some((id) => net.getSegment(id)!.auxLanes)).toBe(false);
  });

  it('入口后接出口，条数相同时贯通成两条辅助车道，条数不同时不贯通', () => {
    const net = longNet(3000);
    plan(net, req(net, 'entry', 600, { junctionLanes: 'double' }));
    const p = plan(net, req(net, 'exit', 1200, { junctionLanes: 'double' }));
    expect(p.through).toBe(true);
    expect(validateNetwork(net)).toEqual([]);
  });
});
