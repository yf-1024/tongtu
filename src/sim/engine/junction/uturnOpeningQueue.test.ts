import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { planAddUturnOpening } from '../../../core/network/uturnOpenings';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork, compileScenario } from '../../graph/testing';
import { EDGE_CONNECTION, TURN_STRAIGHT, TURN_UTURN } from '../../graph/types';
import { STEP_SECONDS } from '../config';
import { Simulation } from '../Simulation';
import { nodeAt } from '../testing';
import { J_WAIT_EXIT } from './rules';

// 掉头开口在路段中间，不是路口：排队的直行车跟前车开进开口，不等出口空出一整车长（M5.7-P19a）。
const CS = 'collector-3board-4';

describe('掉头开口处的排队', () => {
  it('西进口的左转队排到开口时，直行车不在开口前"等出口"', () => {
    const n = new RoadNetwork();
    addRoad(n, v(-800, 0), v(800, 0), { cs: CS });
    addRoad(n, v(400, -400), v(400, 400), { cs: CS });
    const west = n.segmentIds().find((id) => {
      const a = n.getNode(n.getSegment(id)!.start)!.position;
      const b = n.getNode(n.getSegment(id)!.end)!.position;
      return Math.abs(a.y) < 1 && Math.abs(b.y) < 1 && Math.min(a.x, b.x) < -1 && Math.max(a.x, b.x) > 1;
    })!;
    const r = planAddUturnOpening(n, west, 800);
    if (!r.ok) throw new Error(r.errors.join(';'));
    n.applyChangeset(r.changeset, 'forward');
    const { g } = compileNetwork(n);
    const opening = n.nodeIds().find((id) => n.getNode(id)!.uturnOpening)!;
    const W = nodeAt(n, v(-800, 0));
    const E = nodeAt(n, v(800, 0));
    const N = nodeAt(n, v(400, 400));
    const sim = new Simulation(g, { demandPerMinute: 0, pedestrians: false }, 1);
    const store = sim.engine.store;
    let exitWait = 0;
    let stopped = 0;
    const steps = Math.round(600 / STEP_SECONDS);
    for (let k = 0; k < steps; k++) {
      if (k % Math.round(10 / STEP_SECONDS) === 0) sim.addTrip(W, N);
      if (k % Math.round(8 / STEP_SECONDS) === 0) sim.addTrip(W, E);
      if (k % Math.round(6 / STEP_SECONDS) === 0) sim.addTrip(E, W);
      sim.step();
      for (let s = 0; s < store.highWater; s++) {
        const c = store.junctionEdge[s]!;
        if (store.alive[s] !== 1 || c === -1 || g.edgeFromNode[c] !== opening || g.edgeTurn[c] !== TURN_STRAIGHT) continue;
        if (store.junctionState[s] === J_WAIT_EXIT) exitWait += STEP_SECONDS;
        if (store.v[s]! < 0.1) stopped += STEP_SECONDS;
      }
    }
    console.log(`开口直行：等出口 ${exitWait.toFixed(0)} 车·s，停在开口里或前 ${stopped.toFixed(0)} 车·s`);
    expect(exitWait).toBe(0);
  }, 120_000);

  // 直行车排着队停在开口里时，对向要掉头的车只能等；队伍一松动就掉得过去，不会永久锁死
  it('直行车流不断时掉头车仍能完成掉头，没有死锁兜底', () => {
    const { net, g } = compileScenario('uturnOpening');
    const gateways = net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1);
    const side = gateways.find((id) => net.getNode(id)!.position.y < -100)!;
    const west = gateways.find((id) => net.getNode(id)!.position.x < -300)!;
    const east = gateways.find((id) => net.getNode(id)!.position.x > 300)!;
    const sim = new Simulation(g, { demandPerMinute: 0, pedestrians: false }, 1);
    const store = sim.engine.store;
    const uturnEdges = new Set<number>();
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeTurn[e] === TURN_UTURN && g.edgeEntryS[e] === 0) uturnEdges.add(e);
    const uturned = new Set<number>();
    for (let k = 1; k <= 6000; k++) {
      if (k % 50 === 0) sim.addTrip(side, west);
      if (k % 30 === 0) sim.addTrip(east, west);
      if (k % 30 === 15) sim.addTrip(west, east);
      sim.step();
      for (let s = 0; s < store.highWater; s++) if (store.alive[s] === 1 && uturnEdges.has(store.edge[s]!)) uturned.add(store.id[s]!);
    }
    expect(uturned.size).toBeGreaterThan(10);
    expect(sim.stats().deadlockBreaks).toBe(0);
  }, 120_000);
});
