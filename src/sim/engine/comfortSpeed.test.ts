import { describe, expect, it } from 'vitest';
import { Simulation } from './Simulation';
import { checkInvariants, newReport, straightRoad, withComfort } from './testing';

// 舒适车速（车道图 comfortSpeed）对车辆的作用：车在低速采样点前提前减速、不超过它，过后自己加速。

describe('舒适车速', () => {
  it('2000 m 直路，中段 5 m/s：进入前减速到不超过 5 m/s，驶过后加回高速', () => {
    const c = straightRoad(2000, 'ramp-1');
    // 采样点间距 10 m：第 100 到 110 个点（弧长 1000 到 1100 m）为 5 m/s，其余没有限制
    const speeds = Array.from({ length: 201 }, (_, k) => (k >= 100 && k <= 110 ? 5 : Infinity));
    const g = withComfort(c.g, 0, speeds);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 5);
    const a = g.edgeFromNode[0]!;
    const b = g.edgeToNode[0]!;
    sim.addTrip(a, b);
    const st = sim.engine.store;
    const report = newReport();
    let before = 0;
    let inside = 0;
    let after = 0;
    for (let k = 0; k < 6000 && sim.stats().completedTrips < 1; k++) {
      sim.step();
      checkInvariants(sim, report);
      for (let v = 0; v < st.highWater; v++) {
        if (st.alive[v] !== 1) continue;
        const s = st.s[v]!;
        if (s < 900) before = Math.max(before, st.v[v]!);
        if (s >= 1000 && s <= 1100) inside = Math.max(inside, st.v[v]!);
        if (s > 1500) after = Math.max(after, st.v[v]!);
      }
    }
    expect(sim.stats().completedTrips).toBe(1);
    expect(before).toBeGreaterThan(8);
    expect(inside).toBeLessThanOrEqual(5.2);
    expect(after).toBeGreaterThan(8);
    expect(report).toMatchObject({ overlaps: 0, negativeSpeed: 0 });
  });
});
