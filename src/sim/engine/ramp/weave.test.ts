import { describe, expect, it } from 'vitest';
import { STEP_SECONDS } from '../config';
import { type LaneChangeEvent, stepWithLaneChanges } from '../laneChange/testing';
import { Simulation } from '../Simulation';
import { Arrivals, addRamp, auxEdge, compileNetwork, mainNode, mainline } from './testing';

// 交织：入口的加速车道与下游出口的减速车道贯通成辅助车道（docs/modules/ramp-driving.md"交织"）。

describe('交织场景（贯通的辅助车道）', () => {
  it('从辅助车道并入主线、从主线换入辅助车道两个方向都发生，没有死锁', () => {
    const net = mainline(3000);
    const entry = addRamp(net, 'entry', 1000, { x: 800, y: -150 });
    const exit = addRamp(net, 'exit', 1300, { x: 1500, y: -150 });
    expect(exit.through).toBe(true);
    const { g } = compileNetwork(net);
    const aux = auxEdge(g, exit.auxSegments[0]!);
    // 贯通的辅助车道两个方向都能变道
    expect(g.edgeRight[g.edgeLeft[aux]!]).toBe(aux);
    const start = mainNode(net, 0);
    const end = mainNode(net, 3000);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 3);
    const arrivals = new Arrivals(
      [
        { origin: start, dest: end, perHour: 2000 },
        { origin: start, dest: exit.far, perHour: 300 },
        { origin: entry.far, dest: end, perHour: 300 },
        { origin: entry.far, dest: exit.far, perHour: 150 },
      ],
      103,
    );
    const st = sim.engine;
    const events: LaneChangeEvent[] = [];
    let intoAux = 0;
    let outOfAux = 0;
    let maxWait = 0;
    for (let k = 0; k < 6000; k++) {
      arrivals.step(sim, STEP_SECONDS);
      events.length = 0;
      stepWithLaneChanges(sim, events);
      for (const ev of events) {
        if (ev.to === aux) intoAux++;
        if (ev.from === aux) outOfAux++;
      }
      for (let v = 0; v < st.store.highWater; v++) if (st.store.alive[v] === 1) maxWait = Math.max(maxWait, st.store.waitTime[v]!);
    }
    const s = sim.stats();
    expect(intoAux).toBeGreaterThan(30);
    expect(outOfAux).toBeGreaterThan(30);
    // 没有死锁：没有车停等超过 20 s，完成的出行与放进来的出行相当
    expect(maxWait).toBeLessThan(20);
    const added = arrivals.added.reduce((a, b) => a + b, 0);
    expect(s.completedTrips + s.vehicles + s.queued).toBe(added);
    expect(s.completedTrips).toBeGreaterThan(added * 0.6);
    expect(s.wrongLaneReroutes).toBeLessThanOrEqual(added * 0.01);
    expect(s.antiOverlap).toBe(0);
    expect(s.laneEndRuns).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(s.invariantViolations).toBe(0);
  });
});
