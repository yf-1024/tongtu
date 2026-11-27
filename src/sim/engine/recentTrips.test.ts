import { describe, expect, it } from 'vitest';
import { RecentTrips } from './recentTrips';
import { Simulation } from './Simulation';
import { straightRoad } from './testing';

describe('最近完成的出行', () => {
  it('平均出行时间只算窗口内完成的出行，窗口外的移出', () => {
    const r = new RecentTrips(300);
    expect(r.average()).toBe(0);
    r.record(10, 2, 200); // 每次 100 s
    r.record(200.5, 1, 400);
    expect(r.average()).toBeCloseTo(200, 9);
    r.record(309.9, 0, 0);
    expect(r.average()).toBeCloseTo(200, 9);
    // 时间推进到 310 s：10 s 那一秒的两次移出窗口
    r.record(310, 0, 0);
    expect(r.average()).toBeCloseTo(400, 9);
    // 很久没有推进：全部移出
    r.record(2000, 1, 50);
    expect(r.average()).toBeCloseTo(50, 9);
  });

  it('模拟的统计：路况变化后平均出行时间跟着变，与累计平均不同', () => {
    const { g } = straightRoad(600, 'collector-4');
    let lane = -1;
    for (let e = 0; e < g.laneEdgeCount && lane < 0; e++) if (g.edgeDirection[e] === 0) lane = e;
    const dest = g.edgeToNode[lane]!;
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, recentTripWindow: 60 }, 1);
    // 前 60 s：从 600 m 路的起点出发；之后：从 500 m 处出发，出行时间短得多
    for (let k = 0; k < 1200; k++) {
      if (k % 50 === 0) sim.insertVehicle(lane, k < 600 ? 10 : 500, 10, dest);
      sim.step();
    }
    const early = sim.stats().averageTripTime;
    expect(early).toBeGreaterThan(0);
    for (let k = 0; k < 1200; k++) {
      if (k % 50 === 0) sim.insertVehicle(lane, 500, 10, dest);
      sim.step();
    }
    const late = sim.stats().averageTripTime;
    const s = sim.engine;
    const overall = s.tripTimeSum / s.completedTrips;
    expect(late).toBeLessThan(early);
    expect(late).toBeLessThan(overall * 0.8);
  });
});
