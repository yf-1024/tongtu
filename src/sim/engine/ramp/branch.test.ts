import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../../core/math/types';
import { STEP_SECONDS } from '../config';
import { stepWithLaneChanges } from '../laneChange/testing';
import { Simulation } from '../Simulation';
import { type Flow, Arrivals, addRamp, compileNetwork, mainNode, mainline } from './testing';

// 匝道之间的分合流（M5-P30）：父匝道是一条向东的单向单车道匝道（ramp-1），分出、汇入的匝道用匝道操作修在它上面。

const v = (x: number, y: number): Vec2 => ({ x, y });

interface RunResult {
  readonly added: number;
  /** 低速（movement 里 waitTime 在累计）的车辆累计秒数，只数统计范围内路段上的车。 */
  readonly stoppedSeconds: number;
  readonly s: ReturnType<Simulation['stats']>;
}

function run(net: ReturnType<typeof mainline>, flows: (start: number, end: number) => Flow[], steps: number, seed: number, upToX = Infinity): RunResult {
  const { g } = compileNetwork(net);
  // 停等只数终点 x 不超过 upToX 的路段上的车（交织段及上游）
  const counted = new Uint8Array(g.laneEdgeCount);
  for (let e = 0; e < g.laneEdgeCount; e++) counted[e] = net.getNode(net.getSegment(g.edgeSegment[e]!)!.end)!.position.x <= upToX + 0.5 ? 1 : 0;
  const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, seed);
  const arrivals = new Arrivals(flows(mainNode(net, 0), mainNode(net, 1500)), seed + 100);
  const st = sim.engine.store;
  let stoppedSeconds = 0;
  for (let k = 0; k < steps; k++) {
    arrivals.step(sim, STEP_SECONDS);
    stepWithLaneChanges(sim, []);
    for (let i = 0; i < st.highWater; i++) {
      if (st.alive[i] !== 1) continue;
      const e = st.edge[i]!;
      if (e >= g.laneEdgeCount || counted[e] === 0) continue;
      if (st.waitTime[i]! > 0) stoppedSeconds += STEP_SECONDS;
    }
  }
  const s = sim.stats();
  return {
    added: arrivals.added.reduce((a, b) => a + b, 0),
    stoppedSeconds,
    s,
  };
}

function expectClean(r: RunResult, wrongLane = 0.01): void {
  const { s } = r;
  expect(s.completedTrips + s.vehicles + s.queued).toBe(r.added);
  expect(s.completedTrips).toBeGreaterThan(r.added * 0.6);
  expect(s.wrongLaneReroutes).toBeLessThanOrEqual(r.added * wrongLane);
  expect(s.antiOverlap).toBe(0);
  expect(s.laneEndRuns).toBe(0);
  expect(s.lostVehicles).toBe(0);
  expect(s.invariantViolations).toBe(0);
}

describe('匝道上的分合流（模拟）', () => {
  it('从父匝道分出：直行和分出的车都通过，没有车身相交、丢车', () => {
    const net = mainline(1500, 'ramp-1');
    const div = addRamp(net, 'exit', 700, v(1000, -250));
    const r = run(net, (start, end) => [
      { origin: start, dest: end, perHour: 500 },
      { origin: start, dest: div.far, perHour: 400 },
    ], 6000, 5);
    expectClean(r);
  });

  it('汇入父匝道：汇入的车从附加车道并进去，没有车身相交、丢车', () => {
    const net = mainline(1500, 'ramp-1');
    const mer = addRamp(net, 'entry', 700, v(400, -250));
    const r = run(net, (start, end) => [
      { origin: start, dest: end, perHour: 500 },
      { origin: mer.far, dest: end, perHour: 400 },
    ], 6000, 7);
    expectClean(r);
  });

  // 单车道父匝道上的交织段（laneChanger.ts 的 weaveLanes）：两个方向要换道的车都可以减速等空当，并排互换车道的两车由后车让，
  // 否则两车在交织段里并排停下互等、永久卡死（M5-P30 修之前 100 m 交织段、每股 300 辆/h 时 20 分钟只完成 52 次出行）。
  it('匝道上的交织段两个方向都能换道，短交织段（< 1.25L）也不卡死', () => {
    for (const gap of [100, 500]) {
      for (const seed of [11, 12]) {
        const r = weave(gap, seed, 300);
        expectClean(r);
        // 不卡死：交织段及上游没有长时间停等
        expect(r.stoppedSeconds).toBeLessThan(200);
      }
    }
  });

  // 每股 600 辆/h 时换不过去的车随离期限的距离减速、缓行找空当，到期限仍没换过去的走错车道；长交织段有更多距离找空当（数值见决策记录）
  it('高流量时短交织段错过出口比长交织段多，都不超过 3%', () => {
    let short = 0;
    let long = 0;
    for (const seed of [11, 12]) {
      const s = weave(100, seed, 600);
      const l = weave(500, seed, 600);
      expectClean(s, 0.03);
      expectClean(l, 0.03);
      short += s.s.wrongLaneReroutes;
      long += l.s.wrongLaneReroutes;
    }
    expect(short).toBeGreaterThan(long);
  });
});

/**
 * 单车道父匝道上的交织段：合流点 x = 400，下游 gap 米处分流，两段附加车道贯通成辅助车道。四股车流直行、分出、汇入、汇入后分出按 3:3:3:1，
 * 前三股每股 perHour 辆/h。停等只数交织段及上游路段。
 */
function weave(gap: number, seed: number, perHour: number): RunResult {
  const net = mainline(1500, 'ramp-1');
  const mer = addRamp(net, 'entry', 400, v(100, -250));
  const div = addRamp(net, 'exit', 400 + gap, v(700 + gap, -250));
  expect(div.through).toBe(true);
  return run(net, (start, end) => [
    { origin: start, dest: end, perHour },
    { origin: start, dest: div.far, perHour },
    { origin: mer.far, dest: end, perHour },
    { origin: mer.far, dest: div.far, perHour: perHour / 3 },
  ], 12000, seed, 400 + gap);
}
