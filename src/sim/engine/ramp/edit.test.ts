import { describe, expect, it } from 'vitest';
import { planRemoveSegment } from '../../../core/network/operations';
import type { RoadNetwork } from '../../../core/network/RoadNetwork';
import { STEP_SECONDS } from '../config';
import { Simulation } from '../Simulation';
import { Arrivals, addRamp, auxEdge, compileNetwork, mainNode, mainline, splitRecords, splitStraight } from './testing';

// 修改路网时附加车道和匝道上的车（docs/modules/ramp-driving.md"修改路网"）：切分主线时车辆保留，拆匝道只移除匝道和附加车道上的车。

/** 主线 3000 m，x = 1000 处修入口，按主线每小时 2400 辆、匝道每小时 900 辆跑 2 分钟，加速车道和匝道上都有车。 */
function setup(): { net: RoadNetwork; sim: Simulation; entry: ReturnType<typeof addRamp>; arrivals: Arrivals } {
  const net = mainline(3000);
  const entry = addRamp(net, 'entry', 1000, { x: 800, y: -150 });
  const { g } = compileNetwork(net);
  const end = mainNode(net, 3000);
  const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 3);
  const arrivals = new Arrivals(
    [
      { origin: mainNode(net, 0), dest: end, perHour: 2400 },
      { origin: entry.far, dest: end, perHour: 900 },
    ],
    5,
  );
  for (let k = 0; k < 1200; k++) {
    arrivals.step(sim, STEP_SECONDS);
    sim.step();
  }
  return { net, sim, entry, arrivals };
}

/** 每辆车（按编号）所在边的路段和车道号；在连接边上的车道号为 -1。 */
function positions(sim: Simulation): Map<number, { seg: number; lane: number }> {
  const st = sim.engine;
  const g = st.g;
  const out = new Map<number, { seg: number; lane: number }>();
  for (let v = 0; v < st.store.highWater; v++) {
    if (st.store.alive[v] !== 1) continue;
    const e = st.store.edge[v]!;
    out.set(st.store.id[v]!, e < g.laneEdgeCount ? { seg: g.edgeSegment[e]!, lane: g.edgeLane[e]! } : { seg: g.edgeSegment[e]!, lane: -1 });
  }
  return out;
}

function step(sim: Simulation, arrivals: Arrivals, n: number): void {
  for (let k = 0; k < n; k++) {
    arrivals.step(sim, STEP_SECONDS);
    sim.step();
  }
}

describe('修改路网时附加车道和匝道上的车', () => {
  it('在加速车道所在路段中间切开主线：所有车保留，加速车道上的车留在切出的加速车道上', () => {
    const { net, sim, entry, arrivals } = setup();
    const accelSeg = entry.auxSegments[0]!;
    const accel = auxEdge(sim.engine.g, accelSeg);
    const before = positions(sim);
    const onAccel = [...before].filter(([, p]) => p.seg === accelSeg && p.lane === 3).map(([id]) => id);
    expect(onAccel.length).toBeGreaterThan(0);
    const s0 = sim.engine.store.s[[...Array(sim.engine.store.highWater).keys()].find((v) => sim.engine.store.edge[v] === accel)!]!;
    // 切在加速车道上第一辆车车头之前 20 m 以外（车身不落进新节点）
    const cut = Math.max(30, s0 - 30);
    const cs = splitStraight(net, accelSeg, cut);
    net.applyChangeset(cs, 'forward');
    sim.setGraph(compileNetwork(net).g, splitRecords(cs));
    expect(sim.stats().editRemovedVehicles).toBe(0);
    const after = positions(sim);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const id of onAccel) {
      const p = after.get(id)!;
      expect(cs.splits![0]!.pieces).toContain(p.seg);
      expect(p.lane).toBe(3);
    }
    step(sim, arrivals, 1200);
    const s = sim.stats();
    expect(s.antiOverlap).toBe(0);
    expect(s.laneEndRuns).toBe(0);
    expect(s.invariantViolations).toBe(0);
  });

  it('修下游出口、与加速车道贯通成辅助车道（主线合并接缝、切分）：所有车保留', () => {
    const { net, sim, entry, arrivals } = setup();
    const before = positions(sim);
    expect([...before.values()].some((p) => p.seg === entry.auxSegments[0] && p.lane === 3)).toBe(true);
    const exit = addRamp(net, 'exit', 1350, { x: 1500, y: -150 });
    expect(exit.through).toBe(true);
    sim.setGraph(compileNetwork(net).g, splitRecords(exit.changeset));
    expect(sim.stats().editRemovedVehicles).toBe(0);
    const after = positions(sim);
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [id, p] of before) if (p.lane === 3) expect(after.get(id)!.lane).toBe(3);
    step(sim, arrivals, 1200);
    expect(sim.stats().antiOverlap).toBe(0);
    expect(sim.stats().invariantViolations).toBe(0);
  });

  it('拆入口匝道：只移除匝道和加速车道上的车，主线上的车保留', () => {
    const { net, sim, entry } = setup();
    const before = positions(sim);
    const doomed = [...before].filter(([, p]) => entry.rampSegments.includes(p.seg) || (p.seg === entry.auxSegments[0] && p.lane === 3)).map(([id]) => id);
    expect(doomed.length).toBeGreaterThan(2);
    const r = planRemoveSegment(net, entry.rampSegments[0]!);
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    // 附加车道去掉后主线接缝合并回去
    expect(net.segmentIds().filter((sid) => net.getSegment(sid)!.auxLanes).length).toBe(0);
    sim.setGraph(compileNetwork(net).g, splitRecords(r.changeset));
    const after = positions(sim);
    expect(sim.stats().editRemovedVehicles).toBe(doomed.length);
    for (const id of before.keys()) expect(after.has(id)).toBe(!doomed.includes(id));
    const end = mainNode(net, 3000);
    const arrivals = new Arrivals([{ origin: mainNode(net, 0), dest: end, perHour: 2400 }], 7);
    step(sim, arrivals, 600);
    expect(sim.stats().antiOverlap).toBe(0);
    expect(sim.stats().invariantViolations).toBe(0);
  });
});
