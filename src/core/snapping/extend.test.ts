import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../math/types';
import { planAddRoad } from '../network/operations';
import { RoadNetwork } from '../network/RoadNetwork';
import type { NodeId } from '../network/types';
import { addRoad, targetAt, v } from '../testing/scenarios';
import { computeSnap, extendFromRoadEnd } from './snap';
import type { PlacedPoint } from './types';

const polar = (r: number, deg: number, o: Vec2 = v(0, 0)): Vec2 => ({
  x: o.x + r * Math.cos((deg * Math.PI) / 180),
  y: o.y + r * Math.sin((deg * Math.PI) / 180),
});

/** 路网里位于 p 的节点。 */
function nodeAt(net: RoadNetwork, p: Vec2): NodeId {
  const t = targetAt(net, p);
  if (t.kind !== 'node') throw new Error(`(${p.x},${p.y}) 处没有节点`);
  return t.nodeId;
}

/** 吸附在 p 处路面上的起点。 */
function startOn(net: RoadNetwork, p: Vec2): PlacedPoint {
  const target = targetAt(net, p);
  return { position: p, elevation: 0, target };
}

/** 一条东西向的路 (0,0)–(200,0)，两端都是断头。 */
function straightRoad(): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
  return net;
}

describe('从路端延长', () => {
  it('离断头 10 m、20 m，沿路往外：换成断头节点', () => {
    const net = straightRoad();
    const end = nodeAt(net, v(200, 0));
    for (const x of [190, 180]) {
      const s = startOn(net, v(x, 0));
      expect(s.target.kind).toBe('segment');
      const r = extendFromRoadEnd(net, s, v(260, 0));
      expect(r).toEqual({ position: v(200, 0), elevation: 0, target: { kind: 'node', nodeId: end } });
    }
  });

  it('路段起点一侧的断头同样适用', () => {
    const net = straightRoad();
    const r = extendFromRoadEnd(net, startOn(net, v(15, 0)), v(-60, 0));
    expect(r?.target).toEqual({ kind: 'node', nodeId: nodeAt(net, v(0, 0)) });
  });

  it('离断头 30 m 不换', () => {
    const net = straightRoad();
    expect(extendFromRoadEnd(net, startOn(net, v(170, 0)), v(260, 0))).toBeNull();
  });

  it('方向偏 10° 换，偏 20° 不换', () => {
    const net = straightRoad();
    const s = startOn(net, v(190, 0));
    expect(extendFromRoadEnd(net, s, polar(60, 10, v(190, 0)))).not.toBeNull();
    expect(extendFromRoadEnd(net, s, polar(60, -10, v(190, 0)))).not.toBeNull();
    expect(extendFromRoadEnd(net, s, polar(60, 20, v(190, 0)))).toBeNull();
    expect(extendFromRoadEnd(net, s, polar(60, -20, v(190, 0)))).toBeNull();
  });

  it('方向朝路的内侧或垂直于路不换', () => {
    const net = straightRoad();
    const s = startOn(net, v(190, 0));
    expect(extendFromRoadEnd(net, s, v(100, 0))).toBeNull();
    expect(extendFromRoadEnd(net, s, v(190, 60))).toBeNull();
  });

  it('路段两端都不是断头（一端是丁字路口，一端是延续节点）不换', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
    addRoad(net, v(200, 0), v(400, 0), { cs: 'local-2', mergeSeams: false });
    addRoad(net, v(0, -100), v(0, 100), { cs: 'local-2' });
    expect(net.getNode(nodeAt(net, v(200, 0)))!.segments.length).toBe(2);
    expect(net.getNode(nodeAt(net, v(0, 0)))!.segments.length).toBe(3);
    expect(extendFromRoadEnd(net, startOn(net, v(190, 0)), v(260, 0))).toBeNull();
    expect(extendFromRoadEnd(net, startOn(net, v(10, 0)), v(-60, 0))).toBeNull();
  });

  it('起点本来就是节点或空地不换', () => {
    const net = straightRoad();
    const node: PlacedPoint = { position: v(200, 0), elevation: 0, target: { kind: 'node', nodeId: nodeAt(net, v(200, 0)) } };
    expect(extendFromRoadEnd(net, node, v(260, 0))).toBeNull();
    const free: PlacedPoint = { position: v(300, 50), elevation: 0, target: { kind: 'point', position: v(300, 50) } };
    expect(extendFromRoadEnd(net, free, v(360, 50))).toBeNull();
  });

  it('吸附引擎给出的路面起点（离断头十几米）也能换', () => {
    const net = straightRoad();
    const r = computeSnap(net, {
      cursor: v(186, 1),
      elevation: 0,
      radius: 6,
      role: 'start',
      crossSectionId: 'local-2',
      start: null,
      control: null,
      previousDirection: null,
      settings: { grid: true, align: true, angle: true },
      free: false,
    });
    expect(r.kind).toBe('segment');
    const s: PlacedPoint = { position: r.position, elevation: r.elevation, target: r.target };
    expect(extendFromRoadEnd(net, s, v(260, 1))?.target).toEqual({ kind: 'node', nodeId: nodeAt(net, v(200, 0)) });
  });
});

describe('从路端延长：修路结果', () => {
  const request = (start: PlacedPoint, end: Vec2) => ({
    start: start.target,
    end: { kind: 'point' as const, position: end },
    control: null,
    crossSectionId: 'local-2',
    startElevation: start.elevation,
    endElevation: 0,
  });

  it('不换起点时与原路重叠；换成断头后修成，笔直续画合成一段', () => {
    const net = straightRoad();
    const s = startOn(net, v(186, 0));
    const before = planAddRoad(net, request(s, v(260, 0)));
    expect(before.ok).toBe(false);

    const fixed = extendFromRoadEnd(net, s, v(260, 0))!;
    const plan = planAddRoad(net, request(fixed, v(260, 0)));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    net.applyChangeset(plan.changeset, 'forward');
    expect(net.nodeIds().some((id) => net.getNode(id)!.position.x === 200)).toBe(false);
    expect(net.segmentCount).toBe(1);
  });

  it('偏 10° 往外修：断头变成折角节点', () => {
    const net = straightRoad();
    const s = startOn(net, v(186, 0));
    const toward = polar(80, 10, v(186, 0));
    const fixed = extendFromRoadEnd(net, s, toward)!;
    const plan = planAddRoad(net, request(fixed, toward));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.warnings).toEqual([]);
    net.applyChangeset(plan.changeset, 'forward');
    expect(net.getNode(nodeAt(net, v(200, 0)))!.segments.length).toBe(2);
  });
});
