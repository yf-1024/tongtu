import { describe, expect, it } from 'vitest';
import { MAP_HALF_SIZE } from '../mapBounds';
import { RoadNetwork } from '../network/RoadNetwork';
import { addDualRoad, addRoad, v } from '../testing/scenarios';
import { BORDER_SIGN_DISTANCE, borderSigns } from './borderSigns';

const H = MAP_HALF_SIZE;

describe('对外出入口指路牌', () => {
  it('双向路修到东边界：驶向边界一侧离边界 100 m 处一块"往东"；内部断头没有', () => {
    const net = new RoadNetwork();
    const r = addRoad(net, v(H - 500, 0), v(H + 50, 0), { cs: 'local-2' });
    const signs = borderSigns(net, net.nodeIds());
    expect(signs).toMatchObject([{ side: 'east', roadClass: 'local', segmentId: r.newSegmentIds[0], direction: 'forward' }]);
    expect(signs[0]!.station).toBeCloseTo(500 - BORDER_SIGN_DISTANCE, 6);
  });

  it('双幅快速路修到南边界：只有驶向边界的一幅有牌子', () => {
    const net = new RoadNetwork();
    addDualRoad(net, v(0, -H + 600), v(0, -H - 100));
    const signs = borderSigns(net, net.nodeIds());
    expect(signs.map((s) => s.side)).toEqual(['south']);
  });
});
