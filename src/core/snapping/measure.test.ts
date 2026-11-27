import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../network/RoadNetwork';
import { addRoad, v } from '../testing/scenarios';
import { measureRoad } from './measure';
import type { PlacedPoint } from './types';

const free = (x: number, y: number, elevation: number): PlacedPoint => ({
  position: v(x, y),
  elevation,
  target: { kind: 'point', position: v(x, y) },
});

describe('measureRoad 交叉点（M5-P142）', () => {
  it('新路跨过已有路：交叉点位置、两路高程和高差', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
    const m = measureRoad(net, { start: free(100, -100, 4), end: free(100, 100, 8), control: null, previousDirection: null });
    expect(m.crossings.length).toBe(1);
    const c = m.crossings[0]!;
    expect(c.position.x).toBeCloseTo(100, 3);
    expect(c.position.y).toBeCloseTo(0, 3);
    expect(c.newElevation).toBeCloseTo(6, 3);
    expect(c.otherElevation).toBeCloseTo(0, 3);
    expect(c.clearance).toBeCloseTo(6, 3);
  });

  it('没有交叉时为空', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
    const m = measureRoad(net, { start: free(0, 50, 0), end: free(200, 50, 0), control: null, previousDirection: null });
    expect(m.crossings).toEqual([]);
  });
});
