import { describe, expect, it } from 'vitest';
import { MAP_HALF_SIZE } from '../core/mapBounds';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addDualRoad, addRoad, v } from '../core/testing/scenarios';
import { borderTrafficRows } from './borderTraffic';

const H = MAP_HALF_SIZE;

describe('交通面板的对外出入口行', () => {
  it('双幅路的两个断头合成一行；同一条边上的两条支路按 x 排序、重名加序号', () => {
    const net = new RoadNetwork();
    const dual = addDualRoad(net, v(0, H - 600), v(0, H + 100));
    const a = addRoad(net, v(-800, H - 300), v(-800, H + 50), { cs: 'local-2' }).endNodeId;
    const b = addRoad(net, v(800, H - 300), v(800, H + 50), { cs: 'local-2' }).endNodeId;
    const [n1, n2] = dual.endPair;
    const rows = borderTrafficRows(
      [
        { node: n1, departed: 5, arrived: 0 },
        { node: n2, departed: 0, arrived: 7 },
        { node: a, departed: 1, arrived: 2 },
        { node: b, departed: 3, arrived: 4 },
      ],
      net,
    );
    expect(rows).toEqual([
      { label: '往北 · 支路', departed: 1, arrived: 2 },
      { label: '往北 · 快速路', departed: 5, arrived: 7 },
      { label: '往北 · 支路 2', departed: 3, arrived: 4 },
    ]);
  });
});
