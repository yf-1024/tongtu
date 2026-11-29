import { describe, expect, it } from 'vitest';
import { addRoad, v } from '../testing/scenarios';
import { removalPath } from './removalPath';
import { RoadNetwork } from './RoadNetwork';

function segAt(net: RoadNetwork, x: number, y: number) {
  const hits = net.segmentIds().filter((id) => {
    const c = net.getCurve(id)!;
    return c.points.some((p) => Math.hypot(p.x - x, p.y - y) < 3);
  });
  return hits[0]!;
}

describe('removalPath', () => {
  it('一条长路穿过路口和接缝：整条选中', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0));
    addRoad(net, v(400, 0), v(800, 0));
    addRoad(net, v(200, -200), v(200, 200)); // 在 (200,0) 与第一段相交成路口
    const first = segAt(net, 10, 0);
    const last = segAt(net, 790, 0);
    const path = removalPath(net, first, last)!;
    expect(path[0]).toBe(first);
    expect(path.at(-1)).toBe(last);
    const axis = net.segmentIds().filter((id) => net.getCurve(id)!.points.every((p) => Math.abs(p.y) < 1));
    expect(axis.length).toBeGreaterThanOrEqual(2);
    expect([...path].sort()).toEqual([...axis].sort()); // 路口两侧都选上，横路一段不选
    for (const id of path) {
      const c = net.getCurve(id)!;
      expect(c.points.every((p) => Math.abs(p.y) < 1)).toBe(true); // 没拐去横路
    }
  });

  it('同长度的两条路：优先直行', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0));
    addRoad(net, v(300, 0), v(600, 0));
    addRoad(net, v(300, -200), v(300, 200)); // 横路穿过 (300,0)
    const a = segAt(net, 10, 0);
    const b = segAt(net, 590, 0);
    const path = removalPath(net, a, b)!;
    expect(path.length).toBe(2);
  });

  it('起点与终点相同返回自身，不连通返回 null', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(0, 500), v(100, 500));
    const a = segAt(net, 50, 0);
    const b = segAt(net, 50, 500);
    expect(removalPath(net, a, a)).toEqual([a]);
    expect(removalPath(net, a, b)).toBeNull();
  });

  it('绕路更短时走最短：路口转弯到另一条路', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0));
    addRoad(net, v(300, 0), v(300, 300));
    const a = segAt(net, 10, 0);
    const b = segAt(net, 300, 290);
    expect(removalPath(net, a, b)).toEqual([a, b]);
  });
});
