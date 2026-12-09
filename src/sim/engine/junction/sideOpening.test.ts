import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { EDGE_CONNECTION, EDGE_LANE, RULE_TURN, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT } from '../../graph/types';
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

  it('每个开口有一条横移连接边；与直行路径相交时让直行，驶入新增车道的不相交', () => {
    expect(openings).toHaveLength(4);
    let crossed = 0;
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
      if (yields > 0) {
        crossed++;
        continue;
      }
      // 出口从最外侧主路车道转进开口旁新增的辅路车道，路径不穿过任何直行车流，路口里不用让行；
      // 新增车道满宽接开口，汇入辅路时按加速车道处理
      expect(g.edgeAux[g.edgeOutLane[e]!]).toBe(1);
    }
    expect(crossed).toBeGreaterThan(0);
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

describe('主辅路进出口：带变速车道的车道图和模拟', () => {
  const { net, g } = compileScenario('sideRoadLanes');
  const openings = net.nodeIds().filter((id) => net.getNode(id)!.sideOpening && net.getNode(id)!.segments.some((s) => net.getSegment(s)!.auxLanes));
  const sideEdges = (node: number): number[] => {
    const out: number[] = [];
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeFromNode[e] === node && (g.edgeTurn[e] === TURN_LEFT || g.edgeTurn[e] === TURN_RIGHT)) out.push(e);
    }
    return out;
  };
  const at = (x: number, y: number) => net.nodeIds().find((id) => net.getNode(id)!.position.x === x && net.getNode(id)!.position.y === y)!;
  const entry = openings.find((n) => net.getNode(n)!.position.x < 0)!;
  const exit = openings.find((n) => net.getNode(n)!.position.x > 0)!;
  const side = new Map<number, number>(openings.map((n) => [n, sideEdges(n)[0]!]));
  const decel = (() => {
    for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeAux[e] === 1 && g.edgeToNode[e] === exit) return e;
    throw new Error('找不到出口的减速车道');
  })();
  const mainEast = (() => {
    for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === g.edgeSegment[decel] && (g.edgeRight[e] === decel || g.edgeLeft[e] === decel)) return e;
    throw new Error('找不到减速车道旁的主路车道');
  })();
  const east = at(900, 0);
  const southEast = at(700, -250);

  it('车道图：每个带变速车道的开口有一条横移连接边，变速车道的实线区不早于变道窗口起点', () => {
    for (const node of openings) expect(sideEdges(node)).toHaveLength(1);
    for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeAux[e] === 1) expect(g.edgeSolidStart[e]!).toBeGreaterThanOrEqual(g.edgeChangeFrom[e]!);
  });

  it('5 分钟里南侧入口、出口都有车走，不出现不可达和丢车', () => {
    const sim = new Simulation(g, { demandPerMinute: 120, debugInvariants: true, pedestrians: false }, 1);
    const census = new OverlapCensus();
    const store = sim.engine.store;
    const st = sim.engine;
    const used = new Set<number>();
    // 附加车道（新增车道、减速车道）上本车道前车远、车速接近 0 的车·步：等并线
    let mergeStops = 0;
    // 辅路一直通到东端、路口也能转弯，寻路不会主动选进出口：在开口处放车，让它们必须横移。
    // 入口（x = −450）直接放在入口连接上，驶入后只能在粗虚线段汇入主路；
    // 出口（x = 450）放在减速车道旁的主路最外侧车道上，去东南出入口的车要在下一个路口右转，只能经减速车道驶出。
    // 主路最外侧车道上的车要去东南出入口：按再下一个转向，目标车道是减速车道，不是直行。
    // 减速车道和直行分属不同的车道边（变速车道把它俩拆开了），openingDs 要按同一条上游有向路段合起来认。
    // 新增车道在开口下游，车道的另一端又切了一刀，转向在再下一条有向路段上：先沿新增车道汇进辅路，再按辅路到路口。
    const sideLane = g.edgeOutLane[side.get(exit)!]!;
    const ds16 = sim.engine.rg.edgeDs[sideLane]!;
    // 新增车道满宽接开口，之后汇入辅路（右侧相邻车道），沿辅路零长度直连到下一个路口
    let toJunction = g.edgeRight[sideLane]!;
    for (let i = 0; i < 4; i++) {
      const k = g.succStart[toJunction]!;
      if (g.succStart[toJunction + 1]! - k !== 1) break;
      const n = g.succ[k]!;
      if (g.edgeKind[n] !== EDGE_LANE) break;
      toJunction = n;
    }
    const ds17 = sim.engine.rg.edgeDs[toJunction]!;
    const dsSouth = (() => {
      // 辅路汇入后那一段的辅路车道在下一个路口右转向南
      const seg = g.edgeSegment[toJunction];
      for (let e = 0; e < g.laneEdgeCount; e++) {
        if (g.edgeSegment[e] !== seg) continue;
        for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
          const n = g.succ[k]!;
          if (n >= g.laneEdgeCount && g.edgeTurn[n] === TURN_RIGHT) return sim.engine.rg.edgeDs[g.edgeOutLane[n]!]!;
        }
      }
      return -1;
    })();
    expect(dsSouth).toBeGreaterThanOrEqual(0);
    expect(sim.engine.nav.targetNeed(mainEast, ds16, ds17, dsSouth)).toBe(1);
    // 新增车道的车道边在路段中间渐变结束、没有后继：从它出发的寻路要按并线方向找到路线，否则车辆在新增车道上重新寻路时会被当作不可达移除
    expect(st.search.search(ds16, st.gateways.inDs[st.gateways.byNode.get(east)!]!, st.edgeStats, 1, sideLane, 0)).toBe(true);
    for (let k = 1; k <= 3000; k++) {
      if (k % 300 === 0) expect(sim.insertVehicle(side.get(entry)!, 0.5, 8, east)).toBeGreaterThanOrEqual(0);
      if (k % 300 === 100) expect(sim.insertVehicle(mainEast, 2, 8, southEast)).toBeGreaterThanOrEqual(0);
      sim.step();
      if (k % 5 === 0) census.update(sim);
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] !== 1) continue;
        if (store.edge[v] === side.get(entry)) used.add(entry);
        if (store.edge[v] === side.get(exit)) used.add(exit);
        if (store.v[v]! >= 1) continue;
        const e = store.edge[v]!;
        if (e >= g.laneEdgeCount || g.edgeAux[e] !== 1) continue;
        st.leader.find(v, e, store.s[v]!, store.cursor[v]!, st.leaderRange(v), store.ahead[v]!);
        if (st.leader.gap > st.config.idmMinGap + 6 && store.acc[v]! < 0.5) mergeStops++;
      }
    }
    // 南侧的入口和出口都有车走
    expect(used).toEqual(new Set([entry, exit]));
    expect(mergeStops).toBe(0);
    const s = sim.stats();
    expect(s.unroutable).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(census.total('路口内').hits + census.total('路口-车道').hits, census.examples.join('\n')).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, offRoute: 0 });
  });

  it('高速主路上要出口的车也能在粗虚线段换进减速车道：承诺驶入路口不算错过变道窗口', () => {
    const sim = new Simulation(g, { demandPerMinute: 0, pedestrians: false }, 1);
    const store = sim.engine.store;
    const id = sim.insertVehicle(mainEast, 2, 20, southEast);
    expect(id).toBeGreaterThanOrEqual(0);
    let onDecel = false;
    let throughExit = false;
    for (let k = 0; k < 400 && !throughExit; k++) {
      sim.step();
      onDecel ||= store.edge[id] === decel;
      throughExit = store.alive[id] === 1 && store.edge[id] === side.get(exit);
    }
    expect(onDecel).toBe(true);
    expect(throughExit).toBe(true);
  });
});
