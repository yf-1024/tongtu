import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { type LaneEditResult, planSetLaneLinks, planSetSegmentTraffic, planSetTurnBan } from '../../core/network/laneOperations';
import type { Changeset } from '../../core/commands/Changeset';
import type { RoadNetwork } from '../../core/network/RoadNetwork';
import { buildScenario } from '../../core/testing/scenarios';
import { LaneGraphCompiler, compileLaneGraph } from './compile';
import { CONNECTION_LATERAL_ACCEL } from './nodePart';
import { minTurnRadius } from './pathMath';
import { armSegment, compileNetwork, connectionsBetween, junctionNode, laneGraphDiff, zoneSuccessor } from './testing';
import { EDGE_CONNECTION, type LaneGraph, TURN_LEFT, TURN_STRAIGHT, TURN_UTURN } from './types';

// 车道编辑进入车道图（docs/modules/sim-graph.md"语义"）：掉头连接边、单独限速、实线长度、整段禁止变道。

function apply(net: RoadNetwork, r: LaneEditResult): Changeset {
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return r.changeset;
}

function crossWithJunction() {
  const c = compileNetwork(buildScenario('cross'));
  const node = junctionNode(c);
  const west = armSegment(c.net, node, -1, 0);
  const north = armSegment(c.net, node, 0, 1);
  const east = armSegment(c.net, node, 1, 0);
  return { ...c, node, west, north, east };
}

/** 路段 seg 上驶向（toNode = node）或驶离节点 node 的车道边。 */
function laneEdges(g: LaneGraph, seg: number, node: number, inbound: boolean): number[] {
  const out: number[] = [];
  for (let e = 0; e < g.laneEdgeCount; e++) {
    if (g.edgeSegment[e] !== seg) continue;
    if ((g.edgeToNode[e] === node) === inbound) out.push(e);
  }
  return out;
}

describe('掉头连接边', () => {
  it('十字路口每条臂一条：转向是掉头，在掉头段里从最左侧驶入车道到同一条臂最外侧（半径最大）的驶出车道，键的规则不变', () => {
    const { g, net, node } = crossWithJunction();
    const arms = net.getNode(node)!.segments;
    expect(arms).toHaveLength(4);
    for (const seg of arms) {
      const us = connectionsBetween(g, seg, seg);
      expect(us).toHaveLength(1);
      const u = us[0]!;
      expect(g.edgeTurn[u]).toBe(TURN_UTURN);
      const inLane = g.edgeInLane[u]!;
      const outLane = g.edgeOutLane[u]!;
      expect(g.edgeToNode[inLane]).toBe(node);
      expect(g.edgeFromNode[outLane]).toBe(node);
      // 从掉头段车道边的前一段出发
      expect(zoneSuccessor(g, inLane)).toBeGreaterThanOrEqual(0);
      // 驶入车道最左侧：左边没有可以变道过去的同向车道；驶出车道最外侧：右边没有
      expect(g.edgeLeft[inLane]).toBe(-1);
      expect(g.edgeRight[outLane]).toBe(-1);
      expect(g.keys[u]).toBe(`j${node}:${seg}:${g.edgeLane[inLane]}>${seg}:${g.edgeLane[outLane]}`);
    }
  });

  it('限速按连接边的规则：转弯半径小，比左转慢', () => {
    const { g, cache, node, west, north } = crossWithJunction();
    const [u] = connectionsBetween(g, west, west);
    const [left] = connectionsBetween(g, west, north);
    const path = cache.getJunction(node)!.connections.find((c) => c.turn === 'uturn' && c.from.segment === west)!.path;
    const expected = Math.min(g.edgeSpeed[g.edgeInLane[u!]!]!, g.edgeSpeed[g.edgeOutLane[u!]!]!, Math.sqrt(CONNECTION_LATERAL_ACCEL * minTurnRadius(path.points)));
    expect(g.edgeSpeed[u!]).toBeCloseTo(expected, 9);
    expect(g.edgeSpeed[u!]).toBeLessThan(g.edgeSpeed[left!]!);
  });

  it('断头、延续节点不生成掉头', () => {
    for (const name of ['cross', 'tee', 'continuation', 'oneway'] as const) {
      const c = compileNetwork(buildScenario(name));
      const { g, cache } = c;
      for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
        if (g.edgeTurn[e] !== TURN_UTURN) continue;
        const j = cache.getJunction(g.edgeFromNode[e]!)!;
        expect(j.kind).toBe('junction');
        expect(j.arms.length).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('禁止掉头、禁止左转后，车道图里没有这些连接边', () => {
    const { net, node, west, north } = crossWithJunction();
    apply(net, planSetTurnBan(net, node, west, 'uturn', true));
    apply(net, planSetTurnBan(net, node, west, 'left', true));
    const { g } = compileNetwork(net);
    expect(connectionsBetween(g, west, west)).toEqual([]);
    expect(connectionsBetween(g, west, north)).toEqual([]);
    // 其他进口不受影响
    expect(connectionsBetween(g, north, north)).toHaveLength(1);
  });
});

describe('路段的交通属性', () => {
  it('单独限速：车道边取路段的限速，连接边按 min(进口, 出口, 弯道) 跟着变；其他路段不变', () => {
    const { net, node, west, east } = crossWithJunction();
    apply(net, planSetSegmentTraffic(net, west, { speedLimitKmh: 30 }));
    const { g } = compileNetwork(net);
    for (let e = 0; e < g.laneEdgeCount; e++) {
      expect(g.edgeSpeed[e]).toBeCloseTo((g.edgeSegment[e] === west ? 30 : 40) / 3.6, 12);
    }
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      const touchesWest = g.edgeSegment[g.edgeInLane[e]!] === west || g.edgeSegment[g.edgeOutLane[e]!] === west;
      if (touchesWest) expect(g.edgeSpeed[e]).toBeLessThanOrEqual(30 / 3.6 + 1e-12);
    }
    // 东西直行：进口 40、出口 30
    const [straight] = connectionsBetween(g, east, west);
    expect(g.edgeTurn[straight!]).toBe(TURN_STRAIGHT);
    expect(g.edgeSpeed[straight!]).toBeCloseTo(30 / 3.6, 12);
    // 清除后恢复横断面的限速
    apply(net, planSetSegmentTraffic(net, west, { speedLimitKmh: null }));
    const back = compileNetwork(net).g;
    for (const e of laneEdges(back, west, node, true)) expect(back.edgeSpeed[e]).toBeCloseTo(40 / 3.6, 12);
  });

  it('实线长度：进口车道 edgeSolidStart = 边长 − approachSolidLength；为 0 时没有实线区；驶离路口的车道不受影响', () => {
    const { net, node, west, north } = crossWithJunction();
    apply(net, planSetSegmentTraffic(net, west, { approachSolidLength: 80 }));
    apply(net, planSetSegmentTraffic(net, north, { approachSolidLength: 0 }));
    const { g } = compileNetwork(net);
    // 进口车道在掉头段上游端切成两段：实线区按整条车道算，掉头段车道边（约 20 m）整条在 80 m 实线区里
    for (const e of laneEdges(g, west, node, true)) {
      const z = zoneSuccessor(g, e);
      if (g.edgeUturnZone[e] === 1) expect(g.edgeSolidStart[e]).toBe(0);
      else expect(g.edgeSolidStart[e]).toBeCloseTo(g.edgeLength[e]! + (z >= 0 ? g.edgeLength[z]! : 0) - 80, 9);
    }
    for (const e of laneEdges(g, north, node, true)) expect(g.edgeSolidStart[e]).toBe(g.edgeLength[e]);
    for (const seg of [west, north]) {
      for (const e of laneEdges(g, seg, node, false)) expect(g.edgeSolidStart[e]).toBe(g.edgeLength[e]);
    }
    // 比边还长时整条车道都是实线区
    apply(net, planSetSegmentTraffic(net, west, { approachSolidLength: 100 }));
    const long = compileNetwork(net).g;
    for (const e of laneEdges(long, west, node, true)) {
      expect(long.edgeLength[e]).toBeLessThan(100);
      expect(long.edgeSolidStart[e]).toBe(0);
    }
  });

  it('整段禁止变道：这段路的车道边都没有相邻车道；其他路段不变', () => {
    const { net, west, east, g: before } = crossWithJunction();
    apply(net, planSetSegmentTraffic(net, west, { noLaneChange: true }));
    const { g } = compileNetwork(net);
    let adjacentElsewhere = 0;
    for (let e = 0; e < g.laneEdgeCount; e++) {
      if (g.edgeSegment[e] === west) {
        expect(before.edgeLeft[e]! + before.edgeRight[e]!).toBeGreaterThan(-2);
        expect(g.edgeLeft[e]).toBe(-1);
        expect(g.edgeRight[e]).toBe(-1);
      } else {
        expect(g.edgeLeft[e]).toBe(before.edgeLeft[e]);
        expect(g.edgeRight[e]).toBe(before.edgeRight[e]);
        if (g.edgeSegment[e] === east && g.edgeLeft[e]! >= 0) adjacentElsewhere++;
      }
    }
    expect(adjacentElsewhere).toBeGreaterThan(0);
  });
});

describe('增量编译', () => {
  it('修改路段属性、车道连接、禁止转向及其撤销后，与全量编译逐字段相同', () => {
    const net = buildScenario('cross');
    const cache = new GeometryCache(net);
    const compiler = new LaneGraphCompiler(net, cache);
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 4)!;
    const west = armSegment(net, node, -1, 0);
    const north = armSegment(net, node, 0, 1);
    compiler.compile();
    const same = () => expect(laneGraphDiff(compiler.compile(), compileLaneGraph(net, cache))).toBeNull();
    const done: Changeset[] = [];
    done.push(apply(net, planSetSegmentTraffic(net, west, { speedLimitKmh: 30 })));
    same();
    done.push(apply(net, planSetSegmentTraffic(net, north, { approachSolidLength: 70, noLaneChange: true })));
    same();
    done.push(apply(net, planSetTurnBan(net, node, west, 'left', true)));
    same();
    const g = compiler.compile();
    // 只保留西进口的掉头和直行
    const keep = cache.getJunction(node)!.connections.filter((c) => {
      if (c.from.segment !== west) return true;
      return c.turn === 'uturn' || c.turn === 'straight';
    });
    const motor = keep.filter((c) => {
      const e = g.keys.indexOf(`j${node}:${c.from.segment}:${c.from.laneIndex}>${c.to.segment}:${c.to.laneIndex}`);
      return e >= 0 && e < g.bikeEdgeStart;
    });
    done.push(apply(net, planSetLaneLinks(net, node, motor.map((c) => ({ from: c.from, to: c.to })))));
    same();
    const edited = compiler.compile();
    for (let e = edited.laneEdgeCount; e < edited.bikeEdgeStart; e++) {
      if (edited.edgeKind[e] !== EDGE_CONNECTION || edited.edgeSegment[e] !== west) continue;
      expect([TURN_UTURN, TURN_STRAIGHT]).toContain(edited.edgeTurn[e]);
    }
    expect(connectionsBetween(edited, west, north).filter((e) => edited.edgeTurn[e] === TURN_LEFT)).toEqual([]);
    for (const cs of done.reverse()) {
      net.applyChangeset(cs, 'backward');
      same();
    }
    expect(laneGraphDiff(compiler.compile(), compileNetwork(buildScenario('cross')).g)).toBeNull();
    compiler.dispose();
  });
});
