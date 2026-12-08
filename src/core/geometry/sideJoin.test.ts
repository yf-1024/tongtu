import { describe, expect, it } from 'vitest';
import { type Changeset, cloneNode } from '../commands/Changeset';
import { carryJunctionSettings } from '../network/controlLinkage';
import { motorConnections } from '../network/laneOperations';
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
import { computeJunctionLayout } from './junctionLayout';
import { junctionCrossings } from './crossings';
import { compileLaneGraph } from '../../sim/graph/compile';
import { edgeIndexByKey, successors } from '../../sim/graph/query';
import { EDGE_CONNECTION, TURN_RIGHT, TURN_STRAIGHT } from '../../sim/graph/types';
import { WALK_CORNER, WALK_CROSSWALK } from '../../sim/graph/walkTypes';
import { Simulation } from '../../sim/engine/Simulation';
import { OverlapCensus } from '../../sim/engine/testing';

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
    // 开口路面从这一侧最外机动车道边缘到组合横断面外缘，转角人行道各一块
    expect(j.polygon).toHaveLength(6);
    expect(j.sidewalkCorners).toHaveLength(2);
    for (const corner of j.sidewalkCorners) expect(corner).toHaveLength(4);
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

  it('车道图：主路、对侧辅路零长度直连，这一侧辅路和横路右进右出', () => {
    const { net, node } = teeNet();
    const cache = new GeometryCache(net);
    const g = compileLaneGraph(net, cache);
    const j = cache.getJunction(node)!;
    const sj = j.sideJoin!;
    // 组合横断面面向 start → end：左侧辅路 bike 0、car 1、2；主幅 car 3–6；右侧辅路 car 7、8、bike 9
    expect(sj.throughLinks).toEqual([
      [3, 4, 2, 4],
      [3, 3, 2, 3],
      [2, 5, 3, 5],
      [2, 6, 3, 6],
      [2, 7, 3, 7],
      [2, 8, 3, 8],
    ]);
    expect(sj.throughBikeLinks).toEqual([[2, 9, 3, 9]]);
    // 直通车道边直接互为后继，没有连接边
    const index = edgeIndexByKey(g);
    for (const [a, b, c, d] of sj.throughLinks) {
      const from = index.get(`s${a}:${b}`)!;
      const to = index.get(`s${c}:${d}`)!;
      expect(successors(g, from), `${a}:${b} → ${c}:${d}`).toEqual([to]);
    }
    expect(successors(g, index.get('s2:9')!)).toEqual([index.get('s3:9')!]);
    // 直通车道不是任何连接边的进口：主路、对侧辅路不进路口的放行判定
    const throughLanes = new Set<string>();
    for (const [a, b, c, d] of [...sj.throughLinks, ...sj.throughBikeLinks]) {
      throughLanes.add(`${a}:${b}`);
      throughLanes.add(`${c}:${d}`);
    }
    for (let e = g.laneEdgeCount; e < g.edgeCount; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      expect(throughLanes.has(`${g.edgeSegment[g.edgeInLane[e]!]!}:${g.edgeLane[g.edgeInLane[e]!]!}`), g.keys[e]).toBe(false);
    }
    // 横路驶入只有右转，没有左转、掉头
    const cross = j.arms[computeJunctionLayout(net, node)!.sideJoin!.cross]!.segmentId;
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION || g.edgeSegment[e] !== cross) continue;
      expect(g.edgeTurn[e], g.keys[e]).toBe(TURN_RIGHT);
    }
    // 横路与对侧辅路之间没有自行车连接
    for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      expect(throughLanes.has(`${g.edgeSegment[e]}:${g.edgeLane[e]}`), g.keys[e]).toBe(false);
    }
    // 这一侧辅路的直行、横路右进、辅路右出是连接边，横路右进和辅路直行之间有合流冲突
    const motor = [...Array(g.bikeEdgeStart - g.laneEdgeCount).keys()].map((k) => g.laneEdgeCount + k);
    expect(motor.map((e) => g.edgeTurn[e]).sort()).toEqual([TURN_STRAIGHT, TURN_STRAIGHT, TURN_RIGHT, TURN_RIGHT]);
    expect(g.conflictCount).toBeGreaterThan(0);
  });

  it('步行网络只连这一侧：横道只横穿横路，转角三条', () => {
    const { net, node } = teeNet();
    const cache = new GeometryCache(net);
    const g = compileLaneGraph(net, cache);
    const layout = computeJunctionLayout(net, node)!;
    const crossSeg = layout.arms[layout.sideJoin!.cross]!.segmentId;
    const walk = g.walk!;
    const edges: number[] = [];
    for (let e = 0; e < walk.edgeCount; e++) if (walk.edgeNode[e] === node) edges.push(e);
    const kinds = edges.map((e) => walk.edgeKind[e]);
    expect(kinds.filter((k) => k === WALK_CROSSWALK)).toHaveLength(1);
    // 对侧人行道连续通过一条，开口两侧各一条接横路的人行道
    expect(kinds.filter((k) => k === WALK_CORNER)).toHaveLength(3);
    for (const e of edges) if (walk.edgeKind[e] === WALK_CROSSWALK) expect(walk.edgeSegment[e]).toBe(crossSeg);
  });

  it('模拟：车能进出横路，主路经过接入口不减速，车身不相交', () => {
    const { net, node } = teeNet();
    const cache = new GeometryCache(net);
    const g = compileLaneGraph(net, cache);
    const at = (x: number, y: number) => {
      const id = net.nodeIds().find((nid) => {
        const p = net.getNode(nid)!.position;
        return Math.hypot(p.x - x, p.y - y) < 0.5;
      });
      if (id === undefined) throw new Error(`(${x}, ${y}) 没有节点`);
      return id;
    };
    const north = at(0, 120);
    const west = at(-300, 0);
    const east = at(300, 0);
    const layout = computeJunctionLayout(net, node)!;
    const crossSeg = layout.arms[layout.sideJoin!.cross]!.segmentId;
    const conns = new Set<number>();
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) if (g.edgeFromNode[e] === node) conns.add(e);
    // 主幅东行：西段 2 的车道 5、6 进入接入口前 20 m，东段 3 的 5、6 驶出接入口后 20 m
    const index = edgeIndexByKey(g);
    const near = [
      { e: index.get('s2:5')!, tail: true },
      { e: index.get('s2:6')!, tail: true },
      { e: index.get('s3:5')!, tail: false },
      { e: index.get('s3:6')!, tail: false },
    ];
    const sim = new Simulation(g, { demandPerMinute: 120, debugInvariants: true, pedestrians: false }, 1);
    const store = sim.engine.store;
    const census = new OverlapCensus();
    let crossIn = false;
    let crossOut = false;
    let mainMin = Infinity;
    for (let k = 1; k <= 3000; k++) {
      if (k % 100 === 0) {
        sim.addTrip(north, west);
        sim.addTrip(west, north);
        sim.addTrip(west, east);
        sim.addTrip(east, west);
      }
      sim.step();
      if (k % 5 === 0) census.update(sim);
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] !== 1) continue;
        const e = store.edge[v]!;
        if (conns.has(e)) {
          if (g.edgeSegment[e] === crossSeg) crossIn = true;
          if (g.edgeSegment[g.edgeOutLane[e]!] === crossSeg) crossOut = true;
        }
        for (const n of near) {
          if (e !== n.e) continue;
          if (n.tail ? store.s[v]! > g.edgeLength[e]! - 20 : store.s[v]! < 20) mainMin = Math.min(mainMin, store.v[v]!);
        }
      }
    }
    expect(crossIn, '横路驶入辅路').toBe(true);
    expect(crossOut, '辅路驶入横路').toBe(true);
    // 主路限速 40 km/h（11.1 m/s），过接入口不停车
    expect(mainMin).toBeGreaterThan(8);
    const s = sim.stats();
    expect(census.total('路口内').hits + census.total('路口-车道').hits, census.examples.join('\n')).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, offRoute: 0 });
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
