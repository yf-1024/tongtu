import { describe, expect, it } from 'vitest';
import { type Changeset, cloneNode } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { overlapArea } from '../math/polygon';
import { carryJunctionSettings } from '../network/controlLinkage';
import { planSetJoinMode } from '../network/joinMode';
import { motorConnections, planSetLaneLinks, toLink } from '../network/laneOperations';
import { checkPlannedChange, toPlanBase } from '../network/planBase';
import { RoadNetwork } from '../network/RoadNetwork';
import { splitSegmentWithNode } from '../network/segmentNodeEdit';
import type { NodeId, RoadNode } from '../network/types';
import { validateNetwork } from '../network/validate';
import { planMainSideRoad } from '../testing/combined';
import { addRoad, v } from '../testing/scenarios';
import { GeometryCache } from './GeometryCache';
import { checkGeometryInvariants } from './invariants';
import { buildJunctionGeometry } from './junction';
import { endCapFor } from './junctionEndCap';
import { computeJunctionLayout, sideJoinSwitchOf } from './junctionLayout';
import { junctionCrossings } from './crossings';

// 辅路接入口（docs/modules/side-join.md）：支路从一侧丁字接到主辅路上时只接这一侧辅路，主路、对侧辅路和分隔带连续通过。

/** 东西向主辅路（主干路 + 两侧单行辅路），北侧一条横路在 (0, 0) 丁字接上来。 */
function teeNet(crossSection = 'local-2'): { net: RoadNetwork; node: NodeId } {
  const net = new RoadNetwork();
  const r = planMainSideRoad(net, v(-300, 0), v(300, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2'], 0);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  addRoad(net, v(0, 120), v(0, 0), { cs: crossSection });
  const node = net.nodeIds().find((id) => {
    const n = net.getNode(id)!;
    return n.segments.length === 3 && Math.abs(n.position.x) < 1e-6 && Math.abs(n.position.y) < 1e-6;
  })!;
  return { net, node };
}

/** 直接改节点的 joinMode。 */
function setJoinMode(net: RoadNetwork, node: NodeId, joinMode: RoadNode['joinMode']): void {
  const before = cloneNode(net.getNode(node)! as RoadNode);
  const after: RoadNode = { ...cloneNode(before), joinMode };
  if (joinMode === undefined) delete after.joinMode;
  const cs: Changeset = { nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } };
  net.applyChangeset(cs, 'forward');
}

const kinds = (net: RoadNetwork, segmentId: number): string[] => new GeometryCache(net).getSegment(segmentId)!.markings.map((m) => m.kind);

describe('辅路接入口', () => {
  it('支路丁字：主路和对侧辅路连续通过，这一侧辅路外侧在开口里断开', () => {
    const { net, node } = teeNet();
    expect(validateNetwork(net)).toEqual([]);
    const layout = computeJunctionLayout(net, node)!;
    const sj = layout.sideJoin!;
    expect(sj).not.toBeNull();
    // 横路在北侧：面向 start → end（向东）看是左侧
    expect(sj.side).toBe('left');
    const j = buildJunctionGeometry(net, node)!;
    const cache = new GeometryCache(net);
    // 开口路面从这一侧最外机动车道边缘到组合横断面外缘、路缘为止，转角人行道各一块
    expect(j.polygon).toHaveLength(6);
    expect(j.sidewalkCorners).toHaveLength(2);
    for (const corner of j.sidewalkCorners) expect(corner).toHaveLength(4);
    // 路面多边形不能和转角人行道重叠：人行横道按路面多边形取边界，重叠时横道画到人行道上
    for (const corner of j.sidewalkCorners) expect(overlapArea(j.polygon, corner)).toBeLessThan(1e-6);
    // 直通臂：不画停止线、让行线、导向箭头，条带接到弯道上；分隔带在端口不收口（连续通过）
    for (const i of sj.through) {
      const arm = layout.arms[i]!;
      const cap = endCapFor(layout, arm.segmentId, arm.end);
      expect(cap.sideJoinPass).toBe(true);
      expect(cap.noStopLine).toBe(true);
      expect(cap.sign).toBeUndefined();
      const g = cache.getSegment(arm.segmentId)!;
      expect(g.laneArrows).toHaveLength(0);
      // 接入口这一端的分隔带不收口（连续通过），另一端的收口不管
      const port = arm.end === 'start' ? g.startCutback : g.length - g.endCutback;
      expect(g.stripEnds.some((e) => Math.abs(e.tip - port) < 5)).toBe(false);
      expect(g.markings.some((m) => m.kind === 'yield-line' || m.kind === 'yield-triangle')).toBe(false);
    }
    // 弯道画了除开口里断开的非机动车道、人行道以外的所有元素：只有这一侧最外两个元素断开
    expect(sj.drop).toHaveLength(2);
    const spans = layout.arms[sj.through[0]!]!.spans;
    expect(spans[sj.drop[0]!]!.element.kind).toBe('sidewalk');
    expect(spans[sj.drop[1]!]!.element).toMatchObject({ kind: 'lane', use: 'bike' });
    expect(j.bend!.surfaces).toHaveLength(spans.length - sj.drop.length);
    // 断开元素与最外机动车道之间不画分界线：非机动车道在开口里断开，线画过去会横贯开口
    const edgeOffset = spans[sj.drop[1]! + 1]!.left;
    expect(j.markings.some((m) => m.points.every((p) => Math.abs(p.y + edgeOffset) < 0.05))).toBe(false);
    // 转角外缘按约定放并定向：转角 c 从臂 c 的左侧外缘到臂 c+1 的右侧外缘（街坊、边坡按这个方向取内外侧）
    j.cornerEdges.forEach((edge, i) => {
      if (edge.length === 0) return;
      const from = j.arms[i]!.sidewalkStartLeft.outer;
      const to = j.arms[(i + 1) % j.arms.length]!.sidewalkStartRight.outer;
      expect(edge[0]!.x).toBeCloseTo(from.x);
      expect(edge[0]!.y).toBeCloseTo(from.y);
      expect(edge[edge.length - 1]!.x).toBeCloseTo(to.x);
      expect(edge[edge.length - 1]!.y).toBeCloseTo(to.y);
    });
    // 横路口画人行横道（横穿横路，含非机动车道），横路进口画减速让行线
    const crossArm = layout.arms[sj.cross]!;
    expect(junctionCrossings(layout).bands.map((b) => b.segmentId)).toEqual([crossArm.segmentId]);
    expect(j.markings.some((m) => m.kind === 'crosswalk')).toBe(true);
    expect(endCapFor(layout, crossArm.segmentId, crossArm.end).sign).toBe('yield');
    expect(kinds(net, crossArm.segmentId)).toEqual(expect.arrayContaining(['yield-line', 'yield-triangle']));
    // 无信号，横路进口让行；掉头连接不生成
    expect(j.control).toMatchObject({
      kind: 'unsignalized',
      auto: true,
      signs: [{ approach: crossArm.segmentId, sign: 'yield' }],
    });
    expect(motorConnections(net, node).some((c) => c.turn === 'uturn')).toBe(false);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('直通臂上游有延续节点时也不画导向箭头和停止线', () => {
    const { net, node } = teeNet();
    const layout = computeJunctionLayout(net, node)!;
    const sj = layout.sideJoin!;
    const arm = layout.arms[sj.through[0]]!;
    const seg = net.getSegment(arm.segmentId)!;
    const c = net.getCurve(arm.segmentId)!;
    const at = arm.end === 'start' ? 40 : c.length - 40;
    const split = splitSegmentWithNode(net, seg, c, at, () => ({}), '分段');
    if (typeof split === 'string') throw new Error(split);
    net.applyChangeset(split.changeset, 'forward');
    const after = computeJunctionLayout(net, node)!;
    const cache = new GeometryCache(net);
    const pieces = [split.a, split.b];
    for (const piece of pieces) {
      const g = cache.getSegment(piece.id)!;
      expect(g.laneArrows).toHaveLength(0);
      expect(g.markings.some((m) => m.kind === 'stop-line')).toBe(false);
    }
    expect(after.sideJoin).not.toBeNull();
  });

  it('次干路丁字仍然是完整路口，主路保留默认掉头；joinMode 可以强制两种接法', () => {
    const collector = teeNet('collector-4');
    const full = computeJunctionLayout(collector.net, collector.node)!;
    expect(full.sideJoin).toBeNull();
    expect(junctionCrossings(full).bands).toHaveLength(3);
    expect(motorConnections(collector.net, collector.node).some((c) => c.turn === 'uturn')).toBe(true);

    setJoinMode(collector.net, collector.node, 'side');
    expect(computeJunctionLayout(collector.net, collector.node)!.sideJoin).not.toBeNull();

    const local = teeNet();
    setJoinMode(local.net, local.node, 'full');
    const forced = computeJunctionLayout(local.net, local.node)!;
    expect(forced.sideJoin).toBeNull();
    expect(junctionCrossings(forced).bands).toHaveLength(3);
  });

  it('横路与主辅路交角小于 70° 时不做接入口', () => {
    const net = new RoadNetwork();
    const r = planMainSideRoad(net, v(-300, 0), v(300, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2'], 0);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    addRoad(net, v(60, 120), v(0, 0), { cs: 'local-2' });
    const node = net.nodeIds().find((id) => {
      const n = net.getNode(id)!;
      return n.segments.length === 3 && Math.hypot(n.position.x, n.position.y) < 1e-6;
    })!;
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
  });

  it('驶离主辅路的单向横路没有进口道，不设让行标志', () => {
    const net = new RoadNetwork();
    const r = planMainSideRoad(net, v(-300, 0), v(300, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2'], 0);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    addRoad(net, v(0, 0), v(0, 120), { cs: 'local-oneway-2' });
    const node = net.nodeIds().find((id) => {
      const n = net.getNode(id)!;
      return n.segments.length === 3 && Math.hypot(n.position.x, n.position.y) < 1e-6;
    })!;
    const layout = computeJunctionLayout(net, node)!;
    const sj = layout.sideJoin!;
    expect(sj).not.toBeNull();
    const crossArm = layout.arms[sj.cross]!;
    expect(endCapFor(layout, crossArm.segmentId, crossArm.end).sign).toBeUndefined();
    const j = buildJunctionGeometry(net, node)!;
    expect(j.control).toMatchObject({ kind: 'unsignalized', signs: [] });
    expect(kinds(net, crossArm.segmentId)).not.toEqual(expect.arrayContaining(['yield-line']));
  });

  it('车道连接编辑器：保存这一侧辅路和横路的连接后，主路、对侧辅路仍然直通', () => {
    const { net, node } = teeNet();
    const before = buildJunctionGeometry(net, node)!;
    expect(before.sideJoin!.throughLinks.length).toBeGreaterThan(0);
    // 可编辑的连接里没有主路、对侧辅路的直通车道
    const links = motorConnections(net, node).map(toLink);
    for (const [a, b, c, d] of before.sideJoin!.throughLinks) {
      expect(links.some((l) => l.from.segment === a && l.from.laneIndex === b)).toBe(false);
      expect(links.some((l) => l.to.segment === c && l.to.laneIndex === d)).toBe(false);
    }
    // 编辑器每次增删都整体保存：保存当前连接应当合法
    const r = planSetLaneLinks(net, node, links);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const after = buildJunctionGeometry(net, node)!;
    expect(after.sideJoin!.throughLinks).toEqual(before.sideJoin!.throughLinks);
    expect(after.sideJoin!.throughBikeLinks).toEqual(before.sideJoin!.throughBikeLinks);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('圆盘切换接法：支路丁字切到完整路口，撤销、重做、存档往返一致', () => {
    const { net, node } = teeNet();
    expect(sideJoinSwitchOf(net, node)?.chosen).toBe('side');
    const undo = new UndoStack(net);
    const r = planSetJoinMode(net, node, 'full');
    if (!r.ok) throw new Error(r.errors.join('；'));
    undo.execute('完整路口', r.changeset);
    expect(net.getNode(node)!.joinMode).toBe('full');
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
    expect(sideJoinSwitchOf(net, node)?.chosen).toBe('full');
    expect(RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON()))).getNode(node)!.joinMode).toBe('full');

    undo.undo();
    expect(net.getNode(node)!.joinMode).toBeUndefined();
    expect(computeJunctionLayout(net, node)!.sideJoin).not.toBeNull();
    undo.redo();
    expect(net.getNode(node)!.joinMode).toBe('full');

    // 次干路丁字切到接入口；再切回完整路口是按等级的默认，不存值
    const collector = teeNet('collector-4');
    expect(sideJoinSwitchOf(collector.net, collector.node)?.chosen).toBe('full');
    const toSide = planSetJoinMode(collector.net, collector.node, 'side');
    if (!toSide.ok) throw new Error(toSide.errors.join('；'));
    collector.net.applyChangeset(toSide.changeset, 'forward');
    expect(computeJunctionLayout(collector.net, collector.node)!.sideJoin).not.toBeNull();
    const backToFull = planSetJoinMode(collector.net, collector.node, 'full');
    if (!backToFull.ok) throw new Error(backToFull.errors.join('；'));
    collector.net.applyChangeset(backToFull.changeset, 'forward');
    expect(collector.net.getNode(collector.node)!.joinMode).toBeUndefined();
    expect(computeJunctionLayout(collector.net, collector.node)!.sideJoin).toBeNull();
  });

  it('切换接法时车道连接、控制方式和掉头设置恢复默认', () => {
    const { net, node } = teeNet();
    const before = cloneNode(net.getNode(node)! as RoadNode);
    const after: RoadNode = { ...cloneNode(before), control: { kind: 'signal' }, uturnMode: 'inside', uturnZoneLength: 20 };
    const cs: Changeset = { nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } };
    net.applyChangeset(cs, 'forward');
    // 已经是这个接法时什么都不做，不把设定清掉（撤销后圆盘可能点到同一项）
    const same = planSetJoinMode(net, node, 'side');
    if (!same.ok) throw new Error(same.errors.join('；'));
    expect(same.changeset.nodes.modified).toEqual([]);
    expect(net.getNode(node)!.control).toBeDefined();
    expect(net.getNode(node)!.uturnMode).toBe('inside');
    const r = planSetJoinMode(net, node, 'full');
    if (!r.ok) throw new Error(r.errors.join('；'));
    expect(r.warnings.join('；')).toContain('恢复默认');
    net.applyChangeset(r.changeset, 'forward');
    const n = net.getNode(node)!;
    expect(n.control).toBeUndefined();
    expect(n.uturnMode).toBeUndefined();
    expect(n.uturnZoneLength).toBeUndefined();
    expect(n.joinMode).toBe('full');
  });

  it('条件失效时清掉 joinMode 和路口设定并提示', () => {
    const { net, node } = teeNet();
    setJoinMode(net, node, 'side');
    const before = cloneNode(net.getNode(node)! as RoadNode);
    const withSettings: RoadNode = { ...cloneNode(before), control: { kind: 'signal' }, uturnMode: 'inside' };
    net.applyChangeset(
      { nodes: { added: [], removed: [], modified: [{ before, after: withSettings }] }, segments: { added: [], removed: [], modified: [] } },
      'forward',
    );
    // 把横路的末端控制点挪斜，路口处交角小于 70°，不再是横路丁字接主辅路
    const cross = net.getNode(node)!.segments.find((sid) => net.getSegment(sid)!.crossSectionId === 'local-2')!;
    const seg = net.getSegment(cross)!;
    const after = { ...seg, c2: v(60, 40) };
    const cs = {
      nodes: { added: [], removed: [], modified: [] },
      segments: { added: [], removed: [], modified: [{ before: seg, after }] },
    };
    const errors: string[] = [];
    const warnings: string[] = [];
    checkPlannedChange(toPlanBase(net), cs, [], errors, warnings);
    expect(errors).toEqual([]);
    expect(warnings.join('；')).toContain('辅路接入口已取消');
    expect(warnings.join('；')).toContain('恢复默认');
    net.applyChangeset(cs, 'forward');
    expect(net.getNode(node)!.joinMode).toBeUndefined();
    expect(net.getNode(node)!.control).toBeUndefined();
    expect(net.getNode(node)!.uturnMode).toBeUndefined();
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
  });

  it('存档往返一致，只接受 full、side；臂数变了清掉', () => {
    const { net, node } = teeNet();
    setJoinMode(net, node, 'side');
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(back.contentJSON()).toEqual(net.contentJSON());
    expect(back.getNode(node)!.joinMode).toBe('side');

    const bad = JSON.parse(JSON.stringify(net.toJSON()));
    const stored = (bad.nodes as { id: number; joinMode?: string }[]).find((n) => n.id === node)!;
    stored.joinMode = 'both';
    expect(() => RoadNetwork.fromJSON(bad)).toThrow(/joinMode/);

    const before = cloneNode(net.getNode(node)! as RoadNode);
    const four: RoadNode = { ...cloneNode(before), segments: [...before.segments, 999] };
    carryJunctionSettings(before, four, new Map(), { base: net, after: () => undefined });
    expect(four.joinMode).toBeUndefined();
    const same: RoadNode = { ...cloneNode(before) };
    carryJunctionSettings(before, same, new Map(), { base: net, after: () => undefined });
    expect(same.joinMode).toBe('side');
  });
});

describe('辅路接入口：间距', () => {
  it('与相邻路口不到 150 m 给建议；接入口先有、路口先有都报', () => {
    // 接入口先有：在 70 m 外修一个十字，它离接入口太近
    const { net } = teeNet();
    const cross = addRoad(net, v(70, -120), v(70, 120), { cs: 'local-2' });
    expect(cross.warnings.join('；')).toContain('与辅路接入口相距 70 m，建议不少于 150 m');

    // 路口先有：再接一条支路成接入口
    const other = new RoadNetwork();
    const main = planMainSideRoad(other, v(-300, 0), v(300, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2'], 0);
    if (!main.ok) throw new Error(main.errors.join('；'));
    other.applyChangeset(main.changeset, 'forward');
    addRoad(other, v(70, -120), v(70, 120), { cs: 'local-2' });
    const tee = addRoad(other, v(0, 120), v(0, 0), { cs: 'local-2' });
    expect(tee.warnings.join('；')).toContain('与相邻路口相距 70 m，建议不少于 150 m');

    // 正好 150 m 不算太近，不给建议
    const edge = teeNet();
    const far = addRoad(edge.net, v(150, -120), v(150, 120), { cs: 'local-2' });
    expect(far.warnings.join('；')).not.toContain('建议不少于 150 m');
  });
});
