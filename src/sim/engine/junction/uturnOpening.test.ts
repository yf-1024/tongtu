import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { EDGE_CONNECTION, RULE_UTURN, TURN_STRAIGHT, TURN_UTURN } from '../../graph/types';
import { Simulation } from '../Simulation';
import { OverlapCensus } from '../testing';

// 掉头开口（docs/modules/junction-settings.md"掉头开口"）：开口节点生成连接边，掉头让对向直行，车辆会走开口掉头。

describe('掉头开口：车道图和模拟', () => {
  const { net, g } = compileScenario('uturnOpening');
  const opening = net.nodeIds().find((id) => net.getNode(id)!.uturnOpening)!;
  const atOpening = (turn: number) => {
    const out: number[] = [];
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeFromNode[e] === opening && g.edgeTurn[e] === turn) out.push(e);
    }
    return out;
  };

  it('开口节点有直通和掉头连接，掉头与对向直行冲突且掉头让行', () => {
    const uturns = atOpening(TURN_UTURN);
    const straights = atOpening(TURN_STRAIGHT);
    expect(uturns).toHaveLength(2);
    expect(straights).toHaveLength(4);
    for (const u of uturns) {
      let yields = 0;
      for (let k = g.edgeConflictStart[u]!; k < g.edgeConflictStart[u + 1]!; k++) {
        const c = g.edgeConflicts[k]!;
        const other = g.conflictA[c] === u ? g.conflictB[c]! : g.conflictA[c]!;
        if (!straights.includes(other)) continue;
        expect(g.conflictRule[c]).toBe(RULE_UTURN);
        expect(g.conflictWinner[c] === 0 ? g.conflictA[c] : g.conflictB[c]).toBe(other);
        yields++;
      }
      expect(yields).toBeGreaterThan(0);
    }
  });

  // 转角按规范定位（M5-P75）后支路停车让行驶入主干路的等待变长，前 5 分钟只有 12 辆掉头，10 分钟 42 辆
  it('从支路去西端的车右转后在开口掉头，10 分钟车身不相交', () => {
    const gateways = net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1);
    const side = gateways.find((id) => net.getNode(id)!.position.y < -100)!;
    const west = gateways.find((id) => net.getNode(id)!.position.x < -300)!;
    const sim = new Simulation(g, { demandPerMinute: 60, debugInvariants: true, pedestrians: false }, 1);
    const census = new OverlapCensus();
    const store = sim.engine.store;
    const uturned = new Set<number>();
    const uturnEdges = new Set(atOpening(TURN_UTURN));
    for (let k = 1; k <= 6000; k++) {
      if (k % 50 === 0) sim.addTrip(side, west);
      sim.step();
      if (k % 5 === 0) census.update(sim);
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] === 1 && uturnEdges.has(store.edge[v]!)) uturned.add(store.id[v]!);
      }
    }
    const s = sim.stats();
    console.log(`uturnOpening 10 分钟：开口掉头 ${uturned.size} 辆，完成 ${s.completedTrips}\n${census.describe()}`);
    expect(uturned.size).toBeGreaterThan(20);
    expect(census.total('路口内').hits + census.total('路口-车道').hits, census.examples.join('\n')).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, offRoute: 0 });
  });
});
