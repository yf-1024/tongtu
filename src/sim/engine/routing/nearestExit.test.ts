import { describe, expect, it } from 'vitest';
import type { ScenarioName } from '../../../core/testing/scenarios';
import { ACCEPT } from '../../../core/testing/tier';
import { compileScenario } from '../../graph/testing';
import { STEP_SECONDS } from '../config';
import { Arrivals, addRamp, compileNetwork, laneEdge, mainNode, mainline } from '../ramp/testing';
import { Simulation } from '../Simulation';

// 错过出口的车改去能到的出入口（docs/modules/routing.md"终点不可达"）。

describe('错过出口改去能到的出入口', () => {
  it('单幅快速路上错过第二个出口的车：随机换的终点在身后时改去下游的主线终点，不移除', () => {
    // 主线 3000 m，x = 800 处出口 X1、x = 1800 处出口 X2，x = 2500 处一个入口；X2 之后只通向主线终点。
    // 入口把主线切开：错过 X2 的车所在路段不直通主线终点，"所在路段直通一个出入口"那一步用不上
    const net = mainline(3000);
    const x1 = addRamp(net, 'exit', 800, { x: 1050, y: -150 });
    const x2 = addRamp(net, 'exit', 1800, { x: 2050, y: -150 });
    addRamp(net, 'entry', 2500, { x: 2250, y: -150 });
    const { g } = compileNetwork(net);
    const start = mainNode(net, 0);
    const end = mainNode(net, 3000);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 5);
    const st = sim.engine;
    const gw = st.gateways;
    const startGw = gw.byNode.get(start)!;
    const endGw = gw.byNode.get(end)!;
    const x1Gw = gw.byNode.get(x1.far)!;
    const x2Gw = gw.byNode.get(x2.far)!;
    const arrivals = new Arrivals(
      [
        { origin: start, dest: end, perHour: 1800 },
        { origin: start, dest: x1.far, perHour: 300 },
        { origin: start, dest: x2.far, perHour: 300 },
      ],
      17,
    );
    // 让一部分去 X2 的车错过出口：放在 X2 减速车道所在路段的最左车道上、离分流点 60 m，来不及换三次车道
    const aux = x2.auxSegments[x2.auxSegments.length - 1]!;
    const left = laneEdge(g, aux, 0);
    const placeAt = g.edgeLength[left]! - 60;
    const forced = new Set<number>();
    const lastDest = new Map<number, number>();
    const newDestAfterX2 = new Map<number, number>();
    for (let k = 0; k < 4000; k++) {
      arrivals.step(sim, STEP_SECONDS);
      if (k % 100 === 0 && k < 3000) {
        let free = true;
        for (let v = 0; v < st.store.highWater && free; v++) {
          if (st.store.alive[v] === 1 && st.store.edge[v] === left && Math.abs(st.store.s[v]! - placeAt) < 80) free = false;
        }
        if (free) {
          const slot = sim.insertVehicle(left, placeAt, null, x2.far);
          expect(slot).toBeGreaterThanOrEqual(0);
          st.store.origin[slot] = startGw;
          forced.add(st.store.id[slot]!);
        }
      }
      sim.step();
      for (let v = 0; v < st.store.highWater; v++) {
        if (st.store.alive[v] !== 1) continue;
        const id = st.store.id[v]!;
        const d = st.store.dest[v]!;
        const prev = lastDest.get(id);
        if (prev === x2Gw && d !== x2Gw) newDestAfterX2.set(id, d);
        lastDest.set(id, d);
      }
    }
    const s = sim.stats();
    console.log(
      `错过 X2：放了 ${forced.size} 辆，换终点 ${newDestAfterX2.size} 辆，其中改去能到的出入口 ${s.nearestExitReroutes} 次；完成 ${s.completedTrips}，不可达 ${s.unroutable}`,
    );
    expect(forced.size).toBeGreaterThan(15);
    // 前提：确实有车错过 X2，且随机换的终点（X1）到不了、走到了新的一步
    expect(newDestAfterX2.size).toBeGreaterThan(10);
    expect(s.nearestExitReroutes).toBeGreaterThan(0);
    expect(s.unroutable).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(s.invariantViolations).toBe(0);
    // 错过 X2 的车都改去主线终点（X1 在身后，出发地没有驶入车道）
    for (const d of newDestAfterX2.values()) expect(d).toBe(endGw);
    // 这些车都从主线终点离开：跑完时已不在路网上，最后的终点是主线终点
    for (const id of newDestAfterX2.keys()) {
      let alive = false;
      for (let v = 0; v < st.store.highWater; v++) if (st.store.alive[v] === 1 && st.store.id[v] === id) alive = true;
      expect(alive).toBe(false);
      expect(lastDest.get(id)).toBe(endGw);
    }
    expect(x1Gw).not.toBe(endGw);
  });

  /** 场景 name 每分钟 300 次出行跑 10 分钟，信号自动装灯和关掉各一次。 */
  function play(name: ScenarioName, seed: number): void {
    const { g } = compileScenario(name);
    for (const autoSignals of [false, true]) {
      const sim = new Simulation(g, { demandPerMinute: 300, autoSignals }, seed);
      for (let k = 0; k < 6000; k++) sim.step();
      const s = sim.stats();
      console.log(`${name} 种子 ${seed}${autoSignals ? ' 自动装灯' : ' 无信号'}：完成 ${s.completedTrips}，改去能到的出入口 ${s.nearestExitReroutes}，不可达 ${s.unroutable}`);
      expect(s.unroutable).toBe(0);
      expect(s.lostVehicles).toBe(0);
    }
  }

  // 改之前种子 1 每 10 分钟移除约 250 辆（跨线处两组出入口之后，前面只剩主线终点）。单条约 8 s，只在验收检查里跑
  it.runIf(ACCEPT)('dualExpressway 场景每分钟 300 次 10 分钟：没有不可达', () => {
    play('dualExpressway', 1);
  }, 60_000);

  // 示例城市种子 1～3 每分钟 300 次的同一检查在 sim/demoCityLoad.test.ts（与别的示例城市检查共用模拟）
});
