import { describe, expect, it } from 'vitest';
import { distance } from '../math/vec';
import { planRemoveSegment } from '../network/operations';
import { dualSplitNode } from '../network/rampRules';
import { applyCs } from '../network/rampPlanTesting';
import { validateNetwork } from '../network/validate';
import { combinedSplitNet, mainAndSideRoads } from '../testing/combined';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { junctionShapeProblem } from './junctionProblems';
import { computeJunctionLayout } from './junctionLayout';
import { nodeType } from './nodeType';
import { standable } from './piers';
import { isIntersection } from './types';

// 合幅点：一组 2～4 条平行路在节点上接一条组合路段（分幅点推广到 2～4 幅，合并路口决策记录"数据：组合横断面和合幅点"）。

const xy = (p: { x: number; y: number }) => ({ x: p.x, y: p.y });

function pairsAt(net: ReturnType<typeof mainAndSideRoads>['net'], node: number): string[] {
  const j = new GeometryCache(net).getJunction(node)!;
  return j.connections.map((c) => `${c.from.segment}.${c.from.laneIndex}>${c.to.segment}.${c.to.laneIndex}`).sort();
}

function expectCleanSplit(net: ReturnType<typeof mainAndSideRoads>['net'], node: number): void {
  expect(nodeType(net, node)?.kind).toBe('dual-split');
  expect(validateNetwork(net)).toEqual([]);
  const cache = new GeometryCache(net);
  const j = cache.getJunction(node)!;
  expect(j.kind).toBe('dual-split');
  expect(isIntersection(j)).toBe(false);
  expect(j.control).toBeNull();
  expect(j.polygon).toEqual([]);
  for (const c of j.connections) {
    expect(c.turn).toBe('straight');
    expect(distance(xy(c.path.points[0]!), xy(c.path.points[c.path.points.length - 1]!))).toBeLessThan(1e-6);
  }
  expect(junctionShapeProblem(computeJunctionLayout(net, node)!)).toBeNull();
  expect(checkGeometryInvariants(net, cache)).toEqual([]);
}

describe('合幅点：主路加两侧辅路', () => {
  it.each([0, 3, 7.5])('相邻红线间距 %s m：判为分幅点，每条车道按横向位置零长度直连', (gap) => {
    const { net, node } = mainAndSideRoads(gap);
    expectCleanSplit(net, node);
    // 组合路段（1）车道 0～11：西辅路 3 条、主路 6 条、东辅路 3 条；路段 10 西辅路（向南），11 主路，12 东辅路
    expect(pairsAt(net, node)).toEqual(
      ['1.6>11.3', '1.7>11.4', '1.8>11.5', '1.9>12.0', '1.10>12.1', '1.11>12.2', '10.0>1.2', '10.1>1.1', '10.2>1.0', '11.2>1.5', '11.1>1.4', '11.0>1.3'].sort(),
    );
    expect(dualSplitNode(net, node)).toEqual({ node, trunk: 1, parts: [10, 11, 12] });
  });

  it('组合路段从合幅点驶离：同样认出，连接方向相反', () => {
    const { net, node } = mainAndSideRoads(3, { trunkLeaves: true });
    expectCleanSplit(net, node);
    expect(pairsAt(net, node)).toHaveLength(12);
  });

  it('偏移错了：validateNetwork 报出应有的偏移', () => {
    const { net } = mainAndSideRoads(3, { shiftError: [0.5, 0, 0] });
    expect(validateNetwork(net).join('\n')).toMatch(/幅（路段 10）的终点偏移 23.5 m 时车道对不上主干的车道（应为 23 m）/);
  });

  it('一幅与组合路段不相切：几何报方向不一致，validateNetwork 报夹角', () => {
    const { net, node } = mainAndSideRoads(3, { turnDeg: [0, 3, 0] });
    expect(junctionShapeProblem(computeJunctionLayout(net, node)!)).toBe('分幅点处各幅与主干方向不一致（必须相切）');
    expect(validateNetwork(net).join('\n')).toMatch(/幅（路段 11）与主干（路段 1）夹角 3.00°/);
  });

  it('拆掉组合路段：各幅脱钩成断头、清掉偏移', () => {
    const { net } = mainAndSideRoads(3);
    applyCs(net, planRemoveSegment(net, 1));
    for (const id of [10, 11, 12]) {
      const s = net.getSegment(id)!;
      expect(s.startShift ?? s.endShift).toBeUndefined();
    }
    expect(validateNetwork(net)).toEqual([]);
  });

  it('其中一幅不能单独拆（组合路段里这一幅的车道无处可去）', () => {
    const { net } = mainAndSideRoads(3);
    const r = planRemoveSegment(net, 11);
    expect(r.ok ? '' : r.errors.join('')).toMatch(/不能单独拆/);
  });
});

describe('合幅点：其他组合', () => {
  it('4 幅（两条双向路夹在两条单行路之间，间距不是整格）', () => {
    const { net, node } = combinedSplitNet(
      [
        { crossSectionId: 'local-oneway-1', reversed: true },
        { crossSectionId: 'local-2', reversed: false },
        { crossSectionId: 'collector-4', reversed: false },
        { crossSectionId: 'local-oneway-1', reversed: false },
      ],
      [0, 2, 1.5],
    );
    expect(net.getNode(node)!.segments).toHaveLength(5);
    expectCleanSplit(net, node);
  });

  it('2 幅双向路', () => {
    const { net, node } = combinedSplitNet(
      [
        { crossSectionId: 'local-2', reversed: false },
        { crossSectionId: 'local-2', reversed: true },
      ],
      [5],
    );
    expectCleanSplit(net, node);
  });

  it('两条同向单行路：两幅同为驶离也按分幅点认（主干是普通道路，不是匝道分岔）', () => {
    const { net, node } = combinedSplitNet(
      [
        { crossSectionId: 'local-oneway-2', reversed: false },
        { crossSectionId: 'local-oneway-2', reversed: false },
      ],
      [4],
    );
    expectCleanSplit(net, node);
  });
});

describe('合幅点：辅路 | 快速路 | 快速路 | 辅路', () => {
  it('分幅点干净；快速路幅在组合路段里的护栏贴着绿化带，分隔带都能立墩，车道按横向位置直连', () => {
    const parts = [
      { crossSectionId: 'local-oneway-2', reversed: true },
      { crossSectionId: 'expressway-1way-3', reversed: true },
      { crossSectionId: 'expressway-1way-3', reversed: false },
      { crossSectionId: 'local-oneway-2', reversed: false },
    ];
    const { net, node } = combinedSplitNet(parts, [3, 0, 3]);
    expectCleanSplit(net, node);
    const cs = net.getCrossSection(net.getSegment(1)!.crossSectionId)!;
    const medians = cs.elements.filter((e) => e.kind === 'median' && e.style !== 'paint').map((e) => (e.kind === 'median' ? e.style : ''));
    expect(medians).toEqual(['green', 'barrier', 'barrier', 'barrier', 'barrier', 'green']);
    expect(cs.elements.filter(standable)).toHaveLength(6);
    expect(pairsAt(net, node)).toHaveLength(12);
  });
});
