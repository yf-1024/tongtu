import { describe, expect, it } from 'vitest';
import { type Changeset, cloneNode } from '../commands/Changeset';
import { UndoStack } from '../commands/UndoStack';
import { overlapArea } from '../math/polygon';
import { carryJunctionSettings } from '../network/controlLinkage';
import { currentJoinKind, joinInfoOf, planSetJoinMode } from '../network/joinMode';
import { armMotorLanes } from '../network/laneLinks';
import { motorConnections, planApproachWidening, planSetLaneLinks, toLink } from '../network/laneOperations';
import { checkPlannedChange, toPlanBase } from '../network/planBase';
import { RoadNetwork } from '../network/RoadNetwork';
import { isCombinedSectionId } from '../network/combinedSection';
import { planMainCross } from '../network/mainCross';
import { mainSplitSite } from '../network/mainCrossSite';
import { splitSegmentWithNode } from '../network/segmentNodeEdit';
import type { SegmentEnd } from './types';
import type { NodeId, RoadNode, RoadSegment } from '../network/types';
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
function teeNet(
  crossSection = 'local-2',
  parts: readonly string[] = ['local-oneway-2', 'collector-4', 'local-oneway-2'],
): { net: RoadNetwork; node: NodeId } {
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

/** 从 teeNet 的节点再往南修一条横路，横路穿过主辅路成十字。 */
function crossNet(crossSection = 'local-2'): { net: RoadNetwork; node: NodeId } {
  const { net, node } = teeNet(crossSection);
  addRoad(net, v(0, -120), v(0, 0), { cs: crossSection });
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
    expect(sj.sides[0]!.side).toBe('left');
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
    const crossArm = layout.arms[sj.sides[0]!.cross]!;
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

  it('次干路、主干路丁字默认也是接入口；joinMode = full 强制完整路口，主路保留默认掉头', () => {
    for (const cs of ['collector-4', 'arterial-4board-6']) {
      const { net, node } = teeNet(cs);
      expect(computeJunctionLayout(net, node)!.sideJoin, cs).not.toBeNull();
      setJoinMode(net, node, 'full');
      const full = computeJunctionLayout(net, node)!;
      expect(full.sideJoin, cs).toBeNull();
      expect(junctionCrossings(full).bands, cs).toHaveLength(3);
      expect(motorConnections(net, node).some((c) => c.turn === 'uturn'), cs).toBe(true);
      setJoinMode(net, node, undefined);
    }
  });

  it('交角 50° 是接入口，40° 是平交', () => {
    const buildAt = (deg: number) => {
      const net = new RoadNetwork();
      const r = planMainSideRoad(net, v(-300, 0), v(300, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2'], 0);
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
      const rad = (deg * Math.PI) / 180;
      addRoad(net, v(160 * Math.cos(rad), 160 * Math.sin(rad)), v(0, 0), { cs: 'local-2' });
      const node = net.nodeIds().find((id) => {
        const n = net.getNode(id)!;
        return n.segments.length === 3 && Math.hypot(n.position.x, n.position.y) < 1e-6;
      })!;
      return { net, node, layout: computeJunctionLayout(net, node)! };
    };
    const near = buildAt(50);
    expect(near.layout.sideJoin).not.toBeNull();
    expect(checkGeometryInvariants(near.net, new GeometryCache(near.net))).toEqual([]);
    expect(buildAt(40).layout.sideJoin).toBeNull();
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
    const crossArm = layout.arms[sj.sides[0]!.cross]!;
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

    // 次干路丁字默认也是接入口；切到完整路口存值，切回接入口清值
    const collector = teeNet('collector-4');
    expect(sideJoinSwitchOf(collector.net, collector.node)?.chosen).toBe('side');
    const toFull = planSetJoinMode(collector.net, collector.node, 'full');
    if (!toFull.ok) throw new Error(toFull.errors.join('；'));
    collector.net.applyChangeset(toFull.changeset, 'forward');
    expect(collector.net.getNode(collector.node)!.joinMode).toBe('full');
    expect(computeJunctionLayout(collector.net, collector.node)!.sideJoin).toBeNull();
    const backToSide = planSetJoinMode(collector.net, collector.node, 'side');
    if (!backToSide.ok) throw new Error(backToSide.errors.join('；'));
    collector.net.applyChangeset(backToSide.changeset, 'forward');
    expect(collector.net.getNode(collector.node)!.joinMode).toBeUndefined();
    expect(computeJunctionLayout(collector.net, collector.node)!.sideJoin).not.toBeNull();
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

  it('规划把平交变成接入口：有玩家设定保持平交并写 full，没有设定变成仅辅路并提示', () => {
    // 交角 40° 的横路（平交），把节点端的控制点挪到 50°（接入口）
    const plan = (withControl: boolean) => {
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
      expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
      if (withControl) {
        const before = cloneNode(net.getNode(node)! as RoadNode);
        const after: RoadNode = { ...cloneNode(before), control: { kind: 'signal' } };
        net.applyChangeset(
          { nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } },
          'forward',
        );
      }
      const cross = net.getNode(node)!.segments.find((sid) => net.getSegment(sid)!.crossSectionId === 'local-2')!;
      const seg = net.getSegment(cross)!;
      const radNear = (50 * Math.PI) / 180;
      const near = v(60 * Math.cos(radNear), 60 * Math.sin(radNear));
      // 靠近节点的控制点决定节点处的切向，交角从这里读
      const after = seg.end === node ? { ...seg, c2: near } : { ...seg, c1: near };
      const cs = {
        nodes: { added: [], removed: [], modified: [] },
        segments: { added: [], removed: [], modified: [{ before: seg, after }] },
      };
      const errors: string[] = [];
      const warnings: string[] = [];
      checkPlannedChange(toPlanBase(net), cs, [], errors, warnings);
      expect(errors).toEqual([]);
      return { net, node, cs, warnings };
    };
    const kept = plan(true);
    expect(kept.warnings.join('；')).not.toContain('路口改为仅辅路');
    kept.net.applyChangeset(kept.cs, 'forward');
    expect(kept.net.getNode(kept.node)!.joinMode).toBe('full');
    expect(computeJunctionLayout(kept.net, kept.node)!.sideJoin).toBeNull();
    expect(kept.net.getNode(kept.node)!.control).toBeDefined();

    const changed = plan(false);
    expect(changed.warnings.join('；')).toContain('路口改为仅辅路，点路口可切换接法');
    changed.net.applyChangeset(changed.cs, 'forward');
    expect(changed.net.getNode(changed.node)!.joinMode).toBeUndefined();
    expect(computeJunctionLayout(changed.net, changed.node)!.sideJoin).not.toBeNull();
  });

  it('条件失效时清掉 joinMode；原本是平交的设定保留', () => {
    const { net, node } = teeNet();
    setJoinMode(net, node, 'full');
    const before = cloneNode(net.getNode(node)! as RoadNode);
    const withSettings: RoadNode = { ...cloneNode(before), control: { kind: 'signal' }, uturnMode: 'inside' };
    net.applyChangeset(
      { nodes: { added: [], removed: [], modified: [{ before, after: withSettings }] }, segments: { added: [], removed: [], modified: [] } },
      'forward',
    );
    // 把横路的末端控制点挪斜，路口处交角小于 45°，不再是横路丁字接主辅路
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
    expect(warnings.join('；')).not.toContain('辅路接入口已取消');
    net.applyChangeset(cs, 'forward');
    expect(net.getNode(node)!.joinMode).toBeUndefined();
    expect(net.getNode(node)!.control).toBeDefined();
    expect(net.getNode(node)!.uturnMode).toBe('inside');
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
  });

  it('接入口上存过车道连接后条件失效：清掉连接并提示', () => {
    const { net, node } = teeNet();
    // 接入口上车道连接编辑器可以保存这一侧辅路和横路的连接：取当前连接，把一条改到同一出口的另一条车道，得到非默认的连接
    const links = motorConnections(net, node).map(toLink);
    const outLanes = new Map<number, number[]>();
    for (const l of links) {
      const lanes = outLanes.get(l.to.segment) ?? [];
      if (!lanes.includes(l.to.laneIndex)) lanes.push(l.to.laneIndex);
      outLanes.set(l.to.segment, lanes);
    }
    const i = links.findIndex((l) => outLanes.get(l.to.segment)!.length > 1);
    const to = links[i]!.to;
    links[i] = { ...links[i]!, to: { segment: to.segment, laneIndex: outLanes.get(to.segment)!.find((k) => k !== to.laneIndex)! } };
    const saved = planSetLaneLinks(net, node, links);
    if (!saved.ok) throw new Error(saved.errors.join('；'));
    net.applyChangeset(saved.changeset, 'forward');
    expect(net.getNode(node)!.laneLinks).toBeDefined();
    // 把横路的末端控制点挪斜，路口处交角小于 45°，不再是横路丁字接主辅路
    const seg = net.getNode(node)!.segments.map((sid) => net.getSegment(sid)!).find((s) => s.crossSectionId === 'local-2')!;
    const after = { ...seg, c2: v(60, 40) };
    const cs = {
      nodes: { added: [], removed: [], modified: [] },
      segments: { added: [], removed: [], modified: [{ before: seg, after }] },
    };
    const errors: string[] = [];
    const warnings: string[] = [];
    checkPlannedChange(toPlanBase(net), cs, [], errors, warnings);
    expect(errors).toEqual([]);
    expect(warnings.join('；')).toContain('路口的辅路接入口已取消');
    net.applyChangeset(cs, 'forward');
    expect(net.getNode(node)!.laneLinks).toBeUndefined();
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
  });

  it('存档只写 full；side 读入丢掉；臂数变了清掉', () => {
    const { net, node } = teeNet();
    // 没有 joinMode 的节点存回去没有这个字段
    const plain = JSON.parse(JSON.stringify(net.toJSON()));
    const storedPlain = (plain.nodes as { id: number; joinMode?: string }[]).find((n) => n.id === node)!;
    expect(storedPlain.joinMode).toBeUndefined();
    // 旧存档里的 'side' 与没有值相同，读入时丢掉，存回去不再有
    storedPlain.joinMode = 'side';
    const back = RoadNetwork.fromJSON(plain);
    expect(back.getNode(node)!.joinMode).toBeUndefined();
    expect((JSON.parse(JSON.stringify(back.toJSON())).nodes as { id: number; joinMode?: string }[]).find((n) => n.id === node)!.joinMode).toBeUndefined();

    const bad = JSON.parse(JSON.stringify(net.toJSON()));
    const stored = (bad.nodes as { id: number; joinMode?: string }[]).find((n) => n.id === node)!;
    stored.joinMode = 'both';
    expect(() => RoadNetwork.fromJSON(bad)).toThrow(/joinMode/);

    setJoinMode(net, node, 'full');
    expect(RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON()))).getNode(node)!.joinMode).toBe('full');

    const before = cloneNode(net.getNode(node)! as RoadNode);
    const four: RoadNode = { ...cloneNode(before), segments: [...before.segments, 999] };
    carryJunctionSettings(before, four, new Map(), { base: net, after: () => undefined });
    expect(four.joinMode).toBeUndefined();
    const same: RoadNode = { ...cloneNode(before) };
    carryJunctionSettings(before, same, new Map(), { base: net, after: () => undefined });
    expect(same.joinMode).toBe('full');
  });
});

describe('辅路接入口：十字', () => {
  it('两侧各一个接入口：主路、两侧辅路直通，两块开口、四块转角人行道，横路各一条横道', () => {
    const { net, node } = crossNet();
    expect(validateNetwork(net)).toEqual([]);
    const layout = computeJunctionLayout(net, node)!;
    const sj = layout.sideJoin!;
    expect(sj.sides).toHaveLength(2);
    expect(sj.sides.map((s) => s.side).sort()).toEqual(['left', 'right']);
    const j = buildJunctionGeometry(net, node)!;
    // 每侧两块转角人行道
    expect(j.sidewalkCorners).toHaveLength(4);
    // 每侧断开两个元素（非机动车道、人行道）
    expect(sj.drop).toHaveLength(4);
    const cache = new GeometryCache(net);
    // 直通臂：不画停止线、让行线、导向箭头，分隔带在端口不收口
    for (const i of sj.through) {
      const arm = layout.arms[i]!;
      const cap = endCapFor(layout, arm.segmentId, arm.end);
      expect(cap.sideJoinPass).toBe(true);
      expect(cap.noStopLine).toBe(true);
      expect(cap.sign).toBeUndefined();
      expect(cache.getSegment(arm.segmentId)!.laneArrows).toHaveLength(0);
    }
    // 两条横路进口各一个减速让行标志，各一条横穿横路的人行横道；主路、辅路上没有横道
    const crossSegs = sj.sides.map((s) => layout.arms[s.cross]!.segmentId);
    expect(junctionCrossings(layout).bands.map((b) => b.segmentId).sort()).toEqual([...crossSegs].sort());
    for (const i of sj.sides.map((s) => s.cross)) {
      const arm = layout.arms[i]!;
      expect(endCapFor(layout, arm.segmentId, arm.end).sign).toBe('yield');
    }
    expect(j.control).toMatchObject({
      kind: 'unsignalized',
      auto: true,
      signs: crossSegs.map((segmentId) => ({ approach: segmentId, sign: 'yield' })),
    });
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('横路没有直行、左转、掉头，两侧横路之间没有连接', () => {
    const { net, node } = crossNet();
    const layout = computeJunctionLayout(net, node)!;
    const sj = layout.sideJoin!;
    const throughSegs = new Set(sj.through.map((i) => layout.arms[i]!.segmentId));
    const crossSegs = new Set(sj.sides.map((s) => layout.arms[s.cross]!.segmentId));
    const conns = motorConnections(net, node);
    expect(conns.some((c) => crossSegs.has(c.from.segment) && crossSegs.has(c.to.segment))).toBe(false);
    for (const c of conns) {
      if (!crossSegs.has(c.from.segment)) continue;
      expect(c.turn, `${c.from.segment}:${c.from.laneIndex}`).toBe('right');
      expect(throughSegs.has(c.to.segment)).toBe(true);
    }
    expect(conns.some((c) => c.turn === 'uturn')).toBe(false);
  });

  it('车道连接编辑器：十字的两条横路之间、横路掉头都拒绝', () => {
    const { net, node } = crossNet();
    const layout = computeJunctionLayout(net, node)!;
    const arms = armMotorLanes(net, node);
    const [north, south] = layout.sideJoin!.sides.map(
      (s) => arms.find((a) => a.segmentId === layout.arms[s.cross]!.segmentId)!,
    );
    const base = motorConnections(net, node).map(toLink);
    const straight = planSetLaneLinks(net, node, [
      ...base,
      { from: { segment: north!.segmentId, laneIndex: north!.inbound[0]! }, to: { segment: south!.segmentId, laneIndex: south!.outbound[0]! } },
    ]);
    expect(straight.ok ? '' : straight.errors.join('；')).toContain('两条横路之间不能直接相连');
    const uturn = planSetLaneLinks(net, node, [
      ...base,
      { from: { segment: north!.segmentId, laneIndex: north!.inbound[0]! }, to: { segment: north!.segmentId, laneIndex: north!.outbound[0]! } },
    ]);
    expect(uturn.ok ? '' : uturn.errors.join('；')).toContain('不能掉头');
  });

  it('旧存档里丁字横路的掉头连接保留', () => {
    const { net, node } = teeNet();
    const layout = computeJunctionLayout(net, node)!;
    const arm = armMotorLanes(net, node).find(
      (a) => a.segmentId === layout.arms[layout.sideJoin!.sides[0]!.cross]!.segmentId,
    )!;
    const before = cloneNode(net.getNode(node)! as RoadNode);
    const after: RoadNode = {
      ...cloneNode(before),
      laneLinks: [
        ...motorConnections(net, node).map(toLink),
        { from: { segment: arm.segmentId, laneIndex: arm.inbound[0]! }, to: { segment: arm.segmentId, laneIndex: arm.outbound[0]! } },
      ],
    };
    const cs: Changeset = { nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } };
    net.applyChangeset(cs, 'forward');
    expect(motorConnections(net, node).some((c) => c.turn === 'uturn' && c.from.segment === arm.segmentId)).toBe(true);
  });

  it('旧存档里两条横路之间的连接不判为存档损坏，也不生成', () => {
    const { net, node } = crossNet();
    const layout = computeJunctionLayout(net, node)!;
    const arms = armMotorLanes(net, node);
    const [north, south] = layout.sideJoin!.sides.map(
      (s) => arms.find((a) => a.segmentId === layout.arms[s.cross]!.segmentId)!,
    );
    const before = cloneNode(net.getNode(node)! as RoadNode);
    const after: RoadNode = {
      ...cloneNode(before),
      laneLinks: [
        ...motorConnections(net, node).map(toLink),
        { from: { segment: north!.segmentId, laneIndex: north!.inbound[0]! }, to: { segment: south!.segmentId, laneIndex: south!.outbound[0]! } },
      ],
    };
    const cs: Changeset = { nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } };
    net.applyChangeset(cs, 'forward');
    expect(validateNetwork(net)).toEqual([]);
    expect(motorConnections(net, node).some((c) => c.from.segment === north!.segmentId && c.to.segment === south!.segmentId)).toBe(false);
  });

  it('两侧横路不要求共线：一条横路斜着接进来也是接入口', () => {
    const { net, node } = teeNet();
    addRoad(net, v(30, -120), v(0, 0), { cs: 'local-2' });
    const layout = computeJunctionLayout(net, node)!;
    expect(layout.sideJoin!.sides).toHaveLength(2);
    expect(checkGeometryInvariants(net, new GeometryCache(net))).toEqual([]);
  });

  it('圆盘切换平交：十字也能切回完整路口，撤销后恢复仅辅路', () => {
    const { net, node } = crossNet();
    expect(sideJoinSwitchOf(net, node)?.chosen).toBe('side');
    const undo = new UndoStack(net);
    const r = planSetJoinMode(net, node, 'full');
    if (!r.ok) throw new Error(r.errors.join('；'));
    undo.execute('完整路口', r.changeset);
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
    expect(junctionCrossings(computeJunctionLayout(net, node)!).bands).toHaveLength(4);
    undo.undo();
    expect(computeJunctionLayout(net, node)!.sideJoin!.sides).toHaveLength(2);
  });
});

describe('辅路接入口：条件表', () => {
  /** 在接入口的一个组合臂上改一处数据，看这一点不满足时是否退回平交。 */
  function patchArm(net: RoadNetwork, node: NodeId, f: (seg: RoadSegment) => RoadSegment): void {
    const layout = computeJunctionLayout(net, node)!;
    const arm = layout.arms[layout.sideJoin!.through[0]]!;
    const seg = net.getSegment(arm.segmentId)!;
    net.applyChangeset(
      { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before: seg, after: f(seg) }] } },
      'forward',
    );
  }

  it('4 条臂（十字）：两条横路分在两侧时是接入口', () => {
    const { net, node } = crossNet();
    expect(net.getNode(node)!.segments).toHaveLength(4);
    expect(computeJunctionLayout(net, node)!.sideJoin).not.toBeNull();
  });

  it('两条组合臂在节点处转弯时不接辅路', () => {
    const net = new RoadNetwork();
    const r = planMainSideRoad(net, v(-300, 0), v(0, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2'], 0);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const cs = net.getSegment(net.segmentIds()[0]!)!.crossSectionId;
    addRoad(net, v(0, 0), v(150, 150), { cs });
    addRoad(net, v(0, 120), v(0, 0), { cs: 'local-2' });
    const node = net.nodeIds().find((id) => {
      const n = net.getNode(id)!;
      return n.segments.length === 3 && Math.hypot(n.position.x, n.position.y) < 1e-6;
    })!;
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
  });

  it('横路是快速路时不接辅路', () => {
    const { net, node } = teeNet('expressway-6');
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
  });

  it('横路是组合路段、匝道、高速公路时不接辅路', () => {
    for (const kind of ['combo', 'ramp-1', 'highway-1way-3']) {
      const { net, node } = teeNet();
      const arms = net.getNode(node)!.segments.map((sid) => net.getSegment(sid)!);
      const cross = arms.find((s) => s.crossSectionId === 'local-2')!;
      const cs = kind === 'combo' ? arms.find((s) => s.crossSectionId.startsWith('combo:'))!.crossSectionId : kind;
      net.applyChangeset(
        { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before: cross, after: { ...cross, crossSectionId: cs } }] } },
        'forward',
      );
      expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
    }
  });

  it('两条组合臂不是同一个组合横断面时不接辅路', () => {
    const { net, node } = teeNet();
    // 同一路网里另建一条中间幅不同的主辅路，把它作为其中一条组合臂的横断面
    const other = planMainSideRoad(net, v(-300, 300), v(300, 300), ['local-oneway-2', 'arterial-main-6', 'local-oneway-2'], 0);
    if (!other.ok) throw new Error(other.errors.join('；'));
    net.applyChangeset(other.changeset, 'forward');
    const otherCombo = net.segmentIds().map((sid) => net.getSegment(sid)!).find((s) => s.crossSectionId.startsWith('combo:') && s.crossSectionId.includes('arterial-main-6'))!.crossSectionId;
    const layout = computeJunctionLayout(net, node)!;
    const arm = layout.arms[layout.sideJoin!.through[0]]!;
    const seg = net.getSegment(arm.segmentId)!;
    net.applyChangeset(
      { nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [{ before: seg, after: { ...seg, crossSectionId: otherCombo } }] } },
      'forward',
    );
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
  });

  it('节点不在路面上（桥上、隧道里）时不接辅路', () => {
    const { net, node } = teeNet();
    const before = cloneNode(net.getNode(node)! as RoadNode);
    const after: RoadNode = { ...cloneNode(before), elevation: 8 };
    net.applyChangeset(
      { nodes: { added: [], removed: [], modified: [{ before, after }] }, segments: { added: [], removed: [], modified: [] } },
      'forward',
    );
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
  });

  it('这一侧最外一幅不是单向辅幅时不接辅路', () => {
    // 两侧换成双向次干路：最外一幅是主幅，没有辅路可接
    const { net, node } = teeNet('local-2', ['collector-4', 'local-oneway-2', 'collector-4']);
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
  });

  it('组合臂有附加车道、端点偏移、进口道展宽时不接辅路', () => {
    for (const f of [
      (s: RoadSegment): RoadSegment => ({ ...s, auxLanes: [{ width: 3.5 }] }),
      (s: RoadSegment): RoadSegment => ({ ...s, endShift: 2 }),
      (s: RoadSegment): RoadSegment => ({ ...s, endApproach: { turn: 'left', length: 40, taper: 20 } }),
    ]) {
      const { net, node } = teeNet();
      patchArm(net, node, f);
      expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
    }
  });

  it('开口退让超过路段能给的极限时按平交处理，拉长后恢复接入口', () => {
    const { net, node } = teeNet();
    // 长路段上是接入口；把一条组合臂截短到 6 m 后开口放不下，暂时按平交
    const layout = computeJunctionLayout(net, node)!;
    expect(layout.sideJoin).not.toBeNull();
    const arm = layout.arms[layout.sideJoin!.through[1]]!;
    const seg = net.getSegment(arm.segmentId)!;
    const far = seg.start === node ? seg.end : seg.start;
    const beforeNode = cloneNode(net.getNode(far)! as RoadNode);
    const moved: RoadNode = { ...cloneNode(beforeNode), position: { x: Math.sign(beforeNode.position.x) * 6, y: 0 } };
    const p0 = seg.start === node ? net.getNode(node)!.position : moved.position;
    const p3 = seg.start === node ? moved.position : net.getNode(node)!.position;
    const afterSeg = {
      ...seg,
      c1: v(p0.x + (p3.x - p0.x) / 3, 0),
      c2: v(p0.x + ((p3.x - p0.x) * 2) / 3, 0),
    };
    net.applyChangeset(
      {
        nodes: { added: [], removed: [], modified: [{ before: beforeNode, after: moved }] },
        segments: { added: [], removed: [], modified: [{ before: seg, after: afterSeg }] },
      },
      'forward',
    );
    expect(computeJunctionLayout(net, node)!.sideJoin).toBeNull();
    // 拉回原长后恢复接入口
    net.applyChangeset(
      {
        nodes: { added: [], removed: [], modified: [{ before: moved, after: beforeNode }] },
        segments: { added: [], removed: [], modified: [{ before: afterSeg, after: seg }] },
      },
      'forward',
    );
    expect(computeJunctionLayout(net, node)!.sideJoin).not.toBeNull();
  });
});

describe('辅路接入口：间距', () => {
  it('与相邻路口不到 150 m 给建议；接入口先有、路口先有都报', () => {
    // 接入口先有：在 70 m 外修一个十字，它离接入口太近
    const { net } = teeNet();
    const cross = addRoad(net, v(70, -120), v(70, 120), { cs: 'local-2' });
    expect(cross.warnings.join('；')).toContain('与辅路接入口相距 70 m，建议不少于 150 m');

    // 路口先有：先修一个完整路口（默认会是接入口，这里强制平交），再接一条支路成接入口
    const other = new RoadNetwork();
    const main = planMainSideRoad(other, v(-300, 0), v(300, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2'], 0);
    if (!main.ok) throw new Error(main.errors.join('；'));
    other.applyChangeset(main.changeset, 'forward');
    addRoad(other, v(70, -120), v(70, 120), { cs: 'local-2' });
    const near = other.nodeIds().find((id) => {
      const p = other.getNode(id)!.position;
      return Math.abs(p.x - 70) < 1e-6 && Math.abs(p.y) < 1e-6;
    })!;
    setJoinMode(other, near, 'full');
    const tee = addRoad(other, v(0, 120), v(0, 0), { cs: 'local-2' });
    expect(tee.warnings.join('；')).toContain('与相邻路口相距 70 m，建议不少于 150 m');

    // 正好 150 m 不算太近，不给建议
    const edge = teeNet();
    const far = addRoad(edge.net, v(150, -120), v(150, 120), { cs: 'local-2' });
    expect(far.warnings.join('；')).not.toContain('建议不少于 150 m');
  });
});

/** 直接改节点的若干字段（造玩家设定用）。 */
function setNodeFields(net: RoadNetwork, node: NodeId, fields: Partial<RoadNode>): void {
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

/** 圆盘上能切换过去的接法（不含当前接法）。 */
const joinTargetsOf = (net: RoadNetwork, node: NodeId) => joinInfoOf(net, node)?.options.filter((o) => o.enabled).map((o) => o.kind) ?? [];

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
    setJoinMode(net, node, 'full');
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
    setNodeFields(net, node, { joinMode: 'full', control: { kind: 'signal' }, uturnMode: 'inside' });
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
    setNodeFields(net, node, { control: { kind: 'signal' }, uturnMode: 'inside' });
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
        if (from === 'full') setJoinMode(net, node, 'full');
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
      setNodeFields(net, node, { control: { kind: 'signal' } });
      const r = planSetJoinMode(net, node, 'side');
      if (!r.ok) throw new Error(`${from} → 仅辅路：${r.errors.join('；')}`);
      expect(r.warnings.join('；')).toContain('恢复默认');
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
      expect(r.warnings.join('；')).not.toContain('路口改为仅辅路');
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
    const info = joinInfoOf(net, node)!;
    expect(info.reason).toContain('做不了仅辅路');
    expect(info.options[0]!.reason).toContain('做不了仅辅路');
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
