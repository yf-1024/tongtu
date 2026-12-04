import { describe, expect, it } from 'vitest';
import { UndoStack } from '../../core/commands/UndoStack';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { planAddRoad, planRemoveSegment } from '../../core/network/operations';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import type { NodeId, SegmentId } from '../../core/network/types';
import { planMainSideRoad } from '../../core/testing/combined';
import { addRoad, v } from '../../core/testing/scenarios';
import { LaneGraphCompiler, compileLaneGraph } from './compile';
import { predecessors, successors } from './query';
import { ONEWAY_3, compileNetwork, compileScenario, connectionsBetween, laneGraphDiff, onewayRightAligned } from './testing';
import type { LaneGraph } from './types';

// 车道图里的变宽点（docs/modules/sim-graph.md"语义"的"相邻车道"）：收掉的车道有车道尽头、只能单向并入留下的车道；新增的车道有变道窗口起点。

function laneEdge(g: LaneGraph, seg: SegmentId, lane: number): number {
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === seg && g.edgeLane[e] === lane) return e;
  throw new Error(`路段 ${seg} 没有车道 ${lane}`);
}

function segOf(net: RoadNetwork, cs: string): SegmentId {
  return net.segmentIds().find((s) => net.getSegment(s)!.crossSectionId === cs)!;
}

describe('变宽点的车道边', () => {
  it('transition 场景：变宽点不生成连接边；收掉的车道没有后继、有车道尽头，只能向左并入，左侧车道不能换进它', () => {
    const { net, cache, g } = compileScenario('transition');
    const w = segOf(net, 'arterial-3board-6');
    const n = segOf(net, 'collector-4');
    expect(g.bikeEdgeStart).toBe(g.laneEdgeCount);
    // 主干路车道 4–6 forward（驶向变宽点），6 收掉；1–3 backward（驶离变宽点），1 是新增的
    const dropped = laneEdge(g, w, 6);
    const kept = laneEdge(g, w, 5);
    expect(successors(g, dropped)).toEqual([]);
    expect(g.edgeLaneEnd[dropped]).toBeLessThan(g.edgeLength[dropped]!);
    const geo = cache.getSegment(w)!.transitionLanes.find((t) => t.laneIndex === 6)!;
    expect(g.edgeLaneEnd[dropped]).toBe(geo.endStop);
    expect(g.edgeLeft[dropped]).toBe(kept);
    expect(g.edgeRight[kept]).toBe(-1);
    expect(g.edgeRight[dropped]).toBe(-1);
    // 留下的车道零长度直连
    expect(successors(g, kept)).toEqual([laneEdge(g, n, 4)]);
    expect(successors(g, laneEdge(g, w, 4))).toEqual([laneEdge(g, n, 3)]);
    // 新增的车道：没有前驱，宽到一半之前不许换入，两个方向都能变道
    const added = laneEdge(g, w, 1);
    expect(predecessors(g, added)).toEqual([]);
    expect(g.edgeChangeFrom[added]).toBeGreaterThan(0);
    expect(g.edgeChangeFrom[added]).toBe(cache.getSegment(w)!.transitionLanes.find((t) => t.laneIndex === 1)!.changeFrom);
    expect(g.edgeLaneEnd[added]).toBe(Infinity);
    // backward 车道行驶方向的右侧是横断面里的左侧：新增的车道 1 在车道 2 的行驶右侧
    const inner = laneEdge(g, w, 2);
    expect(g.edgeRight[inner]).toBe(added);
    expect(g.edgeLeft[added]).toBe(inner);
  });

  it('单向路右侧红线对齐：收掉最左一条，只能向右并入', () => {
    const { net, node } = onewayRightAligned();
    const { cache, g } = compileNetwork(net);
    expect(cache.getJunction(node)!.kind).toBe('transition');
    const w = segOf(net, ONEWAY_3.id);
    const dropped = laneEdge(g, w, 0);
    expect(successors(g, dropped)).toEqual([]);
    expect(g.edgeLaneEnd[dropped]).toBeLessThan(g.edgeLength[dropped]!);
    expect(g.edgeRight[dropped]).toBe(laneEdge(g, w, 1));
    expect(g.edgeLeft[laneEdge(g, w, 1)]).toBe(-1);
  });

  it('修窄路、拆窄路、撤销、重做：增量编译与全量编译逐字段相同', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-400, 0), v(0, 0), { cs: 'arterial-3board-6' });
    const cache = new GeometryCache(net);
    const undo = new UndoStack(net);
    const compiler = new LaneGraphCompiler(net, cache);
    compiler.compile();
    const check = (label: string) => expect(laneGraphDiff(compiler.compile(), compileLaneGraph(net, new GeometryCache(net))), label).toBeNull();
    const node = net.nodeIds().find((id) => net.getNode(id)!.position.x === 0)!;
    const r = planAddRoad(net, { start: { kind: 'node', nodeId: node }, end: { kind: 'point', position: v(200, -8) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0, startAlign: 'right' });
    if (!r.ok) throw new Error(r.errors.join());
    undo.execute('修路', r.changeset);
    check('修窄路');
    const rm = planRemoveSegment(net, segOf(net, 'arterial-3board-6'));
    if (!rm.ok) throw new Error(rm.errors.join());
    undo.execute('拆宽路', rm.changeset);
    check('拆宽路');
    undo.undo();
    check('撤销拆路');
    undo.undo();
    check('撤销修路');
    undo.redo();
    check('重做');
    compiler.dispose();
  });
});

describe('组合路段的分段换幅', () => {
  /** 主辅路在 x = 400 处分段：西段主路 collector-main-4（4 车道），东段主路 arterial-main-6（6 车道）。 */
  function widthStep(): { net: RoadNetwork; node: NodeId; west: SegmentId; east: SegmentId } {
    const net = new RoadNetwork();
    const r1 = planMainSideRoad(net, v(0, 0), v(400, 0), ['local-oneway-2', 'collector-4', 'local-oneway-2'], 0);
    if (!r1.ok) throw new Error(r1.errors.join('；'));
    net.applyChangeset(r1.changeset, 'forward');
    const r2 = planMainSideRoad(net, v(400, 0), v(800, 0), ['local-oneway-2', 'arterial-4board-6', 'local-oneway-2'], 0);
    if (!r2.ok) throw new Error(r2.errors.join('；'));
    net.applyChangeset(r2.changeset, 'forward');
    const node = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 2)!;
    const west = net.getNode(node)!.segments.find((s) => net.getSegment(s)!.start !== node)!;
    const east = net.getNode(node)!.segments.find((s) => s !== west)!;
    return { net, node, west, east };
  }

  it('只变主路这一幅：两侧辅路零长度直连，主路新增的车道没有前驱、收掉的车道没有后继，分段点不生成连接边', () => {
    const { net, node, west, east } = widthStep();
    const { cache, g } = compileNetwork(net);
    expect(cache.getJunction(node)!.kind).toBe('transition');
    expect(connectionsBetween(g, west, east)).toEqual([]);
    expect(connectionsBetween(g, east, west)).toEqual([]);
    // 西辅路（行驶方向从东往西）：车道 1、2 是机动车道，宽段 1、2 接窄段 1、2
    for (const lane of [1, 2]) expect(successors(g, laneEdge(g, east, lane))).toEqual([laneEdge(g, west, lane)]);
    // 东辅路（行驶方向从西往东）：窄段 7、8 接宽段 9、10，一对一直连
    for (const [w, e] of [
      [7, 9],
      [8, 10],
    ] as const) {
      expect(successors(g, laneEdge(g, west, w))).toEqual([laneEdge(g, east, e)]);
    }
    // 主路里不变的车道一对一：窄段 3、4 → 宽段 4、5（backward）；窄段 5、6 → 宽段 6、7（forward）
    for (const [w, e] of [
      [3, 4],
      [4, 5],
    ] as const) {
      expect(successors(g, laneEdge(g, east, e))).toEqual([laneEdge(g, west, w)]);
    }
    for (const [w, e] of [
      [5, 6],
      [6, 7],
    ] as const) {
      expect(successors(g, laneEdge(g, west, w))).toEqual([laneEdge(g, east, e)]);
    }
    // 宽段主路最外侧的 backward 车道（3）是收掉的：没有后继，车道尽头在渐变段里
    const dropped = laneEdge(g, east, 3);
    expect(successors(g, dropped)).toEqual([]);
    expect(g.edgeLaneEnd[dropped]).toBeLessThan(g.edgeLength[dropped]!);
    expect(g.edgeLaneEnd[dropped]).toBe(cache.getSegment(east)!.transitionLanes.find((t) => t.laneIndex === 3)!.endStop);
    // 宽段主路最外侧的 forward 车道（8）是新增的：没有前驱，从渐变段里才开始能换入
    const added = laneEdge(g, east, 8);
    expect(predecessors(g, added)).toEqual([]);
    expect(g.edgeChangeFrom[added]).toBeGreaterThan(0);
    expect(g.edgeChangeFrom[added]).toBe(cache.getSegment(east)!.transitionLanes.find((t) => t.laneIndex === 8)!.changeFrom);
    // 新增车道与左侧车道可以互相变道
    const inner = laneEdge(g, east, 7);
    expect(g.edgeLeft[added]).toBe(inner);
    expect(g.edgeRight[inner]).toBe(added);
  });
});
