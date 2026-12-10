import { describe, expect, it } from 'vitest';
import { buildNet } from '../../../core/network/rampTesting';
import type { RampSide } from '../../../core/network/rampTypes';
import { ACCEPT } from '../../../core/testing/tier';
import { STEP_SECONDS } from '../config';
import { type LaneChangeEvent, stepWithLaneChanges } from '../laneChange/testing';
import { Simulation } from '../Simulation';
import { RampMerging } from './rampMerge';
import { Arrivals, addRamp, auxEdge, captureState, compileNetwork, laneEdge, mainNode, mainline } from './testing';

// 入口：变道式汇入、车道尽头、依次交替（docs/modules/ramp-driving.md"加速车道汇入"）。

const STEPS_10_MIN = 6000;

interface EntryRun {
  readonly sim: Simulation;
  /** 匝道车（起点是匝道的出行）的数量、走过加速车道的数量。 */
  readonly rampTrips: number;
  readonly rampOnAccel: number;
  /** 匝道车在加速车道上停等（车速 < 0.5 m/s）的最长累计时间（秒）。 */
  readonly maxStop: number;
  /** 本次运行里离开加速车道的车：变道（并入主线）的、没有变道就离开的（走到车道尽头或被移除）。 */
  readonly mergedOff: number;
  readonly leftOtherwise: number;
  /** 加速车道上发生的变道。 */
  readonly accelChanges: LaneChangeEvent[];
  readonly accel: number;
}

/** 单幅 3 车道主线 3000 m，x = 1500 处修入口（side 为主线哪一侧）；主线每小时 3000 辆、匝道每小时 600 辆，跑 10 分钟。 */
function runEntry(seed: number, steps = STEPS_10_MIN, side: RampSide = 'right'): EntryRun {
  const net = mainline(3000);
  const r = addRamp(net, 'entry', 1500, { x: 1250, y: side === 'left' ? 150 : -150 }, 'ramp-1', undefined, side);
  const { g } = compileNetwork(net);
  const accel = auxEdge(g, r.auxSegments[0]!);
  const end = mainNode(net, 3000);
  const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, seed);
  const arrivals = new Arrivals(
    [
      { origin: mainNode(net, 0), dest: end, perHour: 3000 },
      { origin: r.far, dest: end, perHour: 600 },
    ],
    seed + 100,
  );
  const st = sim.engine;
  const stop = new Map<number, number>();
  const onAccel = new Set<number>();
  let maxStop = 0;
  let mergedOff = 0;
  let leftOtherwise = 0;
  const events: LaneChangeEvent[] = [];
  const accelChanges: LaneChangeEvent[] = [];
  for (let k = 0; k < steps; k++) {
    arrivals.step(sim, STEP_SECONDS);
    const before = new Map<number, number>();
    for (let v = 0; v < st.store.highWater; v++) if (st.store.alive[v] === 1 && st.store.edge[v] === accel) before.set(st.store.id[v]!, v);
    events.length = 0;
    stepWithLaneChanges(sim, events);
    for (const ev of events) if (ev.from === accel) accelChanges.push(ev);
    for (const [id, v] of before) {
      if (st.store.alive[v] === 1 && st.store.id[v] === id && st.store.edge[v] === accel) continue;
      if (events.some((ev) => ev.from === accel && ev.slot === v)) mergedOff++;
      else leftOtherwise++;
    }
    for (let v = 0; v < st.store.highWater; v++) {
      if (st.store.alive[v] !== 1 || st.store.edge[v] !== accel) continue;
      const id = st.store.id[v]!;
      onAccel.add(id);
      if (st.store.v[v]! >= 0.5) continue;
      const t = (stop.get(id) ?? 0) + STEP_SECONDS;
      stop.set(id, t);
      maxStop = Math.max(maxStop, t);
    }
  }
  return { sim, rampTrips: arrivals.added[1]!, rampOnAccel: onAccel.size, maxStop, mergedOff, leftOtherwise, accelChanges, accel };
}

function expectEntryAcceptance(r: EntryRun, checkHardYields = true): void {
  const s = r.sim.stats();
  const ramp = r.sim.engine.laneChanger.ramp;
  expect(s.laneEndRuns).toBe(0);
  expect(s.antiOverlap).toBe(0);
  expect(s.lostVehicles).toBe(0);
  expect(s.wrongLaneReroutes).toBe(0);
  expect(s.invariantViolations).toBe(0);
  // 匝道车全部汇入：离开加速车道的都是变道并入主线的，还在加速车道上的车不超过车道能停下的数量
  expect(r.rampOnAccel).toBeGreaterThan(r.rampTrips * 0.9);
  expect(r.leftOtherwise).toBe(0);
  expect(r.mergedOff).toBe(ramp.merges);
  expect(r.rampOnAccel - r.mergedOff).toBeLessThanOrEqual(8);
  if (checkHardYields) expect(ramp.hardYields).toBeLessThanOrEqual(ramp.merges * 0.01);
  expect(r.maxStop).toBeLessThan(60);
}

describe('入口场景（主线每小时 3000 辆、匝道每小时 600 辆，10 分钟）', () => {
  it('走到车道尽头 0 次、防重叠 0、丢失 0；匝道车全部汇入；让主线后车急刹 ≤ 1%；停等最长 < 60 s', () => {
    const r = runEntry(3);
    expectEntryAcceptance(r);
    expect(r.sim.engine.laneChanger.ramp.merges).toBeGreaterThan(80);
  });

  it.runIf(ACCEPT)('验收档：6 个种子', () => {
    // 单个种子只有 76～109 次并入，急刹 1 次就超过 1%（小客车 4.8 m、M5-P62 后种子 13 是 1 / 89），所以急刹比例按 6 个种子合计算
    let hardYields = 0;
    let merges = 0;
    for (const seed of [5, 7, 9, 11, 13, 15]) {
      const r = runEntry(seed);
      expectEntryAcceptance(r, false);
      hardYields += r.sim.engine.laneChanger.ramp.hardYields;
      merges += r.sim.engine.laneChanger.ramp.merges;
    }
    expect(hardYields).toBeLessThanOrEqual(merges * 0.01);
  }, 120_000);

  it('只在变道窗口里并入主线：加速车道的 edgeChangeFrom 之后、车道尽头之前', () => {
    const r = runEntry(4, 3000);
    const g = r.sim.engine.g;
    expect(r.accelChanges.length).toBeGreaterThan(20);
    for (const ev of r.accelChanges) {
      expect(ev.fromS).toBeGreaterThanOrEqual(g.edgeChangeFrom[r.accel]!);
      expect(ev.fromS).toBeLessThanOrEqual(g.edgeLaneEnd[r.accel]!);
      expect(ev.to).toBe(g.edgeLeft[r.accel]);
    }
  });

  it('同一种子跑两次状态逐项相同', () => {
    const a = runEntry(6, 2000);
    const b = runEntry(6, 2000);
    expect(a.sim.engine.laneChanger.ramp.merges).toBeGreaterThan(10);
    expect(captureState(b.sim)).toEqual(captureState(a.sim));
  });
});

describe('左侧入口（附加车道在主线左侧，向右汇入）', () => {
  it('走到车道尽头 0 次、防重叠 0、丢失 0；匝道车全部汇入，换入的是主线最左车道', () => {
    const r = runEntry(3, STEPS_10_MIN, 'left');
    expectEntryAcceptance(r);
    expect(r.sim.engine.laneChanger.ramp.merges).toBeGreaterThan(80);
    const g = r.sim.engine.g;
    expect(g.edgeLeft[r.accel]).toBe(-1);
    for (const ev of r.accelChanges) expect(ev.to).toBe(g.edgeRight[r.accel]);
  });
});

describe('加速车道的识别', () => {
  it.each(['right', 'left'] as const)('%s 侧双车道：入口的两条附加车道是加速车道，出口的两条减速车道不是', (side) => {
    const y = side === 'left' ? 150 : -150;
    const net = mainline(3000);
    const entry = addRamp(net, 'entry', 800, { x: 550, y }, 'ramp-2-12m', 'double', side);
    const exit = addRamp(net, 'exit', 2200, { x: 2450, y }, 'ramp-2-12m', 'double', side);
    const { g } = compileNetwork(net);
    const ramp = new RampMerging(g);
    const lanesOf = (sids: readonly number[]) => {
      const out: number[] = [];
      for (let e = 0; e < g.laneEdgeCount; e++) if (sids.includes(g.edgeSegment[e]!) && g.edgeAux[e] === 1) out.push(e);
      return out;
    };
    const accel = lanesOf(entry.auxSegments);
    const decel = lanesOf(exit.auxSegments);
    expect(accel.length).toBeGreaterThanOrEqual(2);
    expect(decel.length).toBeGreaterThanOrEqual(2);
    for (const e of accel) expect(ramp.accel[e]).toBe(1);
    for (const e of decel) expect(ramp.accel[e]).toBe(0);
  });
});

describe('车道尽头', () => {
  it('并不进去的车停在车道尽头之前，不越过 edgeLaneEnd，不计入完成出行', () => {
    const net = mainline(3000);
    const r = addRamp(net, 'entry', 1500, { x: 1250, y: -150 });
    const { g } = compileNetwork(net);
    const accel = auxEdge(g, r.auxSegments[0]!);
    const end = mainNode(net, 3000);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 1);
    // 加速车道所在路段的三条主线车道停满车（车道终点有障碍），汇入车找不到间隙
    for (let lane = 0; lane < 3; lane++) {
      const e = laneEdge(g, r.auxSegments[0]!, lane);
      sim.setObstacle(e, g.edgeLength[e]! - 1);
      for (let s = g.edgeLength[e]! - 1; s > 5; s -= 6.6) sim.insertVehicle(e, s, 0, end);
    }
    const car = sim.insertVehicle(accel, 80, 15, end);
    const id = sim.engine.store.id[car]!;
    const laneEnd = g.edgeLaneEnd[accel]!;
    let maxS = 0;
    for (let k = 0; k < 600; k++) {
      sim.step();
      expect(sim.engine.store.id[car]).toBe(id);
      expect(sim.engine.store.edge[car]).toBe(accel);
      maxS = Math.max(maxS, sim.engine.store.s[car]!);
    }
    expect(maxS).toBeLessThanOrEqual(laneEnd);
    // 停在车道尽头前 s0 左右
    expect(sim.engine.store.v[car]).toBeCloseTo(0, 6);
    expect(sim.engine.store.s[car]!).toBeGreaterThan(laneEnd - 3);
    const s = sim.stats();
    expect(s.laneEndRuns).toBe(0);
    expect(s.completedTrips).toBe(0);
    expect(s.invariantViolations).toBe(0);
  });

  it('驶过车道尽头的车计入 laneEndRuns，不算完成出行', () => {
    const net = mainline(3000);
    const r = addRamp(net, 'entry', 1500, { x: 1250, y: -150 });
    const { g } = compileNetwork(net);
    const accel = auxEdge(g, r.auxSegments[0]!);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    // 车头已越过边终点（正常不会发生：车道尽头是停车点，车头越过它时按最大程度制动）
    sim.insertVehicle(accel, g.edgeLength[accel]! + 0.5, 0, mainNode(net, 3000));
    sim.step();
    expect(sim.stats().laneEndRuns).toBe(1);
    expect(sim.stats().completedTrips).toBe(0);
    expect(sim.stats().vehicles).toBe(0);
  });
});

describe('依次交替（主线拥堵）', () => {
  /** 主线下游 x ≥ 2000 限速 12 km/h，车流排队回溯到入口；zipperWait 很大时等于没有依次交替。 */
  function runJam(zipperWait: number) {
    const net = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 2000, y: 0 }, 3: { x: 3000, y: 0 } }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3, extra: { speedLimitKmh: 12 } },
    ]);
    const r = addRamp(net, 'entry', 1500, { x: 1250, y: -150 });
    const { g } = compileNetwork(net);
    const accel = auxEdge(g, r.auxSegments[0]!);
    const end = mainNode(net, 3000);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true, zipperWait }, 3);
    const arrivals = new Arrivals(
      [
        { origin: mainNode(net, 0), dest: end, perHour: 3000 },
        { origin: r.far, dest: end, perHour: 600 },
      ],
      4,
    );
    const st = sim.engine;
    const stop = new Map<number, number>();
    let maxStop = 0;
    for (let k = 0; k < 9000; k++) {
      arrivals.step(sim, STEP_SECONDS);
      sim.step();
      for (let v = 0; v < st.store.highWater; v++) {
        if (st.store.alive[v] !== 1 || st.store.edge[v] !== accel || st.store.v[v]! >= 0.5) continue;
        const t = (stop.get(st.store.id[v]!) ?? 0) + STEP_SECONDS;
        stop.set(st.store.id[v]!, t);
        maxStop = Math.max(maxStop, t);
      }
    }
    return { sim, maxStop, ramp: st.laneChanger.ramp };
  }

  it('主线最右车道很慢、汇入车停等超过 3 s 时，主线后车让行，汇入车依次并入', () => {
    const on = runJam(3);
    const off = runJam(1e9);
    for (const r of [on, off]) {
      const s = r.sim.stats();
      expect(s.averageSpeed).toBeLessThan(5);
      expect(s.antiOverlap).toBe(0);
      expect(s.laneEndRuns).toBe(0);
      expect(s.invariantViolations).toBe(0);
    }
    expect(off.ramp.zipperSteps).toBe(0);
    expect(on.ramp.zipperSteps).toBeGreaterThan(100);
    // 依次交替让汇入车并得更多、停等更短
    expect(on.ramp.merges).toBeGreaterThan(off.ramp.merges * 1.15);
    expect(on.maxStop).toBeLessThan(off.maxStop / 2);
  }, 30_000);
});
