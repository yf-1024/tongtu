import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { planSetSegmentTraffic } from '../../core/network/laneOperations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, buildScenario, v } from '../../core/testing/scenarios';
import { BIKE_TYPES, MOTOR_TYPES, VEHICLE_BIKE } from '../../core/vehicleTypes';
import { compileLaneGraph } from './compile';
import { predecessors, successors } from './query';
import { compileNetwork, compileScenario } from './testing';
import { EDGE_CONNECTION, EDGE_LANE, type LaneGraph, TURN_RIGHT, TURN_STRAIGHT } from './types';
import { isBikeRide } from './bikeRide';

// 自行车边（docs/modules/sim-graph.md"自行车边"）：非机动车道边、自行车连接边、混行车道、禁行。

/** 每条边一项的数组：关掉自行车时与打开时的前 bikeEdgeStart 项相同。 */
const PER_EDGE = [
  'edgeKind',
  'edgeLength',
  'edgeSpeed',
  'edgeSpeedOther',
  'edgeSegment',
  'edgeLane',
  'edgeDirection',
  'edgeFromNode',
  'edgeToNode',
  'edgeClassRank',
  'edgeTurn',
  'edgeInLane',
  'edgeOutLane',
  'edgeLeft',
  'edgeRight',
  'edgeSolidStart',
  'edgeChangeFrom',
  'edgeLaneEnd',
  'edgeAux',
  'edgeUturnZone',
  'edgeEntryS',
  'edgeAlternate',
  'edgeRing',
  'edgeSignal',
  'edgeMovement',
  'edgeSign',
  'edgeWaitStop',
  'edgeZoneStart',
] as const;

const PER_CONFLICT = ['conflictKind', 'conflictA', 'conflictB', 'conflictSA', 'conflictSB', 'conflictWinner', 'conflictRule', 'conflictSignalWinner'] as const;

/** 打开自行车的车道图里机动车部分与关掉自行车的车道图逐项相同。 */
function expectMotorPartSame(on: LaneGraph, off: LaneGraph): void {
  expect(off.bikeEdgeStart).toBe(off.edgeCount);
  expect(on.bikeEdgeStart).toBe(off.edgeCount);
  expect(on.laneEdgeCount).toBe(off.laneEdgeCount);
  for (const k of PER_EDGE) expect(Array.from(on[k].subarray(0, off.edgeCount)), k).toEqual(Array.from(off[k]));
  // 混行车道多一个自行车位，机动车位不变
  for (let e = 0; e < off.edgeCount; e++) expect(on.edgeVehicleTypes[e]! & MOTOR_TYPES).toBe(off.edgeVehicleTypes[e]);
  expect(on.keys.slice(0, off.edgeCount)).toEqual(off.keys);
  expect(Array.from(on.points.subarray(0, off.points.length))).toEqual(Array.from(off.points));
  for (let e = 0; e < off.edgeCount; e++) {
    expect(successors(on, e)).toEqual(successors(off, e));
    expect(predecessors(on, e)).toEqual(predecessors(off, e));
    const crossings = (g: LaneGraph) => Array.from(g.crossingSIn.subarray(g.edgeCrossingStart[e], g.edgeCrossingStart[e + 1]));
    expect(crossings(on)).toEqual(crossings(off));
  }
  // 机动车之间的冲突编号不变，含自行车连接的排在后面
  for (const k of PER_CONFLICT) expect(Array.from(on[k].subarray(0, off.conflictCount)), k).toEqual(Array.from(off[k]));
  for (let c = off.conflictCount; c < on.conflictCount; c++) expect(on.conflictB[c]).toBeGreaterThanOrEqual(on.bikeEdgeStart);
  expect(on.signalCount).toBe(off.signalCount);
  expect(Array.from(on.movementFrom)).toEqual(Array.from(off.movementFrom));
}

function compileWithoutBikes(net: RoadNetwork): LaneGraph {
  return compileLaneGraph(net, new GeometryCache(net), { bikes: false });
}

describe('自行车边', () => {
  it('关掉自行车时车道图没有自行车边；打开时机动车部分逐项不变', () => {
    for (const name of ['cross', 'tee', 'mixedClass', 'threeBoard', 'oneway', 'transition', 'sideJoin'] as const) {
      const on = compileScenario(name).g;
      const off = compileWithoutBikes(buildScenario(name));
      expect(on.edgeCount, name).toBeGreaterThan(off.edgeCount);
      expectMotorPartSame(on, off);
    }
  });

  it('十字路口：自行车连接从非机动车道驶入非机动车道，与右转机动车冲突，穿过横道', () => {
    const { g } = compileScenario('cross');
    let connections = 0;
    let crossings = 0;
    for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) {
      expect(g.edgeVehicleTypes[e]).toBe(BIKE_TYPES);
      if (g.edgeKind[e] !== EDGE_CONNECTION || isBikeRide(g, e)) continue;
      connections++;
      expect(g.edgeInLane[e]).toBeGreaterThanOrEqual(g.bikeEdgeStart);
      expect(g.edgeOutLane[e]).toBeGreaterThanOrEqual(g.bikeEdgeStart);
      expect(g.edgeKind[g.edgeInLane[e]!]).toBe(EDGE_LANE);
      crossings += g.edgeCrossingStart[e + 1]! - g.edgeCrossingStart[e]!;
    }
    // 四个进口各有左转、直行、右转；非机动车道宽 2.5 m，切成两列，每列一条
    expect(connections).toBe(24);
    expect(crossings).toBeGreaterThan(0);
    // 右转机动车与同向直行的自行车冲突（实施条例第三十八条的冲突 ②，优先方由 K3 定）
    let rightVsStraight = 0;
    for (let c = 0; c < g.conflictCount; c++) {
      const a = g.conflictA[c]!;
      const b = g.conflictB[c]!;
      if (a < g.bikeEdgeStart && b >= g.bikeEdgeStart && g.edgeTurn[a] === TURN_RIGHT && g.edgeTurn[b] === TURN_STRAIGHT && g.edgeSegment[a] === g.edgeSegment[b]) {
        rightVsStraight++;
      }
    }
    // 每个进口两列直行
    expect(rightVsStraight).toBe(8);
  });

  it('横道掉头的骑行边：每个进口一对，只穿过自己骑的横道；它和别的边冲突时骑行边优先，两条骑行边之间无优先方', () => {
    const { g } = compileScenario('cross');
    const rides: number[] = [];
    for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) if (isBikeRide(g, e)) rides.push(e);
    // 四个进口、每个进口非机动车道两列
    expect(rides.length).toBe(8);
    for (const e of rides) expect(g.edgeCrossingStart[e + 1]! - g.edgeCrossingStart[e]!).toBeGreaterThanOrEqual(1);
    let withOthers = 0;
    for (let k = 0; k < g.conflictCount; k++) {
      const a = g.conflictA[k]!;
      const b = g.conflictB[k]!;
      const ra = isBikeRide(g, a);
      const rb = isBikeRide(g, b);
      if (!ra && !rb) continue;
      if (ra && rb) {
        expect(g.conflictWinner[k]).toBe(2);
        continue;
      }
      withOthers++;
      expect(g.conflictWinner[k]).toBe(ra ? 0 : 1);
      expect(g.conflictSignalWinner[k]).toBe(ra ? 0 : 1);
    }
    expect(withOthers).toBeGreaterThan(0);
  });

  it('单车道单行路是混行车道：自行车位在机动车道边和它们之间的连接边上', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-100, 0), v(0, 0), { cs: 'local-oneway-1' });
    addRoad(net, v(0, 0), v(100, 0), { cs: 'local-oneway-1' });
    addRoad(net, v(0, 0), v(0, -100), { cs: 'local-oneway-1' });
    const { g } = compileNetwork(net);
    expect(g.bikeEdgeStart).toBe(g.edgeCount);
    for (let e = 0; e < g.laneEdgeCount; e++) expect(g.edgeVehicleTypes[e]! & BIKE_TYPES).toBe(BIKE_TYPES);
    let connections = 0;
    for (let e = g.laneEdgeCount; e < g.edgeCount; e++) {
      if ((g.edgeVehicleTypes[e]! & BIKE_TYPES) !== 0) connections++;
    }
    expect(connections).toBeGreaterThan(0);
  });

  it('有非机动车道的双车道单行路没有混行车道', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0), { cs: 'local-oneway-2' });
    const { g } = compileNetwork(net);
    for (let e = 0; e < g.laneEdgeCount; e++) expect(g.edgeVehicleTypes[e]! & BIKE_TYPES).toBe(0);
    expect(g.edgeCount - g.bikeEdgeStart).toBeGreaterThan(0);
  });

  it('没有非机动车道的单行路经变宽点收掉一条车道：只有最右一条是混行车道，从上游接到下游', () => {
    const net = new RoadNetwork();
    for (const n of [3, 2]) {
      // 红线宽度取 16 m 整格
      const walk = { kind: 'sidewalk' as const, width: (16 - n * 3.5) / 2 };
      net.registerCrossSection({
        id: `test-oneway-${n}`,
        name: '测试',
        roadClass: 'local',
        speedLimitKmh: 30,
        elements: [walk, ...Array.from({ length: n }, () => ({ kind: 'lane' as const, direction: 'forward' as const, use: 'car' as const, width: 3.5 })), walk],
      });
    }
    addRoad(net, v(-150, 0), v(0, 0), { cs: 'test-oneway-3' });
    addRoad(net, v(0, 0), v(150, 0), { cs: 'test-oneway-2' });
    const { g } = compileNetwork(net);
    const mixed: number[] = [];
    for (let e = 0; e < g.laneEdgeCount; e++) if ((g.edgeVehicleTypes[e]! & BIKE_TYPES) !== 0) mixed.push(e);
    expect(mixed).toHaveLength(2);
    const [up, down] = g.edgeSegment[mixed[0]!] === net.segmentIds()[0] ? mixed : [mixed[1]!, mixed[0]!];
    expect(successors(g, up!)).toContain(down);
  });

  it('非机动车道与混行车道之间有自行车连接：路口里和直连节点上都能骑过去，机动车道边的后继不变', () => {
    const net = new RoadNetwork();
    // 路口：有非机动车道的东西向道路，南北向是单车道单行路（混行车道），由南向北
    addRoad(net, v(-150, 0), v(150, 0));
    addRoad(net, v(0, -120), v(0, 0), { cs: 'local-oneway-1' });
    addRoad(net, v(0, 0), v(0, 120), { cs: 'local-oneway-1' });
    // 直连节点：有非机动车道的道路直线接混行车道
    addRoad(net, v(150, 0), v(300, 0), { cs: 'local-oneway-1' });
    const { g } = compileNetwork(net);
    const isBikeLane = (e: number) => e >= g.bikeEdgeStart && g.edgeKind[e] === EDGE_LANE;
    const isMixed = (e: number) => e < g.laneEdgeCount && (g.edgeVehicleTypes[e]! & BIKE_TYPES) !== 0;
    let bikeToMixed = 0;
    let mixedToBike = 0;
    for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      const a = g.edgeInLane[e]!;
      const b = g.edgeOutLane[e]!;
      if (isBikeLane(a) && isMixed(b)) {
        bikeToMixed++;
        expect(successors(g, a)).toContain(e);
        // 连接与混行车道之间不记后继、前驱，机动车只看到自己的边
        expect(successors(g, e)).not.toContain(b);
        expect(predecessors(g, b)).not.toContain(e);
      } else if (isMixed(a) && isBikeLane(b)) {
        mixedToBike++;
        expect(successors(g, a)).not.toContain(e);
        expect(successors(g, e)).toContain(b);
      } else continue;
      expect(g.edgeVehicleTypes[e]).toBe(BIKE_TYPES);
      expect(g.edgeLength[e]).toBeGreaterThan(0);
    }
    // 路口：东西向两个进口的非机动车道转进北出口（右转、左转）；南进口的混行车道左转、右转进东西向的非机动车道。
    // 直连节点：东行非机动车道接东段的混行车道
    // 非机动车道两列，每列各一条连接进混行车道
    expect(bikeToMixed).toBe(6);
    expect(mixedToBike).toBe(2);
  });

  it('快速路、高速公路、匝道禁止自行车', () => {
    for (const cs of ['expressway-6', 'expressway-1way-3', 'highway-1way-3', 'ramp-1']) {
      const net = new RoadNetwork();
      addRoad(net, v(0, 0), v(300, 0), { cs });
      const { g } = compileNetwork(net);
      expect(g.bikeEdgeStart, cs).toBe(g.edgeCount);
      for (let e = 0; e < g.edgeCount; e++) expect(g.edgeVehicleTypes[e]! & BIKE_TYPES, cs).toBe(0);
    }
  });

  it('路段限行禁止自行车：不生成非机动车道边，也没有混行车道', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0), { cs: 'local-2' });
    addRoad(net, v(0, 50), v(100, 50), { cs: 'local-oneway-1' });
    for (const id of net.segmentIds()) {
      const r = planSetSegmentTraffic(net, id, { bannedVehicleTypes: 1 << VEHICLE_BIKE });
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    }
    const { g } = compileNetwork(net);
    expect(g.bikeEdgeStart).toBe(g.edgeCount);
    for (let e = 0; e < g.edgeCount; e++) expect(g.edgeVehicleTypes[e]! & BIKE_TYPES).toBe(0);
  });
});
