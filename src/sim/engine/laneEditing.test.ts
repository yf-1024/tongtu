import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { type LaneEditResult, planSetLaneLinks, planSetSegmentTraffic, planSetTurnBan } from '../../core/network/laneOperations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, buildScenario, v } from '../../core/testing/scenarios';
import { compileLaneGraph } from '../graph/compile';
import { armSegment, compileNetwork, junctionNode } from '../graph/testing';
import { EDGE_CONNECTION, type LaneGraph, TURN_LEFT, TURN_STRAIGHT } from '../graph/types';
import { type LaneChangeEvent, stepWithLaneChanges } from './laneChange/testing';
import { Simulation } from './Simulation';
import { gridWithGateways, nodeAt, segmentBetween } from './testing';

// 车道编辑后的车辆行为（规则见 docs/modules/sim-graph.md）：编辑连接、单条路限速、整段禁止变道。

function apply(net: RoadNetwork, r: LaneEditResult): void {
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
}

function connectionKey(g: LaneGraph, e: number): string {
  const i = g.edgeInLane[e]!;
  const o = g.edgeOutLane[e]!;
  return `${g.edgeSegment[i]}:${g.edgeLane[i]}>${g.edgeSegment[o]}:${g.edgeLane[o]}`;
}

describe('编辑连接后', () => {
  it('3 × 3 网格运行中禁止中心路口西进口左转、去掉右侧车道的直行：之后车只走存在的连接，没有车从这里左转', () => {
    const { net, g } = gridWithGateways(3, 200, 100);
    const center = nodeAt(net, v(0, 0));
    const west = segmentBetween(net, center, nodeAt(net, v(-200, 0)));
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 120, debugInvariants: true }, 5);
    for (let k = 0; k < 1200; k++) sim.step();

    apply(net, planSetTurnBan(net, center, west, 'left', true));
    const banned = compileNetwork(net).g;
    const inbound: number[] = [];
    for (let e = 0; e < banned.laneEdgeCount; e++) if (banned.edgeSegment[e] === west && banned.edgeToNode[e] === center) inbound.push(e);
    const rightLane = inbound.find((e) => banned.edgeRight[e] === -1)!;
    const links = [];
    for (let e = banned.laneEdgeCount; e < banned.bikeEdgeStart; e++) {
      if (banned.edgeFromNode[e] !== center) continue;
      if (banned.edgeInLane[e] === rightLane && banned.edgeTurn[e] === TURN_STRAIGHT) continue;
      const i = banned.edgeInLane[e]!;
      const o = banned.edgeOutLane[e]!;
      links.push({ from: { segment: banned.edgeSegment[i]!, laneIndex: banned.edgeLane[i]! }, to: { segment: banned.edgeSegment[o]!, laneIndex: banned.edgeLane[o]! } });
    }
    apply(net, planSetLaneLinks(net, center, links));
    const allowed = new Set(net.getNode(center)!.laneLinks!.map((l) => `${l.from.segment}:${l.from.laneIndex}>${l.to.segment}:${l.to.laneIndex}`));
    const edited = compileLaneGraph(net, new GeometryCache(net));
    sim.setGraph(edited);

    const store = sim.engine.store;
    const fromWest = new Set<number>();
    let leftFromWest = 0;
    let notAllowed = 0;
    for (let k = 0; k < 3000; k++) {
      sim.step();
      for (let s = 0; s < store.highWater; s++) {
        if (store.alive[s] !== 1) continue;
        const e = store.edge[s]!;
        if (edited.edgeKind[e] !== EDGE_CONNECTION || edited.edgeFromNode[e] !== center) continue;
        if (!allowed.has(connectionKey(edited, e))) notAllowed++;
        if (edited.edgeSegment[e] !== west) continue;
        fromWest.add(store.id[s]!);
        if (edited.edgeTurn[e] === TURN_LEFT) leftFromWest++;
        expect(edited.edgeInLane[e] === rightLane && edited.edgeTurn[e] === TURN_STRAIGHT).toBe(false);
      }
    }
    const s = sim.stats();
    console.log(`编辑连接后 300 s：从西进口通过 ${fromWest.size} 辆，完成 ${s.completedTrips}，走错车道 ${s.wrongLaneReroutes}，开进断头 ${s.lostVehicles}`);
    // 没有让行标志的路口按转向分主次的合流排队时严格交替（M5-P224）后是 17 辆，之前 22 辆
    expect(fromWest.size).toBeGreaterThan(12);
    expect(leftFromWest).toBe(0);
    expect(notAllowed).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(sim.invariants.conflictOccupied).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  }, 60000);
});

describe('单条路限速', () => {
  it('十字路口西臂限速 30 km/h：这段路和进出它的连接上车速不超过 30 × 1.1 km/h', () => {
    const net = buildScenario('cross');
    const c0 = compileNetwork(net);
    const node = junctionNode(c0);
    const west = armSegment(net, node, -1, 0);
    apply(net, planSetSegmentTraffic(net, west, { speedLimitKmh: 30 }));
    const { g } = compileNetwork(net);
    const touchesWest = (e: number) =>
      e < g.laneEdgeCount ? g.edgeSegment[e] === west : g.edgeSegment[g.edgeInLane[e]!] === west || g.edgeSegment[g.edgeOutLane[e]!] === west;
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 60, debugInvariants: true }, 11);
    const store = sim.engine.store;
    let samples = 0;
    let maxOnWest = 0;
    let maxElsewhere = 0;
    for (let k = 0; k < 3000; k++) {
      sim.step();
      for (let s = 0; s < store.highWater; s++) {
        if (store.alive[s] !== 1) continue;
        const speed = store.v[s]!;
        if (touchesWest(store.edge[s]!)) {
          samples++;
          maxOnWest = Math.max(maxOnWest, speed);
        } else {
          maxElsewhere = Math.max(maxElsewhere, speed);
        }
      }
    }
    console.log(`西臂限速 30 km/h：最高车速 ${(maxOnWest * 3.6).toFixed(1)} km/h（其他路段 ${(maxElsewhere * 3.6).toFixed(1)} km/h）`);
    expect(samples).toBeGreaterThan(1000);
    expect(maxOnWest).toBeLessThanOrEqual((30 * 1.1) / 3.6 + 1e-9);
    // 其他路段仍按 40 km/h 行驶
    expect(maxElsewhere).toBeGreaterThan(35 / 3.6);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  }, 60000);
});

describe('整段禁止变道', () => {
  /** 东西向主路，在 x = 0、150 处各有一条南北向的路穿过；返回两个路口之间的路段。 */
  function twoJunctions(noLaneChange: boolean) {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0));
    addRoad(net, v(0, -100), v(0, 100));
    addRoad(net, v(150, -100), v(150, 100));
    const middle = segmentBetween(net, nodeAt(net, v(0, 0)), nodeAt(net, v(150, 0)));
    if (noLaneChange) apply(net, planSetSegmentTraffic(net, middle, { noLaneChange: true }));
    return { g: compileNetwork(net).g, middle };
  }

  function run(noLaneChange: boolean) {
    const { g, middle } = twoJunctions(noLaneChange);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 120, debugInvariants: true }, 9);
    const events: LaneChangeEvent[] = [];
    for (let k = 0; k < 3000; k++) stepWithLaneChanges(sim, events);
    const onMiddle = events.filter((x) => g.edgeSegment[x.from] === middle).length;
    return { onMiddle, all: events.length, s: sim.stats(), invariants: sim.invariants };
  }

  it('两个路口之间的路段禁止变道：这段路上没有变道（强制变道也没有），接不上的车按走错车道处理', () => {
    const free = run(false);
    const banned = run(true);
    console.log(
      `两个路口之间：允许变道时这段路变道 ${free.onMiddle} 次、走错车道 ${free.s.wrongLaneReroutes}；` +
        `禁止变道时变道 ${banned.onMiddle} 次（全网 ${banned.all}）、走错车道 ${banned.s.wrongLaneReroutes}，完成 ${banned.s.completedTrips}`,
    );
    expect(free.onMiddle).toBeGreaterThan(0);
    expect(banned.onMiddle).toBe(0);
    expect(banned.s.wrongLaneReroutes).toBeGreaterThan(free.s.wrongLaneReroutes);
    expect(banned.s.lostVehicles).toBe(0);
    expect(banned.s.antiOverlap).toBe(0);
    expect(banned.invariants.conflictOccupied).toBe(0);
    expect(banned.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  }, 60000);
});
