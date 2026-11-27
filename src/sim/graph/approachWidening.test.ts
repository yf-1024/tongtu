import { describe, expect, it } from 'vitest';
import { successors } from './query';
import { compileScenario } from './testing';

// 进口道展宽的新车道在车道图里的样子（docs/modules/approach-widening.md）。

describe('进口道展宽的车道图', () => {
  const { net, cache, g } = compileScenario('approachWidening');

  const laneEdge = (seg: number, lane: number): number => {
    for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === seg && g.edgeLane[e] === lane) return e;
    throw new Error(`路段 ${seg} 没有车道 ${lane}`);
  };

  const added = [...net.segmentIds()].flatMap((sid) =>
    cache
      .getSegment(sid)!
      .transitionLanes.filter((t) => t.kind === 'approach')
      .map((t) => ({ sid, t, e: laneEdge(sid, t.laneIndex) })),
  );

  it('场景里三个进口各有一条新车道', () => {
    expect(added).toHaveLength(3);
  });

  it('新车道从几何层的 changeFrom 起才能换入，只能从右侧换入，车不再换出', () => {
    for (const { t, e } of added) {
      expect(t.changeFrom).toBeGreaterThan(0);
      expect(g.edgeChangeFrom[e]).toBe(t.changeFrom);
      expect(g.edgeLeft[e]).toBe(-1);
      expect(g.edgeRight[e]).toBe(-1);
      const neighbors: number[] = [];
      for (let x = 0; x < g.laneEdgeCount; x++) if (g.edgeLeft[x] === e) neighbors.push(x);
      expect(neighbors).toHaveLength(1);
      expect(g.edgeSegment[neighbors[0]!]).toBe(g.edgeSegment[e]);
    }
  });

  it('新车道在路口有连接', () => {
    for (const { e } of added) expect(successors(g, e).length).toBeGreaterThan(0);
  });
});
