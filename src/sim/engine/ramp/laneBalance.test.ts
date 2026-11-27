import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../../core/math/types';
import type { NodeId, SegmentId } from '../../../core/network/types';
import type { RoadNetwork } from '../../../core/network/RoadNetwork';
import { compileScenario } from '../../graph/testing';
import { STEP_SECONDS } from '../config';
import { type LaneChangeEvent, stepWithLaneChanges } from '../laneChange/testing';
import { Simulation } from '../Simulation';
import { Arrivals, laneEdge } from './testing';

// 主线车道数增减（M5-P28）：laneBalance 场景，x = 0 处入口的附加车道延伸成新增车道，x = 1200 处收掉的车道延续到出口。

function nodeNear(net: RoadNetwork, p: Vec2): NodeId {
  for (const id of net.nodeIds()) {
    const q = net.getNode(id)!.position;
    if (Math.hypot(q.x - p.x, q.y - p.y) < 5) return id;
  }
  throw new Error(`(${p.x}, ${p.y}) 附近没有节点`);
}

/** 横断面为 cs、经过 x 处的主线路段。 */
function mainAt(net: RoadNetwork, x: number, cs: string): SegmentId {
  for (const id of net.segmentIds()) {
    const s = net.getSegment(id)!;
    if (s.crossSectionId !== cs) continue;
    const a = net.getNode(s.start)!.position.x;
    const b = net.getNode(s.end)!.position.x;
    if (a <= x && x <= b) return id;
  }
  throw new Error(`x = ${x} 处没有 ${cs}`);
}

describe('主线车道数增减的车流', () => {
  it('入口车进入新增车道直行、主线车能换进新增车道；收掉的车道上直行的车换出、出口车驶入出口，没有死锁', () => {
    const { net, g } = compileScenario('laneBalance');
    const start = nodeNear(net, { x: -1600, y: 0 });
    const end = nodeNear(net, { x: 2400, y: 0 });
    const entry = nodeNear(net, { x: -650, y: -160 });
    const exit = nodeNear(net, { x: 1850, y: -160 });
    const wide = mainAt(net, 600, 'expressway-1way-4-20m');
    // 较宽路段上新增的车道（第 4 条）：从入口一直延续到出口
    const added = laneEdge(g, wide, 3);
    // 新增车道两个方向都能变道
    expect(g.edgeRight[g.edgeLeft[added]!]).toBe(added);

    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 7);
    const arrivals = new Arrivals(
      [
        { origin: start, dest: end, perHour: 2400 },
        { origin: start, dest: exit, perHour: 400 },
        { origin: entry, dest: end, perHour: 400 },
        { origin: entry, dest: exit, perHour: 100 },
      ],
      211,
    );
    const st = sim.engine;
    const events: LaneChangeEvent[] = [];
    let intoAdded = 0;
    let outOfAdded = 0;
    let maxWait = 0;
    for (let k = 0; k < 6000; k++) {
      arrivals.step(sim, STEP_SECONDS);
      events.length = 0;
      stepWithLaneChanges(sim, events);
      for (const ev of events) {
        if (ev.to === added) intoAdded++;
        if (ev.from === added) outOfAdded++;
      }
      for (let v = 0; v < st.store.highWater; v++) if (st.store.alive[v] === 1) maxWait = Math.max(maxWait, st.store.waitTime[v]!);
    }
    const s = sim.stats();
    expect(intoAdded).toBeGreaterThan(15);
    expect(outOfAdded).toBeGreaterThan(10);
    expect(maxWait).toBeLessThan(20);
    const total = arrivals.added.reduce((a, b) => a + b, 0);
    expect(s.completedTrips + s.vehicles + s.queued).toBe(total);
    expect(s.completedTrips).toBeGreaterThan(total * 0.6);
    // 走错车道要重新寻路的不超过 1%：要出口的车都驶入了出口，直行的车都在收掉的车道结束前换了出去
    expect(s.wrongLaneReroutes).toBeLessThanOrEqual(total * 0.01);
    expect(s.antiOverlap).toBe(0);
    expect(s.laneEndRuns).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(s.invariantViolations).toBe(0);
  });
});
