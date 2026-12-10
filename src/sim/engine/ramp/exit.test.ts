import { describe, expect, it } from 'vitest';
import { ACCEPT } from '../../../core/testing/tier';
import { compileScenario } from '../../graph/testing';
import { STEP_SECONDS } from '../config';
import { type LaneChangeEvent, stepWithLaneChanges } from '../laneChange/testing';
import { Simulation } from '../Simulation';
import { findRampSite } from '../../../core/network/rampSite';
import type { RampSide } from '../../../core/network/rampTypes';
import { Arrivals, addRamp, auxEdge, compileNetwork, laneEdge, mainNode, mainline, splitStraight } from './testing';

// 出口：多段前瞻、提前靠右、驶入减速车道（docs/modules/ramp-driving.md"驶出"）。

interface ExitRun {
  readonly sim: Simulation;
  /** 去出口的车：驶入减速车道所在路段（渐变段起点）时在哪条车道上（按车道号计数）。 */
  readonly laneAtTaper: number[];
  /** 去出口、驶过分流点的车：驶入匝道的、留在主线上的。 */
  readonly toRamp: number;
  readonly missed: number;
  /** 去主线终点的车驶入减速车道的车辆数。 */
  readonly throughOnDecel: number;
  /** 换入减速车道的变道。 */
  readonly decelChanges: LaneChangeEvent[];
  readonly decel: number;
  /** 换入减速车道后的横向偏移（向右为负）。 */
  readonly offsets: number[];
}

/** 单幅 3 车道主线 length 米，x = at 处修出口（side 为主线哪一侧）；主线每小时 2400 辆直行、600 辆驶出，跑 10 分钟。 */
function runExit(seed: number, steps = 6000, side: RampSide = 'right', at = 1500, length = 3000): ExitRun {
  const net = mainline(length);
  const r = addRamp(net, 'exit', at, { x: at + 250, y: side === 'left' ? 150 : -150 }, 'ramp-1', undefined, side);
  const { g } = compileNetwork(net);
  const auxSeg = r.auxSegments[0]!;
  const decel = auxEdge(g, auxSeg);
  const ramp = laneEdge(g, r.rampSegments[0]!, 0);
  const start = mainNode(net, 0);
  const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, seed);
  const arrivals = new Arrivals(
    [
      { origin: start, dest: mainNode(net, length), perHour: 2400 },
      { origin: start, dest: r.far, perHour: 600 },
    ],
    seed + 100,
  );
  const st = sim.engine;
  const exitGateway = st.gateways.byNode.get(r.far)!;
  const atTaper = new Map<number, number>();
  const outcome = new Map<number, 'ramp' | 'main'>();
  const through = new Set<number>();
  const events: LaneChangeEvent[] = [];
  const decelChanges: LaneChangeEvent[] = [];
  const offsets: number[] = [];
  for (let k = 0; k < steps; k++) {
    arrivals.step(sim, STEP_SECONDS);
    events.length = 0;
    stepWithLaneChanges(sim, events);
    for (const ev of events) {
      if (ev.to !== decel) continue;
      decelChanges.push(ev);
      offsets.push(st.store.lateralOffset[ev.slot]!);
    }
    for (let v = 0; v < st.store.highWater; v++) {
      if (st.store.alive[v] !== 1) continue;
      const e = st.store.edge[v]!;
      if (e >= g.laneEdgeCount) continue;
      const id = st.store.id[v]!;
      const exiting = st.store.dest[v] === exitGateway;
      const seg = g.edgeSegment[e]!;
      if (!exiting) {
        if (e === decel) through.add(id);
        continue;
      }
      if (seg === auxSeg && !atTaper.has(id)) atTaper.set(id, g.edgeLane[e]!);
      if (!atTaper.has(id) || outcome.has(id)) continue;
      if (e === ramp) outcome.set(id, 'ramp');
      else if (seg !== auxSeg) outcome.set(id, 'main');
    }
  }
  const laneAtTaper = [0, 0, 0, 0];
  for (const l of atTaper.values()) laneAtTaper[l]!++;
  let toRamp = 0;
  let missed = 0;
  for (const o of outcome.values()) (o === 'ramp' ? toRamp++ : missed++);
  return { sim, laneAtTaper, toRamp, missed, throughOnDecel: through.size, decelChanges, decel, offsets };
}

/** 渐变段起点前在出口一侧最外车道上的比例按 side 数（右侧出口是车道号 2，左侧出口是 0）。 */
function expectExitAcceptance(runs: ExitRun[], side: RampSide = 'right'): void {
  let toRamp = 0;
  let missed = 0;
  let atTaper = 0;
  let rightmost = 0;
  let wrong = 0;
  for (const r of runs) {
    const s = r.sim.stats();
    expect(s.antiOverlap).toBe(0);
    expect(s.lostVehicles).toBe(0);
    expect(s.invariantViolations).toBe(0);
    expect(r.throughOnDecel).toBe(0);
    toRamp += r.toRamp;
    missed += r.missed;
    atTaper += r.laneAtTaper.reduce((a, b) => a + b, 0);
    rightmost += r.laneAtTaper[side === 'left' ? 0 : 2]!;
    wrong += s.wrongLaneReroutes;
  }
  const exits = toRamp + missed;
  expect(exits).toBeGreaterThan(60 * runs.length);
  expect(toRamp).toBeGreaterThanOrEqual(exits * 0.99);
  expect(wrong).toBeLessThanOrEqual(exits * 0.01);
  expect(rightmost).toBeGreaterThanOrEqual(atTaper * 0.8);
}

describe('出口场景（主线每小时 3000 辆、其中 600 辆驶出，10 分钟）', () => {
  it('≥ 99% 的出口车驶入匝道、走错车道改路线 ≤ 1%；≥ 80% 在渐变段起点前已在最右车道；直行车不进减速车道', () => {
    const r = runExit(3);
    expectExitAcceptance([r]);
  });

  it.runIf(ACCEPT)('验收档：6 个种子合计', () => {
    expectExitAcceptance([5, 7, 9, 11, 13, 15].map((seed) => runExit(seed)));
  }, 120_000);

  // 出口前一条路段 2520 m（长于前瞻距离 1500 m）：前瞻距离从车头算，路段起点进来的车离出口 1500 m 时就开始准备（M5-P202）
  it('出口前一条路段长于 1500 m 时，从路段起点进来的车同样提前换到最右车道驶出', () => {
    expectExitAcceptance([runExit(3, 6000, 'right', 2600, 4000)]);
  });

  it('只在减速车道的变道窗口里换入；换入后横向偏移在新车道右侧（相邻关系单向时按本车道的右邻取间距）', () => {
    const r = runExit(4, 3000);
    const g = r.sim.engine.g;
    expect(r.decelChanges.length).toBeGreaterThan(20);
    for (const ev of r.decelChanges) {
      const sp = (ev.fromS * g.edgeLength[r.decel]!) / g.edgeLength[ev.from]!;
      expect(sp).toBeGreaterThanOrEqual(g.edgeChangeFrom[r.decel]!);
      expect(sp).toBeLessThan(g.edgeSolidStart[r.decel]!);
      expect(g.edgeRight[ev.from]).toBe(r.decel);
    }
    // 换到右侧车道后，显示位置先留在新车道中心的左侧（偏移为负）。偏移是变道处两车道的实际横向距离（M5-P174），
    // 减速车道在渐变段里还没展开到全宽，小于车道中点处的中心距
    for (const off of r.offsets) {
      expect(off).toBeLessThan(-2);
      expect(off).toBeGreaterThan(-4);
    }
  });
});

describe('左侧出口（减速车道在主线左侧）', () => {
  it('≥ 99% 的出口车驶入匝道；≥ 80% 在渐变段起点前已在最左车道；直行车不进减速车道；从最左车道向左换入', () => {
    const r = runExit(3, 6000, 'left');
    expectExitAcceptance([r], 'left');
    const g = r.sim.engine.g;
    expect(r.decelChanges.length).toBeGreaterThan(20);
    for (const ev of r.decelChanges) expect(g.edgeLeft[ev.from]).toBe(r.decel);
  });
});

describe('多段前瞻（navigator.lookahead）', () => {
  it('沿延续节点往前看到分流节点：按总共要跨越的车道数和到减速车道变道窗口终点的距离；路线不去匝道时不启用', () => {
    const net = mainline(3000);
    const r = addRamp(net, 'exit', 1500, { x: 1750, y: -150 });
    // 分流点上游（0–1420 m）在 600 m、1100 m 处再切开（延续节点），前瞻要穿过它们
    for (const x of [1100, 600]) {
      const sid = findRampSite(net, { x, y: -1 }, 2)!.segmentId;
      net.applyChangeset(splitStraight(net, sid, x), 'forward');
    }
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const st = sim.engine;
    const first = findRampSite(net, { x: 500, y: -1 }, 2)!.segmentId;
    const lane0 = laneEdge(g, first, 0);
    const decel = auxEdge(g, r.auxSegments[0]!);
    const toRamp = sim.insertVehicle(lane0, 500, 20, r.far);
    const toMain = sim.insertVehicle(laneEdge(g, first, 1), 500, 20, mainNode(net, 3000));
    expect(st.nav.lookahead(toRamp, lane0, 500, st.store.cursor[toRamp]!)).toBe(true);
    expect(st.nav.aheadNeed).toBe(3);
    // 到减速车道所在路段起点 920 m，再加减速车道变道窗口终点（车道路径长度与路段弧长相差在 1 m 以内）
    expect(Math.abs(st.nav.aheadDeadline - (920 + g.edgeSolidStart[decel]!))).toBeLessThan(3);
    expect(st.nav.lookahead(toMain, laneEdge(g, first, 1), 500, st.store.cursor[toMain]!)).toBe(false);
    // 匝道车在中间一段上，同样按总共 3 条车道
    const mid = laneEdge(g, findRampSite(net, { x: 800, y: -1 }, 2)!.segmentId, 0);
    const car2 = sim.insertVehicle(mid, 100, 20, r.far);
    expect(st.nav.lookahead(car2, mid, 100, st.store.cursor[car2]!)).toBe(true);
    expect(st.nav.aheadNeed).toBe(3);
  });

  it('车头离分流节点超过 1500 m 时不启用；没有分流节点的场景（路口、延续节点）都不启用', () => {
    const net = mainline(3000);
    const r = addRamp(net, 'exit', 2600, { x: 2850, y: -150 });
    const { g } = compileNetwork(net);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const st = sim.engine;
    const upstream = st.g.edgeSegment[st.g.pred[st.g.predStart[laneEdge(g, r.auxSegments[0]!, 0)]!]!]!;
    const lane0 = laneEdge(g, upstream, 0);
    // 上游路段 2520 m 长：车头离分流节点所在路段超过 1500 m 时不启用，进入 1500 m 内启用（距离从车头算）
    const car = sim.insertVehicle(lane0, 100, 20, r.far);
    expect(st.nav.lookahead(car, lane0, 100, st.store.cursor[car]!)).toBe(false);
    const near = sim.insertVehicle(lane0, 1100, 20, r.far);
    expect(st.nav.lookahead(near, lane0, 1100, st.store.cursor[near]!)).toBe(true);
    expect(st.nav.aheadNeed).toBe(3);
    for (const name of ['cross', 'continuation', 'corridor'] as const) {
      const c = compileScenario(name);
      const s2 = new Simulation(c.g, { demandPerMinute: 0 }, 1).engine;
      for (let e = 0; e < c.g.laneEdgeCount; e++) expect(s2.nav.lookahead(0, e, 0, 0)).toBe(false);
    }
  });
});
