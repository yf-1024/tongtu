import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork } from '../graph/testing';
import { DIR_FORWARD, EDGE_CONNECTION, TURN_UTURN } from '../graph/types';
import { windowEnd } from './navigator';
import { Simulation } from './Simulation';
import { nodeAt } from './testing';
import { FLAG_MANDATORY } from './vehicles';

// 前瞻穿过 2 条臂的折角节点、接缝下游紧接收掉的车道时上游提前并线（M5-P24，docs/modules/lane-change.md）。

describe('前瞻穿过折角节点', () => {
  // 向东 600 m 后在原点折向东北约 30°，再走约 210 m 到南北向道路的丁字路口
  function cornerNet(): RoadNetwork {
    const net = new RoadNetwork();
    addRoad(net, v(-600, 0), v(0, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, 0), v(182, 105), { cs: 'arterial-3board-6' });
    addRoad(net, v(182, -300), v(182, 400), { cs: 'arterial-3board-6' });
    return net;
  }

  it('折角上游的车按到路口变道窗口终点的整段距离强制变道', () => {
    const net = cornerNet();
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0, autoSignals: false }, 1);
    const st = sim.engine;
    // 西边一段向东的最右车道，路线在丁字路口左转向北
    const west = net.segmentIds().find((id) => net.getNode(net.getSegment(id)!.start)!.position.x === -600)!;
    let e = -1;
    for (let k = 0; k < g.laneEdgeCount; k++) {
      if (g.edgeSegment[k] === west && g.edgeDirection[k] === DIR_FORWARD && g.edgeRight[k] === -1) e = k;
    }
    expect(e).toBeGreaterThanOrEqual(0);
    // 折角处是连接边，本车道只有一条非掉头连接
    const conns: number[] = [];
    for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
      const n = g.succ[k]!;
      expect(g.edgeKind[n]).toBe(EDGE_CONNECTION);
      if (g.edgeTurn[n] !== TURN_UTURN) conns.push(n);
    }
    expect(conns.length).toBe(1);
    expect(st.nav.hasJunctionAhead(e)).toBe(true);
    const s = 300;
    const slot = sim.insertVehicle(e, s, 10, nodeAt(net, v(182, 400)));
    expect(st.nav.lookaheadJunction(slot, e, s, st.store.cursor[slot]!)).toBe(true);
    const need = st.nav.aheadNeed;
    expect(need).toBeLessThan(0);
    const a = g.edgeOutLane[conns[0]!]!;
    let t = a;
    for (let i = 0; i < -need; i++) t = g.edgeLeft[t]!;
    const end = Math.min(windowEnd(g, a), (windowEnd(g, t) * g.edgeLength[a]!) / g.edgeLength[t]!);
    expect(st.nav.aheadDeadline).toBeCloseTo(g.edgeLength[e]! + g.edgeLength[conns[0]!]! - s + end, 9);
  });
});

describe('接缝下游收掉车道时上游提前并线', () => {
  /**
   * 主干路（每向 3 车道）在原点中心对齐接次干路（每向 2 车道），东行最外侧车道在渐变段末端收掉；渐变段画在 x 从 −d 到 0 的一段里，
   * x = −d 处是接缝。d 比强制变道的起点（跨 1 条车道 160 m）短，只看本车道边时车过了接缝才开始并线。
   */
  function seamDropNet(d: number, cs: string): RoadNetwork {
    const net = new RoadNetwork();
    addRoad(net, v(-500, 0), v(-d, 0), { cs, mergeSeams: false });
    addRoad(net, v(-d, 0), v(0, 0), { cs, mergeSeams: false });
    addRoad(net, v(0, 0), v(300, 0), { cs: 'collector-4', mergeSeams: false });
    return net;
  }

  it('接缝上游通向收掉车道的车在接缝前就进入强制并线', () => {
    const net = seamDropNet(120, 'arterial-3board-6');
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    // 上游车道边：唯一的零长度直连后继有车道尽头
    let up = -1;
    for (let e = 0; e < g.laneEdgeCount; e++) {
      const k = g.succStart[e]!;
      if (g.succStart[e + 1]! - k === 1 && g.edgeLaneEnd[g.succ[k]!] !== Infinity && g.edgeLaneEnd[e] === Infinity) up = e;
    }
    expect(up).toBeGreaterThanOrEqual(0);
    const down = g.succ[g.succStart[up]!]!;
    // 离车道尽头 150 m（在上游车道边上，还没到接缝）
    const s = g.edgeLength[up]! + g.edgeLaneEnd[down]! - 150;
    expect(s).toBeLessThan(g.edgeLength[up]!);
    const slot = sim.insertVehicle(up, s, 10, nodeAt(net, v(300, 0)));
    sim.step();
    const st = sim.engine;
    expect(st.store.edge[slot] !== up || (st.store.flags[slot]! & FLAG_MANDATORY) !== 0).toBe(true);
  });

  // 3 车道接 2 车道（50 km/h）、接缝 d = 120，种子 1～3（每分钟 60 次、10 分钟）：自由变道换进收掉车道前，驶入 108 辆、停着 133 车·步；之后都是 0
  it('每分钟 60 次：驶入收掉车道的车和停着的车都明显减少', () => {
    const { g } = compileNetwork(seamDropNet(120, 'arterial-3board-6'));
    let entered = 0;
    let stopped = 0;
    for (const seed of [1, 2, 3]) {
      const sim = new Simulation(g, { demandPerMinute: 60, debugInvariants: true }, seed);
      const st = sim.engine;
      const seen = new Set<number>();
      for (let k = 0; k < 6000; k++) {
        sim.step();
        for (let x = 0; x < st.store.highWater; x++) {
          const e = st.store.edge[x]!;
          if (st.store.alive[x] !== 1 || e >= g.laneEdgeCount || g.edgeLaneEnd[e] === Infinity) continue;
          seen.add(st.store.id[x]!);
          if (st.store.v[x]! < 0.5) stopped++;
        }
      }
      entered += seen.size;
      expect(sim.stats().laneEndRuns).toBe(0);
      expect(sim.invariants).toMatchObject({ overlaps: 0, laneEndCrossed: 0, negativeSpeed: 0 });
    }
    console.log(`接缝下游收车道：驶入收掉车道 ${entered} 辆，停着 ${stopped} 车·步`);
    expect(entered).toBeLessThan(120);
    expect(stopped).toBeLessThan(40);
  });
});
