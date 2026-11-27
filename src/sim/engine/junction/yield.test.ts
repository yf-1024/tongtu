import { describe, expect, it } from 'vitest';
import type { SegmentId } from '../../../core/network/types';
import { type Compiled, armSegment, compileScenario, compileScenarioWithoutSigns, connectionsBetween, junctionNode } from '../../graph/testing';
import { EDGE_CONNECTION, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT } from '../../graph/types';
import { Simulation } from '../Simulation';
import { J_WAIT_CONFLICT, J_WAIT_EXIT } from './rules';

// 路口让行的小场景：两辆车同时接近同一个路口，观察谁让谁。主干路 × 支路的场景去掉默认让行标志，测 M2 的让行规则。

interface Car {
  /** 从哪条臂驶入、从哪条臂驶出（方向向量指向臂的另一端）。 */
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
  /** 车头离停止线的距离（米）和初速度（m/s，不超过进口车道限速的 0.9 倍）。 */
  readonly dist: number;
  readonly speed: number;
  /** 同一对臂之间有多条连接时取第几条。 */
  readonly pick?: number;
}

interface Track {
  slot: number;
  id: number;
  conn: number;
  initSpeed: number;
  /** 最低车速（驶入连接边之前）。 */
  minSpeed: number;
  /** 出现过的等待状态。 */
  waited: Set<number>;
  /** 车头驶入连接边、驶出连接边的时刻。 */
  enter: number;
  leave: number;
}

function arm(c: Compiled, d: readonly [number, number]): SegmentId {
  return armSegment(c.net, junctionNode(c), d[0], d[1]);
}

function play(c: Compiled, cars: readonly Car[], seconds = 60) {
  const { g } = c;
  // 这里只看路口的让行：关掉靠右行驶的偏好，车辆不会在进口道上换到右侧车道、改走另一条连接边
  const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true, keepRightBias: 0 }, 1);
  const st = sim.engine;
  const tracks: Track[] = cars.map((car) => {
    const conns = connectionsBetween(g, arm(c, car.from), arm(c, car.to));
    const conn = conns[car.pick ?? 0]!;
    const lane = g.edgeInLane[conn]!;
    const speed = Math.min(car.speed, 0.9 * g.edgeSpeed[lane]!);
    const slot = sim.insertVehicle(lane, g.edgeLength[lane]! - car.dist, speed, g.edgeToNode[g.edgeOutLane[conn]!]!);
    expect(slot).toBeGreaterThanOrEqual(0);
    return { slot, id: st.store.id[slot]!, conn, initSpeed: speed, minSpeed: Infinity, waited: new Set(), enter: -1, leave: -1 };
  });
  for (let k = 0; k < seconds * 10; k++) {
    sim.step();
    for (const t of tracks) {
      const s = t.slot;
      if (st.store.alive[s] !== 1 || st.store.id[s] !== t.id) {
        if (t.leave < 0) t.leave = sim.time;
        continue;
      }
      const e = st.store.edge[s]!;
      if (g.edgeKind[e] === EDGE_CONNECTION) {
        expect(e).toBe(t.conn);
        if (t.enter < 0) t.enter = sim.time;
      } else if (t.enter >= 0 && t.leave < 0) {
        t.leave = sim.time;
      }
      if (t.enter < 0) t.minSpeed = Math.min(t.minSpeed, st.store.v[s]!);
      t.waited.add(st.store.junctionState[s]!);
    }
  }
  const s = sim.stats();
  expect(s.completedTrips).toBe(cars.length);
  expect(s.antiOverlap).toBe(0);
  expect(sim.invariants.conflictOccupied).toBe(0);
  expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  return { sim, tracks };
}

const W = [-1, 0] as const;
const E = [1, 0] as const;
const S = [0, -1] as const;
const N = [0, 1] as const;

describe('优先权：对方优先时让行，本方优先时不停', () => {
  it('道路等级：主干路直行不停，支路直行在停止线前等它通过', () => {
    const c = compileScenarioWithoutSigns('mixedClass');
    // 主干路由西向东的中间车道，支路由南向北；同时从 40 m 外以 10 m/s 驶来
    const { tracks } = play(c, [
      { from: W, to: E, dist: 40, speed: 10, pick: 1 },
      { from: S, to: N, dist: 40, speed: 10 },
    ]);
    const [main, minor] = tracks;
    expect(main!.waited.has(J_WAIT_CONFLICT)).toBe(false);
    expect(main!.minSpeed).toBeGreaterThan(0.9 * main!.initSpeed);
    expect(minor!.waited.has(J_WAIT_CONFLICT)).toBe(true);
    expect(minor!.enter).toBeGreaterThan(main!.enter);
  });

  it('转向等级：对向直行优先于左转，左转车等直行车通过', () => {
    const c = compileScenario('cross');
    const left = connectionsBetween(c.g, arm(c, W), arm(c, N));
    expect(c.g.edgeTurn[left[0]!]).toBe(TURN_LEFT);
    const { tracks } = play(c, [
      { from: W, to: N, dist: 30, speed: 8 },
      { from: E, to: W, dist: 30, speed: 8, pick: 1 },
    ]);
    const [turning, straight] = tracks;
    expect(c.g.edgeTurn[straight!.conn]).toBe(TURN_STRAIGHT);
    expect(straight!.waited.has(J_WAIT_CONFLICT)).toBe(false);
    expect(straight!.minSpeed).toBeGreaterThan(0.9 * straight!.initSpeed);
    expect(turning!.waited.has(J_WAIT_CONFLICT)).toBe(true);
    expect(turning!.enter).toBeGreaterThan(straight!.enter);
  });

  it('转向等级：汇入同一条出口车道时，左转优先于对向右转', () => {
    // mixedClass 北面支路只有一条驶离车道：主干路西进口左转与东进口右转都汇入它
    const c = compileScenarioWithoutSigns('mixedClass');
    const { tracks } = play(c, [
      { from: E, to: N, dist: 25, speed: 6 },
      { from: W, to: N, dist: 25, speed: 6 },
    ]);
    const [right, left] = tracks;
    expect(c.g.edgeTurn[right!.conn]).toBe(TURN_RIGHT);
    expect(c.g.edgeTurn[left!.conn]).toBe(TURN_LEFT);
    expect(left!.waited.has(J_WAIT_CONFLICT)).toBe(false);
    expect(right!.waited.has(J_WAIT_CONFLICT)).toBe(true);
    expect(right!.enter).toBeGreaterThan(left!.enter);
  });

  it('右方来车优先：同等级都直行，由西向东的车让由南向北的车', () => {
    const c = compileScenario('cross');
    const { tracks } = play(c, [
      { from: W, to: E, dist: 40, speed: 10 },
      { from: S, to: N, dist: 40, speed: 10 },
    ]);
    const [eastbound, northbound] = tracks;
    expect(northbound!.waited.has(J_WAIT_CONFLICT)).toBe(false);
    expect(northbound!.minSpeed).toBeGreaterThan(0.9 * northbound!.initSpeed);
    expect(eastbound!.waited.has(J_WAIT_CONFLICT)).toBe(true);
    expect(eastbound!.enter).toBeGreaterThan(northbound!.enter);
  });

  it('四个方向同时左转：放行按车道依次判定，对向的左转成对通过，不需要防死锁兜底', () => {
    const c = compileScenario('cross');
    const { sim, tracks } = play(c, [
      { from: W, to: N, dist: 15, speed: 0 },
      { from: N, to: E, dist: 15, speed: 0 },
      { from: E, to: S, dist: 15, speed: 0 },
      { from: S, to: W, dist: 15, speed: 0 },
    ]);
    for (const t of tracks) expect(c.g.edgeTurn[t.conn]).toBe(TURN_LEFT);
    expect(sim.stats().deadlockBreaks).toBe(0);
  });
});

describe('不堵路口', () => {
  it('出口车道排到路口时，后车停在停止线外，空出位置后再进入', () => {
    const c = compileScenario('cross');
    const { g } = c;
    // 关掉靠右行驶的偏好：两条出口车道同样堵着时，车辆不会为了靠右换到旁边的出口车道、给后车空出位置
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true, keepRightBias: 0 }, 1);
    const st = sim.engine;
    const conn = connectionsBetween(g, arm(c, W), arm(c, E))[0]!;
    const lane = g.edgeInLane[conn]!;
    const out = g.edgeOutLane[conn]!;
    const dest = g.edgeToNode[out]!;
    // 出口车道 16 m 处有静止障碍：只够进一辆车（车长 + s0 = 6.5 m，合流的连接再加半个车头时距）
    sim.setObstacle(out, 16);
    // 相邻的进口车道在实线区起点处堵住、相邻的出口车道同样在 16 m 处堵住：这里只看同一车道上的排队，车辆不能变道绕过去
    const side = g.edgeLeft[lane] !== -1 ? g.edgeLeft[lane]! : g.edgeRight[lane]!;
    const outSide = g.edgeLeft[out] !== -1 ? g.edgeLeft[out]! : g.edgeRight[out]!;
    expect(side).toBeGreaterThanOrEqual(0);
    expect(outSide).toBeGreaterThanOrEqual(0);
    sim.setObstacle(side, g.edgeSolidStart[side]!);
    sim.setObstacle(outSide, 16);
    const slots = [40, 60, 80].map((d) => sim.insertVehicle(lane, g.edgeLength[lane]! - d, 8, dest));
    let onConnection = 0;
    for (let k = 0; k < 600; k++) {
      sim.step();
      for (let v = 0; v < st.store.highWater; v++) if (st.store.alive[v] === 1 && st.store.edge[v] === conn) onConnection++;
    }
    // 第一辆停在出口车道上，第二辆停在停止线前，没有车停在路口里
    expect(st.store.edge[slots[0]!]).toBe(out);
    expect(st.store.edge[slots[1]!]).toBe(lane);
    expect(st.store.junctionState[slots[1]!]).toBe(J_WAIT_EXIT);
    expect(st.store.s[slots[1]!]).toBeLessThanOrEqual(g.edgeLength[lane]!);
    expect(st.store.s[slots[1]!]).toBeGreaterThan(g.edgeLength[lane]! - 3);
    expect(st.store.v[slots[1]!]).toBeLessThan(0.05);
    // 只有第一辆车通过时在连接边上
    expect(onConnection).toBeLessThan(100);
    sim.setObstacle(out, null);
    sim.setObstacle(side, null);
    sim.setObstacle(outSide, null);
    for (let k = 0; k < 600; k++) sim.step();
    expect(sim.stats().completedTrips).toBe(3);
    expect(sim.stats().antiOverlap).toBe(0);
    expect(sim.stats().invariantViolations).toBe(0);
  });
});

describe('防死锁兜底', () => {
  it('优先的一方停着不动时，等待超过 20 s 的车被放行，计数增加', () => {
    const c = compileScenario('cross');
    const { g } = c;
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0, debugInvariants: true }, 1);
    // 由南向北的直行优先于由西向东的直行（右方来车）。南进口的车停在停止线前 10 m，前方 1 m 有障碍，走不了
    const priority = connectionsBetween(g, arm(c, S), arm(c, N))[0]!;
    const pLane = g.edgeInLane[priority]!;
    const pAt = g.edgeLength[pLane]! - 10;
    sim.setObstacle(pLane, pAt + 1);
    const blocked = sim.insertVehicle(pLane, pAt, 0, g.edgeToNode[g.edgeOutLane[priority]!]!);
    const yielding = connectionsBetween(g, arm(c, W), arm(c, E))[0]!;
    const yLane = g.edgeInLane[yielding]!;
    const waiter = sim.insertVehicle(yLane, g.edgeLength[yLane]! - 20, 5, g.edgeToNode[g.edgeOutLane[yielding]!]!);
    const st = sim.engine;
    for (let k = 0; k < 150; k++) sim.step();
    expect(st.store.junctionState[waiter]).toBe(J_WAIT_CONFLICT);
    for (let k = 0; k < 600; k++) sim.step();
    const s = sim.stats();
    expect(s.deadlockBreaks).toBe(1);
    expect(s.completedTrips).toBe(1);
    expect(st.store.alive[blocked]).toBe(1);
    sim.setObstacle(pLane, null);
    for (let k = 0; k < 600; k++) sim.step();
    expect(sim.stats().completedTrips).toBe(2);
    expect(sim.stats().invariantViolations).toBe(0);
  });
});
