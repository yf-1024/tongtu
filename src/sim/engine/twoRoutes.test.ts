import { describe, expect, it } from 'vitest';
import { planRemoveSegment } from '../../core/network/operations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { addRoad, v } from '../../core/testing/scenarios';
import { compileNetwork } from '../graph/testing';
import { Rerouter } from './routing/rerouter';
import { Simulation } from './Simulation';
import { checkInvariants, newReport, nodeAt, segmentBetween, sideRoutes } from './testing';

// 两条可选路线：W 出发去 E，直达路线 600 m，绕行路线 1000 m（经北侧两个折角）；以及 sideRoutes 的南北两条路线（testing.ts）。

describe('两条可选路线', () => {
  it('先走较快的路线；直达路线堵死后，部分车辆改走绕行路线', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(0, 0));
    addRoad(net, v(0, 0), v(600, 0));
    addRoad(net, v(600, 0), v(900, 0));
    addRoad(net, v(0, 0), v(0, 200));
    addRoad(net, v(0, 200), v(600, 200));
    addRoad(net, v(600, 200), v(600, 0));
    const { g } = compileNetwork(net);
    const west = nodeAt(net, v(-300, 0));
    const east = nodeAt(net, v(900, 0));
    const j1 = nodeAt(net, v(0, 0));
    const j2 = nodeAt(net, v(600, 0));
    const direct = segmentBetween(net, j1, j2);
    const detour = segmentBetween(net, nodeAt(net, v(0, 200)), nodeAt(net, v(600, 200)));

    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 21);
    const st = sim.engine;
    expect(st.gateways.count).toBe(2);
    const report = newReport();
    const usedDirect = new Set<number>();
    const usedDetour = new Set<number>();
    const run = (seconds: number) => {
      for (let k = 0; k < seconds * 10; k++) {
        // 每 3 秒一次 W → E 的出行
        if (k % 30 === 0) sim.addTrip(west, east);
        sim.step();
        checkInvariants(sim, report);
        for (let s = 0; s < st.store.highWater; s++) {
          if (st.store.alive[s] !== 1) continue;
          const e = st.store.edge[s]!;
          if (e >= g.laneEdgeCount) continue;
          if (g.edgeSegment[e] === direct) usedDirect.add(st.store.id[s]!);
          if (g.edgeSegment[e] === detour) usedDetour.add(st.store.id[s]!);
        }
      }
    };

    run(150);
    expect(usedDirect.size).toBeGreaterThan(30);
    expect(usedDetour.size).toBe(0);
    expect(sim.stats().completedTrips).toBeGreaterThan(5);

    // 在直达路线的东行车道中段放障碍
    for (let e = 0; e < g.laneEdgeCount; e++) {
      if (g.edgeSegment[e] === direct && g.edgeToNode[e] === j2) sim.setObstacle(e, g.edgeLength[e]! / 2);
    }
    usedDirect.clear();
    run(400);
    const s = sim.stats();
    console.log(
      `堵死后 400 s：经过绕行路线 ${usedDetour.size} 辆，经过直达路线 ${usedDirect.size} 辆；` +
        `超速 ${report.overSpeed} 次、最多 ${report.maxOverSpeed.toFixed(3)} m/s；完成 ${s.completedTrips}，重新寻路 ${s.reroutes}，走错车道 ${s.wrongLaneReroutes}，防重叠 ${s.antiOverlap}`,
    );
    expect(usedDetour.size).toBeGreaterThan(20);
    expect(s.antiOverlap).toBe(0);
    expect(report.overlaps).toBe(0);
    // 转弯连接边限速更低：车辆提前减速，进入时不超速
    expect(report.overSpeed).toBe(0);
  });

  /** W → E 每 interval 秒一次出行，运行 seconds 秒；返回经过北侧、南侧路线中段的车辆数。 */
  function runSides(northY: number, southY: number, seconds: number, interval: number) {
    const r = sideRoutes(northY, southY);
    const sim = new Simulation(r.g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 33);
    const st = sim.engine;
    const report = newReport();
    const north = new Set<number>();
    const south = new Set<number>();
    for (let k = 0; k < seconds * 10; k++) {
      if (k % (interval * 10) === 0) sim.addTrip(r.west, r.east);
      sim.step();
      if (k % 10 === 0) checkInvariants(sim, report);
      for (let s = 0; s < st.store.highWater; s++) {
        if (st.store.alive[s] !== 1) continue;
        const e = st.store.edge[s]!;
        if (e >= r.g.laneEdgeCount) continue;
        if (r.g.edgeSegment[e] === r.north) north.add(st.store.id[s]!);
        if (r.g.edgeSegment[e] === r.south) south.add(st.store.id[s]!);
      }
    }
    expect(report.overlaps).toBe(0);
    return { north: north.size, south: south.size, completed: sim.stats().completedTrips };
  }

  it('两条代价相同的对称路线：没有拥堵时也分着走，各占 25%–75%', () => {
    // 每 4 秒一辆，远低于通行能力，路上不拥堵，分流只来自每辆车按路段随机的代价系数
    const r = runSides(200, 200, 600, 4);
    const total = r.north + r.south;
    console.log(`对称路线：北 ${r.north} 辆、南 ${r.south} 辆，完成 ${r.completed}`);
    expect(total).toBeGreaterThan(120);
    // 对称时期望各 50%；约 140 辆的标准差约 4.3%，25%–75% 超过 5 个标准差，不会因随机种子偶然失败
    expect(r.north / total).toBeGreaterThan(0.25);
    expect(r.north / total).toBeLessThan(0.75);
  });

  it('南侧路线短 40%：所有车都走南侧', () => {
    const r = runSides(600, 240, 400, 4);
    expect(r.south).toBeGreaterThan(80);
    expect(r.north).toBe(0);
  });

  it('出入口被挡住时：跳过寻路的前提成立，即用记下的种子重新寻路得到同一个下一有向路段', () => {
    const r = sideRoutes(200, 200);
    const sim = new Simulation(r.g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 7);
    const st = sim.engine;
    const gw = st.gateways;
    const i = gw.byNode.get(r.west)!;
    const src = gw.outDs[i]!;
    const goal = gw.inDs[gw.byNode.get(r.east)!]!;
    // 找出北、南两条路线在 J1 之后的第一个有向路段
    const firstAfterJ1 = (seg: number): number => {
      for (let seed = 0; seed < 1000; seed++) {
        st.search.search(src, goal, st.edgeStats.dsTime, seed, -1);
        if (st.rg.dsSegment[st.search.path[2]!] === seg) return st.search.path[1]!;
      }
      throw new Error('没有找到');
    };
    const northDs = firstAfterJ1(r.north);
    const southDs = firstAfterJ1(r.south);
    expect(northDs).not.toBe(southDs);
    // 只能去南侧路线的驶出车道放障碍：去南侧的出行被挡住，去北侧的不受影响
    let blockedLanes = 0;
    for (let k = gw.outLaneStart[i]!; k < gw.outLaneStart[i + 1]!; k++) {
      const l = gw.outLanes[k]!;
      if (st.nav.laneReaches(l, southDs) && !st.nav.laneReaches(l, northDs)) {
        sim.setObstacle(l, 5);
        blockedLanes++;
      }
    }
    expect(blockedLanes).toBeGreaterThan(0);

    const blocked = st.blockedSpawns;
    let skips = 0;
    let lastSeed: number | null = null;
    for (let k = 0; k < 3000; k++) {
      if (k % 20 === 0) sim.addTrip(r.west, r.east);
      sim.step();
      if (blocked.dest[i]! < 0) {
        lastSeed = null;
        continue;
      }
      // 同一次出行重试时种子不变
      if (lastSeed !== null) expect(blocked.seed[i]).toBe(lastSeed);
      lastSeed = blocked.seed[i]!;
      if (blocked.version[i] !== st.edgeStats.version) continue;
      expect(st.search.search(src, gw.inDs[blocked.dest[i]!]!, st.edgeStats.dsTime, blocked.seed[i]!, -1)).toBe(true);
      expect(st.search.path[1]).toBe(blocked.nextDs[i]);
      skips++;
    }
    expect(skips).toBeGreaterThan(100);
  });

  it('修改路网使有向路段重新编号后，通行时间不变时每辆车重新寻路得到同样的路线', () => {
    // 先修一条不相连的路（路段 id 最小），之后拆掉它：其余有向路段的编号都会变
    let far = -1;
    const r = sideRoutes(200, 200, (net) => {
      addRoad(net, v(0, 1000), v(500, 1000));
      far = segmentBetween(net, nodeAt(net, v(0, 1000)), nodeAt(net, v(500, 1000)));
    });
    const sim = new Simulation(r.g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 11);
    for (let k = 0; k < 1200; k++) {
      if (k % 30 === 0) sim.addTrip(r.west, r.east);
      sim.step();
    }
    /** 每辆车从当前位置重新寻路，返回 车辆编号 → 路线经过的（路段 id, 方向）。 */
    const reroute = (): Map<number, string> => {
      const st = sim.engine;
      const out = new Map<number, string>();
      for (let s = 0; s < st.store.highWater; s++) {
        if (st.store.alive[s] !== 1) continue;
        st.routeBudget = 1e9;
        expect(new Rerouter(st).routeVehicle(s)).toBe(true);
        const route: string[] = [];
        for (let i = 0; i < st.store.routeLength[s]!; i++) {
          const d = st.pool.get(st.store.routeStart[s]!, i);
          route.push(`${st.rg.dsSegment[d]}:${st.rg.dsDirection[d]}`);
        }
        out.set(st.store.id[s]!, route.join(' '));
      }
      return out;
    };
    const before = reroute();
    expect(before.size).toBeGreaterThan(10);
    const indexByKey = (): Map<string, number> => {
      const rg = sim.engine.rg;
      return new Map(Array.from(rg.dsSegment, (seg, d) => [`${seg}:${rg.dsDirection[d]}`, d]));
    };
    const indexBefore = indexByKey();

    const rm = planRemoveSegment(r.net, far);
    if (!rm.ok) throw new Error(rm.errors.join('；'));
    r.net.applyChangeset(rm.changeset, 'forward');
    sim.setGraph(compileNetwork(r.net).g);
    // 前提：留下的有向路段都换了编号
    const indexAfter = indexByKey();
    expect(indexAfter.size).toBe(indexBefore.size - 2);
    for (const [key, d] of indexAfter) expect(indexBefore.get(key)).not.toBe(d);

    const after = reroute();
    expect(after).toEqual(before);
  });
});
