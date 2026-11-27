import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork, upPiece } from '../../graph/testing';
import { EDGE_CONNECTION, TURN_RIGHT } from '../../graph/types';
import { Simulation } from '../Simulation';
import { laneEdge, mainNode, mainline, addRamp } from '../ramp/testing';
import { nodeAt } from '../testing';
import { type LaneChangeEvent, stepWithLaneChanges } from './testing';

// 要转弯或驶出的车不为超车离开目标车道（docs/modules/lane-change.md"自由变道"）：右侧车道上有慢车、左侧车道空着时，
// 后面要右转或驶出的车跟在慢车后面，不换到左车道超车。

const SLOW_FACTOR = 0.4;

/** slots 里的车在 steps 步里是否从车道边 from 向左换过车道。 */
function leftLane(sim: Simulation, slots: number[], from: number, steps: number): boolean {
  const events: LaneChangeEvent[] = [];
  const ids = new Set(slots);
  for (let k = 0; k < steps; k++) stepWithLaneChanges(sim, events);
  return events.some((ev) => ids.has(ev.slot) && ev.from === from && ev.to === sim.engine.g.edgeLeft[from]);
}

describe('要转弯或驶出的车不为超车离开目标车道', () => {
  it('路口前要右转：右车道有慢车、左车道空着，不换到左车道', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-400, 0), v(300, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, 0), v(0, -150), { cs: 'local-2' });
    const { g } = compileNetwork(net);
    const west = nodeAt(net, v(-400, 0));
    const dest = nodeAt(net, v(0, -150));
    // 西端进口里连着右转连接的车道边就是右车道
    let right = -1;
    for (let e = 0; e < g.laneEdgeCount && right === -1; e++) {
      if (g.edgeFromNode[upPiece(g, e)] !== west) continue;
      for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
        const c = g.succ[k]!;
        if (g.edgeKind[c] === EDGE_CONNECTION && g.edgeTurn[c] === TURN_RIGHT) right = upPiece(g, e);
      }
    }
    expect(right).not.toBe(-1);
    expect(g.edgeLeft[right]).not.toBe(-1);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 3);
    const slow = sim.insertVehicle(right, 150, 6, dest);
    sim.engine.store.speedFactor[slow] = SLOW_FACTOR;
    const followers = [110, 70, 30].map((s) => sim.insertVehicle(right, s, 10, dest));
    expect(followers.every((f) => f >= 0)).toBe(true);
    expect(leftLane(sim, followers, right, 150)).toBe(false);
    expect(sim.stats().wrongLaneReroutes).toBe(0);
  });

  it('路口前要右转、还在中间车道：不向左换到离右转更远的车道', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-400, 0), v(300, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(0, 0), v(0, -150), { cs: 'local-2' });
    const { g } = compileNetwork(net);
    const west = nodeAt(net, v(-400, 0));
    const dest = nodeAt(net, v(0, -150));
    let right = -1;
    for (let e = 0; e < g.laneEdgeCount && right === -1; e++) {
      if (g.edgeFromNode[upPiece(g, e)] !== west) continue;
      for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
        const c = g.succ[k]!;
        if (g.edgeKind[c] === EDGE_CONNECTION && g.edgeTurn[c] === TURN_RIGHT) right = upPiece(g, e);
      }
    }
    const middle = g.edgeLeft[right]!;
    expect(middle).not.toBe(-1);
    expect(g.edgeLeft[middle]).not.toBe(-1);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 3);
    const slow = sim.insertVehicle(middle, 60, 5, dest);
    sim.engine.store.speedFactor[slow] = SLOW_FACTOR;
    // 右车道也有一辆同样慢的车并排，右侧不比中间车道快，只有左车道畅通
    const slowRight = sim.insertVehicle(right, 60, 5, dest);
    sim.engine.store.speedFactor[slowRight] = SLOW_FACTOR;
    const followers = [40, 20].map((s) => sim.insertVehicle(middle, s, 8, dest));
    expect(followers.every((f) => f >= 0)).toBe(true);
    expect(leftLane(sim, followers, middle, 100)).toBe(false);
  });

  it('分流前要驶出：最右车道有慢车、左侧车道空着，不换到左车道', () => {
    const net = mainline(3000);
    const r = addRamp(net, 'exit', 1500, { x: 1750, y: -150 });
    const { g } = compileNetwork(net);
    const seg = [...net.segmentIds()].find((sid) => net.getSegment(sid)!.start === mainNode(net, 0))!;
    // 单向 3 车道：车道号 0 在最左，2 是最右
    const right = laneEdge(g, seg, 2);
    expect(g.edgeLeft[right]).not.toBe(-1);
    const sim = new Simulation(g, { autoSignals: false, demandPerMinute: 0, debugInvariants: true }, 3);
    const slow = sim.insertVehicle(right, 300, 8, r.far);
    sim.engine.store.speedFactor[slow] = SLOW_FACTOR;
    const followers = [260, 220, 180].map((s) => sim.insertVehicle(right, s, 15, r.far));
    expect(followers.every((f) => f >= 0)).toBe(true);
    expect(leftLane(sim, followers, right, 200)).toBe(false);
  });
});
