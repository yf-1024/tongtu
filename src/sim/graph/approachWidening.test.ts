import { describe, expect, it } from 'vitest';
import { mainSideOverpass } from '../../core/testing/scenarios';
import { successors } from './query';
import { compileNetwork, compileScenario } from './testing';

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

describe('多条新车道和出口道展宽的车道图（主路上跨）', () => {
  const { net, cache, g } = compileNetwork(mainSideOverpass());
  const edgesOf = (kind: 'approach' | 'exit') =>
    [...net.segmentIds()].flatMap((sid) =>
      cache
        .getSegment(sid)!
        .transitionLanes.filter((t) => t.kind === kind)
        .map((t) => {
          const e = [...Array(g.laneEdgeCount).keys()].find((x) => g.edgeSegment[x] === sid && g.edgeLane[x] === t.laneIndex)!;
          return { t, e };
        }),
    );

  it('两条辅路臂各有两条新车道、两条出口道展宽车道', () => {
    expect(edgesOf('approach')).toHaveLength(4);
    expect(edgesOf('exit')).toHaveLength(4);
  });

  it('新车道之间只能向左换入，车不再换出', () => {
    const lanes = edgesOf('approach');
    for (const { e } of lanes) {
      expect(g.edgeRight[e]).toBe(-1);
      const left = g.edgeLeft[e]!;
      expect(left === -1 || lanes.some((x) => x.e === left)).toBe(true);
    }
    // 每条臂里右边那条新车道的左侧是另一条新车道
    expect(lanes.filter(({ e }) => g.edgeLeft[e] !== -1)).toHaveLength(2);
  });

  it('出口道展宽车道有车道尽头，只能向右并入', () => {
    for (const { t, e } of edgesOf('exit')) {
      expect(t.endStop).not.toBeNull();
      expect(g.edgeLaneEnd[e]).toBeCloseTo(t.endStop!, 6);
      expect(g.edgeLeft[e]).toBe(-1);
      expect(g.edgeRight[e]).not.toBe(-1);
    }
  });
});
