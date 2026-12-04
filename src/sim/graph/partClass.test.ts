import { describe, expect, it } from 'vitest';
import { combinedSplitNet } from '../../core/testing/combined';
import { compileNetwork } from './testing';

// 组合路段按幅判断道路等级（#187）：快速路主路加单行辅路时，辅路上照常有自行车。

const side = { crossSectionId: 'local-oneway-2', reversed: false } as const;

describe('组合路段的自行车按幅判断', () => {
  it('快速路主路加辅路：辅路的自行车道有车道边，主路车道边不许自行车', () => {
    const { net, trunk } = combinedSplitNet([{ crossSectionId: 'expressway-main-6', reversed: false }, side], [3]);
    const { g } = compileNetwork(net);
    let bikeEdges = 0;
    for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) if (g.edgeSegment[e] === trunk) bikeEdges++;
    expect(bikeEdges).toBeGreaterThan(0);
  });

  it('只有快速路幅的组合路段没有自行车边', () => {
    const { net, trunk } = combinedSplitNet(
      [
        { crossSectionId: 'expressway-main-6', reversed: false },
        { crossSectionId: 'expressway-main-6', reversed: false },
      ],
      [3],
    );
    const { g } = compileNetwork(net);
    for (let e = g.bikeEdgeStart; e < g.edgeCount; e++) expect(g.edgeSegment[e]).not.toBe(trunk);
  });
});
