import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { networkBase } from '../../core/network/planBase';
import { findCrossing, planInterchange } from '../../core/network/interchangeTemplate';
import { addDualRoad, addRoad, v } from '../../core/testing/scenarios';
import { predecessors, successors } from './query';
import { compileNetwork } from './testing';

// 立交模板放在弯曲的被交路上（M5-P223）以后，车道图里匝道连通主线和被交路。

const MAIN = 'expressway-1way-3';
const CROSS = 'arterial-3board-6-barrier';

/** 被交路是二次曲线（两端 x = −400、控制点 (400, 0)），交点 (0, 0) 处半径约 800 m。 */
function curvedSite(): RoadNetwork {
  const net = new RoadNetwork();
  addDualRoad(net, v(-2000, 0), v(2000, 0), { cs: MAIN, z0: 9, z1: 9 });
  addRoad(net, v(-400, -800), v(-400, 800), { cs: CROSS, control: v(400, 0) });
  return net;
}

describe('立交模板：弯曲被交路上的车道图', () => {
  it('部分苜蓿叶：每条匝道的车道往前走得到主线或被交路，往回也走得到', () => {
    const net = curvedSite();
    const c = findCrossing(networkBase(net), v(0, 0));
    if (c === null || typeof c === 'string') throw new Error(`没有立体交叉：${c}`);
    const r = planInterchange(networkBase(net), c, 'parclo', 'standard');
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const { g } = compileNetwork(net);
    const csOf = (e: number) => net.getSegment(g.edgeSegment[e]!)!.crossSectionId;
    const reaches = (from: number, next: (e: number) => number[], cs: string): boolean => {
      const seen = new Set([from]);
      const queue = [from];
      while (queue.length > 0) {
        const e = queue.pop()!;
        if (e < g.laneEdgeCount && csOf(e) === cs) return true;
        for (const n of next(e)) {
          if (seen.has(n) || n >= g.bikeEdgeStart) continue;
          seen.add(n);
          queue.push(n);
        }
      }
      return false;
    };
    const ramps = [...Array(g.laneEdgeCount).keys()].filter((e) => net.getCrossSection(csOf(e))!.roadClass === 'ramp');
    expect(ramps.length).toBeGreaterThan(0);
    // 出口匝道从主线来、到被交路去；环形匝道从被交路来、到主线去
    for (const e of ramps) {
      const toCross = reaches(e, (x) => successors(g, x), CROSS);
      const fromCross = reaches(e, (x) => predecessors(g, x), CROSS);
      const toMain = reaches(e, (x) => successors(g, x), MAIN);
      const fromMain = reaches(e, (x) => predecessors(g, x), MAIN);
      expect((fromMain && toCross) || (fromCross && toMain)).toBe(true);
    }
  });
});
