import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { EDGE_CONNECTION, RULE_TURN, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT } from '../../graph/types';
import { Simulation } from '../Simulation';
import { OverlapCensus } from '../testing';

// 主辅路进出口（docs/modules/junction-settings.md"主辅路进出口"）：开口节点上从一幅横移到相邻一幅的连接边按转向让直行车，车辆会走开口。

describe('主辅路进出口：车道图和模拟', () => {
  const { net, g } = compileScenario('sideRoadOpening');
  const openings = net.nodeIds().filter((id) => net.getNode(id)!.sideOpening);
  const edgesAt = (node: number, turns: readonly number[]) => {
    const out: number[] = [];
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeFromNode[e] === node && turns.includes(g.edgeTurn[e]!)) out.push(e);
    }
    return out;
  };

  it('每个开口有一条横移连接边，与直行冲突时让直行', () => {
    expect(openings).toHaveLength(4);
    for (const node of openings) {
      const side = edgesAt(node, [TURN_LEFT, TURN_RIGHT]);
      const straights = edgesAt(node, [TURN_STRAIGHT]);
      expect(side).toHaveLength(1);
      let yields = 0;
      const e = side[0]!;
      for (let k = g.edgeConflictStart[e]!; k < g.edgeConflictStart[e + 1]!; k++) {
        const c = g.edgeConflicts[k]!;
        const other = g.conflictA[c] === e ? g.conflictB[c]! : g.conflictA[c]!;
        if (!straights.includes(other)) continue;
        expect(g.conflictRule[c]).toBe(RULE_TURN);
        expect(g.conflictWinner[c] === 0 ? g.conflictA[c] : g.conflictB[c]).toBe(other);
        yields++;
      }
      expect(yields).toBeGreaterThan(0);
    }
  });

  it('5 分钟里有车经出口、入口横移，车身不相交、不卡死', () => {
    const sim = new Simulation(g, { demandPerMinute: 120, debugInvariants: true, pedestrians: false }, 1);
    const census = new OverlapCensus();
    const store = sim.engine.store;
    const side = new Set(openings.flatMap((n) => edgesAt(n, [TURN_LEFT, TURN_RIGHT])));
    const used = new Map<number, Set<number>>();
    // 北侧路口 (300, 250) → 南侧路口 (-200, -250)：在 x = 300 右转进辅路，辅路在 x = −200 不能左转，只能经 x = 130 的入口回主路
    const north = net.nodeIds().find((id) => net.getNode(id)!.position.x === 300 && net.getNode(id)!.position.y === 250)!;
    const south = net.nodeIds().find((id) => net.getNode(id)!.position.x === -200 && net.getNode(id)!.position.y === -250)!;
    for (let k = 1; k <= 3000; k++) {
      if (k % 100 === 0) sim.addTrip(north, south);
      sim.step();
      if (k % 5 === 0) census.update(sim);
      for (let v = 0; v < store.highWater; v++) {
        const e = store.edge[v]!;
        if (store.alive[v] === 1 && side.has(e)) {
          if (!used.has(e)) used.set(e, new Set());
          used.get(e)!.add(store.id[v]!);
        }
      }
    }
    const s = sim.stats();
    // 出口、入口各至少有一处有车走
    const turnsUsed = new Set([...used.keys()].map((e) => g.edgeTurn[e]));
    expect(turnsUsed).toEqual(new Set([TURN_LEFT, TURN_RIGHT]));
    expect(census.total('路口内').hits + census.total('路口-车道').hits, census.examples.join('\n')).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, offRoute: 0 });
  });
});
