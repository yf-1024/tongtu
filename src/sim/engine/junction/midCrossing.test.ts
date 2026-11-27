import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { WALK_SPEED } from '../pedestrians/pedestrians';
import { Simulation } from '../Simulation';

// 路段人行横道（斑马线）：横道上有人在走时车停在横道前，人走完后车通过。

describe('路段斑马线：车让行人', () => {
  it('一直有人走时车不进横道，人走完后驶离', () => {
    const c = compileScenario('midCrossing');
    const { g, net } = c;
    const zebra = net.nodeIds().find((id) => net.getNode(id)!.midCrossing?.control === 'zebra')!;
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    // 斑马线节点上的连接边：起点在该节点、穿过横道的第一条
    let conn = -1;
    for (let e = 0; e < g.edgeCrossingStart.length - 1 && conn < 0; e++) {
      if (g.edgeCrossingStart[e + 1]! > g.edgeCrossingStart[e]! && g.edgeFromNode[e] === zebra) conn = e;
    }
    expect(conn).toBeGreaterThanOrEqual(0);
    const k0 = g.edgeCrossingStart[conn]!;
    const walk = g.crossingWalk[k0]!;
    const people = st.pedestrians!.people[walk]!;
    for (let t = -10; t < 0; t++) people.walking.push({ dir: t % 2 === 0 ? 0 : 1, arrive: t, start: t, person: -1, speed: WALK_SPEED });
    const dest = g.edgeToNode[g.edgeOutLane[conn]!]!;
    const a = sim.insertVehicle(conn, Math.max(0, g.crossingSIn[k0]! - 1), 0, dest);
    expect(a).toBeGreaterThanOrEqual(0);
    const id = st.store.id[a]!;
    const here = () => st.store.alive[a] === 1 && st.store.id[a] === id && st.store.edge[a] === conn;
    for (let k = 0; k < 1800; k++) {
      const t = st.time;
      if (t < 30 && k % 10 === 0) people.walking.push({ dir: k % 20 === 0 ? 0 : 1, arrive: t, start: t, person: -1, speed: WALK_SPEED });
      sim.step();
      if (t < 30) expect(here()).toBe(true);
    }
    expect(here()).toBe(false);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0 });
  });

  it('按钮信号：没人按时一直是车辆相位；有人在等时切到行人相位放行，走完后回到车辆相位', () => {
    const c = compileScenario('midCrossing');
    const { g, net } = c;
    const button = net.nodeIds().find((id) => net.getNode(id)!.midCrossing?.control === 'button')!;
    // 去掉横道的随机行人流量，只靠测试放进去的人呼叫
    const quiet = { ...g, crosswalkFlow: new Float64Array(g.crosswalkCount) };
    const sim = new Simulation(quiet, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    const k = Array.from(st.signals.node).indexOf(button);
    expect(k).toBeGreaterThanOrEqual(0);
    const w = Array.from({ length: g.crosswalkCount }, (_, i) => i).find((i) => g.crosswalkNode[i] === button)!;
    const people = st.pedestrians!.people[w]!;
    const phases: number[] = [];
    for (let i = 0; i < 1200; i++) {
      // 前 30 s 没人；30 s 时有一个人到达横道在等
      if (i === 300) people.waiting.push({ dir: 0, arrive: st.time, start: Infinity, person: -1, speed: WALK_SPEED });
      sim.step();
      const ph = st.signals.phase[k]!;
      if (phases[phases.length - 1] !== ph) phases.push(ph);
      if (i === 290) expect(phases).toEqual([0]);
    }
    expect(phases).toEqual([0, 1, 0]);
    expect(people.waiting.length).toBe(0);
  });
});
