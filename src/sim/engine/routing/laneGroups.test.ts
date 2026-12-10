import { describe, expect, it } from 'vitest';
import { compileScenario } from '../../graph/testing';
import { v } from '../../../core/testing/scenarios';
import { DEFAULT_CONFIG } from '../config';
import { nodeAt } from '../testing';
import { RouteSearch } from './astar';
import { LaneFit } from './laneFit';
import { buildRouteGraph } from './routeGraph';

// #432：示例城市 (-1000, -280) 的主辅路平交，辅路车道只能右转，直行要走主路车道，辅路和主路之间没有相邻关系（不能变道）。
// 从只有两条车道的支路 (-937.5, -937.5) → (-999.9, -758.5) 驶入主辅路组合路段时只落在辅路车道上，
// 之后到 (-1000, -56) 直行走不通：寻路要把它当走错车道算惩罚，改走别的路线。

describe('被分隔带分成几组的有向路段', () => {
  const { net, g } = compileScenario('demo');
  const rg = buildRouteGraph(g);
  const fit = new LaneFit(g, rg, DEFAULT_CONFIG);
  const ds = (a: [number, number], b: [number, number]) => {
    const from = nodeAt(net, v(...a));
    const to = nodeAt(net, v(...b));
    for (let d = 0; d < rg.count; d++) if (rg.dsFromNode[d] === from && rg.dsToNode[d] === to) return d;
    throw new Error(`没有 ${a} → ${b} 的有向路段`);
  };
  const feeder = ds([-937.5, -937.5], [-999.9, -758.5]);
  const combined = ds([-1000, -750], [-1000, -280]);
  const approach = ds([-1000, -280], [-1000, -56]);
  const through = ds([-1000, -56], [-1000, 56]);

  it('组合路段分成辅路、主路两组，支路驶入时只落在辅路那一组', () => {
    expect(fit.groupCount[combined]).toBe(2);
    expect(fit.splitDs[approach]).toBe(1);
    const seam = ds([-999.9, -758.5], [-1000, -750]);
    let k = rg.succStart[feeder]!;
    while (rg.succ[k] !== seam) k++;
    // 支路各组合起来只能驶入一组（辅路车道），主路车道不在内
    let all = 0;
    for (let i = 0; i < 8; i++) all |= fit.groupTrans[k * 8 + i]!;
    expect(all).not.toBe(0);
    expect(all & (all - 1)).toBe(0);
  });

  it('寻路：辅路车道上的车到不了对面的直行路段，路线不以辅路直行走完 297 → 248', () => {
    const search = new RouteSearch(g, rg, { left: 6, straight: 3, right: 2, uturn: 10, factorMin: 1, factorMax: 1, shortLane: 8, fit });
    const times = { dsTime: Float64Array.from({ length: rg.count }, (_, d) => rg.dsLength[d]! / rg.dsSpeedLimit[d]!), turnExtra: new Float64Array(rg.succ.length) };
    expect(search.search(feeder, through, times, 1, -1)).toBe(true);
    const path = Array.from(search.path.slice(0, search.pathLength));
    const i = path.indexOf(approach);
    expect(i === -1 || path[i + 1] !== through).toBe(true);
  });
});
