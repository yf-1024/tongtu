import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { successors } from '../../graph/query';
import { EDGE_CONNECTION, TURN_LEFT } from '../../graph/types';
import { Simulation } from '../Simulation';

// 进口道展宽新车道的换入起点（changeFrom）之前：要左转的车按新车道上的前车提前减速，到换入起点时已在队尾后方。

const { g } = compileScenario('approachWidening');

/** 展宽新车道、它右侧的相邻车道、从新车道左转驶出的目的节点。 */
function setup() {
  for (let e = 0; e < g.laneEdgeCount; e++) {
    if (g.edgeChangeFrom[e]! <= 0 || g.edgeLeft[e] !== -1) continue;
    let side = -1;
    for (let x = 0; x < g.laneEdgeCount; x++) if (g.edgeLeft[x] === e) side = x;
    if (side === -1) continue;
    let cur = e;
    for (let i = 0; i < 4 && g.edgeKind[cur] !== EDGE_CONNECTION; i++) cur = successors(g, cur)[0]!;
    if (g.edgeKind[cur] !== EDGE_CONNECTION || g.edgeTurn[cur] !== TURN_LEFT) continue;
    return { bay: e, side, dest: g.edgeToNode[g.edgeOutLane[cur]!]! };
  }
  throw new Error('场景里没有展宽新车道');
}

function run(withQueue: boolean) {
  const { bay, side, dest } = setup();
  const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 1);
  const from = g.edgeChangeFrom[bay]!;
  const held = withQueue ? [sim.insertVehicle(bay, from + 10, 0, dest)] : [];
  const car = sim.insertVehicle(side, from - 25, 12, dest);
  const { store } = sim.engine;
  let gapSeen = false;
  for (let k = 0; k < 20; k++) {
    for (const x of held) store.v[x] = 0;
    sim.step();
    if (store.s[car]! < from && store.mergeGap[car] !== Infinity) gapSeen = true;
  }
  return { gapSeen, speed: store.v[car]! };
}

describe('展宽新车道换入起点之前', () => {
  it('新车道上有排队车：要左转的车在起点之前就按它减速', () => {
    expect(run(true).gapSeen).toBe(true);
  });

  it('新车道上没有车：不减速', () => {
    expect(run(false).gapSeen).toBe(false);
  });
});
