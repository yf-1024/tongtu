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
    addRoad(n, v(-500, -300), v(-500, 0), { cs: CS });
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
    const S = nodeAt(n, v(400, -400));
    const S2 = nodeAt(n, v(-500, -300));
    const sim = new Simulation(g, { demandPerMinute: 0, pedestrians: false }, 1);
    const store = sim.engine.store;
    let exitWait = 0;
    let stopped = 0;
    const steps = Math.round(900 / STEP_SECONDS);
    for (let k = 0; k < steps; k++) {
      if (k % Math.round(10 / STEP_SECONDS) === 0) sim.addTrip(W, N);
      if (k % Math.round(8 / STEP_SECONDS) === 0) sim.addTrip(W, E);
      if (k % Math.round(6 / STEP_SECONDS) === 0) sim.addTrip(E, W);
      if (k % Math.round(20 / STEP_SECONDS) === 0) sim.addTrip(S, N);
      if (k % Math.round(10 / STEP_SECONDS) === Math.round(5 / STEP_SECONDS)) sim.addTrip(S2, N);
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

  // 直行车流饱和时掉头车等到 uturnForceWait 后强插：直行车停在开口外，掉头车在阈值后若干秒内掉成头（不靠 gridlock 兜底）
  it('直行车流饱和时掉头车在强插阈值后若干秒内掉成头', () => {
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
    let maxWait = 0;
    for (let k = 1; k <= 6000; k++) {
      if (k % 50 === 0) sim.addTrip(side, west);
      if (k % 20 === 0) sim.addTrip(east, west);
      if (k % 20 === 10) sim.addTrip(west, east);
      sim.step();
      for (let s = 0; s < store.highWater; s++) {
        if (store.alive[s] !== 1) continue;
        if (uturnEdges.has(store.edge[s]!)) uturned.add(store.id[s]!);
        else if (uturnEdges.has(store.junctionEdge[s]!)) maxWait = Math.max(maxWait, store.junctionWait[s]!);
      }
    }
    console.log(`饱和直行：开口掉头 ${uturned.size} 辆，掉头车停止线前最长等待 ${maxWait.toFixed(0)} s`);
    expect(uturned.size).toBeGreaterThan(10);
    expect(maxWait).toBeLessThan(sim.engine.config.uturnForceWait + 20);
    expect(sim.stats().deadlockBreaks).toBe(0);
  }, 120_000);
});
