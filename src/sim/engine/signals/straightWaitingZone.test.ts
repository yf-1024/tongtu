import { describe, expect, it } from 'vitest';
import { signalTemplate } from '../../../core/geometry/junctionControl';
import type { SignalPlan } from '../../../core/network/types';
import { junctionFrom } from '../../../core/testing/junctions';
import { ACCEPT } from '../../../core/testing/tier';
import { LaneGraphCompiler, compileLaneGraph } from '../../graph/compile';
import { type Compiled, compileNetwork, laneGraphDiff } from '../../graph/testing';
import { EDGE_CONNECTION, type LaneGraph, TURN_LEFT, TURN_STRAIGHT } from '../../graph/types';
import { BodyOverlapCounter } from '../junction/testing';
import { Simulation } from '../Simulation';
import { FLAG_ZONE } from '../vehicles';
import { LIGHT_RED } from './controller';
import { withControl } from './testing';

// 直行待行区的模拟（docs/modules/junction-signals.md"路口里等待"）和四相位自动配时默认的左转待转区。
// 场景在这里自己搭：arterial-4board-8 十字路口（每个进口一条左转、两条专用直行、一条右转车道），自动配时是感应控制的四相位。

function bigCross(): Compiled & { node: number } {
  const { net, j } = junctionFrom([
    [-150, 0, 150, 0, 'arterial-4board-8'],
    [0, -150, 0, 150, 'arterial-4board-8'],
  ]);
  return { ...compileNetwork(net), node: j.nodeId };
}

interface Run {
  readonly sim: Simulation;
  /** 驶出路口的车数（按转向）。 */
  readonly straights: number;
  readonly lefts: number;
  /** 走过的周期数（相位回到第一个的次数）。 */
  readonly rounds: number;
  /** 红灯时驶入有待行区的连接边的次数（左转、直行）。 */
  readonly zoneEntries: { left: number; straight: number };
  /** 待行区里、自己红灯时车头越过 waitStop 最多多少米（≤ 0 为没越过）。 */
  readonly maxBeyond: number;
  /** 一辆车在待行区里（FLAG_ZONE）连续停留的最长时间（秒）。 */
  readonly maxZoneStay: number;
}

function play(g: LaneGraph, steps: number, demand: number, seed: number): Run {
  const sim = new Simulation(g, { demandPerMinute: demand, debugInvariants: true }, seed);
  const body = new BodyOverlapCounter();
  const lastEdge = new Map<number, number>();
  const zoneSince = new Map<number, number>();
  let straights = 0;
  let lefts = 0;
  let rounds = 0;
  let prevPhase = -1;
  const zoneEntries = { left: 0, straight: 0 };
  let maxBeyond = -Infinity;
  let maxZoneStay = 0;
  for (let k = 0; k < steps; k++) {
    sim.step();
    body.update(sim.engine);
    const { store, signals } = sim.engine;
    if (signals.phase[0] !== prevPhase) {
      prevPhase = signals.phase[0]!;
      if (prevPhase === 0) rounds++;
    }
    const t = sim.engine.time;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const id = store.id[v]!;
      const e = store.edge[v]!;
      const before = lastEdge.get(id);
      lastEdge.set(id, e);
      if ((store.flags[v]! & FLAG_ZONE) !== 0) {
        if (!zoneSince.has(id)) zoneSince.set(id, t);
        maxZoneStay = Math.max(maxZoneStay, t - zoneSince.get(id)!);
      } else zoneSince.delete(id);
      if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeWaitStop[e]! > 0) {
        if (before !== e && signals.edgeLight(e) === LIGHT_RED) {
          if (g.edgeTurn[e] === TURN_LEFT) zoneEntries.left++;
          else zoneEntries.straight++;
        }
        if ((store.flags[v]! & FLAG_ZONE) !== 0 && signals.edgeLight(e) === LIGHT_RED) maxBeyond = Math.max(maxBeyond, store.s[v]! - g.edgeWaitStop[e]!);
      }
      if (before !== undefined && before !== e && g.edgeKind[before] === EDGE_CONNECTION) {
        if (g.edgeTurn[before] === TURN_STRAIGHT) straights++;
        if (g.edgeTurn[before] === TURN_LEFT) lefts++;
      }
    }
  }
  const s = sim.stats();
  expect(s.redLightEntries).toBe(0);
  expect(s.antiOverlap).toBe(0);
  expect(s.deadlockBreaks).toBe(0);
  expect(body.hits).toBe(0);
  expect(sim.engine.junctions.holds.zoneOverruns).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  return { sim, straights, lefts, rounds, zoneEntries, maxBeyond, maxZoneStay };
}

/** 定时四相位（模板），zones 为真时四个进口都设直行待行区。 */
function straightRun(zones: boolean, demand: number, seed: number) {
  const c = bigCross();
  const j = c.cache.getJunction(c.node)!;
  const base = signalTemplate('fourPhase', j)!;
  const approaches = j.arms.map((a) => a.segmentId);
  const plan: SignalPlan = zones ? { ...base, straightWaitingZones: approaches } : base;
  const compiler = new LaneGraphCompiler(c.net, c.cache);
  compiler.compile();
  const g = withControl(c, c.node, { kind: 'signal', plan });
  // 直行待行区（edgeWaitStop）随节点增量编译，与全量编译逐字段相同
  expect(laneGraphDiff(compiler.compile(), compileLaneGraph(c.net, c.cache))).toBeNull();
  compiler.dispose();
  let zoneEdges = 0;
  for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) if (g.edgeWaitStop[e]! > 0 && g.edgeTurn[e] === TURN_STRAIGHT) zoneEdges++;
  expect(zoneEdges).toBe(zones ? 8 : 0);
  const r = play(g, 6000, demand, seed);
  // 四相位每个周期两个直行相位（第 1、3 个）
  return { ...r, avg: r.straights / (r.rounds * 2) };
}

describe('直行待行区（arterial-4board-8 十字路口定时四相位，10 分钟）', () => {
  it('每分钟 200 次出行：有待行区时每个直行相位驶出的直行车不少于没有待行区；待行区里的车直行红灯时不越过 waitStop；不变量为 0', () => {
    const without = straightRun(false, 200, 3);
    const withZone = straightRun(true, 200, 3);
    console.log(
      `直行待行区 每分钟 200 次：没有待行区每个直行相位（两个对向进口合计）驶出直行车 ${without.avg.toFixed(2)}（${without.straights} / ${without.rounds * 2}），` +
        `完成 ${without.sim.stats().completedTrips}；有待行区 ${withZone.avg.toFixed(2)}（${withZone.straights} / ${withZone.rounds * 2}），` +
        `完成 ${withZone.sim.stats().completedTrips}，红灯时驶入待行区 ${withZone.zoneEntries.straight} 次，直行红灯时车头离 waitStop 最近 ${(-withZone.maxBeyond).toFixed(2)} m`,
    );
    expect(without.zoneEntries.straight).toBe(0);
    expect(withZone.zoneEntries.straight).toBeGreaterThan(20);
    expect(withZone.maxBeyond).toBeLessThanOrEqual(0);
    // 出行序列独立之后两次运行的出行完全相同，直行车数只取决于路口；种子 1～8 上两者逐辆相同。
    // 此前"更多"成立（193 → 238）是因为两次运行的出行序列随车辆行为漂移，不是待行区的效果（M4-G9 交付时已记单个种子 −2%～+23%）
    expect(withZone.avg).toBeGreaterThanOrEqual(without.avg);
  });

  it.runIf(ACCEPT)('另外两个种子、每分钟 120 和 300 次：不变量为 0，待行区里的车直行红灯时不越过 waitStop', () => {
    for (const [demand, seed] of [
      [120, 1],
      [300, 5],
    ] as const) {
      const without = straightRun(false, demand, seed);
      const r = straightRun(true, demand, seed);
      console.log(
        `直行待行区 每分钟 ${demand} 次、种子 ${seed}：每个直行相位驶出直行车 ${without.avg.toFixed(2)} → ${r.avg.toFixed(2)}，` +
          `完成 ${without.sim.stats().completedTrips} → ${r.sim.stats().completedTrips}，红灯时驶入待行区 ${r.zoneEntries.straight} 次`,
      );
      expect(r.maxBeyond).toBeLessThanOrEqual(0);
    }
  });
});

describe('四相位自动配时默认的左转待转区（感应控制）', () => {
  it('自动方案带待转区；左转车驶入待转区，不会因为后面没有同流向的车而在待转区里等过一个周期；不变量为 0', () => {
    const c = bigCross();
    const j = c.cache.getJunction(c.node)!;
    const control = j.control!;
    if (control.kind !== 'signal') throw new Error('应为信号灯');
    expect(control.autoPlan).toBe(true);
    expect(control.plan.actuated).toBe(true);
    expect(control.plan.waitingZones).toHaveLength(4);
    const auto = play(c.g, 6000, 120, 1);
    // 去掉待转区、其余相同的方案作对照，只打印，只在验收档跑
    const { waitingZones: _zones, ...plain } = control.plan;
    const without = ACCEPT ? play(withControl(c, c.node, { kind: 'signal', plan: plain }), 6000, 120, 1) : null;
    // 最长周期：四个相位的最长绿灯加黄灯、全红
    const cycle = control.plan.phases.reduce((t, p) => t + p.green + 5, 0);
    console.log(
      `自动四相位 每分钟 120 次：` +
        (without ? `没有待转区 完成 ${without.sim.stats().completedTrips}，驶出左转车 ${without.lefts}；` : '') +
        `默认待转区 完成 ${auto.sim.stats().completedTrips}，驶出左转车 ${auto.lefts}，红灯时驶入待转区 ${auto.zoneEntries.left} 次，` +
        `在待转区里最长 ${auto.maxZoneStay.toFixed(1)} s（最长周期 ${cycle} s）`,
    );
    expect(auto.zoneEntries.left).toBeGreaterThan(10);
    expect(auto.maxBeyond).toBeLessThanOrEqual(0);
    expect(auto.maxZoneStay).toBeLessThan(cycle);
  });
});
