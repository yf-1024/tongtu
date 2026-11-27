import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { type Compiled, armSegment, compileNetwork, connectionsBetween, junctionNode, upPiece } from '../../graph/testing';
import { TURN_RIGHT } from '../../graph/types';
import { FLAG_MANDATORY } from '../vehicles';
import { Simulation } from '../Simulation';

// 强制变道长时间找不到间隙：放弃变道，沿当前车道走到路口，走错车道改路线（config.mandatoryGiveUpTime）。

function setup(giveUpTime: number) {
  const net = new RoadNetwork();
  addRoad(net, v(-500, 0), v(100, 0), { cs: 'arterial-3board-6' });
  addRoad(net, v(0, -100), v(0, 100), { cs: 'collector-4' });
  const c: Compiled = compileNetwork(net);
  const { g } = c;
  const node = junctionNode(c);
  const west = armSegment(net, node, -1, 0);
  const south = armSegment(net, node, 0, -1);
  const rightTurn = connectionsBetween(g, west, south).find((e) => g.edgeTurn[e] === TURN_RIGHT)!;
  let lane = upPiece(g, g.edgeInLane[rightTurn]!);
  while (g.edgeLeft[lane] !== -1) lane = g.edgeLeft[lane]!;
  const lanes: number[] = [];
  for (let l = lane; l !== -1; l = g.edgeRight[l]!) lanes.push(l);
  const sim = new Simulation(g, { autoSignals: true, pedestrians: false, demandPerMinute: 0, mandatoryGiveUpTime: giveUpTime }, 2);
  return { g, c, sim, lanes, rightTurn, dest: g.edgeToNode[g.edgeOutLane[rightTurn]!]! };
}

describe('强制变道放弃', () => {
  /** 右侧两条车道上排着不动的车，本车在最左车道里也不动、要右转：返回第 10 s 和第 40 s 时是否还在强制变道，以及走错车道改路线次数。 */
  function run(giveUp: number) {
    const { sim, lanes, dest } = setup(giveUp);
    const st = sim.engine;
    const held: number[] = [];
    for (let s = 495; s > 300; s -= 7) {
      held.push(sim.insertVehicle(lanes[1]!, s, 0, dest));
      held.push(sim.insertVehicle(lanes[2]!, s, 0, dest));
    }
    const car = sim.insertVehicle(lanes[0]!, 330, 0, dest);
    held.push(car);
    const mandatory: boolean[] = [];
    for (let k = 1; k <= 400; k++) {
      // 车一直停着：每步把速度清零（按"近乎静止"的条件）
      for (const x of held) st.store.v[x] = 0;
      sim.step();
      if (k === 100 || k === 400) mandatory.push((st.store.flags[car]! & FLAG_MANDATORY) !== 0);
    }
    return { mandatory, mergeGap: st.store.mergeGap[car]! };
  }

  it('找不到间隙又一直停着：超过放弃时间前一直强制变道，之后放弃', () => {
    const r = run(20);
    expect(r.mandatory).toEqual([true, false]);
    expect(r.mergeGap).toBe(Infinity);
  });

  it('放弃时间很长时一直强制变道', () => {
    expect(run(1e9).mandatory).toEqual([true, true]);
  });
});
