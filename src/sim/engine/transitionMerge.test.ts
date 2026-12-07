import { describe, expect, it } from 'vitest';
import { buildJunctionGeometry } from '../../core/geometry/junction';
import { isMotorUse } from '../../core/network/crossSections';
import { planSetLaneLinks } from '../../core/network/laneOperations';
import { segmentProfile } from '../../core/network/segmentProfile';
import { planAddRoad } from '../../core/network/operations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import type { SegmentId } from '../../core/network/types';
import { ACCEPT } from '../../core/testing/tier';
import { addRoad, v } from '../../core/testing/scenarios';
import { ONEWAY_3, compileNetwork, onewayRightAligned } from '../graph/testing';
import type { LaneGraph } from '../graph/types';
import { STEP_SECONDS } from './config';
import { Arrivals } from './ramp/testing';
import { Simulation } from './Simulation';
import { bodyOverlaps } from './testing';

// 变宽点（docs/modules/ramp-driving.md"车道变少"）：收掉的车道上的车在车道尽头之前全部并入留下的车道，没有防重叠、没有走到车道尽头。
// 收掉的车道上要有车：较宽路段另一端接一个路口，右转（双向路）或左转（单行路）进来的车落在收掉的那条车道上。

function laneEdge(g: LaneGraph, seg: SegmentId, lane: number): number {
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === seg && g.edgeLane[e] === lane) return e;
  throw new Error(`路段 ${seg} 没有车道 ${lane}`);
}

/**
 * 主干路从 x = −700 到 0（西端接一条南北向的次干路），在 0 处按 align 接次干路到 x = 200。
 * 边缘对齐的渐变段约 302 m，另一端是路口时只能用路段长度的 45%，所以主干路要 700 m。
 */
function arterialNet(align: 'center' | 'left' | 'right'): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(-700, 0), v(0, 0), { cs: 'arterial-3board-6' });
  addRoad(net, v(-700, -200), v(-700, 200));
  const node = net.nodeIds().find((id) => net.getNode(id)!.position.x === 0)!;
  const y = align === 'center' ? 0 : align === 'right' ? -8 : 8;
  const r = planAddRoad(net, {
    start: { kind: 'node', nodeId: node },
    end: { kind: 'point', position: v(200, y) },
    crossSectionId: 'collector-4',
    startElevation: 0,
    endElevation: 0,
    startAlign: align,
  });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

/**
 * 单行 3 车道（右侧红线对齐接单行 2 车道），西端接一条南北向的次干路。
 * 默认连接里唯一的左转还能落到第二条车道（额外落点），车会避开收掉的最左车道。车道连接让左转车道右侧的直行车道也左转、
 * 同样落在最左车道：驶向这个出口的左转有两条主连接，规则不加额外落点，左转车都落在收掉的车道上。
 */
function onewayNet(): RoadNetwork {
  const { net } = onewayRightAligned();
  addRoad(net, v(-400, -200), v(-400, 200));
  const node = net.nodeIds().find((id) => net.getNode(id)!.position.x === -400 && net.getNode(id)!.position.y === 0)!;
  const motor = buildJunctionGeometry(net, node)!.connections.filter(
    (c) => !c.alternate && isMotorUse(segmentProfile(net, net.getSegment(c.from.segment)!).lanes[c.from.laneIndex]!.use),
  );
  const left = motor.find((c) => c.turn === 'left' && net.getSegment(c.to.segment)!.crossSectionId === ONEWAY_3.id)!;
  const beside = motor.find((c) => c.turn === 'straight' && c.from.segment === left.from.segment && c.from.laneIndex === left.from.laneIndex - 1)!;
  const links = [...motor, { ...left, from: beside.from }].map((c) => ({ from: c.from, to: c.to }));
  const r = planSetLaneLinks(net, node, links);
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

/** 跑 minutes 分钟，返回统计、收掉车道上出现过的车数、从收掉车道并出去的车数、在收掉车道上停等最长的时间。 */
function run(net: RoadNetwork, wideCs: string, droppedLane: number, seed: number, minutes = 10) {
  const { g } = compileNetwork(net);
  const wide = net.segmentIds().find((s) => net.getSegment(s)!.crossSectionId === wideCs)!;
  const dropped = laneEdge(g, wide, droppedLane);
  expect(g.edgeLaneEnd[dropped]).toBeLessThan(Infinity);
  const sim = new Simulation(g, { demandPerMinute: 60, debugInvariants: true }, seed);
  const st = sim.engine;
  const onDropped = new Set<number>();
  const merged = new Set<number>();
  let maxWait = 0;
  const prevEdge = new Map<number, number>();
  for (let k = 0; k < minutes * 600; k++) {
    sim.step();
    for (let vv = 0; vv < st.store.highWater; vv++) {
      if (st.store.alive[vv] !== 1) continue;
      const id = st.store.id[vv]!;
      const e = st.store.edge[vv]!;
      if (e === dropped) {
        onDropped.add(id);
        maxWait = Math.max(maxWait, st.store.waitTime[vv]!);
      } else if (prevEdge.get(id) === dropped) {
        merged.add(id);
      }
      prevEdge.set(id, e);
    }
  }
  let remaining = 0;
  for (let vv = 0; vv < st.store.highWater; vv++) if (st.store.alive[vv] === 1 && st.store.edge[vv] === dropped) remaining++;
  return { s: sim.stats(), inv: sim.invariants, onDropped: onDropped.size, merged: merged.size, remaining, maxWait };
}

function expectMerged(r: ReturnType<typeof run>): void {
  expect(r.onDropped).toBeGreaterThan(5);
  // 走进收掉车道的车都并出去了，或者结束时还在上面（M5-P1 起按普通强制变道，离车道尽头不到 160 m 才一定换出去，
  // 渐变段之前的一段收掉的车道上可以开几百米）
  expect(r.merged + r.remaining).toBe(r.onDropped);
  // 结束时还在收掉车道上的车数随种子在 1～12 之间波动（M5-P80 时种子 1～6 的实测，改动前后范围相同），上限取 12
  expect(r.remaining).toBeLessThanOrEqual(12);
  expect(r.s.laneEndRuns).toBe(0);
  expect(r.s.antiOverlap).toBe(0);
  expect(r.s.deadlockBreaks).toBe(0);
  expect(r.inv).toMatchObject({ overlaps: 0, laneEndCrossed: 0, negativeSpeed: 0 });
  expect(r.maxWait).toBeLessThan(60);
}

describe('变宽点收掉的车道：车在尽头之前全部并入', () => {
  it('双向路中心对齐（主干路 → 次干路）：forward 最外侧一条向左并入', () => {
    const r = run(arterialNet('center'), 'arterial-3board-6', 6, 1);
    console.log(`中心对齐：收掉的车道上 ${r.onDropped} 辆，并出 ${r.merged} 辆，最长停等 ${r.maxWait.toFixed(1)} s，完成出行 ${r.s.completedTrips}`);
    expectMerged(r);
  });

  it('单行路右侧红线对齐：最左一条向右并入', () => {
    const r = run(onewayNet(), ONEWAY_3.id, 0, 1);
    console.log(`右侧对齐（单行）：收掉的车道上 ${r.onDropped} 辆，并出 ${r.merged} 辆，最长停等 ${r.maxWait.toFixed(1)} s，完成出行 ${r.s.completedTrips}`);
    expectMerged(r);
  });

  it.runIf(ACCEPT)('验收档：双向路左右对齐、多个种子', () => {
    for (const align of ['left', 'right'] as const) {
      for (const seed of [2, 3]) expectMerged(run(arterialNet(align), 'arterial-3board-6', 6, seed));
    }
    for (const seed of [2, 3]) expectMerged(run(onewayNet(), ONEWAY_3.id, 0, seed));
  }, 120_000);

  it('同一种子跑两次结果相同', () => {
    const a = run(arterialNet('right'), 'arterial-3board-6', 6, 4, 3);
    const b = run(arterialNet('right'), 'arterial-3board-6', 6, 4, 3);
    // 每步耗时（stepMs）不比较
    const strip = (r: typeof a) => ({ ...r, s: { ...r.s, stepMs: 0 } });
    expect(strip(b)).toEqual(strip(a));
  });
});

// 主线车流密、车速中等时（docs/modules/ramp-driving.md"车道变少"）：收掉的车道不按加速车道的规则（主线后车减速度不超过 rampYieldDecel、
// 不减速找间隙），按普通强制变道。主干路西端每小时 mainFlow 辆向东驶向 x = 600，x = −300 处南北向次干路右转、左转进来的车
// 落在收掉的车道上，变宽点在 x = 0（3 车道并成 2 车道，主线接近通行能力）。无信号，主线不被信号灯截成车队。
function denseNet(): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(-1000, 0), v(0, 0), { cs: 'arterial-4board-6' });
  addRoad(net, v(-300, -200), v(-300, 200));
  const node = net.nodeIds().find((id) => net.getNode(id)!.position.x === 0)!;
  const r = planAddRoad(net, {
    start: { kind: 'node', nodeId: node },
    end: { kind: 'point', position: v(600, 0) },
    crossSectionId: 'collector-4',
    startElevation: 0,
    endElevation: 0,
    startAlign: 'center',
  });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return net;
}

/** 跑 10 分钟：收掉的车道上停着（车速 < 0.5 m/s）的车·步、一辆车连续停着最长的时间（秒）、画面上车身相交的车辆对·步（每 5 步查一次）。 */
function runDense(mainFlow: number, seed: number) {
  const net = denseNet();
  const { g } = compileNetwork(net);
  const at = (x: number, y: number) => net.nodeIds().find((id) => net.getNode(id)!.position.x === x && net.getNode(id)!.position.y === y)!;
  const sim = new Simulation(g, { demandPerMinute: 0, autoSignals: false, debugInvariants: true }, seed);
  const arrivals = new Arrivals(
    [
      { origin: at(-1000, 0), dest: at(600, 0), perHour: mainFlow },
      { origin: at(-300, -200), dest: at(600, 0), perHour: 400 },
      { origin: at(-300, 200), dest: at(600, 0), perHour: 200 },
    ],
    seed + 100,
  );
  const st = sim.engine;
  let stoppedSteps = 0;
  let maxStop = 0;
  let bodyOverlapSteps = 0;
  const stopped = new Map<number, number>();
  for (let k = 0; k < 6000; k++) {
    arrivals.step(sim, STEP_SECONDS);
    sim.step();
    for (let vv = 0; vv < st.store.highWater; vv++) {
      const e = st.store.edge[vv]!;
      if (st.store.alive[vv] !== 1 || e >= g.laneEdgeCount || g.edgeLaneEnd[e] === Infinity) continue;
      const id = st.store.id[vv]!;
      if (st.store.v[vv]! < 0.5) {
        stoppedSteps++;
        const t = (stopped.get(id) ?? 0) + STEP_SECONDS;
        stopped.set(id, t);
        maxStop = Math.max(maxStop, t);
      } else stopped.delete(id);
    }
    if (k % 5 === 0) bodyOverlapSteps += bodyOverlaps(sim).length;
  }
  return { s: sim.stats(), inv: sim.invariants, stoppedSteps, maxStop, bodyOverlapSteps };
}

function expectDense(r: ReturnType<typeof runDense>, maxStop: number): void {
  expect(r.maxStop).toBeLessThan(maxStop);
  expect(r.s.laneEndRuns).toBe(0);
  expect(r.s.antiOverlap).toBe(0);
  expect(r.s.deadlockBreaks).toBe(0);
  expect(r.inv).toMatchObject({ overlaps: 0, laneEndCrossed: 0, negativeSpeed: 0 });
  // 小客车车长 6 m（M5-P23）后验收档的一次运行里有 1 个采样步出现车身相交（每 5 步采样一次），允许至多 2 个
  expect(r.bodyOverlapSteps).toBeLessThanOrEqual(2);
}

describe('变宽点收掉的车道：主线车流密、车速中等', () => {
  // 改动前（按加速车道的规则）种子 3：停着的车·步 13921（三个种子里连续停着最长 406 s）；改动后 1550、最长 26 s；
  // 转角半径和人行横道按规范定位（M5-P75，下游路口变大）后 2727、最长 38 s（种子 1、2、4、5 是 243～692）
  it('收掉车道上的车不全停在尽头等，不重叠', () => {
    const r = runDense(2800, 3);
    console.log(`密的主线（每小时 2800 辆）种子 3：收掉的车道上停着 ${r.stoppedSteps} 车·步，最长连续停 ${r.maxStop.toFixed(1)} s，完成出行 ${r.s.completedTrips}`);
    expect(r.stoppedSteps).toBeLessThan(3000);
    expectDense(r, 40);
  });

  // 改动前三个种子合计：每小时 2800 辆停着 21161 车·步、最长 406 s；3200 辆 15488 车·步、最长 131 s。
  // 改动后 1978、3637 车·步，最长都不到 30 s；小客车 6 m（M5-P23）后 2558、5578；4.8 m（M5-P62）后 2800 辆为 3828，上限相应放宽
  it.runIf(ACCEPT)('验收档：种子 1～3、主线每小时 2800 和 3200 辆', () => {
    for (const mainFlow of [2800, 3200]) {
      let stopped = 0;
      for (const seed of [1, 2, 3]) {
        const r = runDense(mainFlow, seed);
        stopped += r.stoppedSteps;
        // 小客车 4.8 m（M5-P62）后每小时 3200 辆种子 3 有一辆车在尽头前停了 67.6 s（其余 15 次运行都在 33 s 内，该种子合计只有 1708 车·步）；
        // 上限的目的是排除改动前 406 s 那种一直等，取 70 s
        expectDense(r, 70);
      }
      console.log(`密的主线（每小时 ${mainFlow} 辆）种子 1～3：收掉的车道上停着 ${stopped} 车·步`);
      expect(stopped).toBeLessThan(mainFlow === 2800 ? 5000 : 6500);
    }
  }, 300_000);
});
