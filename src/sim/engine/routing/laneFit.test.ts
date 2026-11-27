import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork } from '../../graph/testing';
import { EDGE_CONNECTION, TURN_LEFT } from '../../graph/types';
import { DEFAULT_CONFIG } from '../config';
import { nodeAt } from '../testing';
import { LaneFit } from './laneFit';
import { buildRouteGraph } from './routeGraph';

// 两段短进口道相连（docs/modules/routing.md"车道适配与短进口道"）：3 车道主干路东行，x = −100、0、100 处各与一条路相交，
// 路口相距 100 m，路口之间的进口道变道窗口跨不了一条车道。从 x = −100 南侧右转驶入、x = 0 直行、x = 100 左转：
// 右转落在最右车道，到 x = 100 前要跨两条，两段窗口都来不及。

function net(): RoadNetwork {
  const n = new RoadNetwork();
  addRoad(n, v(-600, 0), v(600, 0), { cs: 'arterial-3board-6' });
  for (const x of [-100, 100]) addRoad(n, v(x, -300), v(x, 300));
  addRoad(n, v(0, -300), v(0, 0));
  return n;
}

describe('短进口道惩罚', () => {
  it('两段短进口道相连：shortfall 只看上一段、算不出缺的车道，chainShortfall 再往上看一段能算出', () => {
    const n = net();
    const { g } = compileNetwork(n);
    const rg = buildRouteGraph(g);
    const fit = new LaneFit(g, rg, DEFAULT_CONFIG);
    const ds = (a: [number, number], b: [number, number]) => {
      const from = nodeAt(n, v(...a));
      const to = nodeAt(n, v(...b));
      for (let d = 0; d < rg.count; d++) if (rg.dsFromNode[d] === from && rg.dsToNode[d] === to) return d;
      throw new Error(`没有 ${a} → ${b} 的有向路段`);
    };
    const edge = (a: number, b: number) => {
      for (let k = rg.succStart[a]!; k < rg.succStart[a + 1]!; k++) if (rg.succ[k] === b) return k;
      throw new Error(`${a} 不接 ${b}`);
    };
    const pp = ds([-100, -300], [-100, 0]);
    const p = ds([-100, 0], [0, 0]);
    const u = ds([0, 0], [100, 0]);
    const w = ds([100, 0], [100, 300]);
    expect(fit.isShort(p)).toBe(true);
    expect(fit.isShort(u)).toBe(true);
    expect(fit.shortfall(p, u, w)).toBe(0);
    expect(fit.chainShortfall(edge(pp, p), edge(u, w), pp, p, u, w)).toBe(2);
    // 从西边直行过来：x = −100 是十字路口，最左车道只能左转，直行最多落在左数第二条，仍缺 1 条
    const west = ds([-600, 0], [-100, 0]);
    expect(fit.chainShortfall(edge(west, p), edge(u, w), west, p, u, w)).toBe(1);
  });

  // 左转的额外落点不免短进口道惩罚：x = −100 北侧的支路南行左转驶入东行主干路，约 60 m 后在 x = 0 右转。
  // 车辆选连接时走额外落点直接落在最右车道，但寻路按默认落点（最左车道）算，仍要跨两条；免掉惩罚时出行大量改走单条许可左转车道，
  // 示例城市出入口排队回溢（M5-P114）
  it('左转的额外落点不免短进口道惩罚', () => {
    const n = new RoadNetwork();
    addRoad(n, v(-600, 0), v(400, 0), { cs: 'arterial-3board-6' });
    addRoad(n, v(0, -300), v(0, 300));
    addRoad(n, v(-100, 200), v(-100, 0), { cs: 'local-2' });
    const { g } = compileNetwork(n);
    const rg = buildRouteGraph(g);
    const fit = new LaneFit(g, rg, DEFAULT_CONFIG);
    const ds = (a: [number, number], b: [number, number]) => {
      const from = nodeAt(n, v(...a));
      const to = nodeAt(n, v(...b));
      for (let d = 0; d < rg.count; d++) if (rg.dsFromNode[d] === from && rg.dsToNode[d] === to) return d;
      throw new Error(`没有 ${a} → ${b} 的有向路段`);
    };
    const stem = ds([-100, 200], [-100, 0]);
    const p = ds([-100, 0], [0, 0]);
    const w = ds([0, 0], [0, -300]);
    const lefts = [];
    for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
      if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeTurn[e] === TURN_LEFT && rg.edgeDs[g.edgeInLane[e]!] === stem && rg.edgeDs[g.edgeOutLane[e]!] === p) lefts.push(e);
    }
    expect(lefts.filter((e) => g.edgeAlternate[e] === 1).length).toBe(2);
    expect(fit.isShort(p)).toBe(true);
    expect(fit.shortfall(stem, p, w)).toBe(2);
  });
});
