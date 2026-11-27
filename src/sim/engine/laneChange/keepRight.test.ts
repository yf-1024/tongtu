import { describe, expect, it } from 'vitest';
import type { SimConfig } from '../config';
import { Simulation } from '../Simulation';
import { type LaneChangeEvent, onewayTwoLanes, stepWithLaneChanges } from './testing';

// 靠右行驶（docs/modules/lane-change.md"靠右行驶"）：车流畅通时走右侧车道，从左侧超车，不从右侧超车。
// 场景都是由西向东的单行双车道直路（限速 60 km/h）。

const LIMIT = 60 / 3.6;

function road(length: number, config: Partial<SimConfig> = {}, seed = 11) {
  const { g } = onewayTwoLanes(length, false);
  // 行驶方向左侧的车道没有左侧相邻车道
  const left = g.edgeLeft[0] === -1 ? 0 : 1;
  const right = g.edgeRight[left]!;
  expect(g.edgeLeft[right]).toBe(left);
  const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true, ...config }, seed);
  return { g, sim, st: sim.engine, left, right, dest: g.edgeToNode[left]! };
}

function expectClean(sim: Simulation): void {
  expect(sim.stats().antiOverlap).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
}

/**
 * 每小时约 600 辆车驶入 3 km 的路，稳定 3 分钟后每秒统计一次，共 5 分钟，返回右侧车道上车辆数的累计和全部车辆数的累计。
 */
function rightShare(config: Partial<SimConfig>, seed: number): { onRight: number; total: number } {
  const { sim, st, right } = road(3000, { demandPerMinute: 10, ...config }, seed);
  let onRight = 0;
  let total = 0;
  for (let k = 0; k < 4800; k++) {
    sim.step();
    if (k < 1800 || k % 10 !== 0) continue;
    for (let v = 0; v < st.store.highWater; v++) {
      if (st.store.alive[v] !== 1) continue;
      total++;
      if (st.store.edge[v] === right) onRight++;
    }
  }
  expectClean(sim);
  expect(total).toBeGreaterThan(5000);
  return { onRight, total };
}

/** 6 个随机种子合计的右侧车道占比，以及每个种子各自的占比。 */
function pooledShare(config: Partial<SimConfig>): { share: number; each: number[] } {
  let onRight = 0;
  let total = 0;
  const each: number[] = [];
  for (let seed = 1; seed <= 6; seed++) {
    const r = rightShare(config, seed);
    onRight += r.onRight;
    total += r.total;
    each.push(r.onRight / r.total);
  }
  return { share: onRight / total, each };
}

describe('靠右行驶', () => {
  // 车辆的期望车速相差可达 20%，快车追上右侧车道上下一辆慢车时，向右变道的收益是负的，会留在左侧车道；
  // 单个种子的占比在约 65%–78% 之间（小客车最大加速度按真实车辆标定后，合计 67.6%），所以按 6 个种子合计判断
  it('每小时约 600 辆车：大多数车走右侧车道', () => {
    const kept = pooledShare({});
    const symmetric = pooledShare({ keepRightBias: 0, noRightPassSpeed: Infinity });
    const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
    console.log(`右侧车道车辆占比（6 个种子合计）：靠右行驶 ${pct(kept.share)}（各种子 ${kept.each.map(pct).join(' / ')}），左右对称 ${pct(symmetric.share)}（${symmetric.each.map(pct).join(' / ')}）`);
    expect(kept.share).toBeGreaterThanOrEqual(0.65);
    expect(Math.abs(symmetric.share - 0.5)).toBeLessThan(0.05);
  }, 60000);

  it('右侧车道有一辆慢车：后车从左侧超过它，超过后 30 s 内回到右侧车道', () => {
    const { sim, st, left, right, dest } = road(2000);
    const slow = sim.insertVehicle(right, 300, 8, dest);
    st.store.speedFactor[slow] = 0.5;
    const car = sim.insertVehicle(right, 150, 15, dest);
    const events: LaneChangeEvent[] = [];
    /** 本车每次变道的时刻和换到的车道。 */
    const changes: { time: number; to: number }[] = [];
    let passedAt = -1;
    let passedOn = -1;
    for (let k = 0; k < 1500 && st.store.alive[car] === 1; k++) {
      const n = events.length;
      stepWithLaneChanges(sim, events);
      for (let i = n; i < events.length; i++) if (events[i]!.slot === car) changes.push({ time: sim.time, to: events[i]!.to });
      if (passedAt < 0 && st.store.s[car]! > st.store.s[slow]!) {
        passedAt = sim.time;
        passedOn = st.store.edge[car]!;
      }
    }
    const back = changes.find((ch) => ch.to === right);
    console.log(`慢车：后车在 ${changes.map((ch) => `${ch.time.toFixed(1)} s 换到${ch.to === left ? '左' : '右'}侧`).join('，')}；${passedAt.toFixed(1)} s 超过慢车`);
    expect(changes[0]?.to).toBe(left);
    expect(passedOn).toBe(left);
    expect(passedAt).toBeGreaterThan(0);
    expect(back).toBeDefined();
    expect(back!.time).toBeGreaterThan(passedAt);
    expect(back!.time - passedAt).toBeLessThan(30);
    expectClean(sim);
  });

  it('左侧车道有一辆慢车、右侧车道空着：慢车换到右侧车道', () => {
    const { sim, st, right, dest } = road(2000);
    const slow = sim.insertVehicle(1 - right, 300, 8, dest);
    st.store.speedFactor[slow] = 0.5;
    const events: LaneChangeEvent[] = [];
    for (let k = 0; k < 100; k++) stepWithLaneChanges(sim, events);
    expect(events.map((ev) => [ev.slot, ev.to])).toEqual([[slow, right]]);
    expectClean(sim);
  });

  it('左侧车道车流约 50 km/h，右侧车道的车期望车速更高：车头不超过左前车的车头', () => {
    const run = (config: Partial<SimConfig>) => {
      const { sim, st, left, right, dest } = road(2000, config);
      const platoon = [100, 140, 180, 220, 260, 300].map((s) => sim.insertVehicle(left, s, 50 / 3.6, dest));
      for (const x of platoon) st.store.speedFactor[x] = 50 / 3.6 / LIMIT;
      const car = sim.insertVehicle(right, 40, 16, dest);
      st.store.speedFactor[car] = 1.1;
      let passed = 0;
      let minLead = Infinity;
      for (let k = 0; k < 900; k++) {
        // 左侧车道的车保持在左侧车道：每步重置变道冷却
        for (const x of platoon) st.store.laneChangeCooldown[x] = st.config.laneChangeCooldown;
        sim.step();
        expect(st.store.edge[car]).toBe(right);
        // 本车车头之前的左侧车辆数（两条车道等长，弧长可以直接比较）
        const ahead = platoon.filter((x) => st.store.s[x]! > st.store.s[car]!).length;
        passed = Math.max(passed, platoon.length - ahead);
        const front = platoon.find((x) => st.store.s[x]! > st.store.s[car]!);
        if (front !== undefined) minLead = Math.min(minLead, st.store.s[front]! - st.store.s[car]!);
      }
      expectClean(sim);
      return { passed, minLead, speed: st.store.v[car]! };
    };
    const kept = run({});
    const free = run({ noRightPassSpeed: Infinity });
    console.log(`不从右侧超车：超过左侧车辆 ${kept.passed} 辆，车头落后左前车车头最少 ${kept.minLead.toFixed(1)} m，最终车速 ${(kept.speed * 3.6).toFixed(1)} km/h；不限制时超过 ${free.passed} 辆`);
    expect(kept.passed).toBe(0);
    expect(kept.speed).toBeLessThan(52 / 3.6);
    // 不限制时它会从右侧超过整个车队，说明上面的结果来自这条规则
    expect(free.passed).toBe(6);
  });

  it('左侧车道排队（慢于 30 km/h）、右侧车道畅通：右侧车道的车照常开过去', () => {
    const { sim, st, left, right, dest } = road(2000);
    const queue: number[] = [];
    for (let s = 300; s > 80; s -= 9) queue.push(sim.insertVehicle(left, s, 20 / 3.6, dest));
    for (const x of queue) st.store.speedFactor[x] = 20 / 3.6 / LIMIT;
    const car = sim.insertVehicle(right, 40, 16, dest);
    st.store.speedFactor[car] = 1;
    let minSpeed = Infinity;
    for (let k = 0; k < 400; k++) {
      for (const x of queue) st.store.laneChangeCooldown[x] = st.config.laneChangeCooldown;
      sim.step();
      minSpeed = Math.min(minSpeed, st.store.v[car]!);
    }
    expect(st.store.edge[car]).toBe(right);
    // 超过了整个排队
    for (const x of queue) expect(st.store.s[car]!).toBeGreaterThan(st.store.s[x]!);
    expect(minSpeed).toBeGreaterThan(15.5);
    expectClean(sim);
  });
});
