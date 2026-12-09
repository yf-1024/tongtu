import { describe, expect, it } from 'vitest';
import { type Changeset, cloneNode } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { isCombinedSectionId } from './combinedSection';
import { planSetJoinMode, currentJoinKind, joinTargetsOf } from './joinMode';
import { planApproachWidening } from './laneOperations';
import { planMainCross } from './mainCross';
import { mainSplitSite } from './mainCrossSite';
import { RoadNetwork } from './RoadNetwork';
import type { SegmentEnd } from '../geometry/types';
import type { NodeId, RoadNode } from './types';
import { planMainSideRoad } from '../testing/combined';
import { addRoad, v } from '../testing/scenarios';

// 主辅路路口圆盘的四种接法（决策记录 2026-12-09-主辅路路口默认仅辅路和四种接法第 3 节两张表）。

/** 东西向主辅路，北侧一条横路在 (0, 0) 丁字接上来。 */
function teeNet(crossSection = 'local-2', parts: readonly string[] = ['local-oneway-2', 'collector-4', 'local-oneway-2']): { net: RoadNetwork; node: NodeId } {
  const net = new RoadNetwork();
  const r = planMainSideRoad(net, v(-300, 0), v(300, 0), parts, 0);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  addRoad(net, v(0, 120), v(0, 0), { cs: crossSection });
  const node = net.nodeIds().find((id) => {
    const n = net.getNode(id)!;
    return n.segments.length === 3 && Math.abs(n.position.x) < 1e-6 && Math.abs(n.position.y) < 1e-6;
  })!;
  return { net, node };
}

/** 直接改节点的值（测试里造玩家设定用）。 */
function setNode(net: RoadNetwork, node: NodeId, fields: Partial<RoadNode>): void {
  const before = cloneNode(net.getNode(node)! as RoadNode);
  const after: RoadNode = { ...cloneNode(before), ...fields };
  const cs: Changeset = { nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } };
  net.applyChangeset(cs, 'forward');
}

/** 两条组合臂在这个节点上的线段和端头。 */
function throughArms(net: RoadNetwork, node: NodeId): { id: number; end: SegmentEnd }[] {
  return net
    .getNode(node)!
    .segments.map((id) => net.getSegment(id)!)
    .filter((s) => isCombinedSectionId(s.crossSectionId))
    .map((s) => ({ id: s.id, end: s.end === node ? ('end' as const) : ('start' as const) }));
}

/** 在组合臂这一端设进口道左转展宽；丁字路口只有能左转的那条臂设得上。返回设上的臂。 */
function addWidening(net: RoadNetwork, node: NodeId): { id: number; end: SegmentEnd }[] {
  const done: { id: number; end: SegmentEnd }[] = [];
  for (const arm of throughArms(net, node)) {
    const r = planApproachWidening(net, arm.id, arm.end, { turn: 'left', length: 50, taper: 25 });
    if (!r.ok) continue;
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getSegment(arm.id)![arm.end === 'end' ? 'endApproach' : 'startApproach']).toBeDefined();
    done.push(arm);
  }
  expect(done.length).toBeGreaterThan(0);
  return done;
}

/** 切换一次，检查撤销后路网逐位还原。 */
function switchAndUndo(net: RoadNetwork, node: NodeId): void {
  const before = JSON.stringify(net.contentJSON());
  const target = joinTargetsOf(net, node);
  expect(target.length).toBeGreaterThan(0);
  const undo = new UndoStack(net);
  const r = planSetJoinMode(net, node, target[0]!);
  if (!r.ok) throw new Error(r.errors.join('；'));
  undo.execute('测试', r.changeset);
  expect(JSON.stringify(net.contentJSON())).not.toBe(before);
  undo.undo();
  expect(JSON.stringify(net.contentJSON())).toBe(before);
}

describe('主辅路路口圆盘：显示能切换过去的接法', () => {
  it('仅辅路：显示平交、主路下穿、主路上跨', () => {
    const { net, node } = teeNet();
    expect(currentJoinKind(net, node)).toBe('side');
    expect(joinTargetsOf(net, node)).toEqual(['full', 'under', 'over']);
  });

  it('平交：显示仅辅路、主路下穿、主路上跨', () => {
    const { net, node } = teeNet();
    setNode(net, node, { joinMode: 'full' });
    expect(currentJoinKind(net, node)).toBe('full');
    expect(joinTargetsOf(net, node)).toEqual(['side', 'under', 'over']);
  });

  it('主路下穿：显示仅辅路、平交、主路上跨', () => {
    const { net, node } = teeNet();
    const r = planMainCross(net, node, 'under');
    if (!r.ok) throw new Error(r.error);
    net.applyChangeset(r.changeset, 'forward');
    expect(currentJoinKind(net, node)).toBe('under');
    expect(joinTargetsOf(net, node)).toEqual(['side', 'full', 'over']);
  });

  it('主路上跨：显示仅辅路、平交、主路下穿', () => {
    const { net, node } = teeNet();
    const r = planMainCross(net, node, 'over');
    if (!r.ok) throw new Error(r.error);
    net.applyChangeset(r.changeset, 'forward');
    expect(currentJoinKind(net, node)).toBe('over');
    expect(joinTargetsOf(net, node)).toEqual(['side', 'full', 'under']);
  });
});

describe('主辅路路口圆盘：切换的变更集', () => {
  it('→ 仅辅路（从平交）：清 joinMode、清设定、删两条组合臂这一端的展宽', () => {
    const { net, node } = teeNet();
    setNode(net, node, { joinMode: 'full', control: { kind: 'signal' }, uturnMode: 'inside' });
    const widened = addWidening(net, node);
    const before = JSON.stringify(net.contentJSON());
    const r = planSetJoinMode(net, node, 'side');
    if (!r.ok) throw new Error(r.errors.join('；'));
    const undo = new UndoStack(net);
    undo.execute('仅辅路', r.changeset);
    expect(net.getNode(node)!.joinMode).toBeUndefined();
    expect(net.getNode(node)!.control).toBeUndefined();
    expect(net.getNode(node)!.uturnMode).toBeUndefined();
    for (const arm of widened) {
      expect(net.getSegment(arm.id)![arm.end === 'end' ? 'endApproach' : 'startApproach']).toBeUndefined();
    }
    expect(r.warnings.join('；')).toContain('恢复默认');
    undo.undo();
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('→ 平交（从仅辅路）：写 joinMode = full、清设定', () => {
    const { net, node } = teeNet();
    setNode(net, node, { control: { kind: 'signal' }, uturnMode: 'inside' });
    const before = JSON.stringify(net.contentJSON());
    const r = planSetJoinMode(net, node, 'full');
    if (!r.ok) throw new Error(r.errors.join('；'));
    const undo = new UndoStack(net);
    undo.execute('平交', r.changeset);
    expect(net.getNode(node)!.joinMode).toBe('full');
    expect(net.getNode(node)!.control).toBeUndefined();
    undo.undo();
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('→ 下穿、上跨（从仅辅路、平交）：planMainCross，joinMode 跟着清掉', () => {
    for (const from of ['side', 'full'] as const) {
      for (const kind of ['under', 'over'] as const) {
        const { net, node } = teeNet();
        if (from === 'full') setNode(net, node, { joinMode: 'full' });
        const r = planSetJoinMode(net, node, kind);
        if (!r.ok) throw new Error(`${from} → ${kind}：${r.errors.join('；')}`);
        net.applyChangeset(r.changeset, 'forward');
        expect(mainSplitSite(net, node)).not.toBeNull();
        expect(net.getNode(node)!.joinMode).toBeUndefined();
        expect(currentJoinKind(net, node)).toBe(kind);
      }
    }
  });

  it('→ 仅辅路（从下穿、上跨）：回到地面、清设定、删展宽，不写 joinMode', () => {
    for (const from of ['under', 'over'] as const) {
      const { net, node } = teeNet();
      const cross = planMainCross(net, node, from);
      if (!cross.ok) throw new Error(cross.error);
      net.applyChangeset(cross.changeset, 'forward');
      setNode(net, node, { control: { kind: 'signal' } });
      const r = planSetJoinMode(net, node, 'side');
      if (!r.ok) throw new Error(`${from} → 仅辅路：${r.errors.join('；')}`);
      net.applyChangeset(r.changeset, 'forward');
      expect(mainSplitSite(net, node)).toBeNull();
      expect(net.getNode(node)!.joinMode).toBeUndefined();
      expect(net.getNode(node)!.control).toBeUndefined();
      expect(currentJoinKind(net, node)).toBe('side');
    }
  });

  it('→ 平交（从下穿、上跨）：回到地面后写 joinMode = full', () => {
    for (const from of ['under', 'over'] as const) {
      const { net, node } = teeNet();
      const cross = planMainCross(net, node, from);
      if (!cross.ok) throw new Error(cross.error);
      net.applyChangeset(cross.changeset, 'forward');
      const r = planSetJoinMode(net, node, 'full');
      if (!r.ok) throw new Error(`${from} → 平交：${r.errors.join('；')}`);
      net.applyChangeset(r.changeset, 'forward');
      expect(mainSplitSite(net, node)).toBeNull();
      expect(net.getNode(node)!.joinMode).toBe('full');
      expect(currentJoinKind(net, node)).toBe('full');
    }
  });

  it('下穿 ↔ 上跨：一个变更集，一步撤销回到原来的下穿', () => {
    const { net, node } = teeNet();
    const cross = planMainCross(net, node, 'under');
    if (!cross.ok) throw new Error(cross.error);
    net.applyChangeset(cross.changeset, 'forward');
    const before = JSON.stringify(net.contentJSON());
    const undo = new UndoStack(net);
    const r = planSetJoinMode(net, node, 'over');
    if (!r.ok) throw new Error(r.errors.join('；'));
    undo.execute('主路上跨', r.changeset);
    expect(currentJoinKind(net, node)).toBe('over');
    undo.undo();
    expect(currentJoinKind(net, node)).toBe('under');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('目标放不下时拒绝并说明原因，路网不变', () => {
    // 交角 40° 的横路只能平交
    const net = new RoadNetwork();
    const r = planMainSideRoad(net, v(-300, 0), v(300, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2'], 0);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const rad = (40 * Math.PI) / 180;
    addRoad(net, v(160 * Math.cos(rad), 160 * Math.sin(rad)), v(0, 0), { cs: 'local-2' });
    const node = net.nodeIds().find((id) => {
      const n = net.getNode(id)!;
      return n.segments.length === 3 && Math.hypot(n.position.x, n.position.y) < 1e-6;
    })!;
    expect(currentJoinKind(net, node)).toBe('full');
    expect(joinTargetsOf(net, node)).not.toContain('side');
    const before = JSON.stringify(net.contentJSON());
    const res = planSetJoinMode(net, node, 'side');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.join('；')).toContain('做不了仅辅路');
    expect(JSON.stringify(net.contentJSON())).toBe(before);
  });

  it('切换只写 full 或清掉，不写 side', () => {
    const { net, node } = teeNet();
    for (const target of ['full', 'side', 'under', 'over'] as const) {
      const r = planSetJoinMode(net, node, target);
      if (!r.ok) continue;
      net.applyChangeset(r.changeset, 'forward');
      expect(net.getNode(node)!.joinMode === undefined || net.getNode(node)!.joinMode === 'full').toBe(true);
      expect(currentJoinKind(net, node)).not.toBeNull();
    }
    switchAndUndo(net, node);
  });
});
