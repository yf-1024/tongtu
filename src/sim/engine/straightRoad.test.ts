import { describe, expect, it } from 'vitest';
import { Simulation } from './Simulation';
import { checkInvariants, newReport, straightRoad, withSpeed } from './testing';

// 单车道直路（ramp-1：单行 1 车道，两端都是断头）。

/** 两端出入口的节点 id：车道起点、终点。 */
function ends(sim: Simulation): [number, number] {
  const g = sim.engine.g;
  return [g.edgeFromNode[0]!, g.edgeToNode[0]!];
}

/**
 * 一端一次放入 trips 次出行（入口排队），跑到全部到达。
 * 返回车流稳定后、车辆经过路中点的流量（辆/小时）和不变量检查结果。
 */
function runPlatoon(speedKmh: number | null, trips: number) {
  const c = straightRoad(2000, 'ramp-1');
  const g = speedKmh === null ? c.g : withSpeed(c.g, speedKmh / 3.6);
  const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 11);
  const [a, b] = ends(sim);
  for (let k = 0; k < trips; k++) sim.addTrip(a, b);
  const st = sim.engine.store;
  const report = newReport();
  const mid = 1000;
  // 经过中点的时刻；前 40 辆处在车队形成的过渡段，之后才算稳态
  const passTimes: number[] = [];
  const prevS = new Map<number, number>();
  for (let k = 0; k < 20000 && sim.stats().completedTrips < trips; k++) {
    sim.step();
    checkInvariants(sim, report);
    for (let v = 0; v < st.highWater; v++) {
      if (st.alive[v] !== 1) continue;
      const before = prevS.get(st.id[v]!);
      if (before !== undefined && before < mid && st.s[v]! >= mid) passTimes.push(sim.time);
      prevS.set(st.id[v]!, st.s[v]!);
    }
  }
  const steady = passTimes.slice(40, trips - 10);
  const flow = ((steady.length - 1) / (steady[steady.length - 1]! - steady[0]!)) * 3600;
  return { sim, report, flow };
}

describe('单车道直路，一端持续进车', () => {
  // 单车道上车队的速度由队里期望速度最低的车决定（系数 0.9–1.1），稳态流量是这组 IDM 参数下的跟驰通行能力，
  // 即 v / (平衡间距 (s0 + vT) / √(1 − (v/v0)^4) + 车长) 的最大值。v0 取限速 × 0.9 到限速 × 1.0 时：
  // 40 km/h 为 1506–1574，60 km/h 为 1763–1827，80 km/h 为 1934–1994 辆/小时（车长 4.8 m，M5-P62；6 m 时 1406–1474、1665–1730、1841–1903）。
  it('80 km/h：不重叠、不超速、稳态流量 1850–2050 辆/小时、全部到达', () => {
    const { sim, report, flow } = runPlatoon(80, 200);
    console.log(`单车道 80 km/h 稳态流量 ${flow.toFixed(0)} 辆/小时`);
    const s = sim.stats();
    expect(s.completedTrips).toBe(200);
    expect(s.vehicles).toBe(0);
    expect(s.queued).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(report).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
    expect(report.maxSpeedRatio).toBeLessThanOrEqual(1.1);
    expect(flow).toBeGreaterThan(1850);
    expect(flow).toBeLessThan(2050);
  });

  it('ramp-1 原限速 40 km/h 和 60 km/h：流量接近理论通行能力', () => {
    for (const [kmh, lo, hi] of [
      [null, 1450, 1650],
      [60, 1700, 1880],
    ] as const) {
      const { sim, report, flow } = runPlatoon(kmh, 200);
      console.log(`单车道 ${kmh ?? 40} km/h 稳态流量 ${flow.toFixed(0)} 辆/小时`);
      expect(sim.stats().completedTrips).toBe(200);
      expect(sim.stats().antiOverlap).toBe(0);
      expect(report).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
      expect(flow).toBeGreaterThan(lo);
      expect(flow).toBeLessThan(hi);
    }
  });

  it('默认需求（每分钟 60 次）：只有一端能驶出，出行都从这一端进入', () => {
    const { g } = straightRoad(800, 'ramp-1');
    const sim = new Simulation(g, { autoSignals: false }, 5);
    const report = newReport();
    for (let k = 0; k < 3000; k++) {
      sim.step();
      checkInvariants(sim, report);
    }
    const s = sim.stats();
    expect(s.gateways).toBe(2);
    expect(s.demandDisabledReason).toBeNull();
    expect(s.completedTrips).toBeGreaterThan(60);
    expect(s.queued).toBeGreaterThan(0);
    expect(s.antiOverlap).toBe(0);
    expect(report).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0 });
  });
});

describe('前方有静止障碍', () => {
  it('形成排队，没有碰撞；移走障碍后全部到达', () => {
    const { g } = straightRoad(1000, 'ramp-1');
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 3);
    const [a, b] = ends(sim);
    const obstacle = 600;
    sim.setObstacle(0, obstacle);
    for (let k = 0; k < 40; k++) sim.addTrip(a, b);
    const report = newReport();
    for (let k = 0; k < 3000; k++) {
      sim.step();
      checkInvariants(sim, report);
    }
    const { store, lists } = sim.engine;
    expect(store.count).toBe(40);
    // 从队首往后：都停着，队首在障碍前，相邻两车的净间距在 s0 附近
    const front = lists.front[0]!;
    expect(store.s[front]).toBeLessThanOrEqual(obstacle);
    expect(store.s[front]).toBeGreaterThan(obstacle - 3);
    for (let v = front; v !== -1; v = store.behind[v]!) {
      expect(store.v[v]).toBeLessThan(0.05);
      const r = store.behind[v]!;
      if (r === -1) continue;
      const gap = store.s[v]! - store.length[v]! - store.s[r]!;
      expect(gap).toBeGreaterThan(1.5);
      expect(gap).toBeLessThan(3);
    }
    expect(sim.stats().antiOverlap).toBe(0);
    expect(report.overlaps).toBe(0);

    sim.setObstacle(0, null);
    for (let k = 0; k < 3000 && sim.stats().completedTrips < 40; k++) {
      sim.step();
      checkInvariants(sim, report);
    }
    expect(sim.stats().completedTrips).toBe(40);
    expect(sim.stats().antiOverlap).toBe(0);
    expect(report.overlaps).toBe(0);
  });

  it('车辆自己的停车点同样当作静止前车', () => {
    const { g } = straightRoad(500, 'ramp-1');
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 3);
    const [, b] = ends(sim);
    const v = sim.insertVehicle(0, 10, 10, b);
    const store = sim.engine.store;
    store.stopEdge[v] = 0;
    store.stopS[v] = 300;
    for (let k = 0; k < 600; k++) sim.step();
    expect(store.s[v]).toBeLessThanOrEqual(300);
    expect(store.s[v]).toBeGreaterThan(297);
    expect(store.v[v]).toBeLessThan(0.05);
    store.stopEdge[v] = -1;
    for (let k = 0; k < 600; k++) sim.step();
    expect(sim.stats().completedTrips).toBe(1);
  });
});
