import { describe, expect, it } from 'vitest';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { apply, mainNet, v } from './rampPlanTesting';
import { splitAuxLanes } from './auxSplit';
import { findRampSite } from './rampSite';
import { buildScenario } from '../testing/scenarios';
import { planRamp } from './rampPlan';
import { LEFT_RAMP_WARNING, type RampRequest } from './rampTypes';
import { validateNetwork } from './validate';
import type { RoadNetwork } from './RoadNetwork';

// 左侧出入口（M5-P134）：附加车道在主线左侧，匝道偏移为负，三角区在主线左侧。

function leftSite(net: RoadNetwork, x: number): { segmentId: number; s: number } {
  const site = findRampSite(net, v(x, 1), 2)!;
  expect(site.rightSide).toBe(false);
  return { segmentId: site.segmentId, s: site.s };
}

function leftReq(net: RoadNetwork, kind: 'exit' | 'entry', x: number, far: { x: number; y: number }): RampRequest {
  return { kind, ...leftSite(net, x), far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1', side: 'left' };
}

describe('左侧出入口', () => {
  it('出口：附加车道在左侧、匝道偏移为负、三角区在主线左侧，给警告', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, leftReq(net, 'exit', 600, v(800, 120))));
    expect(r.warnings).toContain(LEFT_RAMP_WARNING);
    const aux = net.getSegment(r.auxSegmentIds[0]!)!.auxLanes!;
    expect(aux.every((a) => a.left)).toBe(true);
    expect(net.getSegment(r.rampSegmentIds[0]!)!.startShift!).toBeLessThan(0);
    expect(validateNetwork(net)).toEqual([]);
    const layout = computeJunctionLayout(net, r.nodeId)!;
    expect(layout.kind).toBe('diverge');
    expect(layout.gore?.left).toBe(true);
    // 三角区在主线（y = 0）北侧，即行车方向左侧
    expect(Math.min(...layout.gore!.polygon.map((p) => p.y))).toBeGreaterThan(0);
    // 路肩加宽都在左侧出入口的两侧：外侧（左侧）加宽带附加车道的主线臂（ramp-1 路肩 1.5 m 比主线左侧 0.75 m 宽 0.75 m）；
    // 鼻端主线侧左路肩 0.75 m 补到偏置值 3 m，匝道侧（右侧）加偏置加宽值 0.6 m
    const g = layout.gore!;
    const sides = (arm: number) => g.shoulders.filter((x) => x.arm === arm).map((x) => [x.widening.side, +x.widening.width.toFixed(6)]);
    expect(sides(layout.ramp!.aux)).toEqual([['left', 0.75]]);
    expect(sides(g.mainArm)).toEqual([['left', 2.25]]);
    expect(sides(g.rampArm)).toEqual([['right', 0.6]]);
  });

  it('入口：加速车道在左侧，validate 通过', () => {
    const net = mainNet();
    const r = apply(net, planRamp(net, leftReq(net, 'entry', 500, v(300, 120))));
    expect(r.warnings).toContain(LEFT_RAMP_WARNING);
    expect(net.getSegment(r.rampSegmentIds[r.rampSegmentIds.length - 1]!)!.endShift!).toBeLessThan(0);
    expect(validateNetwork(net)).toEqual([]);
    expect(computeJunctionLayout(net, r.nodeId)!.gore?.left).toBe(true);
  });

  it('左侧入口与下游左侧出口贯通成辅助车道；与右侧不贯通', () => {
    const net = mainNet();
    apply(net, planRamp(net, leftReq(net, 'entry', 300, v(100, 120))));
    const r = apply(net, planRamp(net, leftReq(net, 'exit', 700, v(900, 120))));
    expect(r.through).toBe(true);
    expect(validateNetwork(net)).toEqual([]);
  });

  it.each(['exit', 'entry'] as const)('双车道 %s：匝道两条车道对上两条左侧附加车道，validate 通过，三角区在左侧', (kind) => {
    const net = mainNet();
    const req: RampRequest = { ...leftReq(net, kind, kind === 'exit' ? 600 : 400, kind === 'exit' ? v(800, 120) : v(200, 120)), crossSectionId: 'ramp-2-12m', junctionLanes: 'double' };
    const r = apply(net, planRamp(net, req));
    const aux = net.getSegment(r.auxSegmentIds[kind === 'exit' ? r.auxSegmentIds.length - 1 : 0]!)!.auxLanes!;
    expect(aux.length).toBe(2);
    expect(aux.every((a) => a.left)).toBe(true);
    expect(validateNetwork(net)).toEqual([]);
    expect(computeJunctionLayout(net, r.nodeId)!.gore?.left).toBe(true);
  });

  it('切分左侧附加车道所在路段：每段的附加车道仍在左侧', () => {
    // 贯通的辅助车道两端满宽，可以在中间切开
    const net = mainNet();
    apply(net, planRamp(net, leftReq(net, 'entry', 300, v(100, 120))));
    const r = apply(net, planRamp(net, leftReq(net, 'exit', 700, v(900, 120))));
    expect(r.through).toBe(true);
    const seg = r.auxSegmentIds.map((id) => net.getSegment(id)!).find((x) => x.auxLanes!.every((a) => a.startTaper === undefined && a.endTaper === undefined))!;
    const len = net.getCurve(seg.id)!.length;
    const split = splitAuxLanes(seg, len, [len / 2]);
    if (!split.ok) throw new Error(split.error);
    expect(split.auxLanes.flatMap((x) => x ?? []).every((a) => a.left)).toBe(true);
  });

  it('双幅贴合（间距 0）：在一幅的左侧修出口被拒绝（左侧是另一幅）', () => {
    const net = buildScenario('dualExpressway');
    // 东行一幅在 y = −8，左侧（北）紧贴西行一幅
    const site = findRampSite(net, v(-400, -7), 2)!;
    expect(site.rightSide).toBe(false);
    // 选点阶段只看主线链本身，放不下由规划时的路面重叠检查拒绝
    const r = planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: v(-100, 150) }, farElevation: 8, crossSectionId: 'ramp-1', side: 'left' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContain('与旁边的道路靠得太近（路面会重叠）');
  });
});
