import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { checkGeometryInvariants } from '../geometry/invariants';
import { buildJunctionGeometry } from '../geometry/junction';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { GeometryCache } from '../geometry/GeometryCache';
import { nodeType } from '../geometry/nodeType';
import { SIDE_OPENING_SLOPE, sideOpeningArmAt, sideOpeningShape } from '../geometry/sideOpening';
import { signedArea } from '../math/polygon';
import { addRoad, buildScenario, planRoad, v } from '../testing/scenarios';
import type { LaneEditResult } from './laneOperations';
import { planMoveNode } from './moveNode';
import { planMainSideRoad } from '../testing/combined';
import { RoadNetwork } from './RoadNetwork';
import { planMakeMainSide } from './mainSideEdit';
import { sideSpeedChangeLengths } from './rampConstants';
import { partAuxAnchor } from './segmentProfile';
import { type SideOpeningKind, type SideOpeningLane, planAddSideOpening, planAddSideOpeningAuto, planRemoveSideOpening, sideOpeningChoices, sideOpeningDegrades, sideOpeningMedianOffset } from './sideOpenings';
import type { CrossSectionElement, NodeId, SegmentId } from './types';
import { validateNetwork } from './validate';

// 主辅路进出口（docs/modules/junction-settings.md"主辅路进出口"）的规划和几何。

function ok(r: LaneEditResult): Extract<LaneEditResult, { ok: true }> {
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r;
}

/** mainSideRoad（东西向主辅路，x = −200、300 两个十字路口）上 x 处所在的组合路段和沿路段的弧长。 */
function at(net: RoadNetwork, x: number): { seg: SegmentId; s: number; east: boolean } {
  for (const seg of net.segmentIds()) {
    const sg = net.getSegment(seg)!;
    if (!net.getCrossSection(sg.crossSectionId)!.id.startsWith('combo:')) continue;
    const a = net.getNode(sg.start)!.position;
    const b = net.getNode(sg.end)!.position;
    if (x > Math.min(a.x, b.x) && x < Math.max(a.x, b.x)) return { seg, s: Math.abs(x - a.x), east: b.x > a.x };
  }
  throw new Error(`x = ${x} 不在组合路段上`);
}

/** 在 x 处北侧或南侧分隔带上放出口或入口的规划。 */
function plan(net: RoadNetwork, x: number, north: boolean, kind: SideOpeningKind): LaneEditResult {
  const { seg, s, east } = at(net, x);
  const lookup = (id: string) => net.getCrossSection(id);
  const cs = net.getCrossSection(net.getSegment(seg)!.crossSectionId)!;
  // 向东的路段左侧（横向位置为负）是北
  const choice = sideOpeningChoices(lookup, cs).find((c) => c.kind === kind && sideOpeningMedianOffset(lookup, cs, c.opening) < 0 === (north === east))!;
  return planAddSideOpening(net, seg, s, choice.opening);
}

function planWith(net: RoadNetwork, x: number, north: boolean, kind: SideOpeningKind, lane?: SideOpeningLane | null | 'auto'): LaneEditResult {
  const { seg, s, east } = at(net, x);
  const lookup = (id: string) => net.getCrossSection(id);
  const cs = net.getCrossSection(net.getSegment(seg)!.crossSectionId)!;
  const choice = sideOpeningChoices(lookup, cs).find((c) => c.kind === kind && sideOpeningMedianOffset(lookup, cs, c.opening) < 0 === (north === east))!;
  return lane === 'auto' ? planAddSideOpeningAuto(net, seg, s, choice.opening) : planAddSideOpening(net, seg, s, choice.opening, lane);
}

function place(net: RoadNetwork, x: number, north: boolean, kind: SideOpeningKind, lane?: SideOpeningLane | null | 'auto'): NodeId {
  const before = new Set(net.nodeIds());
  net.applyChangeset(ok(planWith(net, x, north, kind, lane)).changeset, 'forward');
  return net.nodeIds().find((id) => !before.has(id) && net.getNode(id)!.sideOpening !== undefined)!;
}

/** 和 mainSideRoad 一样的主辅路（不带横路），主幅外侧绿化带只有 1 m（中央分隔带 7 m）：主辅路之间的分隔带 4 m，放不下 3.5 m 的变速车道。 */
function narrowSideRoad(): RoadNetwork {
  const net = new RoadNetwork();
  const base = net.getCrossSection('arterial-main-6')!;
  const elements = [...base.elements];
  elements[0] = { kind: 'median', style: 'green', width: 1 };
  elements[elements.length - 1] = { kind: 'median', style: 'green', width: 1 };
  // 红线宽度要保持整格：减掉的 3 m 加到中央分隔带
  elements[6] = { kind: 'median', style: 'green', width: 7 };
  net.registerCrossSection({ ...base, id: 'test-main-narrow', elements });
  const ids = ['local-oneway-2', 'test-main-narrow', 'local-oneway-2'];
  const r = planMainSideRoad(net, v(-500, 0), v(600, 0), ids, 0);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

describe('主辅路进出口：放置', () => {
  it('切成两段再加辅路侧新增车道的一端，新节点是带 sideOpening 的路口，开口长度 = 横移距离 × 6', () => {
    const net = buildScenario('mainSideRoad');
    const segs = net.segmentIds().length;
    // 南侧（与路段同向）才能加辅路侧新增车道
    const node = place(net, 50, false, 'exit');
    // 开口一个断点，新增车道另一端一个断点
    expect(net.segmentIds()).toHaveLength(segs + 2);
    expect(net.getNode(node)!.position.x).toBeCloseTo(50, 6);
    expect(nodeType(net, node)?.kind).toBe('junction');
    const layout = computeJunctionLayout(net, node)!;
    // 主幅外侧车道中线到辅路车道中线横向 9.5 m，新增车道在辅路一侧占 3.25 m：横移 6.125 m
    expect(layout.side!.length).toBeCloseTo(6.125 * SIDE_OPENING_SLOPE, 6);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('存档往返不变', () => {
    const net = buildScenario('sideRoadOpening');
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(back.contentJSON()).toEqual(net.contentJSON());
    expect(back.nodeIds().filter((id) => back.getNode(id)!.sideOpening)).toHaveLength(4);
  });

  it('不是主辅路、离路口太近、离别的开口太近被拒绝', () => {
    const plain = new RoadNetwork();
    addRoad(plain, v(-200, 0), v(200, 0), { cs: 'arterial-4board-6' });
    const r = planAddSideOpening(plain, plain.segmentIds()[0]!, 200, { from: 0, to: 1 });
    expect(r.ok ? '' : r.errors.join('；')).toContain('只有主辅路能设出口、入口');

    const net = buildScenario('mainSideRoad');
    const near = plan(net, -150, true, 'exit');
    // 路口默认是辅路接入口，没有展宽进口道；新增车道放不下退回加长开口（86 m），一半退让比 50 m 的路段还长
    expect(near.ok ? '' : near.errors.join('；')).toMatch(/放不下|重叠/);

    place(net, 50, true, 'exit');
    expect(plan(net, 100, false, 'entry').ok).toBe(false);
  });

  it('同一条分隔带上相距不足 300 m 时照建并给建议，另一条分隔带上不算', () => {
    const net = buildScenario('mainSideRoad');
    place(net, -30, true, 'exit');
    const same = ok(plan(net, 130, true, 'entry'));
    expect(same.warnings.join('；')).toContain('相距 160 m，建议不少于 300 m');
    const other = ok(plan(net, 130, false, 'exit'));
    expect(other.warnings.join('；')).not.toContain('建议不少于');
  });
});

describe('主辅路进出口：接入口附近的间距', () => {
  it('接入口先有：同侧 80 m 内给建议，异侧不算，重叠时拒绝', () => {
    const net = buildScenario('mainSideRoad');
    addRoad(net, v(0, 120), v(0, 0), { cs: 'local-2' });
    // 北侧车辆向西，出口的新增车道在开口西侧：开口放在接入口西边，车道不会盖住接入口
    const far = ok(plan(net, -70, true, 'exit'));
    expect(far.warnings.join('；')).toContain('与同侧的辅路接入口相距 70 m，建议不少于 80 m');
    const near = plan(net, -20, true, 'exit');
    expect(near.ok ? '' : near.errors.join('；')).toContain('与路口进口道重叠');
    const other = ok(plan(net, -120, false, 'exit'));
    expect(other.warnings.join('；')).not.toContain('辅路接入口');
    // 正好 80 m 不算太近，不给建议
    const edge = ok(plan(net, -80, true, 'exit'));
    expect(edge.warnings.join('；')).not.toContain('建议不少于 80 m');
  });

  it('进出口先有：接入口开在同侧 80 m 内给建议，重叠时拒绝', () => {
    const net = buildScenario('mainSideRoad');
    // 北侧车辆向西，出口的新增车道在开口西侧：开口放在接入口西边，车道不会盖住接入口
    place(net, -70, true, 'exit');
    const tee = addRoad(net, v(0, 120), v(0, 0), { cs: 'local-2' });
    expect(tee.warnings.join('；')).toContain('与同侧的出口相距 70 m，建议不少于 80 m');

    const close = buildScenario('mainSideRoad');
    place(close, -20, true, 'exit');
    const blocked = planRoad(close, v(0, 120), v(0, 0), { cs: 'local-2' });
    expect(blocked.ok ? '' : blocked.errors.join('；')).toContain('放不下进出口');
  });
});

describe('主辅路进出口：删除、撤销、拖动', () => {
  it('删除后合回一段，撤销恢复开口', () => {
    const net = buildScenario('mainSideRoad');
    const before = net.contentJSON();
    const node = place(net, 50, true, 'exit');
    const withOpening = net.contentJSON();
    const undo = new UndoStack(net);
    undo.execute('删除出口', ok(planRemoveSideOpening(net, node)).changeset);
    expect(net.getNode(node)).toBeUndefined();
    expect(net.segmentIds()).toHaveLength(before.segments.length);
    undo.undo();
    expect(net.contentJSON()).toEqual(withOpening);
  });

  it('沿路拖动：离开路线的位置投影回路上，开口保留', () => {
    const net = buildScenario('mainSideRoad');
    const node = place(net, 50, true, 'exit');
    const opening = net.getNode(node)!.sideOpening;
    const r = planMoveNode(net, { nodeId: node, position: v(80, 30) });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getNode(node)!.position.x).toBeCloseTo(80, 5);
    expect(net.getNode(node)!.position.y).toBeCloseTo(0, 5);
    expect(net.getNode(node)!.sideOpening).toEqual(opening);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('反向续修的路段不与进出口那一段合并：合并会让两条臂首对首，开口失效', () => {
    const net = buildScenario('sideRoadOpening');
    const node = net.nodeIds().find((id) => net.getNode(id)!.sideOpening && net.getNode(id)!.position.x > 400)!;
    const cs = net.getSegment(net.getNode(node)!.segments[0]!)!.crossSectionId;
    // 从东往西修一段接到东端，比开口下游那段长，合并时会取它的方向
    addRoad(net, v(900, 0), v(600, 0), { cs });
    expect(computeJunctionLayout(net, node)!.side).toBeDefined();
  });

  it('拖到路口进口道上被拒绝', () => {
    const net = buildScenario('mainSideRoad');
    const node = place(net, 50, true, 'exit');
    const r = planMoveNode(net, { nodeId: node, position: v(-150, 0) });
    expect(r.ok).toBe(false);
  });
});

describe('主辅路进出口：几何', () => {
  it('sideRoadOpening 的几何不变量成立，每处开口都有斜切后剩下的分隔带块', () => {
    const net = buildScenario('sideRoadOpening');
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
    let withYield = 0;
    for (const id of net.nodeIds().filter((n) => net.getNode(n)!.sideOpening)) {
      const j = buildJunctionGeometry(net, id)!;
      expect(j.bend!.sidePieces!.length).toBeGreaterThan(0);
      // 新增车道上不画让行线（车道数减少由渐变段表达）；没有变速车道的开口仍在开口末端画
      for (const sid of net.getNode(id)!.segments) expect(cache.getSegment(sid)!.markings.some((m) => m.kind === 'yield-line')).toBe(false);
      if (j.markings.some((m) => m.kind === 'yield-line')) withYield++;
    }
    expect(withYield).toBeGreaterThan(0);
  });

  it('点选：开口里的点算开口，开口以外（组合路段中线处的中央分隔带）算较近一端的路段', () => {
    const net = buildScenario('sideRoadOpening');
    for (const id of net.nodeIds().filter((n) => net.getNode(n)!.sideOpening)) {
      const j = buildJunctionGeometry(net, id)!;
      const link = j.connections.find((c) => c.turn !== 'straight')!.path.points;
      const mid = link[Math.floor(link.length / 2)]!;
      expect(sideOpeningArmAt(j, mid)).toBeNull();
      const p = net.getNode(id)!.position;
      const arm = sideOpeningArmAt(j, { x: p.x + 1, y: p.y })!;
      expect(j.arms.map((a) => a.segmentId)).toContain(arm);
      const east = j.arms.find((a) => a.portCenter.x > p.x)!.segmentId;
      expect(arm).toBe(east);
    }
  });

  // 车道 3.5 m、高出路面的分隔带 3 m、车道 3.5 m；从左车道中线（1.75）横移到右车道中线（8.25），横移 6.5 m，开口长 39 m
  const lane = { kind: 'lane', width: 3.5 } as CrossSectionElement;
  const median: CrossSectionElement = { kind: 'median', style: 'green', width: 3 };
  const shape = sideOpeningShape([lane, median, lane], [0, 3.5, 6.5, 10], { fromY: 1.75, toY: 8.25, forward: true }, 39, (x, y) => ({ x, y, z: 0 }))!;

  it('不带车道的加长开口：两块导流线三角地带围出斜通道，主路边线虚线通过，画让行线', () => {
    const net = narrowSideRoad();
    const plan = ok(planWith(net, 100, false, 'exit', null));
    net.applyChangeset(plan.changeset, 'forward');
    let n = 0;
    for (const id of net.nodeIds().filter((x) => net.getNode(x)!.sideOpening)) {
      const j = buildJunctionGeometry(net, id)!;
      expect(j.markings.some((m) => m.kind === 'gore-outline')).toBe(true);
      expect(j.markings.some((m) => m.kind === 'ramp-divider')).toBe(false);
      expect(j.markings.some((m) => m.kind === 'yield-line')).toBe(true);
      n++;
    }
    expect(n).toBeGreaterThan(0);
  });

  it('开口是顺着连接边的平行四边形：各横向位置的开口范围随横移平移', () => {
    expect(shape.opened).toEqual([1]);
    // 驶出车道在上游端口开始，驶入车道在下游端口结束，分隔带中线处居中
    expect(shape.rangeAt(1.75)).toEqual([0, 10.5]);
    expect(shape.rangeAt(8.25)).toEqual([28.5, 39]);
    const [a, b] = shape.rangeAt(5);
    expect(b - a).toBeCloseTo(21, 6);
    expect((a + b) / 2).toBeCloseTo(19.5, 6);
  });

  it('车道和分隔带之间隔着路缘带时，缺口位置取分隔带边缘：两侧车道边界的标线按它取范围', () => {
    // 车道 3.5 m、路缘带 0.5 m、分隔带 3 m、车道 3.5 m：横移 7 m，开口长 42 m；分隔带近边离驶出车道中线 2.25 m、远边 5.25 m
    const paint: CrossSectionElement = { kind: 'median', style: 'paint', width: 0.5 };
    const s = sideOpeningShape([lane, paint, median, lane], [0, 3.5, 4, 7, 10.5], { fromY: 1.75, toY: 8.75, forward: true }, 42, (x, y) => ({ x, y, z: 0 }))!;
    expect(s.opened).toEqual([2]);
    expect(s.nearY).toBe(4);
    expect(s.farY).toBe(7);
    expect(s.rangeAt(s.nearY)).toEqual([3, 24]);
    expect(s.rangeAt(s.farY)).toEqual([21, 42]);
  });

  it('分隔带两端按 1/6 斜切，锐角倒成圆角，多边形逆时针', () => {
    expect(shape.pieces).toHaveLength(2);
    for (const piece of shape.pieces) {
      expect(signedArea(piece.polygon.map((p) => ({ x: p.x, y: p.y })))).toBeGreaterThan(0);
      // 斜切三角形的 3 个点加上圆弧上的点
      expect(piece.polygon.length).toBeGreaterThan(3);
    }
    // 上游一块：端面从 (0, 3.5) 斜到 (18, 6.5)；尖端约 9.5°，半径 0.25 m 的圆角与两边相切处离尖端约 3 m
    const up = shape.pieces.find((p) => Math.min(...p.polygon.map((q) => q.x)) < 1e-6)!;
    const tip = Math.max(...up.polygon.map((q) => q.x));
    expect(tip).toBeLessThan(18);
    expect(tip).toBeGreaterThan(15);
  });
});

/** 进出口节点 x 处的几何摘要（北侧是南侧绕原点转 180° 的镜像）：用来比较对称放置的两侧。 */
function openingSignature(net: RoadNetwork, cache: GeometryCache, nid: NodeId) {
  // 加 1e-6：开口长正好是 26.25 m 时，两侧的浮点误差不能把四舍五入推到两边
  const round = (x: number) => Math.round(x * 10 + 1e-6) / 10;
  const lengthOf = (m: { points: readonly { x: number; y: number }[] }) => {
    let sum = 0;
    for (let i = 1; i < m.points.length; i++) sum += Math.hypot(m.points[i]!.x - m.points[i - 1]!.x, m.points[i]!.y - m.points[i - 1]!.y);
    return sum;
  };
  const j = buildJunctionGeometry(net, nid)!;
  // 只比进出口自己的标线：三角地带、粗虚线粗实线、减速让行线、开口里的对向分界线（同向的两幅之间不该有）；车行道分界线、边线随两侧辅路横断面朝向而分段不同
  const own = new Set(['gore-outline', 'gore-chevron', 'ramp-divider', 'yield-line', 'center-line']);
  const markings = (list: readonly { kind: string; points: readonly { x: number; y: number }[] }[]) => {
    const by = new Map<string, number[]>();
    for (const m of list.filter((x) => own.has(x.kind))) by.set(m.kind, [...(by.get(m.kind) ?? []), round(lengthOf(m))]);
    return [...by.entries()].map(([kind, v]) => [kind, v.sort((a, b) => a - b)] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  };
  const pieces = net
    .getNode(nid)!
    .segments.map((id) => {
      const seg = net.getSegment(id)!;
      const aux = seg.auxLanes![0]!;
      const g = cache.getSegment(id)!;
      const lane = g.aux[0]!;
      return {
        main: aux.part === 1,
        width: aux.width,
        taper: Math.max(aux.startTaper ?? 0, aux.endTaper ?? 0),
        length: round(g.length),
        role: lane.role,
        change: [round(lane.changeFrom), round(lane.changeTo)],
        endStop: lane.endStop === null ? null : round(lane.endStop),
        markings: markings(g.markings),
        arrows: g.laneArrows.filter((a) => a.ramp).length,
      };
    })
    .sort((a, b) => Number(a.main) - Number(b.main));
  // 三角地带长是开口长（弯道长），两侧可差 1 mm 级的浮点误差，取整比较
  return { gore: Math.round(j.bend?.sideGoreLength ?? 0), junction: markings(j.markings), pieces };
}

describe('主辅路进出口：变速车道', () => {
  const lanesAt = (net: RoadNetwork) => net.nodeIds().filter((n) => net.getNode(n)!.sideOpening);
  const near = (net: RoadNetwork, x: number) => lanesAt(net).find((n) => Math.abs(net.getNode(n)!.position.x - x) < 1)!;

  it('sideRoadLanes：南北两侧的出口、入口各加主路变速车道和辅路侧新增车道，只铺在开口旁一段，校验和几何不变量通过', () => {
    const net = buildScenario('sideRoadLanes');
    expect(validateNetwork(net)).toEqual([]);
    const openings = lanesAt(net);
    expect(openings).toHaveLength(4);
    expect(net.segmentIds().filter((id) => net.getSegment(id)!.auxLanes)).toHaveLength(8);
    for (const nid of openings) {
      const lanes = net.getNode(nid)!.segments.flatMap((s) => net.getSegment(s)!.auxLanes ?? []);
      const o = net.getNode(nid)!.sideOpening!;
      expect(lanes.map((l) => l.part!).sort((a, b) => a - b)).toEqual([1, o.from === 1 ? o.to : o.from].sort((a, b) => a - b));
      const side = lanes.find((l) => l.part !== 1)!;
      expect(side.width).toBe(3.25);
      expect(Math.max(side.startTaper ?? 0, side.endTaper ?? 0)).toBeGreaterThanOrEqual(30);
      for (const id of net.getNode(nid)!.segments) {
        const aux = net.getSegment(id)!.auxLanes?.[0];
        if (!aux) continue;
        const length = net.getCurve(id)!.length;
        expect(Math.max(aux.startTaper ?? 0, aux.endTaper ?? 0)).toBeLessThanOrEqual(length + 1e-6);
      }
      const layout = computeJunctionLayout(net, nid)!;
      expect(layout.side!.speedChange).not.toBeNull();
      expect(layout.side!.sideLane).not.toBeNull();
    }
    const cache = new GeometryCache(net);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('sideRoadLanes：北侧（逆着画路方向）和南侧对称放置的出口、入口，变速车道、新增车道、标线、三角地带、箭头尺寸相同（差不超过 0.1 m）', () => {
    const net = buildScenario('sideRoadLanes');
    const cache = new GeometryCache(net);
    // 场景绕原点转 180° 对称：南侧 x = −600 的入口对应北侧 x = 600，南侧 x = 1100 的出口对应北侧 x = −1100
    for (const [south, north] of [
      [-600, 600],
      [1100, -1100],
    ] as const) {
      const a = openingSignature(net, cache, near(net, south));
      const b = openingSignature(net, cache, near(net, north));
      expect(a.gore).toBeGreaterThan(5);
      expect(a.pieces.some((p) => p.arrows > 0)).toBe(true);
      expect(b.gore).toBeCloseTo(a.gore, 1);
      expect(b.junction).toEqual(a.junction);
      expect(b.pieces).toEqual(a.pieces);
    }
  });

  it('sideRoadLanes：开口两头是两块三角地带，尖端和宽端位置符合出口表、入口表；两头的分隔带平头', () => {
    const net = buildScenario('sideRoadLanes');
    const cache = new GeometryCache(net);
    for (const nid of lanesAt(net)) {
      const layout = computeJunctionLayout(net, nid)!;
      expect(layout.side!.speedChange).not.toBeNull();
      const j = buildJunctionGeometry(net, nid)!;
      expect(j.bend!.sidePieces ?? []).toEqual([]);
      // 每块三角地带一圈外围线：直边、斜边、宽端；开口里没有粗实线和让行线
      expect(j.markings.filter((m) => m.kind === 'gore-outline')).toHaveLength(6);
      expect(j.markings.some((m) => m.kind === 'ramp-divider' || m.kind === 'yield-line')).toBe(false);
      // 两臂与开口相邻的分隔带在端口处都收成平头
      for (const id of net.getNode(nid)!.segments) {
        const ends = cache.getSegment(id)!.stripEnds;
        expect(ends.length).toBeGreaterThan(0);
      }
    }
  });

  it('sideRoadLanes：主路变速车道是粗虚线 → 粗实线，三角地带画在开口里；辅路新增车道出口开口后 20 m 实线、入口三角地带尖端前 20 m 实线，都不画让行线（两侧一样）', () => {
    const net = buildScenario('sideRoadLanes');
    const cache = new GeometryCache(net);
    const lengthOf = (m: { points: readonly { x: number; y: number }[] }) =>
      Math.hypot(m.points[m.points.length - 1]!.x - m.points[0]!.x, m.points[m.points.length - 1]!.y - m.points[0]!.y);
    const openings = lanesAt(net);
    expect(openings).toHaveLength(4);
    for (const nid of openings) {
      // 三角地带：外围 20 cm 白实线 + V 形线，长度与粗实线相加约为出入口段总长的 1/3
      const j = buildJunctionGeometry(net, nid)!;
      const gore = j.bend?.sideGoreLength!;
      expect(gore).toBeGreaterThan(5);
      expect(j.markings.filter((m) => m.kind === 'gore-outline').length).toBeGreaterThan(0);
      expect(j.markings.filter((m) => m.kind === 'gore-chevron').length).toBeGreaterThan(0);
      const mainSeg = net.getNode(nid)!.segments.find((s) => net.getSegment(s)!.auxLanes?.[0]?.part === 1)!;
      const g = cache.getSegment(mainSeg)!;
      const aux = g.aux[0]!;
      const lane = g.lanes.find((l) => l.laneIndex === aux.laneIndex)!;
      const end = lane.path.lengths[lane.path.lengths.length - 1]!;
      const dividers = g.markings.filter((m) => m.kind === 'ramp-divider');
      const solids = dividers.filter((m) => lengthOf(m) > 3.01);
      expect(solids).toHaveLength(1);
      const solid = lengthOf(solids[0]!);
      if (aux.role === 'accel') {
        // 入口：开口一端先是粗实线，之后才是能汇入主路的粗虚线（沿行驶方向的弧长）
        expect(aux.changeFrom).toBeCloseTo(solid, 1);
        expect(aux.changeTo).toBeCloseTo(end, 6);
      } else {
        // 出口：粗虚线到粗实线起点为止
        expect(aux.changeTo).toBeCloseTo(end - solid, 1);
        expect(aux.changeFrom).toBeLessThan(aux.changeTo);
      }
      const segLen = g.length - g.startCutback - g.endCutback;
      expect(gore + solid).toBeCloseTo((segLen + gore) / 3, 1);

      // 辅路侧新增车道：出口开口后 20 m 白实线、之后可跨越虚线，入口三角地带尖端前 20 m 白实线、之前可跨越虚线；都不画让行线
      const sideSeg = net.getNode(nid)!.segments.find((s) => net.getSegment(s)!.auxLanes?.[0]?.part !== 1)!;
      const sg = cache.getSegment(sideSeg)!;
      const side = sg.aux[0]!;
      const sideAux = net.getSegment(sideSeg)!.auxLanes![0]!;
      expect(side.role).toBe(aux.role === 'decel' ? 'accel' : 'decel');
      expect(sideAux.width).toBeCloseTo(3.25, 6);
      expect(sg.markings.some((m) => m.kind === 'yield-line')).toBe(false);
      const longLines = sg.markings.filter((m) => m.kind === 'lane-divider' && lengthOf(m) > 10);
      expect(longLines).toHaveLength(1);
      expect(lengthOf(longLines[0]!)).toBeCloseTo(20, 0);
      expect(sg.markings.some((m) => m.kind === 'ramp-divider')).toBe(false);
      expect(side.changeTo).toBeGreaterThan(side.changeFrom);
      if (side.role === 'accel') {
        // 出口：渐变段 GB 5768.3-2025 式（1）40 km/h、3.25 m 为 33.5 m
        expect(Math.max(sideAux.startTaper ?? 0, sideAux.endTaper ?? 0)).toBeCloseTo(33.5, 6);
        expect(side.endStop).not.toBeNull();
      } else {
        expect(Math.max(sideAux.startTaper ?? 0, sideAux.endTaper ?? 0)).toBe(30);
        expect(side.endStop).toBeNull();
      }
    }
  });

  it('sideRoadLanes：新增车道满宽段中线到分界线和到分隔带边缘等距（误差 < 0.05 m），车身不骑线', () => {
    const net = buildScenario('sideRoadLanes');
    const cache = new GeometryCache(net);
    type P = { x: number; y: number };
    const distToLine = (p: P, line: readonly P[]) => {
      let best = Infinity;
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1]!;
        const b = line[i]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
      }
      return best;
    };
    for (const nid of lanesAt(net)) {
      const sideSeg = net.getNode(nid)!.segments.find((s) => net.getSegment(s)!.auxLanes?.[0]?.part !== 1)!;
      const g = cache.getSegment(sideSeg)!;
      const lane = g.lanes.find((l) => l.laneIndex === g.aux[0]!.laneIndex)!;
      const pts = lane.path.points;
      // 满宽段在开口一侧：取路径靠开口端 25 m 处（满宽段 50 m 的中段）的点
      const total = lane.path.lengths[lane.path.lengths.length - 1]!;
      const forward = g.aux[0]!.role === 'decel';
      const want = forward ? total - 25 : 25;
      const probe = (reversed: boolean) => {
        const target = reversed ? total - want : want;
        let k = 0;
        while (k < pts.length - 1 && lane.path.lengths[k]! < target) k++;
        return pts[k]!;
      };
      // 路径按行驶方向排列；开口在路段起点还是终点取决于车辆方向，两种取法都试，取靠近开口的那个
      const nodePos = net.getNode(nid)!.position;
      const p = [probe(false), probe(true)].sort((a, b) => Math.hypot(a.x - nodePos.x, a.y - nodePos.y) - Math.hypot(b.x - nodePos.x, b.y - nodePos.y))[0]!;
      const strip = g.surfaces
        .map((sf) => ({ dl: distToLine(p, sf.left), dr: distToLine(p, sf.right) }))
        .sort((a, b) => a.dl + a.dr - (b.dl + b.dr))[0]!;
      expect(strip.dl + strip.dr).toBeCloseTo(3.25, 1);
      expect(Math.abs(strip.dl - strip.dr)).toBeLessThan(0.05);
    }
  });

  it('变速车道长度按 CJJ 129-2009 表 7.3.1-1、7.3.1-2：主路 60 / 80 / 100 km/h 单车道，限速介于两档按低一档', () => {
    // 渐变段 + 减速段（出口）或加速段（入口）
    expect(sideSpeedChangeLengths('exit', 100, 0)).toEqual({ taper: 60, span: 90 + 60 });
    expect(sideSpeedChangeLengths('exit', 80, 0)).toEqual({ taper: 50, span: 80 + 50 });
    expect(sideSpeedChangeLengths('exit', 60, 0)).toEqual({ taper: 45, span: 70 + 45 });
    expect(sideSpeedChangeLengths('entry', 100, 0)).toEqual({ taper: 60, span: 180 + 60 });
    expect(sideSpeedChangeLengths('entry', 80, 0)).toEqual({ taper: 50, span: 160 + 50 });
    expect(sideSpeedChangeLengths('entry', 60, 0)).toEqual({ taper: 45, span: 120 + 45 });
    // 介于两档按低一档，低于 60 按 60，高于 100 按 100
    expect(sideSpeedChangeLengths('exit', 90, 0)).toEqual(sideSpeedChangeLengths('exit', 80, 0));
    expect(sideSpeedChangeLengths('exit', 70, 0)).toEqual(sideSpeedChangeLengths('exit', 60, 0));
    expect(sideSpeedChangeLengths('entry', 40, 0)).toEqual(sideSpeedChangeLengths('entry', 60, 0));
    expect(sideSpeedChangeLengths('entry', 120, 0)).toEqual(sideSpeedChangeLengths('entry', 100, 0));
    // 纵坡修正只乘减速段、加速段：下坡的减速车道、上坡的加速车道加长，渐变段不变
    expect(sideSpeedChangeLengths('exit', 80, -0.025).span).toBeCloseTo(80 * 1.1 + 50, 9);
    expect(sideSpeedChangeLengths('exit', 80, -0.05).span).toBeCloseTo(80 * 1.3 + 50, 9);
    expect(sideSpeedChangeLengths('entry', 80, 0.035).span).toBeCloseTo(160 * 1.3 + 50, 9);
    expect(sideSpeedChangeLengths('entry', 80, 0.05).span).toBeCloseTo(160 * 1.4 + 50, 9);
    expect(sideSpeedChangeLengths('exit', 80, 0.05).span).toBe(130);
    expect(sideSpeedChangeLengths('entry', 80, -0.05).span).toBe(210);
  });

  it('sideRoadLanes：变速车道平行式，宽 3.5 m 贴路缘带占用分隔带；渐变段 50 m，出口减速段 80 m、入口加速段 160 m；粗虚线、粗实线画在路缘带里', () => {
    const net = buildScenario('sideRoadLanes');
    const cache = new GeometryCache(net);
    const lengthOf = (m: { points: readonly { x: number; y: number }[] }) => {
      let sum = 0;
      for (let i = 1; i < m.points.length; i++) sum += Math.hypot(m.points[i]!.x - m.points[i - 1]!.x, m.points[i]!.y - m.points[i - 1]!.y);
      return sum;
    };
    let exits = 0;
    let entries = 0;
    for (const nid of lanesAt(net)) {
      const id = net.getNode(nid)!.segments.find((x) => net.getSegment(x)!.auxLanes?.[0]?.part === 1)!;
      const seg = net.getSegment(id)!;
      const aux = seg.auxLanes![0]!;
      const g = cache.getSegment(id)!;
      const lane = g.aux[0]!;
      const decel = lane.role === 'decel';
      expect(aux.width).toBe(3.5);
      // 渐变段在远离开口的一端，满宽一端接开口（开口两臂各退让一半，开口长 20 m）
      expect(aux.startTaper ?? aux.endTaper).toBe(50);
      expect(aux.startTaper === undefined || aux.endTaper === undefined).toBe(true);
      expect(g.length - g.startCutback - g.endCutback).toBeCloseTo(decel ? 130 : 210, 6);
      const dividers = g.markings.filter((m) => m.kind === 'ramp-divider');
      const solids = dividers.filter((m) => lengthOf(m) > 3.01);
      expect(solids).toHaveLength(1);
      // 出口粗实线 30 m；入口 57 m（出入口段的 1/3 减开口 20 m）
      expect(lengthOf(solids[0]!)).toBeCloseTo(decel ? 30 : 56.67, 1);
      // 标线在主路最外侧车道外 0.5 m 路缘带的中线上（横向 ±12.75 m），不在车道分界上
      for (const m of dividers) for (const p of m.points) expect(Math.abs(Math.abs(p.y) - 12.75)).toBeLessThan(1e-6);
      // 变道窗口与粗虚线段一致：出口从渐变段起点到粗实线起点，入口从粗实线终点到渐变段终点
      const end = g.lanes.find((l) => l.laneIndex === lane.laneIndex)!.path.lengths.at(-1)!;
      if (decel) {
        exits++;
        expect(lane.changeFrom).toBeCloseTo(0, 6);
        expect(lane.changeTo).toBeCloseTo(end - 30, 0);
      } else {
        entries++;
        expect(lane.changeFrom).toBeCloseTo(56.67, 1);
        expect(lane.changeTo).toBeCloseTo(end, 6);
      }
    }
    expect([exits, entries]).toEqual([2, 2]);
  });

  it('分隔带只扣新增车道自己的宽度：6 m 分隔带放得下 3.25 m 新增车道，出口同时有变速车道和新增车道', () => {
    const net = buildScenario('sideRoadLanes');
    for (const x of [1100, -1100]) {
      const node = net.getNode(near(net, x))!;
      const lanes = node.segments.flatMap((id) => net.getSegment(id)!.auxLanes ?? []);
      expect(lanes).toHaveLength(2);
      // 分隔带 6 m（快速路主路外侧绿化 3 m + 辅路内侧绿化 3 m）：3.75 m 变速车道和 3.25 m 新增车道各自扣
      const seg = net.getSegment(node.segments[0]!)!;
      const cs = net.getCrossSection(seg.crossSectionId)!;
      const median = lanes.map((l) => cs.elements[partAuxAnchor((id) => net.getCrossSection(id), cs, l.part!, l.left === true)!.medianAt]!.width);
      expect(median).toEqual([6, 6]);
    }
  });

  it('出口的减速车道和新增车道、入口的新增车道和加速车道在路段上不重叠（只在开口斜穿段并排）', () => {
    const net = buildScenario('sideRoadLanes');
    for (const nid of lanesAt(net)) {
      const node = net.getNode(nid)!;
      const withAux = node.segments.map((id) => net.getSegment(id)!).filter((s) => s.auxLanes);
      expect(withAux).toHaveLength(2);
      // 两条车道各占开口的一侧：不在同一条路段上
      expect(new Set(withAux.map((s) => s.id)).size).toBe(2);
    }
  });

  it('长度太短、放不下、分隔带太窄被拒绝；短于规范长度照建并给建议', () => {
    const net = buildScenario('sideRoadLanes');
    const text = (r: LaneEditResult) => (r.ok ? '' : r.errors.join('；'));
    expect(text(planWith(net, 200, false, 'exit', { length: 10 }))).not.toBe('');
    expect(text(planWith(net, -1450, false, 'exit', { length: 400 }))).not.toBe('');
    expect(text(planWith(narrowSideRoad(), -450, false, 'exit', { length: 2000 }))).not.toBe('');

    const short = ok(planWith(net, 200, false, 'exit', { length: 60 }));
    expect(short.warnings.join('；')).toContain('短于规范建议');
    net.applyChangeset(short.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
  });

  it('离路段端点放不下新增车道时，仍建不带新增车道的开口并说明原因', () => {
    const net = buildScenario('mainSideRoad');
    const r = ok(plan(net, 555, false, 'exit'));
    expect(r.warnings.join('；')).toContain('路段放不下');
    expect(r.warnings.join('；')).toContain('已按加长开口加导流线建出口');
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
  });

  it('去掉带变速车道的出口：车道一起去掉、路段合回去，撤销后原样恢复', () => {
    const lanes = buildScenario('sideRoadLanes');
    const clean = lanes.contentJSON();
    const segments = lanes.segmentIds().length;
    const before = lanes.segmentIds().filter((id) => lanes.getSegment(id)!.auxLanes).length;
    const undo = new UndoStack(lanes);
    const node = (() => {
      const known = new Set(lanes.nodeIds());
      undo.execute('加出口', ok(planWith(lanes, 200, false, 'exit', {})).changeset);
      return lanes.nodeIds().find((id) => !known.has(id) && lanes.getNode(id)!.sideOpening)!;
    })();
    expect(lanes.segmentIds().filter((id) => lanes.getSegment(id)!.auxLanes)).toHaveLength(before + 2);
    undo.execute('去掉出口', ok(planRemoveSideOpening(lanes, node)).changeset);
    expect(lanes.segmentIds()).toHaveLength(segments);
    expect(lanes.segmentIds().filter((id) => lanes.getSegment(id)!.auxLanes)).toHaveLength(before);
    expect(validateNetwork(lanes)).toEqual([]);
    undo.undo();
    undo.undo();
    expect(lanes.contentJSON()).toEqual(clean);
  });
});

describe('普通路换成主辅路后放出口、入口（collector-4）', () => {
  // 一条 2000 m 的 collector-4 整条换成主辅路，南北两侧各放一个出口和一个入口：都默认带变速车道和辅路新增车道，两侧的画法对称
  const net = new RoadNetwork();
  net.applyChangeset(ok(planRoad(net, v(-1000, 0), v(1000, 0), { cs: 'collector-4' })).changeset, 'forward');
  net.applyChangeset(ok(planMakeMainSide(net, net.segmentIds()[0]!)).changeset, 'forward');
  const warnings: string[] = [];
  const put = (x: number, north: boolean, kind: SideOpeningKind): NodeId => {
    const res = ok(planWith(net, x, north, kind, {}));
    warnings.push(...res.warnings);
    const known = new Set(net.nodeIds());
    net.applyChangeset(res.changeset, 'forward');
    return net.nodeIds().find((id) => !known.has(id) && net.getNode(id)!.sideOpening !== undefined)!;
  };
  const southEntry = put(-700, false, 'entry');
  const southExit = put(300, false, 'exit');
  const northExit = put(-300, true, 'exit');
  const northEntry = put(700, true, 'entry');
  const cache = new GeometryCache(net);

  it('四个开口都建出变速车道和辅路新增车道，路网合法、几何不变式通过', () => {
    expect(warnings).toEqual([]);
    expect(net.segmentIds().filter((id) => net.getSegment(id)!.auxLanes)).toHaveLength(8);
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });

  it('两侧的出口、入口画法一致：三角地带、粗虚线、粗实线和两条车道的尺寸、箭头对称', () => {
    expect(openingSignature(net, cache, northExit)).toEqual(openingSignature(net, cache, southExit));
    expect(openingSignature(net, cache, northEntry)).toEqual(openingSignature(net, cache, southEntry));
  });
});

describe('主辅路进出口：分隔带窄（#387）', () => {
  it('分隔带 2.0 m：不带车道，开口长约 50 m，建成时路段上没有附加车道', () => {
    const net = buildScenario('sideRoadMedian20');
    const openings = net.nodeIds().filter((id) => net.getNode(id)!.sideOpening);
    expect(openings).toHaveLength(4);
    expect(net.segmentIds().filter((id) => net.getSegment(id)!.auxLanes)).toHaveLength(0);
    for (const id of openings) {
      const layout = computeJunctionLayout(net, id)!;
      expect(layout.side!.length).toBeCloseTo(49.5, 0);
    }
  });

  it('分隔带 4.5 m：主路变速车道、辅路新增车道照常建，窄于 1.5 m 的一段不留绿化带', () => {
    const net = buildScenario('sideRoadMedian45');
    expect(net.segmentIds().filter((id) => net.getSegment(id)!.auxLanes).length).toBeGreaterThan(0);
    const goreSegments = (n: RoadNetwork) => {
      const cache = new GeometryCache(n);
      return n.segmentIds().filter((id) => cache.getSegment(id)?.markings.some((m) => m.kind === 'gore-outline'));
    };
    const painted = goreSegments(net);
    expect(goreSegments(buildScenario('sideRoadLanes'))).toHaveLength(0);
    expect(painted.length).toBeGreaterThan(0);
  });

  it('分隔带 4.5 m：画线分隔段在路段端点不封口，条带宽够处画 V 形线（#438）', () => {
    const net = buildScenario('sideRoadMedian45');
    const cache = new GeometryCache(net);
    // 封口线是两点的 gore-outline；路段端点接开口的三角地带时，由三角地带的宽端接着画，不再有横线
    let chevrons = 0;
    for (const id of net.segmentIds()) {
      const ms = cache.getSegment(id)?.markings ?? [];
      chevrons += ms.filter((m) => m.kind === 'gore-chevron').length;
      const seg = ms.filter((m) => m.kind === 'gore-outline');
      if (seg.length === 0) continue;
      const ends = seg.filter((m) => m.points.length === 2);
      expect(ends.length).toBeLessThanOrEqual(1);
    }
    expect(chevrons).toBeGreaterThan(0);
  });

  it('分隔带窄时主路变速车道被拒绝，提示写明差多少和退到加长开口', () => {
    const net = buildScenario('sideRoadMedian20');
    const r = planWith(net, 200, false, 'exit', {});
    expect(r.ok).toBe(false);
    const text = r.ok ? '' : r.errors.join('；');
    expect(text).toContain('分隔带窄，主路没有变速车道');
    expect(text).toMatch(/差 \d+\.\d+ m/);
    expect(text).toContain('已按加长开口加导流线建出口');
  });

  it('降级说明带类型和差值：主路变速车道因分隔带窄退到加长开口，差值与分隔带宽相符，建成后选中能重算出同样的说明', () => {
    const net = buildScenario('sideRoadMedian20');
    const r = ok(planWith(net, 200, false, 'exit', 'auto'));
    const main = r.degrades!.find((d) => d.part === 'main')!;
    expect(main.code).toBe('median-narrow');
    expect(main.gap).toBeGreaterThan(0);
    expect(main.text).toContain(`差 ${main.gap!.toFixed(2)} m`);
    expect(main.footprint!.s1 - main.footprint!.s0).toBeGreaterThan(20);
    expect(r.warnings).toContain(main.text);
    const id = place(net, 200, false, 'exit', 'auto');
    const built = sideOpeningDegrades(net, id);
    expect(built.map((d) => [d.code, d.part, d.gap, d.text])).toEqual(r.degrades!.map((d) => [d.code, d.part, d.gap, d.text]));
  });

  it('降级说明：新增车道因路段太短放不下，类型是 segment-short 并给差值', () => {
    const net = buildScenario('mainSideRoad');
    const r = ok(plan(net, 555, false, 'exit'));
    const side = r.degrades!.find((d) => d.part === 'side')!;
    expect(side.code).toBe('segment-short');
    expect(side.gap).toBeGreaterThan(0);
    expect(side.footprint).toBeDefined();
  });

  it('带着车道建成的进出口没有降级说明', () => {
    const net = buildScenario('sideRoadLanes');
    for (const id of net.nodeIds().filter((n) => net.getNode(n)!.sideOpening)) expect(sideOpeningDegrades(net, id)).toEqual([]);
  });
});
