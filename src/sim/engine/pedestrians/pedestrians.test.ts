import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { compileNetwork, compileScenario, compileScenarioFullJunctions } from '../../graph/testing';
import { EDGE_CONNECTION, EDGE_LANE, TURN_RIGHT } from '../../graph/types';
import { WALK_CROSSWALK } from '../../graph/walkTypes';
import { addRoad, v } from '../../../core/testing/scenarios';
import { STEP_SECONDS } from '../config';
import { BodyOverlapCounter } from '../junction/testing';
import { J_WAIT_PED } from '../junction/rules';
import { SnapshotView } from '../../snapshot';
import { Simulation } from '../Simulation';
import { nodeAt, segmentBetween } from '../testing';
import { AROUND_PARKED_AFTER, PERSON_SPEED_MAX, PERSON_SPEED_MIN, VEHICLE_WAIT_LIMIT, WALK_SPEED } from './pedestrians';

// 人行横道上过街的人和转弯车让行（docs/modules/pedestrians.md），场景 cross 是自动装灯的感应控制十字路口。

describe('过街步速', () => {
  it('泊松到达的人步速在范围内且有快有慢；每个人按自己的步速走完横道', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 30 }, 1);
    const speeds = new Set<number>();
    const ped = sim.engine.pedestrians!;
    for (let k = 0; k < 3000; k++) {
      sim.step();
      ped.people.forEach((p, w) => {
        if (!p) return;
        for (const x of p.walking) {
          speeds.add(x.speed);
          expect(x.speed).toBeGreaterThanOrEqual(PERSON_SPEED_MIN);
          expect(x.speed).toBeLessThan(PERSON_SPEED_MAX);
          // 还在 walking 里的人没走完
          expect(sim.engine.time - x.start).toBeLessThan(g.crosswalkLength[w]! / x.speed + 1e-9);
        }
      });
    }
    expect(speeds.size).toBeGreaterThan(20);
  });

  it('后起步的快人先走完横道：先起步的慢人仍在走', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const st = sim.engine;
    const w = st.pedestrians!.people.findIndex((p) => p !== null);
    const people = st.pedestrians!.people[w]!;
    const len = g.crosswalkLength[w]!;
    const slow = { dir: 0 as const, arrive: 0, start: 0, person: -1, speed: PERSON_SPEED_MIN };
    const fast = { dir: 1 as const, arrive: 0, start: 1, person: -1, speed: PERSON_SPEED_MAX };
    people.walking.push(slow, fast);
    const fastEnd = 1 + len / PERSON_SPEED_MAX;
    expect(fastEnd).toBeLessThan(len / PERSON_SPEED_MIN);
    while (st.time < fastEnd + 0.5) sim.step();
    expect(people.walking).toContain(slow);
    expect(people.walking).not.toContain(fast);
  });

  it('同样的种子得到同样的步速序列', () => {
    const run = () => {
      const { g } = compileScenario('cross');
      const sim = new Simulation(g, { demandPerMinute: 30 }, 3);
      const out: number[] = [];
      for (let k = 0; k < 1500; k++) sim.step();
      sim.engine.pedestrians!.people.forEach((p) => p && out.push(...p.walking.map((x) => x.speed), ...p.waiting.map((x) => x.speed)));
      return out;
    };
    const a = run();
    expect(a.length).toBeGreaterThan(0);
    expect(run()).toEqual(a);
  });
});

describe('快照里的行人', () => {
  it('与 Pedestrians.people 一一对应：横道、方向、到达和起步时刻；关闭行人时为 0', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 30 }, 1);
    for (let k = 0; k < 900; k++) sim.step();
    const st = sim.engine;
    const buf = new ArrayBuffer(sim.snapshotBytes());
    expect(sim.writeSnapshot(buf)).toBe(true);
    const s = new SnapshotView(buf);
    const expected: string[] = [];
    let waiting = 0;
    st.pedestrians!.people.forEach((p, w) => {
      if (!p) return;
      const key = `${g.crosswalkNode[w]}:${g.crosswalkSegment[w]}:${g.crosswalkEnd[w] === 0 ? 'start' : 'end'}`;
      for (const x of [...p.waiting, ...p.walking]) expected.push(`${key}:${x.dir}:${x.arrive.toFixed(2)}:${x.start.toFixed(2)}`);
      waiting += p.waiting.length;
    });
    const got: string[] = [];
    for (let i = 0; i < s.personCount; i++) {
      got.push(`${s.personNode(i)}:${s.personSegment(i)}:${s.personEnd(i)}:${s.personDir(i)}:${s.personArrive(i).toFixed(2)}:${s.personStart(i).toFixed(2)}`);
    }
    expect(got).toEqual(expected);
    expect(waiting).toBeGreaterThan(0);
    expect(s.personCount).toBeGreaterThan(waiting);

    const off = new Simulation(g, { demandPerMinute: 30, pedestrians: false }, 1);
    for (let k = 0; k < 100; k++) off.step();
    const ob = new ArrayBuffer(off.snapshotBytes());
    off.writeSnapshot(ob);
    expect(new SnapshotView(ob).personCount).toBe(0);
  });

  it('多段横道：步行出行的人走到第 3、4 段时快照段号不截断', () => {
    // 主辅路组合断面的横道有三个方框、四段；撞上截断（快照只留 2 位）时第 4 段读成 0，渲染按整条横道摆位
    const { g } = compileScenarioFullJunctions('mainSideRoad');
    const sim = new Simulation(g, { demandPerMinute: 60, walkMultiplier: 1 }, 1);
    let seen = false;
    for (let k = 0; k < 3000 && !seen; k++) {
      sim.step();
      if (k % 100 !== 0) continue;
      const buf = new ArrayBuffer(sim.snapshotBytes());
      sim.writeSnapshot(buf);
      const s = new SnapshotView(buf);
      for (let i = 0; i < s.personCount; i++) {
        const leg = s.personLeg(i);
        let ok = false;
        for (let w = 0; w < g.crosswalkCount; w++) {
          if (g.crosswalkNode[w] === s.personNode(i) && g.crosswalkSegment[w] === s.personSegment(i) && g.crosswalkEnd[w] === (s.personEnd(i) === 'end' ? 1 : 0) && g.crosswalkLeg[w] === leg) {
            ok = true;
            break;
          }
        }
        expect(ok, `行人 ${i} 的段号 ${leg} 对不上车道图`).toBe(true);
        if (leg >= 3) seen = true;
      }
    }
    expect(seen).toBe(true);
  });
});

describe('行人过街和车辆让行', () => {
  it('右转车在停止线前等横道上的人；车身不压人，不闯红灯、不兜底、不相交；行人只在起步窗口里起步', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 30, debugInvariants: true }, 1);
    const st = sim.engine;
    const ped = st.pedestrians!;
    const body = new BodyOverlapCounter();
    let rightWaits = 0;
    let maxWait = 0;
    const seen = new Set<object>();
    for (let k = 0; k < 6000; k++) {
      sim.step();
      body.update(st);
      const { store } = st;
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] !== 1 || store.junctionState[v] !== J_WAIT_PED) continue;
        // 等行人的车停在停止线前，不在路口里
        expect(g.edgeKind[store.edge[v]!]).toBe(EDGE_LANE);
        if (g.edgeTurn[store.junctionEdge[v]!] === TURN_RIGHT) rightWaits++;
      }
      ped.people.forEach((p, w) => {
        if (!p) return;
        for (let i = 0; i < p.walking.length; i++) {
          const x = p.walking[i]!;
          const at = (st.time - x.start) * x.speed;
          expect(at).toBeGreaterThanOrEqual(0);
          expect(at).toBeLessThanOrEqual(g.crosswalkLength[w]!);
          // 新起步的人：这一步起步窗口开着
          if (!seen.has(x)) {
            seen.add(x);
            expect(x.start).toBeCloseTo(st.time, 9);
            expect(st.signals.walkOpen(w, WALK_SPEED, STEP_SECONDS)).toBe(true);
          }
        }
        for (const x of p.waiting) maxWait = Math.max(maxWait, st.time - x.arrive);
      });
    }
    const s = sim.stats();
    expect(s.redLightEntries).toBe(0);
    expect(s.deadlockBreaks).toBe(0);
    expect(s.antiOverlap).toBe(0);
    expect(body.hits).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
    expect(st.junctions.crosswalkOverlaps).toBe(0);
    expect(st.junctions.pedestrianWaits).toBeGreaterThan(30);
    expect(rightWaits).toBeGreaterThan(0);
    // 驶过停止线后在横道前停车等人（不含许可左转等待点）：种子 1～5 为 2.4～17.6 车·秒/10 分钟
    expect(st.junctions.pedestrianJunctionStops).toBeLessThan(30);
    expect(ped.crossings).toBeGreaterThan(200);
    expect(maxWait).toBeLessThan(120);
  });

  it('没有车时感应控制也按行人呼叫换相位：每条横道都有人过街，等待不超过一个周期', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 0 }, 2);
    const ped = sim.engine.pedestrians!;
    for (let k = 0; k < 3000; k++) sim.step();
    const counts = new Map<number, number>();
    ped.people.forEach((p, w) => counts.set(w, p ? p.walking.length + p.waiting.length : -1));
    expect([...counts.values()].every((n) => n > 0)).toBe(true);
    expect(ped.waitSum / ped.crossings).toBeLessThan(30);
  });

  it('感应控制一直停在放行相位时，起步窗口过后到达的人也能起步', () => {
    // 只有一条横道有人、没有车：别的相位都没有请求，路口一直停在放行这条横道的相位
    const { g } = compileScenario('cross');
    for (let w = 1; w < g.crosswalkCount; w++) g.crosswalkFlow[w] = 0;
    const sim = new Simulation(g, { demandPerMinute: 0 }, 1);
    const ped = sim.engine.pedestrians!;
    let maxWait = 0;
    for (let k = 0; k < 6000; k++) {
      sim.step();
      for (const x of ped.people[0]!.waiting) maxWait = Math.max(maxWait, sim.engine.time - x.arrive);
    }
    expect(ped.crossings).toBeGreaterThan(50);
    // 重新计绿灯要等最短绿灯走完
    expect(maxWait).toBeLessThan(60);
  });

  it('换图后同一条横道上的人和统计接着走；路口的横道统计加起来等于全局统计', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 30 }, 1);
    for (let k = 0; k < 600; k++) sim.step();
    const before = sim.engine.pedestrians!.people;
    sim.setGraph(compileScenario('cross').g);
    const ped = sim.engine.pedestrians!;
    expect(ped.people.filter((p) => p !== null)).toHaveLength(4);
    ped.people.forEach((p, w) => expect(p).toBe(before[w]));
    for (let k = 0; k < 600; k++) sim.step();
    const readings = sim.crosswalkStats(g.crosswalkNode[0]!)!;
    expect(readings).toHaveLength(4);
    expect(readings.reduce((n, r) => n + r.crossed, 0)).toBe(ped.crossings);
    expect(readings.reduce((n, r) => n + r.crossed * r.averageWait!, 0)).toBeCloseTo(ped.waitSum, 6);
  });

  it('无信号路口的斑马线：人到了就走，车在停止线前让行；车身不压人、不相交', () => {
    // autoSignals 为假：cross 自动装的灯不生效，四条横道都是斑马线
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 30, autoSignals: false, debugInvariants: true }, 1);
    const st = sim.engine;
    const ped = st.pedestrians!;
    const body = new BodyOverlapCounter();
    expect(Array.from(st.signals.crosswalkZebra)).toEqual([1, 1, 1, 1]);
    let maxWait = 0;
    for (let k = 0; k < 6000; k++) {
      sim.step();
      body.update(st);
      const { store } = st;
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] === 1 && store.junctionState[v] === J_WAIT_PED) expect(g.edgeKind[store.edge[v]!]).toBe(EDGE_LANE);
      }
      for (const p of ped.people) for (const x of p!.waiting) maxWait = Math.max(maxWait, st.time - x.arrive);
    }
    const s = sim.stats();
    expect(s.antiOverlap).toBe(0);
    expect(body.hits).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
    expect(st.junctions.crosswalkOverlaps).toBe(0);
    expect(st.junctions.pedestrianWaits).toBeGreaterThan(30);
    expect(ped.crossings).toBeGreaterThan(200);
    // 行人只等停不下的车和已经驶过停止线的车
    expect(maxWait).toBeLessThan(10);
    expect(ped.waitSum / ped.crossings).toBeLessThan(0.5);
    expect(s.completedTrips).toBeGreaterThan(0);
  });

  it('车停在横道带上不走：人先等，被连续挡住 AROUND_PARKED_AFTER 秒后从车后起步，计绕车过街', () => {
    const { g, net } = compileScenario('cross');
    const w = g.walk!;
    const center = nodeAt(net, v(0, 0));
    const seg = segmentBetween(net, nodeAt(net, v(-100, 0)), center);
    let cw = -1;
    for (let e = 0; e < w.edgeCount; e++) if (w.edgeKind[e] === WALK_CROSSWALK && w.edgeSegment[e] === seg && w.edgeNode[e] === center) cw = w.edgeCrosswalk[e]!;
    let conn = -1;
    let i = -1;
    for (let e = 0; e < g.edgeCount && conn < 0; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      for (let k = g.edgeCrossingStart[e]!; k < g.edgeCrossingStart[e + 1]!; k++) if (g.crossingWalk[k] === cw) [conn, i] = [e, k];
    }
    const sim = new Simulation(g, { demandPerMinute: 0, walkMultiplier: 1 }, 1);
    const st = sim.engine;
    // 连接边上横道带后面放障碍，车驶进横道带停住，车身压在横道上
    let slot = -1;
    for (const p of [v(-100, 0), v(100, 0), v(0, 100), v(0, -100)]) {
      slot = sim.insertVehicle(conn, g.crossingSIn[i]! - 2, 3, nodeAt(net, p));
      if (slot >= 0) break;
    }
    sim.setObstacle(conn, g.crossingSOut[i]! + 1);
    const n = 10;
    for (let k = 0; k < n; k++) st.walking!.addTrip(0, w.keys.indexOf(`ws${seg}:L`), 60, w.keys.indexOf(`ws${seg}:R`), 60, 1.3, k);
    let waitGreen = NaN;
    let firstStart = NaN;
    for (let k = 0; k < 1500 && sim.walkStats()!.completed < n; k++) {
      sim.step();
      const p = st.pedestrians!.people[cw];
      if (p && Number.isNaN(waitGreen) && p.waiting.length > 0 && st.signals.walkGreenNow(cw)) waitGreen = st.time;
      if (p && Number.isNaN(firstStart) && p.walking.length > 0) firstStart = st.time;
    }
    expect(st.store.v[slot]).toBeCloseTo(0, 6);
    expect(sim.walkStats()!.completed).toBe(n);
    expect(firstStart - waitGreen).toBeGreaterThanOrEqual(AROUND_PARKED_AFTER - 0.2);
    expect(st.pedestrians!.aroundParked).toBe(n);
  });

  it('斑马线上行人连续不断：车等满 VEHICLE_WAIT_LIMIT 后放行，行人暂停起步，车队过去后行人接着走', () => {
    const { g, net } = compileScenario('cross');
    const w = g.walk!;
    const center = nodeAt(net, v(0, 0));
    const seg = segmentBetween(net, nodeAt(net, v(-100, 0)), center);
    let cw = -1;
    for (let e = 0; e < w.edgeCount; e++) if (w.edgeKind[e] === WALK_CROSSWALK && w.edgeSegment[e] === seg && w.edgeNode[e] === center) cw = w.edgeCrosswalk[e]!;
    let conn = -1;
    for (let e = 0; e < g.edgeCount && conn < 0; e++) {
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      for (let k = g.edgeCrossingStart[e]!; k < g.edgeCrossingStart[e + 1]!; k++) if (g.crossingWalk[k] === cw) conn = e;
    }
    const lane = g.edgeInLane[conn]!;
    const people = 150;
    // 每秒一人，从人行道一侧走到另一侧，连续 150 s；车 20 s 时到停止线前
    const run = (dest: ReturnType<typeof v>, limit: number) => {
      const sim = new Simulation(g, { demandPerMinute: 0, walkMultiplier: 1, autoSignals: false }, 1);
      const st = sim.engine;
      for (let k = 0; k < people; k++) st.walking!.addTrip(k, w.keys.indexOf(`ws${seg}:L`), 60, w.keys.indexOf(`ws${seg}:R`), 60, 1.3, k);
      for (let k = 0; k < 200; k++) sim.step();
      const slot = sim.insertVehicle(lane, g.edgeLength[lane]! - 3, 0, nodeAt(net, dest));
      if (slot < 0) return null;
      const from = st.time;
      let waited = 0;
      let passed = NaN;
      for (let k = 0; k < limit * 10; k++) {
        sim.step();
        if (st.store.junctionState[slot] === J_WAIT_PED) waited += STEP_SECONDS;
        if (Number.isNaN(passed) && st.store.alive[slot] === 1 && st.store.edge[slot] !== lane) passed = st.time - from;
      }
      return { sim, waited, passed };
    };
    for (const dest of [v(-100, 0), v(100, 0), v(0, 100), v(0, -100)]) {
      const r = run(dest, 300);
      if (!r || r.waited === 0) continue;
      const { sim, passed } = r;
      expect(sim.engine.pedestrians!.giveWays).toBeGreaterThan(0);
      // 人一直在到，没有这条规则时车要等到人流结束（约 150 s 以后）
      expect(passed).toBeGreaterThanOrEqual(VEHICLE_WAIT_LIMIT - 1);
      expect(passed).toBeLessThan(80);
      expect(sim.walkStats()!.completed).toBe(people);
      return;
    }
    throw new Error('没有车在这条横道前等人');
  });

  it('步行倍数为 0 时斑马线不轮流放行', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 30, autoSignals: false }, 1);
    for (let k = 0; k < 3000; k++) sim.step();
    expect(sim.engine.pedestrians!.giveWays).toBe(0);
  });

  it('pedestrians 为假时没有行人，车辆不等行人', () => {
    const { g } = compileScenario('cross');
    const sim = new Simulation(g, { demandPerMinute: 30, pedestrians: false }, 1);
    for (let k = 0; k < 1200; k++) {
      sim.step();
      const { store } = sim.engine;
      for (let v = 0; v < store.highWater; v++) if (store.alive[v] === 1) expect(store.junctionState[v]).not.toBe(J_WAIT_PED);
    }
    expect(sim.engine.pedestrians).toBeNull();
    expect(sim.engine.junctions.pedestrianWaits).toBe(0);
  });
});

describe('横道方框（二次过街）', () => {
  it('带方框的横道拆成两段：泊松到达的人只在第 1 段生成（第 2 段流量为 0，不重复计数），没人卡死', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'collector-4' });
    addRoad(net, v(0, -150), v(0, 150), { cs: 'arterial-4board-8' });
    const { g } = compileNetwork(net);
    const legs = Array.from({ length: g.crosswalkCount }, (_, w) => w).filter((w) => g.crosswalkLeg[w]! > 0);
    expect(legs).toHaveLength(4);
    const sim = new Simulation(g, { demandPerMinute: 0 }, 3);
    const ped = sim.engine.pedestrians!;
    const crossed = new Array<number>(g.crosswalkCount).fill(0);
    let maxWait = 0;
    for (let k = 0; k < 9000; k++) {
      sim.step();
      for (const w of legs) for (const x of ped.people[w]!.waiting) maxWait = Math.max(maxWait, sim.engine.time - x.arrive);
    }
    ped.people.forEach((p, w) => {
      if (p) crossed[w] = p.walking.length + p.waiting.length;
    });
    for (const w of legs) {
      if (g.crosswalkLeg[w] === 1) expect(crossed[w], `第 ${w} 段`).toBeGreaterThan(0);
      else expect(g.crosswalkFlow[w]).toBe(0);
    }
    expect(ped.crossings).toBeGreaterThan(50);
    // 一次等待不超过一个周期的量级（含最长红灯），没有人被卡在方框里
    expect(maxWait).toBeLessThan(240);
  });
});
