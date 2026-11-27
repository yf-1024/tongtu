import { describe, expect, it } from 'vitest';
import { Simulation } from '../Simulation';
import { addRamp, auxEdge, compileNetwork, mainNode, mainline } from './testing';

// 快速路主线交织段：辅助车道和最右主线车道上各有一辆车要换到对方车道，两车并排（车身纵向重叠）停着。
// 靠前的车不为对方让行、先往前走，靠后的车让到它后方，两车各自换过去（docs/modules/ramp-driving.md"交织"）。

describe('交织段两车互换车道', () => {
  it('并排停着、互相要换进对方车道的两车不互等，都换过去并驶出交织段', () => {
    const net = mainline(2000);
    addRamp(net, 'entry', 800, { x: 600, y: -150 });
    const exit = addRamp(net, 'exit', 950, { x: 1150, y: -150 });
    expect(exit.through).toBe(true);
    const { g } = compileNetwork(net);
    const aux = auxEdge(g, exit.auxSegments[0]!);
    const main = g.edgeLeft[aux]!;
    expect(g.edgeRight[main]).toBe(aux);
    const end = mainNode(net, 2000);
    const sim = new Simulation(g, { demandPerMinute: 0, debugInvariants: true }, 1);
    const st = sim.engine;
    const s0 = Math.max(g.edgeChangeFrom[aux]!, 0) + 10;
    // 辅助车道上的车去主线下游（要向左换），最右主线车道上的车去出口（要向右换），后者靠前 1.3 m
    const toMain = sim.insertVehicle(aux, s0, 0, end);
    const toExit = sim.insertVehicle(main, s0 + 1.3, 0, exit.far);
    const ids = [st.store.id[toMain]!, st.store.id[toExit]!];
    const changed = new Set<number>();
    let changedBy = -1;
    for (let k = 0; k < 1500 && sim.stats().vehicles > 0; k++) {
      sim.step();
      for (const [slot, id, lane] of [[toMain, ids[0]!, main], [toExit, ids[1]!, aux]] as const) {
        if (st.store.alive[slot] === 1 && st.store.id[slot] === id && st.store.edge[slot] === lane) changed.add(id);
      }
      if (changedBy === -1 && changed.size === 2) changedBy = sim.time;
    }
    const s = sim.stats();
    // 两车 10 s 内都换到了要去的车道，并到达终点，没有走错车道
    expect(changed.size).toBe(2);
    expect(changedBy).toBeLessThan(10);
    expect(s.completedTrips).toBe(2);
    expect(s.wrongLaneReroutes).toBe(0);
    expect(sim.invariants).toMatchObject({ overlaps: 0, negativeSpeed: 0, offRoute: 0 });
  });
});
