import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { computeJunctionLayout } from '../../core/geometry/junctionLayout';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import type { NodeId } from '../../core/network/types';
import { planMainSideRoad } from '../../core/testing/combined';
import { addRoad, v } from '../../core/testing/scenarios';
import { Simulation } from '../engine/Simulation';
import { OverlapCensus } from '../engine/testing';
import { compileLaneGraph } from './compile';
import { edgeIndexByKey, successors } from './query';
import { EDGE_CONNECTION, TURN_RIGHT, TURN_STRAIGHT } from './types';
import { WALK_CORNER, WALK_CROSSWALK } from './walkTypes';

// 辅路接入口的车道图、步行网络和模拟（docs/modules/side-join.md）：几何在 core/geometry/sideJoin.test.ts。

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

/** 从 teeNet 的节点再往南修一条横路，横路穿过主辅路成十字。 */
function crossNet(crossSection = 'local-2'): { net: RoadNetwork; node: NodeId } {
  const { net, node } = teeNet(crossSection);
  addRoad(net, v(0, -120), v(0, 0), { cs: crossSection });
  return { net, node };
}

/** 十字接入口的两条横路自行车设施不同：北横路有非机动车道，南横路是机非混行的单行路（只能驶出）。 */
function crossNetMixed(): { net: RoadNetwork; node: NodeId } {
  const { net, node } = teeNet('local-2');
  addRoad(net, v(0, 0), v(0, -120), { cs: 'local-oneway-1' });
  return { net, node };
}

describe('辅路接入口的车道图和模拟', () => {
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
    const cross = computeJunctionLayout(net, node)!.sideJoin!.sides[0]!.cross;
    const crossSeg = j.arms[cross]!.segmentId;
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION || g.edgeSegment[e] !== crossSeg) continue;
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

  it('横路是机非混行时，也不生成横路到对侧辅路的自行车连接', () => {
    const { net, node } = teeNet('local-oneway-1');
    const cache = new GeometryCache(net);
    const g = compileLaneGraph(net, cache);
    const sj = cache.getJunction(node)!.sideJoin!;
    // 对侧辅路的非机动车道是零长度直连（不在连接边里）
    const passBike = new Set<string>();
    for (const [a, b, c, d] of sj.throughBikeLinks) {
      passBike.add(`${a}:${b}`);
      passBike.add(`${c}:${d}`);
    }
    expect(passBike.size).toBeGreaterThan(0);
    for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      for (const lane of [g.edgeInLane[e]!, g.edgeOutLane[e]!]) {
        expect(passBike.has(`${g.edgeSegment[lane]}:${g.edgeLane[lane]}`), g.keys[e]).toBe(false);
      }
    }
  });

  it('十字两条横路自行车设施不同时，横路之间、横路到另一侧辅路不补自行车连接', () => {
    const { net, node } = crossNetMixed();
    const cache = new GeometryCache(net);
    const g = compileLaneGraph(net, cache);
    const layout = computeJunctionLayout(net, node)!;
    const sj = layout.sideJoin!;
    const cross = layout.arms.flatMap((a, i) => (sj.through.includes(i) ? [] : [a.segmentId]));
    expect(cross).toHaveLength(2);
    // 横路驶入的自行车连接边只有右转和横路自己的掉头：直穿到另一条横路、左转到另一侧辅路都不生成
    for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION || !cross.some((sid) => sid === g.edgeSegment[e])) continue;
      if (g.edgeSegment[g.edgeInLane[e]!] === g.edgeSegment[g.edgeOutLane[e]!]) continue;
      expect(g.edgeTurn[e], g.keys[e]).toBe(TURN_RIGHT);
    }
  });

  it('步行网络只连这一侧：横道只横穿横路，转角三条', () => {
    const { net, node } = teeNet();
    const cache = new GeometryCache(net);
    const g = compileLaneGraph(net, cache);
    const layout = computeJunctionLayout(net, node)!;
    const crossSeg = layout.arms[layout.sideJoin!.sides[0]!.cross]!.segmentId;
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
    const crossSeg = layout.arms[layout.sideJoin!.sides[0]!.cross]!.segmentId;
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
    // 路口统计：主路、对侧辅路东行直行按零长度直连计数，与上游车道流量一致（#323）
    const traffic = sim.edgeTraffic();
    const eastLanes = [5, 6, 7, 8].map((lane) => index.get(`s2:${lane}`)!);
    const eastFlow = eastLanes.reduce((sum, e) => sum + traffic.flow[e]!, 0);
    const eastApproach = sim
      .junctionStats(node)
      .approaches.find((a) => a.segment === g.edgeSegment[eastLanes[0]!] && a.direction === g.edgeDirection[eastLanes[0]!])!;
    expect(eastFlow).toBeGreaterThan(0);
    expect(Math.abs(eastApproach.straight - eastFlow)).toBeLessThan(1);
  });
});

describe('十字辅路接入口的车道图、步行网络和模拟', () => {
  it('车道图：主路零长度直连，两条横路各只右进右出，两侧横路之间没有连接边', () => {
    const { net, node } = crossNet();
    const cache = new GeometryCache(net);
    const g = compileLaneGraph(net, cache);
    const j = cache.getJunction(node)!;
    const layout = computeJunctionLayout(net, node)!;
    const sj = layout.sideJoin!;
    expect(sj.sides).toHaveLength(2);
    const crossSegs = new Set(sj.sides.map((s) => layout.arms[s.cross]!.segmentId));
    const throughSegs = new Set(sj.through.map((i) => layout.arms[i]!.segmentId));
    expect(j.sideJoin!.throughLinks.length).toBeGreaterThan(0);
    for (const [a, b, c, d] of j.sideJoin!.throughLinks) {
      expect(crossSegs.has(a), `${a}:${b}`).toBe(false);
      expect(crossSegs.has(c), `${c}:${d}`).toBe(false);
    }
    // 两侧横路之间没有连接边；横路驶入只接到主路和辅路
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      const from = g.edgeSegment[e]!;
      const to = g.edgeSegment[g.edgeOutLane[e]!]!;
      expect(crossSegs.has(from) && crossSegs.has(to), g.keys[e]).toBe(false);
      if (crossSegs.has(from)) expect(throughSegs.has(to), g.keys[e]).toBe(true);
    }
  });

  it('步行网络：两条横道各横穿一条横路，两侧之间没有边', () => {
    const { net, node } = crossNet();
    const cache = new GeometryCache(net);
    const g = compileLaneGraph(net, cache);
    const layout = computeJunctionLayout(net, node)!;
    const crossSegs = layout.sideJoin!.sides.map((s) => layout.arms[s.cross]!.segmentId);
    const walk = g.walk!;
    const edges: number[] = [];
    for (let e = 0; e < walk.edgeCount; e++) if (walk.edgeNode[e] === node) edges.push(e);
    const crosswalks = edges.filter((e) => walk.edgeKind[e] === WALK_CROSSWALK);
    expect(crosswalks.map((e) => walk.edgeSegment[e]).sort()).toEqual([...crossSegs].sort());
    expect(edges.some((e) => walk.edgeKind[e] === WALK_CORNER)).toBe(true);
  });

  it('模拟：两条横路的车都能右进右出，主路经过接入口不减速', () => {
    const { net, node } = crossNet();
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
    const south = at(0, -120);
    const west = at(-300, 0);
    const east = at(300, 0);
    const layout = computeJunctionLayout(net, node)!;
    const crossSegs = new Set(layout.sideJoin!.sides.map((s) => layout.arms[s.cross]!.segmentId));
    const conns = new Set<number>();
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) if (g.edgeFromNode[e] === node) conns.add(e);
    const sim = new Simulation(g, { demandPerMinute: 120, debugInvariants: true, pedestrians: false }, 1);
    const store = sim.engine.store;
    const census = new OverlapCensus();
    const inSide = new Set<number>();
    const outSide = new Set<number>();
    let mainMin = Infinity;
    const index = edgeIndexByKey(g);
    const near = [
      { e: index.get('s2:5')!, tail: true },
      { e: index.get('s2:6')!, tail: true },
      { e: index.get('s3:5')!, tail: false },
      { e: index.get('s3:6')!, tail: false },
    ];
    for (let k = 1; k <= 3000; k++) {
      if (k % 100 === 0) {
        sim.addTrip(north, west);
        sim.addTrip(south, east);
        sim.addTrip(east, south);
        sim.addTrip(west, north);
        sim.addTrip(west, east);
      }
      sim.step();
      if (k % 5 === 0) census.update(sim);
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] !== 1) continue;
        const e = store.edge[v]!;
        if (conns.has(e)) {
          const from = g.edgeSegment[e]!;
          // 横路的驶入、驶出都经过接入口（横路之间不直穿）
          if (crossSegs.has(from)) inSide.add(from);
          if (crossSegs.has(g.edgeSegment[g.edgeOutLane[e]!]!)) outSide.add(g.edgeSegment[g.edgeOutLane[e]!]!);
        }
        for (const n of near) {
          if (e !== n.e) continue;
          if (n.tail ? store.s[v]! > g.edgeLength[e]! - 20 : store.s[v]! < 20) mainMin = Math.min(mainMin, store.v[v]!);
        }
      }
    }
    expect(inSide.size, '横路驶入').toBe(2);
    expect(outSide.size, '横路驶出').toBe(2);
    expect(mainMin).toBeGreaterThan(8);
    const s = sim.stats();
    expect(s.unroutable).toBe(0);
    expect(census.total('路口内').hits + census.total('路口-车道').hits, census.examples.join('\n')).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, offRoute: 0 });
  });
});
