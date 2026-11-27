import { describe, expect, it } from 'vitest';
import { STEP_SECONDS } from '../config';
import { Simulation } from '../Simulation';
import { Arrivals, addRamp, compileNetwork, laneEdge as laneEdgeOf, mainNode, mainline } from './testing';

// 双车道匝道（ramp-2-12m）：近主线一段换成单车道（ramp-1），中间是 2→1（入口）、1→2（出口）的过渡节点（docs/modules/ramp-driving.md"车道变少"），
// 按变宽点画渐变段（决策记录"变宽相接"）。

describe('双车道匝道的车道数过渡', () => {
  it('入口匝道 2 车道并成 1 车道、出口匝道 1 车道分成 2 车道：不卡住、不重叠', () => {
    const net = mainline(3000);
    const entry = addRamp(net, 'entry', 1000, { x: 600, y: -200 }, 'ramp-2-12m');
    const exit = addRamp(net, 'exit', 2000, { x: 2400, y: -200 }, 'ramp-2-12m');
    expect(entry.rampSegments.map((s) => net.getSegment(s)!.crossSectionId)).toEqual(['ramp-2-12m', 'ramp-1-8m']);
    expect(exit.rampSegments.map((s) => net.getSegment(s)!.crossSectionId)).toEqual(['ramp-1-8m', 'ramp-2-12m']);
    const { g } = compileNetwork(net);
    const start = mainNode(net, 0);
    const end = mainNode(net, 3000);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 5);
    const arrivals = new Arrivals(
      [
        { origin: start, dest: end, perHour: 2000 },
        { origin: entry.far, dest: end, perHour: 600 },
        { origin: start, dest: exit.far, perHour: 500 },
        { origin: entry.far, dest: exit.far, perHour: 200 },
      ],
      6,
    );
    const st = sim.engine;
    const twoLane = new Set([entry.rampSegments[0]!, exit.rampSegments[1]!]);
    const passed = new Set<number>();
    const lanesUsed = new Set<number>();
    let maxWait = 0;
    for (let k = 0; k < 6000; k++) {
      arrivals.step(sim, STEP_SECONDS);
      sim.step();
      for (let v = 0; v < st.store.highWater; v++) {
        if (st.store.alive[v] !== 1) continue;
        const e = st.store.edge[v]!;
        const lane = e < g.laneEdgeCount ? e : g.edgeInLane[e]!;
        const seg = g.edgeSegment[lane]!;
        if (twoLane.has(seg) || seg === entry.rampSegments[1] || seg === exit.rampSegments[0]) maxWait = Math.max(maxWait, st.store.waitTime[v]!);
        if (e < g.laneEdgeCount && twoLane.has(seg)) lanesUsed.add(e);
        // 入口：驶过过渡节点、到了单车道一段
        if (e < g.laneEdgeCount && seg === entry.rampSegments[1]) passed.add(st.store.id[v]!);
      }
    }
    const s = sim.stats();
    // 过渡节点是变宽点（M5-T12a）：入口 2 车道一段的外侧车道在渐变段里收掉（有车道尽头、只能并入左侧车道），
    // 出发时不选它，也没有车换进去；其余三条车道（入口留下的一条、出口两条，含新增的一条）都有车走
    const dropped = [0, 1].map((k) => laneEdgeOf(g, entry.rampSegments[0]!, k)).filter((e) => g.edgeLaneEnd[e]! < Infinity);
    expect(dropped.length).toBe(1);
    expect(lanesUsed.size).toBe(3);
    expect(lanesUsed.has(dropped[0]!)).toBe(false);
    expect(passed.size).toBeGreaterThan(70);
    expect(maxWait).toBeLessThan(20);
    expect(s.antiOverlap).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(s.laneEndRuns).toBe(0);
    // 走错车道的都是主线上没赶上出口的车（与过渡节点无关，T4 的分流前强制变道）。过渡节点改成变宽点后入口车流的并入时机变了，
    // 这个种子从 ≤ 2 变成 4；种子 6～10 是 0～1
    expect(s.wrongLaneReroutes).toBeLessThanOrEqual(4);
    expect(s.invariantViolations).toBe(0);
  });
});
