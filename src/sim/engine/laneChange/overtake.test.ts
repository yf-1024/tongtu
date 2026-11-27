import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { EDGE_LANE } from '../../graph/types';
import { LEADER_STOP } from '../leader';
import { SnapshotView } from '../../snapshot';
import { Simulation } from '../Simulation';
import { type LaneChangeEvent, onewayTwoLanes, stepWithLaneChanges } from './testing';

// 自由变道（MOBIL）：双车道上的慢车被超车；只在允许变道的地方变道；变道后后车立即跟随。

const SLOW_FACTOR = 0.4;

/**
 * 1500 m 单行双车道（限速 60 km/h），右侧车道 200 m 处一辆慢车（期望速度为限速的 40%），
 * 它后面同一车道上每隔 30 m 一辆正常车。跑到全部到达。
 */
function slowCar(separated: boolean) {
  const { g } = onewayTwoLanes(1500, separated);
  const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 3);
  const st = sim.engine;
  // 边 0、1 是车道 0（左）、车道 1（右）
  const lane = 1;
  expect(g.edgeKind[lane]).toBe(EDGE_LANE);
  const dest = g.edgeToNode[lane]!;
  const slow = sim.insertVehicle(lane, 200, 6, dest);
  st.store.speedFactor[slow] = SLOW_FACTOR;
  const slowId = st.store.id[slow]!;
  const followers = [170, 140, 110, 80, 50, 20].map((s) => sim.insertVehicle(lane, s, 10, dest));
  const ids = followers.map((f) => st.store.id[f]!);
  // 每辆跟随车直接跟在慢车后面（同一车道、间距 40 m 以内）的累计时间
  const stuck = new Map<number, number>();
  const arrival = new Map<number, number>();
  const events: LaneChangeEvent[] = [];
  for (let k = 0; k < 6000 && sim.stats().vehicles > 0; k++) {
    stepWithLaneChanges(sim, events);
    for (const [slot, id] of [[slow, slowId] as const, ...followers.map((f, i) => [f, ids[i]!] as const)]) {
      if ((st.store.alive[slot] !== 1 || st.store.id[slot] !== id) && !arrival.has(id)) arrival.set(id, sim.time);
    }
    if (st.store.alive[slow] !== 1 || st.store.id[slow] !== slowId) continue;
    const b = st.store.behind[slow]!;
    if (b !== -1 && st.store.s[slow]! - st.store.length[slow]! - st.store.s[b]! < 40) {
      const id = st.store.id[b]!;
      stuck.set(id, (stuck.get(id) ?? 0) + 0.1);
    }
  }
  const s = sim.stats();
  expect(s.completedTrips).toBe(7);
  expect(s.antiOverlap).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  const passedSlow = ids.filter((id) => arrival.get(id)! < arrival.get(slowId)!).length;
  const maxStuck = Math.max(0, ...stuck.values());
  return { sim, events, passedSlow, maxStuck };
}

describe('自由变道（MOBIL）', () => {
  it('双车道有一辆慢车：后车变道超车，慢车后面不会长时间排队', () => {
    const { sim, events, passedSlow, maxStuck } = slowCar(false);
    console.log(`慢车超车：变道 ${sim.stats().laneChanges} 次，超过慢车 ${passedSlow} / 6 辆，跟在慢车后面最长 ${maxStuck.toFixed(1)} s`);
    expect(passedSlow).toBe(6);
    expect(maxStuck).toBeLessThan(15);
    expect(sim.stats().mandatoryLaneChanges).toBe(0);
    // 每次变道都换到相邻车道，弧长比例不变（直路上两条车道等长）
    for (const ev of events) {
      expect(ev.to === sim.engine.g.edgeLeft[ev.from] || ev.to === sim.engine.g.edgeRight[ev.from]).toBe(true);
    }
  });

  it('两条同向车道之间有分隔带：不变道，后车一直跟在慢车后面', () => {
    const { sim, passedSlow } = slowCar(true);
    expect(sim.stats().laneChanges).toBe(0);
    expect(passedSlow).toBe(0);
  });

  it('变道后横向偏移按行驶距离线性衰减（约 30 m 到 0），快照朝向与显示位置的移动方向一致，冷却 3 s 内不再变道', () => {
    const { sim, st, car, events } = changeLeft();
    // 从右侧车道（车道 1）换到左侧，显示位置先留在新车道中心右侧一个车道宽（向右为正）
    expect(st.store.edge[car]).toBe(0);
    expect(st.store.lateralOffset[car]).toBeCloseTo(3.5, 6);
    const s0 = st.store.s[car]!;
    let prev = snapshot(sim);
    let checked = 0;
    let maxDiff = 0;
    for (let i = 0; i < 40; i++) {
      stepWithLaneChanges(sim, events);
      const off = st.store.lateralOffset[car]!;
      const travelled = st.store.s[car]! - s0;
      // 每步按本步开始时的车速衰减，与实际行驶距离差一个加速度项
      expect(Math.abs(off - Math.max(0, 3.5 * (1 - travelled / 30)))).toBeLessThan(0.02);
      const cur = snapshot(sim);
      if (off > 0) {
        // 显示位置在这一步里的移动方向与快照里的朝向
        const move = Math.atan2(cur.y(0) - prev.y(0), cur.x(0) - prev.x(0));
        maxDiff = Math.max(maxDiff, Math.abs(angleDiff(move, cur.heading(0))));
        checked++;
      }
      prev = cur;
    }
    expect(checked).toBeGreaterThan(5);
    expect(maxDiff).toBeLessThan((10 * Math.PI) / 180);
    expect(st.store.lateralOffset[car]).toBe(0);
    // 偏移衰减完后朝向回到车道方向
    expect(prev.heading(0)).toBeCloseTo(0, 4);
    expect(events.filter((e) => e.slot === car).length).toBe(1);
  });

  it('变道过程中停下的车：横向偏移按时间在约 3.5 s 内衰减完（docs/modules/lane-change.md"横向偏移与朝向"），停着时车头不转', () => {
    const { sim, st, car, events } = changeLeft();
    // 新车道上前方 5 m 处有静止障碍，车在偏移衰减完之前停下；延长冷却，不让它再换回右侧车道
    sim.setObstacle(0, st.store.s[car]! + 5);
    st.store.laneChangeCooldown[car] = 1e9;
    const t0 = sim.time;
    let k = 0;
    while (st.store.v[car]! > 0 && k++ < 300) stepWithLaneChanges(sim, events);
    expect(st.store.v[car]).toBe(0);
    const off = st.store.lateralOffset[car]!;
    expect(off).toBeGreaterThan(0);
    // 停着时车头朝车道方向；显示位置朝新车道移动（偏移变小）
    expect(snapshot(sim).heading(0)).toBeCloseTo(0, 2);
    stepWithLaneChanges(sim, events);
    expect(st.store.lateralOffset[car]).toBeLessThan(off);
    while (st.store.lateralOffset[car] !== 0 && k++ < 300) stepWithLaneChanges(sim, events);
    expect(st.store.lateralOffset[car]).toBe(0);
    // 按时间衰减：3.5 m 的偏移 3.5 s 衰减完（加一步的余量）
    expect(sim.time - t0).toBeLessThanOrEqual(3.5 + 0.1 + 1e-9);
    expect(snapshot(sim).heading(0)).toBeCloseTo(0, 2);
  });

  // M5-P57：车速 2～5 m/s 时偏移仍在按时间衰减，车头要明显转向新车道（改前只转约 3°，车身像横着平移）
  it('变道中减速到 2～5 m/s：车头转向新车道，偏角不小于 8°，不超过 15°', () => {
    const { sim, st, car, events } = changeLeft();
    sim.setObstacle(0, st.store.s[car]! + 20);
    st.store.laneChangeCooldown[car] = 1e9;
    let maxTurn = 0;
    let seen = 0;
    for (let k = 0; k < 300 && st.store.lateralOffset[car] !== 0; k++) {
      stepWithLaneChanges(sim, events);
      const v = st.store.v[car]!;
      const off = st.store.lateralOffset[car]!;
      if (v < 2 || v > 5 || off < 1) continue;
      seen++;
      // 偏移向右为正：换到左侧车道，车头向左（朝向角为正）
      maxTurn = Math.max(maxTurn, snapshot(sim).heading(0));
    }
    expect(seen).toBeGreaterThan(0);
    expect(maxTurn).toBeGreaterThan((8 * Math.PI) / 180);
    expect(maxTurn).toBeLessThan((15 * Math.PI) / 180);
  });
});

/** 单行双车道，右侧车道前方有静止障碍：车辆换到左侧车道，返回刚变道后的状态。 */
function changeLeft() {
  const { g } = onewayTwoLanes(1500, false);
  const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 3);
  const st = sim.engine;
  sim.setObstacle(1, 260);
  const car = sim.insertVehicle(1, 150, 12, g.edgeToNode[1]!);
  const events: LaneChangeEvent[] = [];
  let k = 0;
  while (events.length === 0 && k++ < 300) stepWithLaneChanges(sim, events);
  expect(events[0]!.slot).toBe(car);
  return { sim, st, car, events };
}

function snapshot(sim: Simulation): SnapshotView {
  const buf = new ArrayBuffer(sim.snapshotBytes());
  expect(sim.writeSnapshot(buf)).toBe(true);
  return new SnapshotView(buf);
}

/** 两个方向角之差，落在 (−π, π]。 */
function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

describe('变道只在允许的地方发生', () => {
  it('十字路口大流量：变道都在实线区之前、换到相邻车道；变道后目标车道上的后车立即把这辆车当作前车', () => {
    const { g } = compileScenario('threeBoard');
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 90, debugInvariants: true }, 7);
    const st = sim.engine;
    const events: LaneChangeEvent[] = [];
    let checkedFollowers = 0;
    for (let k = 0; k < 6000; k++) {
      const before = events.length;
      stepWithLaneChanges(sim, events);
      for (let i = before; i < events.length; i++) {
        const ev = events[i]!;
        expect(ev.fromS).toBeLessThan(g.edgeSolidStart[ev.from]!);
        if (ev.to >= g.laneEdgeCount || st.rg.edgeDs[ev.to] !== st.rg.edgeDs[ev.from]) continue;
        expect(ev.to === g.edgeLeft[ev.from] || ev.to === g.edgeRight[ev.from]).toBe(true);
        // 后车找前车时找到的是这辆车（或者更近的停车点）
        const f = st.store.behind[ev.slot]!;
        if (f === -1) continue;
        st.leader.find(f, st.store.edge[f]!, st.store.s[f]!, st.store.cursor[f]!, st.leaderRange(f), st.store.ahead[f]!);
        expect(st.leader.leader === ev.slot || st.leader.leader === LEADER_STOP).toBe(true);
        checkedFollowers++;
      }
    }
    const s = sim.stats();
    console.log(`三块板十字路口每分钟 90 次出行 10 分钟：变道 ${s.laneChanges} 次（强制 ${s.mandatoryLaneChanges}），检查了 ${checkedFollowers} 次后车，走错车道 ${s.wrongLaneReroutes}，完成 ${s.completedTrips}`);
    expect(events.length).toBeGreaterThan(50);
    expect(checkedFollowers).toBeGreaterThan(10);
    expect(s.antiOverlap).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  }, 60000);

  it('实线区内不变道：把整条车道都设为实线区后没有变道', () => {
    const { g: g0 } = onewayTwoLanes(1500, false);
    const g = { ...g0, edgeSolidStart: new Float64Array(g0.edgeCount) };
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0 }, 3);
    const slow = sim.insertVehicle(0, 200, 6, g.edgeToNode[0]!);
    sim.engine.store.speedFactor[slow] = SLOW_FACTOR;
    for (const s of [150, 100, 50]) sim.insertVehicle(0, s, 10, g.edgeToNode[0]!);
    for (let k = 0; k < 3000; k++) sim.step();
    expect(sim.stats().laneChanges).toBe(0);
    expect(sim.stats().completedTrips).toBe(4);
  });
});
