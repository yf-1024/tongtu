import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork } from '../../graph/testing';
import { EDGE_CONNECTION, EDGE_LANE, TURN_RIGHT, TURN_STRAIGHT } from '../../graph/types';
import { J_COMMIT } from '../junction/rules';
import { Simulation } from '../Simulation';
import { nodeAt, segmentBetween } from '../testing';
import { Rerouter } from './rerouter';

// 已承诺通过某条连接边的车重新寻路时不换连接（M5-P25：从信号路口推广到所有路口，无信号路口也一样）。

/** 两条东西向、两条南北向的路围成一个街区，路的端点都是出入口：从路口 (0,0) 直行驶向 (100,0) 后，仍能绕街区回来驶向 (0,-200)。 */
function block() {
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(300, 0));
  addRoad(net, v(-200, 100), v(300, 100));
  addRoad(net, v(0, -200), v(0, 300));
  addRoad(net, v(100, -200), v(100, 300));
  return compileNetwork(net);
}

describe('已承诺的车重新寻路', () => {
  for (const committed of [true, false]) {
    it(`无信号路口里、车在进口车道上${committed ? '已承诺直行' : '没有承诺'}，终点在右转方向：${committed ? '重新寻路后仍直行' : '重新寻路后右转（对照）'}`, () => {
      const { net, g } = block();
      const west = nodeAt(net, v(-200, 0));
      const junction = nodeAt(net, v(0, 0));
      const seg = segmentBetween(net, west, junction);
      // 同时接出直行和右转的进口车道
      let lane = -1;
      let straight = -1;
      let right = -1;
      for (let e = 0; e < g.laneEdgeCount && lane < 0; e++) {
        if (g.edgeKind[e] !== EDGE_LANE || g.edgeSegment[e] !== seg || g.edgeToNode[e] !== junction) continue;
        let s = -1;
        let r = -1;
        for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) {
          const c = g.succ[k]!;
          if (g.edgeKind[c] !== EDGE_CONNECTION) continue;
          if (g.edgeTurn[c] === TURN_STRAIGHT) s = c;
          if (g.edgeTurn[c] === TURN_RIGHT) r = c;
        }
        if (s >= 0 && r >= 0) [lane, straight, right] = [e, s, r];
      }
      expect(lane).toBeGreaterThanOrEqual(0);
      const sim = new Simulation(g, { demandPerMinute: 0, autoSignals: false }, 1);
      const st = sim.engine;
      const slot = sim.insertVehicle(lane, g.edgeLength[lane]! - 5, 5, nodeAt(net, v(0, -200)));
      expect(slot).toBeGreaterThanOrEqual(0);
      if (committed) {
        st.store.junctionState[slot] = J_COMMIT;
        st.store.junctionEdge[slot] = straight;
      }
      expect(new Rerouter(st).routeVehicle(slot)).toBe(true);
      const expected = st.rg.edgeDs[g.edgeOutLane[committed ? straight : right]!]!;
      expect(st.pool.get(st.store.routeStart[slot]!, 1)).toBe(expected);
    });
  }
});
