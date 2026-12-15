import { describe, expect, it } from 'vitest';
import { forkNet } from '../network/rampTesting';
import { rampFork } from '../network/rampRules';
import { validateNetwork } from '../network/validate';
import { shoulderProblems } from '../testing/shoulders';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { endCapFor } from './junctionEndCap';
import { computeJunctionLayout } from './junctionLayout';

// 匝道分岔节点（docs/modules/ramp-data.md"合法性规则"、ramp-geometry.md"匝道分岔节点"）：数据规则、节点类型、三角区、路肩加宽、车道连接。

const errorsOf = (net: ReturnType<typeof forkNet>) => validateNetwork(net).join('；');

describe('匝道分岔节点的数据规则', () => {
  for (const kind of ['diverge', 'merge'] as const) {
    it(`${kind === 'diverge' ? '分岔' : '汇合'}：合法，按偏移分左右`, () => {
      const net = forkNet(kind);
      expect(validateNetwork(net)).toEqual([]);
      expect(rampFork(net, 2)).toEqual({ node: 2, kind, trunk: 1, left: 2, right: 3 });
    });
  }

  it('偏移要让分支车道对齐主干的车道', () => {
    expect(errorsOf(forkNet('diverge', { rightShift: 2.5 }))).toMatch(/分支（路段 3）的起点偏移 2.5 m，应为 1.875 m/);
    expect(errorsOf(forkNet('merge', { leftShift: -1 }))).toMatch(/分支（路段 2）的终点偏移 -1 m，应为 -1.875 m/);
  });

  it('两条分支偏移相同时分不出左右', () => {
    expect(errorsOf(forkNet('diverge', { leftShift: 1.875 }))).toMatch(/两条分支位于同一侧/);
  });

  it('分支与主干相切', () => {
    expect(errorsOf(forkNet('diverge', { turnDeg: 1 }))).toMatch(/分支（路段 3）与主干夹角 1.00°，必须相切/);
  });

  it('车道数：主干 = 两条分支之和', () => {
    expect(errorsOf(forkNet('diverge', { trunkCs: 'ramp-1-8m', leftShift: -1, rightShift: 1 }))).toMatch(/主干（路段 1）有 1 条车道，两条分支共 2 条/);
  });

  it('三条都要是匝道', () => {
    expect(errorsOf(forkNet('diverge', { branchCs: 'expressway-1way-3' }))).toMatch(/路段 2 必须是匝道/);
  });

  it('不是路口', () => {
    expect(errorsOf(forkNet('diverge', { nodeExtra: { control: { kind: 'priority' } } as never }))).toMatch(/匝道分岔节点不是路口/);
  });
});

describe('匝道分岔节点的几何', () => {
  for (const kind of ['diverge', 'merge'] as const) {
    it(`${kind === 'diverge' ? '分岔' : '汇合'}：节点类型、三角区、两侧外侧路肩加宽，几何不变量通过`, () => {
      const net = forkNet(kind);
      const layout = computeJunctionLayout(net, 2)!;
      expect(layout.kind).toBe('ramp-fork');
      expect(layout.problem).toBeNull();
      expect(layout.cuts.every((c) => c.cutback === 0)).toBe(true);
      const gore = layout.gore!;
      expect(gore.kind).toBe(kind);
      expect(layout.arms[gore.mainArm]!.segmentId).toBe(2);
      expect(layout.arms[gore.rampArm]!.segmentId).toBe(3);
      // 两条分支内侧的路肩、护栏要裁到鼻端：鼻端处间距 = 两侧路肩加护栏宽
      expect(gore.mainClip).toBeGreaterThan(10);
      expect(gore.rampClip).toBeGreaterThan(10);
      // ramp-2-12m 路肩 1.75 m、ramp-1-8m 1.625 m：两条分支外侧路肩各加宽 0.125 m，与主干外缘对齐
      const outer = gore.shoulders.filter((x) => x.widening.side === (layout.arms[x.arm]!.segmentId === 2 ? 'left' : 'right'));
      expect(outer.map((x) => layout.arms[x.arm]!.segmentId).sort()).toEqual([2, 3]);
      for (const x of outer) expect(x.widening.width).toBeCloseTo(0.125, 9);
      const cache = new GeometryCache(net);
      expect(checkGeometryInvariants(net, cache)).toEqual([]);
      const j = cache.getJunction(2)!;
      expect(j.control).toBeNull();
      expect(shoulderProblems(net, cache)).toEqual([]);
      // 平坡段：左分支的平坡段到三角区裁剪点
      const capL = endCapFor(layout, 2, kind === 'diverge' ? 'start' : 'end');
      expect(capL.goreClip).toEqual({ side: 'right', length: gore.mainClip });
      expect(capL.auxLink).toBeUndefined();
      const capT = endCapFor(layout, 1, kind === 'diverge' ? 'end' : 'start');
      expect(capT.goreClip).toBeUndefined();
    });

    it(`${kind === 'diverge' ? '分岔' : '汇合'}：主干左车道接左分支、右车道接右分支`, () => {
      const net = forkNet(kind);
      const j = new GeometryCache(net).getJunction(2)!;
      const links = j.connections.map((c) => `${c.from.segment}.${c.from.laneIndex}→${c.to.segment}.${c.to.laneIndex}:${c.turn}`).sort();
      expect(links).toEqual(kind === 'diverge' ? ['1.0→2.0:straight', '1.1→3.0:straight'] : ['2.0→1.0:straight', '3.0→1.1:straight']);
    });
  }

  it('分支与主干不相切时做不成匝道分岔节点', () => {
    const layout = computeJunctionLayout(forkNet('diverge', { turnDeg: 3 }), 2)!;
    expect(layout.kind).toBe('ramp-fork');
    expect(layout.problem).toBe('分支与主干夹角超过允许值');
  });
});
