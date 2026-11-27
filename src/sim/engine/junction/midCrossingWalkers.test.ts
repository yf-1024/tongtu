import { describe, expect, it } from 'vitest';
import { VEHICLE_BIKE } from '../../../core/vehicleTypes';
import { compileScenario } from '../../graph/testing';
import { EDGE_LANE } from '../../graph/types';
import { Simulation } from '../Simulation';
import { J_WAIT_PED } from './rules';

// 路段人行横道：真实的行人（Walking 的出行，person ≥ 0）沿步行网络走到横道、过街，车和自行车在停止线前让行，
// 车身不压人，人走完后通过。横道上不放随机的泊松行人，过街的人全是走过来的。

// 种子 1、3、7、9 在修好前各有 1～2 次自行车起步与刚起步的人相遇（M5-P242）
describe.each([['zebra'], ['button']] as const)('路段%s：真实行人过街', (control) => {
  it.each([1, 3, 7, 9])('种子 %i：行人走过横道，机动车和自行车都在停止线前等过人；车身不压人，不闯红灯', (seed) => {
    const { g, net } = compileScenario('midCrossing');
    const node = net.nodeIds().find((id) => net.getNode(id)!.midCrossing?.control === control)!;
    const quiet = { ...g, crosswalkFlow: new Float64Array(g.crosswalkCount) };
    const sim = new Simulation(quiet, { autoSignals: false, demandPerMinute: 40, bikeMultiplier: 4, walkMultiplier: 30, debugInvariants: true }, seed);
    const st = sim.engine;
    const walk = Array.from({ length: g.crosswalkCount }, (_, i) => i).find((i) => g.crosswalkNode[i] === node)!;
    const people = st.pedestrians!.people[walk]!;
    const seen = new Set<number>();
    const waitedMotor = new Set<number>();
    const waitedBike = new Set<number>();
    for (let k = 0; k < 5000; k++) {
      sim.step();
      for (const x of people.walking) if (x.person >= 0) seen.add(x.person);
      const { store } = st;
      for (let v = 0; v < store.highWater; v++) {
        if (store.alive[v] !== 1 || store.junctionState[v] !== J_WAIT_PED) continue;
        // 等行人的车停在停止线前，不在节点里
        if (g.edgeFromNode[store.junctionEdge[v]!] !== node) continue;
        expect(g.edgeKind[store.edge[v]!]).toBe(EDGE_LANE);
        (store.type[v] === VEHICLE_BIKE ? waitedBike : waitedMotor).add(store.id[v]!);
      }
    }
    expect(seen.size).toBeGreaterThan(3);
    expect(waitedMotor.size).toBeGreaterThan(0);
    expect(waitedBike.size).toBeGreaterThan(0);
    expect(sim.walkStats()!.completed).toBeGreaterThan(3);
    expect(st.junctions.crosswalkOverlaps).toBe(0);
    expect(sim.stats().redLightEntries).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, conflictOccupied: 0 });
  });
});
