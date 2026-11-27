import { describe, expect, it } from 'vitest';
import { STEP_SECONDS } from '../config';
import { type LaneChangeEvent, stepWithLaneChanges } from '../laneChange/testing';
import { Simulation } from '../Simulation';
import { Arrivals, addRamp, compileNetwork, laneEdge, mainNode, mainline } from './testing';

// 双车道变速车道（M5-P22）：入口外侧车道先并入内侧再并入主线，出口主线车经内侧进外侧。

describe('双车道入口', () => {
  it('两条匝道车道的车都汇入主线：无重叠、无走到车道尽头、汇入统计不重复计', () => {
    const net = mainline(3500);
    const r = addRamp(net, 'entry', 1500, { x: 1250, y: -150 }, 'ramp-2-12m', 'double');
    const { g } = compileNetwork(net);
    const segs = r.auxSegments;
    const first = segs[0]!;
    const inner = laneEdge(g, first, 3);
    const outer = laneEdge(g, first, 4);
    const end = mainNode(net, 3500);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 3);
    const arrivals = new Arrivals(
      [
        { origin: mainNode(net, 0), dest: end, perHour: 2400 },
        { origin: r.far, dest: end, perHour: 1500 },
      ],
      103,
    );
    const events: LaneChangeEvent[] = [];
    let outerToInner = 0;
    let innerToMain = 0;
    let onOuter = 0;
    for (let k = 0; k < 6000; k++) {
      arrivals.step(sim, STEP_SECONDS);
      events.length = 0;
      stepWithLaneChanges(sim, events);
      for (const ev of events) {
        if (ev.from === outer && ev.to === inner) outerToInner++;
        if (ev.from === inner) innerToMain++;
      }
      for (let v = 0; v < sim.engine.store.highWater; v++) if (sim.engine.store.alive[v] === 1 && sim.engine.store.edge[v] === outer) onOuter++;
    }
    const s = sim.stats();
    const ramp = sim.engine.laneChanger.ramp;
    expect(onOuter).toBeGreaterThan(0);
    expect(outerToInner).toBeGreaterThan(5);
    expect(s.laneEndRuns).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(s.invariantViolations).toBe(0);
    // 汇入统计只数并入主线的
    expect(ramp.merges).toBe(innerToMain);
  });
});

describe('双车道出口', () => {
  it('去出口的车经内侧减速车道驶入匝道的两条车道，无重叠、无丢失', () => {
    const net = mainline(3500);
    const r = addRamp(net, 'exit', 1500, { x: 1750, y: -150 }, 'ramp-2-12m', 'double');
    const { g } = compileNetwork(net);
    const start = mainNode(net, 0);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 3);
    const arrivals = new Arrivals(
      [
        { origin: start, dest: mainNode(net, 3500), perHour: 1800 },
        { origin: start, dest: r.far, perHour: 1200 },
      ],
      103,
    );
    for (let k = 0; k < 6000; k++) arrivals.step(sim, STEP_SECONDS), sim.step();
    const s = sim.stats();
    expect(s.antiOverlap).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(s.invariantViolations).toBe(0);
    expect(s.completedTrips).toBeGreaterThan(arrivals.added[1]! * 0.5);
  });
});
