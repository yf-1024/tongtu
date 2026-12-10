import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { EDGE_CONNECTION, RULE_TURN, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT } from '../../graph/types';
import { Simulation } from '../Simulation';
import { OverlapCensus } from '../testing';

// 主辅路进出口（docs/modules/junction-settings.md"主辅路进出口"）：开口节点上从一幅横移到相邻一幅的连接边按转向让直行车，车辆会走开口。

describe('主辅路进出口：车道图和模拟', () => {
  const { net, g } = compileScenario('sideRoadOpening');
  const openings = net.nodeIds().filter((id) => net.getNode(id)!.sideOpening);
  const at = (x: number, y: number) => net.nodeIds().find((id) => net.getNode(id)!.position.x === x && net.getNode(id)!.position.y === y)!;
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

  it('5 分钟里四个开口都有车横移，不出现不可达和丢车，车身不相交、不卡死', () => {
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true, pedestrians: false }, 1);
    const census = new OverlapCensus();
    const store = sim.engine.store;
    const side = new Set<number>(openings.flatMap((n) => edgesAt(n, [TURN_LEFT, TURN_RIGHT])));
    const used = new Map<number, Set<number>>();
    // 寻路不一定主动选进出口：北、南两侧的出口和入口各放车直接驶入开口的横移连接边，再按各自能到的出入口驶出
    const target = new Map<number, number>();
    for (const n of openings) {
      const x = net.getNode(n)!.position.x;
      target.set(edgesAt(n, [TURN_LEFT, TURN_RIGHT])[0]!, at(x > -100 && x < 200 ? -500 : 600, 0));
    }
    for (let k = 1; k <= 3000; k++) {
      if (k % 150 === 0) for (const [e, dest] of target) expect(sim.insertVehicle(e, 0.5, 8, dest)).toBeGreaterThanOrEqual(0);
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
    // 四个开口（两侧各一个出口、一个入口）都有车走，不出现不可达和丢车
    expect(new Set(used.keys())).toEqual(side);
    expect(s.unroutable).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(census.total('路口内').hits + census.total('路口-车道').hits, census.examples.join('\n')).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, offRoute: 0 });
  });

  it('5 分钟随机车流下车身不相交、不卡死、不丢车', () => {
    const sim = new Simulation(g, { demandPerMinute: 120, debugInvariants: true, pedestrians: false }, 1);
    const census = new OverlapCensus();
    for (let k = 1; k <= 3000; k++) {
      sim.step();
      if (k % 5 === 0) census.update(sim);
    }
    const s = sim.stats();
    expect(s.unroutable).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(census.total('路口内').hits + census.total('路口-车道').hits, census.examples.join('\n')).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, offRoute: 0 });
  });
});

describe('主辅路进出口：下游堵住时直行车跟着前车开进开口（#419）', () => {
  const { net, g } = compileScenario('sideRoadOpening');
  const openings = net.nodeIds().filter((id) => net.getNode(id)!.sideOpening);
  const at = (x: number, y: number) => net.nodeIds().find((id) => net.getNode(id)!.position.x === x && net.getNode(id)!.position.y === y)!;
  const dests = [at(-500, 0), at(600, 0)];

  it('每个开口的直行连接上都有排队停下的车，不在停止线前空等出口空位', () => {
    for (const node of openings) {
      const straights: number[] = [];
      for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
        if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeFromNode[e] === node && g.edgeTurn[e] === TURN_STRAIGHT) straights.push(e);
      }
      expect(straights.length).toBeGreaterThan(0);
      const sim = new Simulation(g, { demandPerMinute: 0, pedestrians: false }, 1);
      const store = sim.engine.store;
      // 每条直行连接的出口车道离入口 15 m 处放静止障碍，进口车道上每隔一段放一辆车
      for (const e of straights) sim.setObstacle(g.edgeOutLane[e]!, 15);
      let queuedInside = 0;
      for (let k = 1; k <= 1200; k++) {
        if (k % 20 === 0) {
          for (const e of straights) {
            const lane = g.edgeInLane[e]!;
            // 只有一个方向的出入口走得通
            for (const dest of dests) if (sim.insertVehicle(lane, Math.max(1, g.edgeLength[lane]! - 5), 5, dest) >= 0) break;
          }
        }
        sim.step();
      }
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] === 1 && straights.includes(store.edge[v]!) && store.v[v]! < 0.5) queuedInside++;
      }
      expect(queuedInside, `节点 ${node}`).toBeGreaterThan(0);
    }
  });
});

describe('主辅路进出口：带变速车道的车道图和模拟', () => {
  const { net, g } = compileScenario('sideRoadLanes');
  const at = (x: number, y: number) => net.nodeIds().find((id) => Math.abs(net.getNode(id)!.position.x - x) < 0.5 && Math.abs(net.getNode(id)!.position.y - y) < 0.5)!;
  const sideEdge = (node: number): number => {
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeFromNode[e] === node && (g.edgeTurn[e] === TURN_LEFT || g.edgeTurn[e] === TURN_RIGHT)) return e;
    }
    throw new Error(`节点 ${node} 没有横移连接边`);
  };
  // 南侧车辆向东：入口 x = −600、出口 x = 1100；北侧车辆向西：出口 x = −1100、入口 x = 600。
  // 寻路不会主动选进出口，出口在主路最外侧车道上放车、入口直接放在横移连接边上，让它们必须横移。
  const exits = [
    { name: '南侧出口', node: at(1100, 0), dest: at(1300, -250) },
    { name: '北侧出口', node: at(-1100, 0), dest: at(-1300, 250) },
  ].map((o) => {
    let decel = -1;
    for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeAux[e] === 1 && g.edgeToNode[e] === o.node) decel = e;
    let main = -1;
    for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === g.edgeSegment[decel] && (g.edgeRight[e] === decel || g.edgeLeft[e] === decel)) main = e;
    expect(decel).toBeGreaterThanOrEqual(0);
    expect(main).toBeGreaterThanOrEqual(0);
    return { ...o, decel, main, side: sideEdge(o.node) };
  });
  const entries = [
    { name: '南侧入口', node: at(-600, 0), dest: at(1500, 0) },
    { name: '北侧入口', node: at(600, 0), dest: at(-1500, 0) },
  ].map((o) => ({ ...o, side: sideEdge(o.node) }));

  it('车道图：四个开口各有一条横移连接边，变速车道的实线区不早于变道窗口起点', () => {
    for (const o of [...exits, ...entries]) expect(g.edgeKind[o.side]).toBe(EDGE_CONNECTION);
    for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeAux[e] === 1) expect(g.edgeSolidStart[e]!).toBeGreaterThanOrEqual(g.edgeChangeFrom[e]!);
  });

  it('5 分钟里两侧的出口、入口都有车走，不出现不可达和丢车，附加车道上没有等并线的停车', () => {
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true, pedestrians: false }, 1);
    const census = new OverlapCensus();
    const store = sim.engine.store;
    const st = sim.engine;
    const used = new Set<number>();
    const sides = new Set([...exits, ...entries].map((o) => o.side));
    // 附加车道（新增车道、减速车道）上本车道前车远、车速接近 0 的车·步：等并线
    let mergeStops = 0;
    for (let k = 1; k <= 3000; k++) {
      if (k % 300 === 0) for (const o of entries) expect(sim.insertVehicle(o.side, 0.5, 8, o.dest), o.name).toBeGreaterThanOrEqual(0);
      if (k % 300 === 100) for (const o of exits) expect(sim.insertVehicle(o.main, 2, 8, o.dest), o.name).toBeGreaterThanOrEqual(0);
      sim.step();
      if (k % 5 === 0) census.update(sim);
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] !== 1) continue;
        if (sides.has(store.edge[v]!)) used.add(store.edge[v]!);
        if (store.v[v]! >= 1) continue;
        const e = store.edge[v]!;
        if (e >= g.laneEdgeCount || g.edgeAux[e] !== 1) continue;
        st.leader.find(v, e, store.s[v]!, store.cursor[v]!, st.leaderRange(v), store.ahead[v]!);
        if (st.leader.gap > st.config.idmMinGap + 6 && store.acc[v]! < 0.5) mergeStops++;
      }
    }
    expect(used).toEqual(sides);
    expect(mergeStops).toBe(0);
    const s = sim.stats();
    expect(s.unroutable).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(census.total('路口内').hits + census.total('路口-车道').hits, census.examples.join('\n')).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, offRoute: 0 });
  });

  for (const o of exits) {
    it(`${o.name}：主路上要出口的车在粗虚线段换进减速车道，再经开口驶出：承诺驶入路口不算错过变道窗口`, () => {
      const sim = new Simulation(g, { demandPerMinute: 0, pedestrians: false }, 1);
      const store = sim.engine.store;
      const id = sim.insertVehicle(o.main, 2, 20, o.dest);
      expect(id).toBeGreaterThanOrEqual(0);
      let onDecel = false;
      let throughExit = false;
      for (let k = 0; k < 400 && !throughExit; k++) {
        sim.step();
        onDecel ||= store.edge[id] === o.decel;
        throughExit = store.alive[id] === 1 && store.edge[id] === o.side;
      }
      expect(onDecel).toBe(true);
      expect(throughExit).toBe(true);
    });
  }

  for (const o of exits) {
    it(`${o.name}：进新增车道的车在可跨越虚线段并入辅路原车道，不在车道末端停等`, () => {
      const sim = new Simulation(g, { demandPerMinute: 0, pedestrians: false }, 1);
      const store = sim.engine.store;
      const lane = g.edgeOutLane[o.side]!;
      expect(g.edgeAux[lane]).toBe(1);
      const id = sim.insertVehicle(lane, 2, 8, o.dest);
      expect(id).toBeGreaterThanOrEqual(0);
      let merged = false;
      let minSpeed = Infinity;
      for (let k = 0; k < 600 && store.alive[id] === 1 && !merged; k++) {
        sim.step();
        const e = store.edge[id]!;
        if (e < g.laneEdgeCount && g.edgeAux[e] === 0 && g.edgeSegment[e] === g.edgeSegment[lane]) merged = true;
        if (k > 20) minSpeed = Math.min(minSpeed, store.v[id]!);
      }
      expect(merged).toBe(true);
      expect(minSpeed).toBeGreaterThan(1);
    });
  }
});

describe('主辅路进出口：加长开口（分隔带窄、没有变速车道，#387）', () => {
  const { net, g } = compileScenario('sideRoadMedian20');
  const at = (x: number) => net.nodeIds().find((id) => Math.abs(net.getNode(id)!.position.x - x) < 0.5)!;
  const exits = [at(1100), at(-1100)];
  const entries = [at(-600), at(600)];
  const lateral = (node: number) => {
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeFromNode[e] === node && (g.edgeTurn[e] === TURN_LEFT || g.edgeTurn[e] === TURN_RIGHT)) return e;
    }
    throw new Error(`节点 ${node} 没有横移连接边`);
  };
  /** 横移连接边与辅路直行连接边交叉时，优先的一方是不是横移的。 */
  const lateralWins = (node: number): boolean[] => {
    const e = lateral(node);
    const out: boolean[] = [];
    for (let k = g.edgeConflictStart[e]!; k < g.edgeConflictStart[e + 1]!; k++) {
      const c = g.edgeConflicts[k]!;
      const other = g.conflictA[c] === e ? g.conflictB[c]! : g.conflictA[c]!;
      if (g.edgeTurn[other] !== TURN_STRAIGHT) continue;
      out.push((g.conflictWinner[c] === 0 ? g.conflictA[c] : g.conflictB[c]) === e);
    }
    return out;
  };

  it('出口：辅路直行车让驶出的车；入口：驶入主路的车让主路直行车', () => {
    for (const n of exits) {
      const r = lateralWins(n);
      expect(r.length).toBeGreaterThan(0);
      expect(r.every(Boolean)).toBe(true);
    }
    for (const n of entries) {
      const r = lateralWins(n);
      expect(r.length).toBeGreaterThan(0);
      expect(r.some(Boolean)).toBe(false);
    }
  });

  it('5 分钟里四个开口都有车横移，不丢车、车身不相交、不卡死', () => {
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true, pedestrians: false }, 1);
    const census = new OverlapCensus();
    const store = sim.engine.store;
    const nodeAt = (x: number, y: number) => net.nodeIds().find((id) => Math.abs(net.getNode(id)!.position.x - x) < 0.5 && Math.abs(net.getNode(id)!.position.y - y) < 0.5)!;
    const dests = [[exits[0]!, nodeAt(1300, -250)], [exits[1]!, nodeAt(-1300, 250)], [entries[0]!, nodeAt(1500, 0)], [entries[1]!, nodeAt(-1500, 0)]] as const;
    const sides = new Map<number, number>(dests.map(([n, d]) => [lateral(n), d]));
    const used = new Set<number>();
    for (let k = 1; k <= 3000; k++) {
      if (k % 150 === 0) for (const [e, dest] of sides) expect(sim.insertVehicle(e, 0.5, 8, dest)).toBeGreaterThanOrEqual(0);
      sim.step();
      if (k % 5 === 0) census.update(sim);
      for (let v = 0; v < store.highWater; v++) if (store.alive[v] === 1 && sides.has(store.edge[v]!)) used.add(store.edge[v]!);
    }
    const s = sim.stats();
    expect(used).toEqual(new Set(sides.keys()));
    expect(s.lostVehicles).toBe(0);
    expect(census.total('路口内').hits + census.total('路口-车道').hits, census.examples.join('\n')).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
  });
});
