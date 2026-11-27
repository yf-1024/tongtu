import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { planRemoveSegment } from './operations';
import { type RampForkBranch, type RampForkRequest, findRampForkSite, forkDrawStart, planRampFork } from './rampFork';
import { applyCs, v } from './rampPlanTesting';
import { rampFork } from './rampRules';
import { buildNet } from './rampTesting';
import type { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

// 匝道分岔的规划（docs/modules/ramp-data.md"匝道操作"）：选点、两条分支一起提交、拒绝、连接部警告、拆除一条分支。

/** 一条向东的双车道匝道（路段 1）：出口方向终点（节点 2，x = 0）是断头，入口方向起点（节点 2）是断头。 */
function trunkNet(kind: 'exit' | 'entry', cs = 'ramp-2-12m'): RoadNetwork {
  return kind === 'exit'
    ? buildNet({ 1: v(-200, 0), 2: v(0, 0) }, [{ id: 1, from: 1, to: 2, cs }])
    : buildNet({ 2: v(0, 0), 1: v(200, 0) }, [{ id: 1, from: 2, to: 1, cs }]);
}

const branch = (side: 'left' | 'right', x: number, y: number, extra: Partial<RampForkBranch> = {}): RampForkBranch => ({
  side,
  far: { kind: 'point', position: v(x, y) },
  farElevation: 0,
  strokes: [{ type: 'curve' }],
  ...extra,
});

const req = (kind: 'exit' | 'entry', branches: RampForkBranch[]): RampForkRequest => ({ kind, nodeId: 2, branches });

const sign = (kind: 'exit' | 'entry') => (kind === 'exit' ? 1 : -1);

function expectValid(net: RoadNetwork) {
  expect(validateNetwork(net).join('\n')).toBe('');
  expect(checkGeometryInvariants(net, new GeometryCache(net)).join('\n')).toBe('');
}

describe('匝道分岔：规划', () => {
  for (const kind of ['exit', 'entry'] as const) {
    it(`${kind === 'exit' ? '分岔' : '汇合'}：两条分支一起提交，节点成为匝道分岔节点；撤销逐字恢复`, () => {
      const net = trunkNet(kind);
      const before = JSON.stringify(net.contentJSON());
      const x = 800 * sign(kind);
      const r = planRampFork(net, req(kind, [branch('left', x, 60), branch('right', x, -60)]));
      expect(r.ok, r.ok ? '' : r.errors.join('；')).toBe(true);
      if (!r.ok) return;
      expect(r.warnings.filter((w) => w.includes('连接部'))).toEqual([]);
      net.applyChangeset(r.changeset, 'forward');
      expectValid(net);
      const f = rampFork(net, 2)!;
      expect(f).toMatchObject({ kind: kind === 'exit' ? 'diverge' : 'merge', trunk: 1 });
      expect([f.left, f.right]).toEqual([r.branchSegmentIds[0]![0], r.branchSegmentIds[1]![0]]);
      expect(computeJunctionLayout(net, 2)!.kind).toBe('ramp-fork');
      expect(r.shapes).toHaveLength(2);
      net.applyChangeset(r.changeset, 'backward');
      expect(JSON.stringify(net.contentJSON())).toBe(before);
    });
  }

  it('分支的绘制起点对齐主干车道中线', () => {
    const net = trunkNet('exit');
    const site = findRampForkSite(net, v(3, 2), 10, 'exit')!;
    expect(site).toMatchObject({ nodeId: 2, trunkId: 1 });
    expect(forkDrawStart(net, site, 'left').position.y).toBeCloseTo(1.875, 9);
    expect(forkDrawStart(net, site, 'right').position.y).toBeCloseTo(-1.875, 9);
    // 出口方向找不到入口的断头；单车道匝道、主线不是分岔点
    expect(findRampForkSite(net, v(3, 2), 10, 'entry')).toBeNull();
    expect(findRampForkSite(trunkNet('exit', 'ramp-1-8m'), v(3, 2), 10, 'exit')).toBeNull();
    expect(findRampForkSite(trunkNet('exit', 'expressway-1way-3'), v(3, 2), 10, 'exit')).toBeNull();
  });

  it('两条分支画得很快分开时警告连接部短于表 10.4.3，不拒绝', () => {
    const net = trunkNet('exit');
    const arc = (side: 'left' | 'right', y: number) => branch(side, 120, y, { strokes: [{ type: 'arc' }] });
    const r = planRampFork(net, req('exit', [arc('left', 120), arc('right', -120)]));
    expect(r.ok, r.ok ? '' : r.errors.join('；')).toBe(true);
    expect(r.warnings.join('；')).toMatch(/匝道分岔的连接部渐变段只有 \d+ m，短于 JTG\/T D21 表 10.4.3 的 55 m（主干 50 km\/h，分流）/);
  });

  it('只给一条分支时只算形状，不检查分岔节点', () => {
    const r = planRampFork(trunkNet('exit'), req('exit', [branch('right', 400, -150)]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.branchSegmentIds).toHaveLength(1);
  });

  it('拒绝：两条分支同侧、节点不是双车道匝道的断头', () => {
    const same = planRampFork(trunkNet('exit'), req('exit', [branch('left', 400, 150), branch('left', 400, 100)]));
    expect(same.ok ? '' : same.errors[0]).toBe('两条分支要分在主干左右两侧');
    const wrong = planRampFork(trunkNet('entry'), req('exit', [branch('left', 400, 150), branch('right', 400, -150)]));
    expect(wrong.ok ? '' : wrong.errors[0]).toMatch(/分岔点必须是双车道匝道的断头/);
    const single = planRampFork(trunkNet('exit', 'ramp-1-8m'), req('exit', [branch('left', 400, 150), branch('right', 400, -150)]));
    expect(single.ok).toBe(false);
  });

  it('拆掉一条分支：另一条脱钩成断头、清掉偏移', () => {
    const net = trunkNet('exit');
    const r = planRampFork(net, req('exit', [branch('left', 400, 150), branch('right', 400, -150)]));
    applyCs(net, r);
    if (!r.ok) return;
    const leftId = r.branchSegmentIds[0]![0]!;
    const rightId = r.branchSegmentIds[1]![0]!;
    applyCs(net, planRemoveSegment(net, rightId));
    expectValid(net);
    const left = net.getSegment(leftId)!;
    expect(left.startShift).toBeUndefined();
    expect(left.start).not.toBe(2);
    expect(net.getNode(2)!.segments).toEqual([1]);
  });
});
