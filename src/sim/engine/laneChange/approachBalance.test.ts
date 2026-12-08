import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { successors } from '../../graph/query';
import { EDGE_CONNECTION, EDGE_LANE, TURN_LEFT } from '../../graph/types';
import { Simulation } from '../Simulation';

// 进口道展宽加出的两条新车道都只走左转（docs/modules/lane-change.md"目标车道"）：左转车从基本车道换进靠右的那条后，
// 最左一条（兼掉头）还空着时按自由变道换过去，两条车道按排队分摊左转车。

const { g } = compileScenario('mainSideUnderpass');

/** 有两条相邻左转新车道、能左转驶到出入口的进口：最左新车道 bay、它右边的新车道 side、左转的目的出入口。 */
function setup() {
  for (let bay = 0; bay < g.laneEdgeCount; bay++) {
    if (g.edgeKind[bay] !== EDGE_LANE || g.edgeChangeFrom[bay]! <= 0 || g.edgeLeft[bay] !== -1) continue;
    let side = -1;
    for (let x = 0; x < g.laneEdgeCount; x++) if (g.edgeLeft[x] === bay && g.edgeChangeFrom[x]! > 0) side = x;
    if (side === -1) continue;
    // 从最左新车道沿唯一后继（经过掉头段）找到左转连接
    let cur = bay;
    for (let i = 0; i < 4 && g.edgeKind[cur] !== EDGE_CONNECTION; i++) cur = successors(g, cur)[0]!;
    if (g.edgeKind[cur] !== EDGE_CONNECTION || g.edgeTurn[cur] !== TURN_LEFT) continue;
    return { bay, side, dest: g.edgeToNode[g.edgeOutLane[cur]!]! };
  }
  throw new Error('场景里没有两条相邻的左转新车道');
}

describe('同一转向有两条新车道', () => {
  it('最左车道空着、次左车道前面有车停着：左转车换到最左车道', () => {
    const { bay, side, dest } = setup();
    const sim = new Simulation(g, { autoSignals: false, pedestrians: false, demandPerMinute: 0 }, 1);
    const { store } = sim.engine;
    const from = g.edgeChangeFrom[bay]!;
    const lead = sim.insertVehicle(side, from + 25, 0, dest);
    const car = sim.insertVehicle(side, from + 15, 0, dest);
    expect(lead).not.toBe(-1);
    expect(car).not.toBe(-1);
    let movedAt = -1;
    for (let k = 0; k < 40; k++) {
      store.v[lead] = 0;
      sim.step();
      if (movedAt === -1 && store.edge[car] === bay) movedAt = k;
    }
    console.log(`左转车换到最左车道的步数：${movedAt}`);
    expect(movedAt).toBeGreaterThanOrEqual(0);
  });
});
