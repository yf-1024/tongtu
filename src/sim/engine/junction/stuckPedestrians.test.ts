import { describe, expect, it } from 'vitest';
import { type Compiled, armSegment, compileScenario, connectionsBetween, junctionNode } from '../../graph/testing';
import { WALK_SPEED } from '../pedestrians/pedestrians';
import { Simulation } from '../Simulation';
import { J_WAIT_CONFLICT, J_WAIT_PED } from './rules';

// 防死锁兜底（stuck.ts）与路口里等行人的车（M5-P204）：驶入路口的右转车停在出口横道前等人，
// 同一出口车道的直行车在路口里按合流让它；两辆车都停着超过 deadlockWait，但不是死锁，不兜底。

function conns(c: Compiled, from: readonly [number, number], to: readonly [number, number]): number[] {
  const node = junctionNode(c);
  return connectionsBetween(c.g, armSegment(c.net, node, from[0], from[1]), armSegment(c.net, node, to[0], to[1]));
}

describe('路口里等行人的车不触发防死锁兜底', () => {
  it('右转车在路口里等出口横道上的人、直行车让它：一直有人时不兜底，人走完后两辆车都驶离路口', () => {
    const c = compileScenario('cross');
    const { g } = c;
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    // 南进口右转驶向东出口；西进口直行驶入同一条出口车道，在右转车的出口横道之前与它合流
    const right = conns(c, [0, -1], [1, 0])[0]!;
    const out = g.edgeOutLane[right]!;
    const straight = conns(c, [-1, 0], [1, 0]).find((e) => g.edgeOutLane[e] === out)!;
    // 右转连接边穿过的最后一条横道是出口横道
    let crossing = -1;
    for (let i = g.edgeCrossingStart[right]!; i < g.edgeCrossingStart[right + 1]!; i++) {
      if (crossing === -1 || g.crossingSIn[i]! > g.crossingSIn[crossing]!) crossing = i;
    }
    const walk = g.crossingWalk[crossing]!;
    const people = st.pedestrians!.people[walk]!;
    // 开始时横道上已经站满了正在走的人
    for (let t = -10; t < 0; t++) people.walking.push({ dir: t % 2 === 0 ? 0 : 1, arrive: t, start: t, person: -1, speed: WALK_SPEED });
    const dest = g.edgeToNode[out]!;
    const a = sim.insertVehicle(right, g.crossingSIn[crossing]! - 1, 0, dest);
    const b = sim.insertVehicle(straight, 2, 0, dest);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThanOrEqual(0);
    const ids = [st.store.id[a]!, st.store.id[b]!];
    // 前 40 s 横道上每秒有人起步，两个方向轮流
    let maxWait = 0;
    for (let k = 0; k < 600; k++) {
      const t = st.time;
      if (t < 40 && k % 10 === 0) people.walking.push({ dir: k % 20 === 0 ? 0 : 1, arrive: t, start: t, person: -1, speed: WALK_SPEED });
      sim.step();
      if (t < 40) {
        maxWait = Math.max(maxWait, st.store.waitTime[b]!);
        expect(st.junctions.deadlockBreaks).toBe(0);
      }
    }
    // 直行车确实在路口里让了超过 deadlockWait
    expect(maxWait).toBeGreaterThan(st.config.deadlockWait);
    expect(st.junctions.deadlockBreaks).toBe(0);
    // 人走完后两辆车都驶离了路口
    for (const [slot, id, e] of [[a, ids[0], right], [b, ids[1], straight]] as const) {
      expect(st.store.alive[slot] === 1 && st.store.id[slot] === id && st.store.edge[slot] === e).toBe(false);
    }
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0 });
  });

  // 停止线前因冲突等待的车改去等横道行人时，冲突等待重新起算：否则前后两段冲突等待接成一段，
  // 短暂冲突一次就凑满 deadlockWait 被兜底放行（示例城市 3000 次/分出现的误判，见 #321）
  it('停止线前先因冲突等待、再等横道行人：冲突等待清零，前后的冲突等待不接成一段', () => {
    const c = compileScenario('cross');
    const { g } = c;
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    const west = conns(c, [-1, 0], [1, 0])[0]!;
    // 与西进口直行冲突的南进口左转连接：一辆停着的车占着冲突点，西进口的车在停止线前等冲突
    const blocker = conns(c, [0, -1], [-1, 0])[0]!;
    const b = sim.insertVehicle(blocker, 1, 0, g.edgeToNode[g.edgeOutLane[blocker]!]!);
    const lane = g.edgeInLane[west]!;
    const a = sim.insertVehicle(lane, g.edgeLength[lane]! - 2, 0, g.edgeToNode[g.edgeOutLane[west]!]!);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(a).toBeGreaterThanOrEqual(0);
    for (let k = 0; k < 40; k++) sim.step();
    expect(st.store.junctionState[a]).toBe(J_WAIT_CONFLICT);
    const waited = st.store.conflictWait[a]!;
    expect(waited).toBeGreaterThan(2);
    expect(waited).toBeLessThan(st.config.deadlockWait);
    // 西进口横道上已经站满了正在走的人，再移走挡路的车：车改去等行人
    let crossing = -1;
    for (let i = g.edgeCrossingStart[west]!; i < g.edgeCrossingStart[west + 1]!; i++) {
      if (crossing === -1 || g.crossingSIn[i]! < g.crossingSIn[crossing]!) crossing = i;
    }
    const people = st.pedestrians!.people[g.crossingWalk[crossing]!]!;
    for (let t = -10; t <= 0; t++) people.walking.push({ dir: t % 2 === 0 ? 0 : 1, arrive: t, start: t, person: -1, speed: WALK_SPEED });
    st.removeVehicle(b);
    for (let k = 0; k < 50; k++) {
      people.walking.push({ dir: k % 2 === 0 ? 0 : 1, arrive: st.time, start: st.time, person: -1, speed: WALK_SPEED });
      sim.step();
      if (st.store.junctionState[a] === J_WAIT_PED) break;
    }
    expect(st.store.junctionState[a]).toBe(J_WAIT_PED);
    expect(st.store.conflictWait[a]).toBe(0);
    expect(st.junctions.deadlockBreaks).toBe(0);
  });
});

describe('进口道很短、车一进入范围就按舒适停车距离算停不下的车', () => {
  it('横道上有人：按行人急停减速度还停得下就在停止线前让行，不驶过有人的横道', () => {
    const c = compileScenario('cross');
    const { g } = c;
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    const conn = conns(c, [-1, 0], [1, 0])[0]!;
    const lane = g.edgeInLane[conn]!;
    let crossing = -1;
    for (let i = g.edgeCrossingStart[conn]!; i < g.edgeCrossingStart[conn + 1]!; i++) {
      if (crossing === -1 || g.crossingSIn[i]! < g.crossingSIn[crossing]!) crossing = i;
    }
    const speed = 14;
    const distance = 24;
    // 舒适停车距离 v²/(2·junctionCommitDecel) 大于距离，行人急停距离 v²/(2·6) 小于距离
    expect((speed * speed) / (2 * st.config.junctionCommitDecel)).toBeGreaterThan(distance);
    expect((speed * speed) / (2 * 6)).toBeLessThan(distance);
    const dest = g.edgeToNode[g.edgeOutLane[conn]!]!;
    const v = sim.insertVehicle(lane, g.edgeLength[lane]! - distance, speed, dest);
    expect(v).toBeGreaterThanOrEqual(0);
    // 车按原速到横道带起点约需这么久；让这个人此时正好走到车要经过的位置
    const arrive = (distance + g.crossingSIn[crossing]!) / speed;
    const walk = g.crossingWalk[crossing]!;
    const middle = (g.crossingLo[crossing]! + g.crossingHi[crossing]!) / 2;
    st.pedestrians!.people[walk]!.walking.push({ dir: 0, arrive: st.time, start: st.time + arrive - middle, person: -1, speed: WALK_SPEED });
    for (let k = 0; k < 400; k++) sim.step();
    expect(st.junctions.crosswalkOverlaps).toBe(0);
    expect(st.junctions.pedestrianWaits).toBeGreaterThan(0);
  });
});
