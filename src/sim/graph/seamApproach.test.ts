import { describe, expect, it } from 'vitest';
import { UndoStack } from '../../core/commands/UndoStack';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { planSetSegmentTraffic } from '../../core/network/laneOperations';
import { planRemoveSegment } from '../../core/network/operations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import type { NodeId, SegmentId } from '../../core/network/types';
import { addRoad, v } from '../../core/testing/scenarios';
import { LaneGraphCompiler, compileLaneGraph } from './compile';
import { laneGraphDiff } from './testing';
import type { LaneGraph } from './types';

// M5-P3：进口道跨过延续节点时，车道图的实线区（edgeSolidStart）跟着几何层的进口道实线接到上游路段。

const nodeAt = (net: RoadNetwork, x: number, y: number): NodeId =>
  net.nodeIds().find((id) => {
    const p = net.getNode(id)!.position;
    return Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6;
  })!;

const segmentBetween = (net: RoadNetwork, a: NodeId, b: NodeId): SegmentId =>
  net.segmentIds().find((id) => {
    const s = net.getSegment(id)!;
    return (s.start === a && s.end === b) || (s.start === b && s.end === a);
  })!;

/** 东西向次干路分三次从西往东画（接缝在 x = −60、−21），在 x = 0 与南北向次干路十字相交。 */
function seamed(): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(-200, 0), v(-60, 0), { mergeSeams: false });
  addRoad(net, v(-60, 0), v(-21, 0), { mergeSeams: false });
  addRoad(net, v(-21, 0), v(200, 0), { mergeSeams: false });
  addRoad(net, v(0, -200), v(0, 200));
  return net;
}

/** 路段 sid 上 car 车道的车道边，按行驶方向分开。 */
function laneEdges(g: LaneGraph, cache: GeometryCache, sid: SegmentId, dir: 'forward' | 'backward'): number[] {
  const lanes = cache.getSegment(sid)!.lanes.filter((l) => l.direction === dir && l.use === 'car').map((l) => l.laneIndex);
  const out: number[] = [];
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === sid && lanes.includes(g.edgeLane[e]!)) out.push(e);
  expect(out.length).toBe(lanes.length);
  return out;
}

describe('进口道跨接缝的实线区', () => {
  it('上游路段驶向路口的车道末端是实线区，长度 = 设定长度 − 到路口端口的距离；驶离路口的没有', () => {
    const net = seamed();
    const cache = new GeometryCache(net);
    const g = compileLaneGraph(net, cache);
    const mid = segmentBetween(net, nodeAt(net, -60, 0), nodeAt(net, -21, 0));
    const link = cache.getSegment(mid)!.approachLinks!.end!;
    expect(link.portDistance).toBeGreaterThan(0);
    for (const e of laneEdges(g, cache, mid, 'forward')) expect(g.edgeLength[e]! - g.edgeSolidStart[e]!).toBeCloseTo(30 - link.portDistance, 6);
    for (const e of laneEdges(g, cache, mid, 'backward')) expect(g.edgeSolidStart[e]).toBe(g.edgeLength[e]);
    // 最上游一段离路口超过实线长度：没有实线区
    const far = segmentBetween(net, nodeAt(net, -200, 0), nodeAt(net, -60, 0));
    for (const e of laneEdges(g, cache, far, 'forward')) expect(g.edgeSolidStart[e]).toBe(g.edgeLength[e]);
  });

  it('改实线长度、删横路、撤销：增量编译与全量编译逐字段相同', () => {
    const net = seamed();
    const cache = new GeometryCache(net);
    const compiler = new LaneGraphCompiler(net, cache);
    compiler.compile();
    const stack = new UndoStack(net);
    const check = () => {
      const fresh = new GeometryCache(net);
      expect(laneGraphDiff(compiler.compile(), compileLaneGraph(net, fresh))).toBeNull();
      fresh.dispose();
    };
    const junction = nodeAt(net, 0, 0);
    const approach = segmentBetween(net, nodeAt(net, -21, 0), junction);
    const r = planSetSegmentTraffic(net, approach, { approachSolidLength: 80 });
    if (!r.ok) throw new Error(r.errors.join());
    stack.execute('实线 80 m', r.changeset);
    check();
    const far = segmentBetween(net, nodeAt(net, -200, 0), nodeAt(net, -60, 0));
    const g = compiler.compile();
    expect(laneEdges(g, cache, far, 'forward').every((e) => g.edgeSolidStart[e]! < g.edgeLength[e]!)).toBe(true);

    const south = segmentBetween(net, nodeAt(net, 0, -200), junction);
    const rm = planRemoveSegment(net, south);
    if (!rm.ok) throw new Error(rm.errors.join());
    stack.execute('删路', rm.changeset);
    check();
    const north = segmentBetween(net, junction, nodeAt(net, 0, 200));
    const rm2 = planRemoveSegment(net, north);
    if (!rm2.ok) throw new Error(rm2.errors.join());
    stack.execute('删路', rm2.changeset);
    check();
    while (stack.canUndo) {
      stack.undo();
      check();
    }
    compiler.dispose();
  });
});
