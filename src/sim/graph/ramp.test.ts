import { describe, expect, it } from 'vitest';
import { cloneSegment } from '../../core/commands/Changeset';
import { UndoStack } from '../../core/commands/UndoStack';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { setAuxLanes, splitAuxLanes } from '../../core/network/auxSplit';
import { auxCenter, buildNet, divergeNet, mergeNet } from '../../core/network/rampTesting';
import type { RoadNetwork } from '../../core/network/RoadNetwork';
import type { RoadNode, RoadSegment, SegmentId } from '../../core/network/types';
import { validateNetwork } from '../../core/network/validate';
import { tangentControlPoint } from '../../core/network/view';
import { mainAndSideRoads } from '../../core/testing/combined';
import { RAMP_SCENARIOS, SCENARIOS, type ScenarioName } from '../../core/testing/scenarios';
import { scenariosInTier } from '../../core/testing/tier';
import { buildRouteGraph } from '../engine/routing/routeGraph';
import { LaneGraphCompiler, compileLaneGraph } from './compile';
import { successors, transferList } from './query';
import { compileNetwork, compileScenario, laneGraphDiff } from './testing';
import { EDGE_CONNECTION, type LaneGraph } from './types';

// 车道图里的附加车道、分合流节点和分幅点（docs/modules/sim-graph.md"语义"的"相邻车道"）。

function laneEdge(g: LaneGraph, seg: SegmentId, lane: number): number {
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === seg && g.edgeLane[e] === lane) return e;
  throw new Error(`路段 ${seg} 没有车道 ${lane}`);
}

/** 节点上的连接边数。 */
function connectionsAt(g: LaneGraph, node: number): number {
  let n = 0;
  for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) if (g.edgeKind[e] === EDGE_CONNECTION && g.edgeFromNode[e] === node) n++;
  return n;
}

/** 从 from 出发，沿后继和左右相邻（都按车道图的方向）能到的车道边。 */
function reachable(g: LaneGraph, from: number): Set<number> {
  const seen = new Set<number>([from]);
  const queue = [from];
  while (queue.length > 0) {
    const e = queue.pop()!;
    const next = [...successors(g, e), g.edgeLeft[e]!, g.edgeRight[e]!];
    for (const n of next) {
      if (n < 0 || seen.has(n)) continue;
      seen.add(n);
      queue.push(n);
    }
  }
  return seen;
}

/** 每条附加车道的车道边：相邻方向按角色单向、变道窗口和车道尽头取自几何层。 */
function expectAuxMatchesGeometry(net: RoadNetwork, cache: GeometryCache, g: LaneGraph): number {
  let checked = 0;
  for (const sid of net.segmentIds()) {
    const geom = cache.getSegment(sid)!;
    const auxLanes = new Set(geom.aux.map((a) => a.laneIndex));
    for (const a of geom.aux) {
      const e = laneEdge(g, sid, a.laneIndex);
      const main = laneEdge(g, sid, a.laneIndex - 1);
      expect(g.edgeChangeFrom[e]).toBe(a.changeFrom);
      expect(g.edgeSolidStart[e]).toBe(a.changeTo);
      expect(g.edgeLaneEnd[e]).toBe(a.endStop ?? Infinity);
      expect(g.edgeChangeFrom[e]!).toBeLessThanOrEqual(g.edgeSolidStart[e]!);
      expect(g.edgeSolidStart[e]!).toBeLessThanOrEqual(g.edgeLength[e]! + 1e-9);
      expect(g.edgeLeft[e]).toBe(a.role === 'decel' ? -1 : main);
      expect(g.edgeRight[main]).toBe(a.role === 'accel' ? -1 : e);
      expect(g.edgeRight[e]).toBe(-1);
      // 没有后继的附加车道才有车道尽头，并且在边上
      if (a.endStop !== null) {
        expect(successors(g, e)).toEqual([]);
        expect(a.endStop).toBeLessThanOrEqual(g.edgeLength[e]!);
      }
      checked++;
    }
    // 其余车道边取普通值
    for (let e = 0; e < g.laneEdgeCount; e++) {
      if (g.edgeSegment[e] !== sid || auxLanes.has(g.edgeLane[e]!)) continue;
      expect(g.edgeChangeFrom[e]).toBe(0);
      expect(g.edgeLaneEnd[e]).toBe(Infinity);
    }
  }
  for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
    expect(g.edgeChangeFrom[e]).toBe(0);
    expect(g.edgeLaneEnd[e]).toBe(Infinity);
  }
  return checked;
}

/**
 * 交织：主线 1(0,0) → 2(400,0) → 3(900,0) → 4(1300,0)；入口匝道（路段 4）从 5 驶入节点 2，出口匝道（路段 5）从节点 3 驶向 6；
 * 路段 2 的附加车道两端满宽，贯通成辅助车道。
 */
function weaveNet(): RoadNetwork {
  const shift = auxCenter();
  const M = { x: 400, y: 0 };
  const D = { x: 900, y: 0 };
  return buildNet(
    { 1: { x: 0, y: 0 }, 2: M, 3: D, 4: { x: 1300, y: 0 }, 5: { x: 200, y: -150 }, 6: { x: 1100, y: -150 } },
    [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3, aux: [{ width: 4 }] },
      { id: 3, from: 3, to: 4 },
      { id: 4, from: 5, to: 2, cs: 'ramp-1', c1: { x: 250, y: -60 }, c2: tangentControlPoint(M, { x: 1, y: 0 }, shift, 60, 'end'), endShift: shift },
      { id: 5, from: 3, to: 6, cs: 'ramp-1', c1: tangentControlPoint(D, { x: 1, y: 0 }, shift, 60, 'start'), c2: { x: 1080, y: -60 }, startShift: shift },
    ],
  );
}

/** 双向路 expressway-6（路段 1，1 → 2）在节点 2 分成两幅：驶出幅（路段 2，2 → 3）在南侧，驶入幅（路段 3，4 → 2）在北侧。 */
function splitNet(): RoadNetwork {
  const N = { x: 300, y: 0 };
  return buildNet({ 1: { x: 0, y: 0 }, 2: N, 3: { x: 700, y: -8 }, 4: { x: 700, y: 8 } }, [
    { id: 1, from: 1, to: 2, cs: 'expressway-6' },
    { id: 2, from: 2, to: 3, c1: tangentControlPoint(N, { x: 1, y: 0 }, 8, 100, 'start'), c2: { x: 550, y: -8 }, startShift: 8 },
    { id: 3, from: 4, to: 2, c1: { x: 550, y: 8 }, c2: tangentControlPoint(N, { x: -1, y: 0 }, 8, 100, 'end'), endShift: 8 },
  ]);
}

interface Changes<T> {
  added: T[];
  removed: T[];
  modified: { before: T; after: T }[];
}
/** 测试里逐项填写的变更集。 */
interface DraftChangeset {
  nodes: Changes<RoadNode>;
  segments: Changes<RoadSegment>;
}

const empty = (): DraftChangeset => ({ nodes: { added: [], removed: [], modified: [] }, segments: { added: [], removed: [], modified: [] } });

function nodeSnapshot(n: RoadNode): RoadNode {
  return { ...n, position: { ...n.position }, segments: [...n.segments] };
}

/** 拆掉匝道 ramp（连同它远端的断头节点），去掉主线路段 main 上的附加车道（不合并接缝，接缝合并是 M5-T5b 的事）。 */
function removeRampChangeset(net: RoadNetwork, ramp: SegmentId, main: SegmentId): DraftChangeset {
  const cs = empty();
  const r = net.getSegment(ramp)!;
  cs.segments.removed.push(cloneSegment(r as RoadSegment));
  for (const nid of [r.start, r.end]) {
    const n = net.getNode(nid)!;
    if (n.segments.length === 1) cs.nodes.removed.push(nodeSnapshot(n as RoadNode));
    else cs.nodes.modified.push({ before: nodeSnapshot(n as RoadNode), after: { ...nodeSnapshot(n as RoadNode), segments: n.segments.filter((s) => s !== ramp) } });
  }
  const before = cloneSegment(net.getSegment(main)! as RoadSegment);
  cs.segments.modified.push({ before, after: setAuxLanes(cloneSegment(before), undefined) });
  return cs;
}

/** 在弧长 at 处把直线路段 sid 切成两段（新节点、新路段 id 接着计数器），附加车道按 splitAuxLanes 分配。 */
function splitStraightChangeset(net: RoadNetwork, sid: SegmentId, at: number): DraftChangeset {
  const seg = net.getSegment(sid)!;
  const a = net.getNode(seg.start)!;
  const b = net.getNode(seg.end)!;
  const length = Math.hypot(b.position.x - a.position.x, b.position.y - a.position.y);
  const r = splitAuxLanes(seg, length, [at]);
  if (!r.ok) throw new Error(r.error);
  const lerp = (t: number) => ({ x: a.position.x + (b.position.x - a.position.x) * t, y: a.position.y + (b.position.y - a.position.y) * t });
  const t = at / length;
  const mid = net.peekNextNodeId();
  const s1 = net.peekNextSegmentId();
  const s2 = s1 + 1;
  const piece = (id: SegmentId, start: number, end: number, t0: number, t1: number, k: number): RoadSegment =>
    setAuxLanes(
      { ...cloneSegment(seg as RoadSegment), id, start, end, c1: lerp(t0 + (t1 - t0) / 3), c2: lerp(t0 + ((t1 - t0) * 2) / 3) },
      r.auxLanes[k] ? [...r.auxLanes[k]!] : undefined,
    );
  const cs = empty();
  cs.segments.removed.push(cloneSegment(seg as RoadSegment));
  cs.segments.added.push(piece(s1, seg.start, mid, 0, t, 0), piece(s2, mid, seg.end, t, 1, 1));
  cs.nodes.added.push({ id: mid, position: lerp(t), elevation: 0, segments: [s1, s2] });
  for (const [nid, replace] of [
    [seg.start, s1],
    [seg.end, s2],
  ] as const) {
    const n = net.getNode(nid)!;
    cs.nodes.modified.push({ before: nodeSnapshot(n as RoadNode), after: { ...nodeSnapshot(n as RoadNode), segments: n.segments.map((x) => (x === sid ? replace : x)) } });
  }
  return cs;
}

describe('附加车道的车道边', () => {
  it('减速车道：主线最右车道能换入，减速车道不能换回主线；变道窗口取几何层', () => {
    const { net, cache, g } = compileNetwork(divergeNet());
    expect(validateNetwork(net)).toEqual([]);
    expect(cache.getSegment(2)!.aux.map((a) => a.role)).toEqual(['decel']);
    const aux = laneEdge(g, 2, 3);
    expect(g.edgeRight[laneEdge(g, 2, 2)]).toBe(aux);
    expect(g.edgeLeft[aux]).toBe(-1);
    // 渐变段前一部分太窄，不能换入；接三角区前的粗实线不能换入
    expect(g.edgeChangeFrom[aux]).toBeGreaterThan(0);
    expect(g.edgeSolidStart[aux]).toBeLessThan(g.edgeLength[aux]!);
    expect(g.edgeLaneEnd[aux]).toBe(Infinity);
    expect(expectAuxMatchesGeometry(net, cache, g)).toBe(1);
  });

  it('加速车道：只能并入主线，主线车不换入；走到头没有后继，车道尽头在渐变段里', () => {
    const { net, cache, g } = compileNetwork(mergeNet());
    expect(validateNetwork(net)).toEqual([]);
    expect(cache.getSegment(2)!.aux.map((a) => a.role)).toEqual(['accel']);
    const aux = laneEdge(g, 2, 3);
    expect(g.edgeLeft[aux]).toBe(laneEdge(g, 2, 2));
    expect(g.edgeRight[laneEdge(g, 2, 2)]).toBe(-1);
    expect(successors(g, aux)).toEqual([]);
    expect(Number.isFinite(g.edgeLaneEnd[aux]!)).toBe(true);
    expect(g.edgeLaneEnd[aux]!).toBeLessThan(g.edgeLength[aux]!);
    // 鼻端之后的粗实线内不能并入
    expect(g.edgeChangeFrom[aux]).toBeGreaterThan(0);
    expect(g.edgeChangeFrom[aux]!).toBeLessThan(g.edgeSolidStart[aux]!);
    // 几何层的虚线画到渐变段末端，所以变道窗口终点（edgeSolidStart）在车道尽头之后；车实际能用的窗口到车道尽头为止
    expect(g.edgeSolidStart[aux]!).toBeGreaterThan(g.edgeLaneEnd[aux]!);
    expect(expectAuxMatchesGeometry(net, cache, g)).toBe(1);
  });

  it('贯通的辅助车道：两个方向都能变道，两端分别接入口和出口匝道', () => {
    const { net, cache, g } = compileNetwork(weaveNet());
    expect(validateNetwork(net)).toEqual([]);
    expect(cache.getSegment(2)!.aux.map((a) => a.role)).toEqual(['auxiliary']);
    const aux = laneEdge(g, 2, 3);
    expect(g.edgeLeft[aux]).toBe(laneEdge(g, 2, 2));
    expect(g.edgeRight[laneEdge(g, 2, 2)]).toBe(aux);
    expect(g.edgeLaneEnd[aux]).toBe(Infinity);
    expect(successors(g, aux)).toEqual([laneEdge(g, 5, 0)]);
    expect(g.pred.subarray(g.predStart[aux]!, g.predStart[aux + 1]!)).toEqual(Int32Array.of(laneEdge(g, 4, 0)));
    expect(expectAuxMatchesGeometry(net, cache, g)).toBe(1);
  });

  it('被切成两段的加速车道：两段都按加速车道单向相邻，在延续节点上直接相连，只有下游一段有车道尽头', () => {
    const net = mergeNet();
    new UndoStack(net).execute('切分', splitStraightChangeset(net, 2, 100));
    expect(validateNetwork(net)).toEqual([]);
    const { cache, g } = compileNetwork(net);
    const [up, down] = net.segmentIds().filter((s) => net.getSegment(s)!.auxLanes);
    expect([up, down].map((s) => cache.getSegment(s!)!.aux[0]!.role)).toEqual(['accel', 'accel']);
    expect(successors(g, laneEdge(g, up!, 3))).toEqual([laneEdge(g, down!, 3)]);
    expect(g.edgeLaneEnd[laneEdge(g, up!, 3)]).toBe(Infinity);
    expect(Number.isFinite(g.edgeLaneEnd[laneEdge(g, down!, 3)]!)).toBe(true);
    expect(expectAuxMatchesGeometry(net, cache, g)).toBe(2);
  });

  it('整段禁止变道：基本车道之间没有相邻，附加车道与主线之间照常（出入口标线不受影响）', () => {
    const plain = compileNetwork(mergeNet()).g;
    const net = mergeNet();
    const before = cloneSegment(net.getSegment(2)! as RoadSegment);
    const cs = empty();
    cs.segments.modified.push({ before, after: { ...cloneSegment(before), noLaneChange: true } });
    new UndoStack(net).execute('禁止变道', cs);
    const { cache, g } = compileNetwork(net);
    expect(g.edgeLeft[laneEdge(g, 2, 1)]).toBe(-1);
    expect(g.edgeRight[laneEdge(g, 2, 1)]).toBe(-1);
    expect(g.edgeLeft[laneEdge(g, 2, 3)]).toBe(laneEdge(g, 2, 2));
    expect(g.edgeLeft[laneEdge(plain, 2, 3)]).toBe(laneEdge(plain, 2, 2));
    expectAuxMatchesGeometry(net, cache, g);
  });

  it('两个新数组随车道图一起转移', () => {
    const { g } = compileNetwork(mergeNet());
    const list = transferList(g);
    expect(list).toContain(g.edgeChangeFrom.buffer);
    expect(list).toContain(g.edgeLaneEnd.buffer);
    const copy = structuredClone(g, { transfer: transferList(compileNetwork(mergeNet()).g) });
    expect(copy.edgeLaneEnd.length).toBe(g.edgeCount);
  });

  it('没有附加车道、没有变宽点的场景：变道窗口为 0、没有车道尽头', () => {
    for (const name of scenariosInTier(Object.keys(SCENARIOS) as ScenarioName[]).filter(
      (n) => !RAMP_SCENARIOS.has(n) && n !== 'transition' && n !== 'laneDropAfterJunction' && n !== 'approachWidening',
    )) {
      const { g } = compileScenario(name);
      expect(g.edgeChangeFrom.every((x) => x === 0)).toBe(true);
      expect(g.edgeLaneEnd.every((x) => x === Infinity)).toBe(true);
    }
  });
});

describe('分合流节点、分幅点', () => {
  it('分流节点：没有连接边和冲突，主线车道 k → k，减速车道 → 匝道车道；寻路图里主线能到匝道', () => {
    const { net, cache, g } = compileNetwork(divergeNet());
    expect(cache.getJunction(3)!.kind).toBe('diverge');
    expect(connectionsAt(g, 3)).toBe(0);
    expect(g.conflictCount).toBe(0);
    for (const k of [0, 1, 2]) expect(successors(g, laneEdge(g, 2, k))).toEqual([laneEdge(g, 3, k)]);
    expect(successors(g, laneEdge(g, 2, 3))).toEqual([laneEdge(g, 4, 0)]);
    // 主线车道末端不是路口进口，没有实线区
    for (const k of [0, 1, 2]) expect(g.edgeSolidStart[laneEdge(g, 2, k)]).toBe(g.edgeLength[laneEdge(g, 2, k)]);
    // 主线每条车道都能经变道到达匝道
    for (const k of [0, 1, 2]) expect(reachable(g, laneEdge(g, 1, k)).has(laneEdge(g, 4, 0))).toBe(true);
    const rg = buildRouteGraph(g);
    const ds = (sid: SegmentId) => rg.edgeDs[laneEdge(g, sid, 0)]!;
    expect(Array.from(rg.succ.subarray(rg.succStart[ds(2)]!, rg.succStart[ds(2) + 1]!)).sort()).toEqual([ds(3), ds(4)].sort());
    expect(net.nodeIds()).toContain(3);
  });

  it('合流节点：没有连接边和冲突，匝道车道 → 加速车道；寻路图里匝道能到下游主线', () => {
    const { cache, g } = compileNetwork(mergeNet());
    expect(cache.getJunction(2)!.kind).toBe('merge');
    expect(connectionsAt(g, 2)).toBe(0);
    expect(g.conflictCount).toBe(0);
    expect(successors(g, laneEdge(g, 4, 0))).toEqual([laneEdge(g, 2, 3)]);
    for (const k of [0, 1, 2]) expect(successors(g, laneEdge(g, 1, k))).toEqual([laneEdge(g, 2, k)]);
    // 匝道车经加速车道并入主线，能到下游主线每条车道
    const from = reachable(g, laneEdge(g, 4, 0));
    for (const k of [0, 1, 2]) expect(from.has(laneEdge(g, 3, k))).toBe(true);
    const rg = buildRouteGraph(g);
    const ds = (sid: SegmentId) => rg.edgeDs[laneEdge(g, sid, 0)]!;
    expect(Array.from(rg.succ.subarray(rg.succStart[ds(4)]!, rg.succStart[ds(4) + 1]!))).toEqual([ds(2)]);
    expect(Array.from(rg.succ.subarray(rg.succStart[ds(2)]!, rg.succStart[ds(2) + 1]!))).toEqual([ds(3)]);
  });

  it('分幅点：没有连接边和冲突，双向路每条车道与对应单幅的车道零长度直连', () => {
    const { cache, g } = compileNetwork(splitNet());
    expect(cache.getJunction(2)!.kind).toBe('dual-split');
    expect(connectionsAt(g, 2)).toBe(0);
    expect(g.conflictCount).toBe(0);
    // expressway-6 的 forward 车道 3、4、5 → 驶出幅 0、1、2；驶入幅 0、1、2 → backward 车道 2、1、0
    for (const k of [0, 1, 2]) {
      expect(successors(g, laneEdge(g, 1, 3 + k))).toEqual([laneEdge(g, 2, k)]);
      expect(successors(g, laneEdge(g, 3, k))).toEqual([laneEdge(g, 1, 2 - k)]);
    }
    expect(g.bikeEdgeStart).toBe(g.laneEdgeCount);
  });

  it('合幅点（3 幅接组合路段）：没有连接边，组合路段的车道与各幅对应车道零长度直连', () => {
    const { net } = mainAndSideRoads(3);
    const { cache, g } = compileNetwork(net);
    expect(cache.getJunction(2)!.kind).toBe('dual-split');
    expect(connectionsAt(g, 2)).toBe(0);
    expect(g.conflictCount).toBe(0);
    expect(g.bikeEdgeStart).toBe(g.laneEdgeCount);
    // 组合路段向北的车道 6、7 接主路（11）的 3、4，9、10 接东辅路（12）的 0、1；西辅路（10，向南）的 0、1 接组合路段的 2、1
    expect(successors(g, laneEdge(g, 1, 6))).toEqual([laneEdge(g, 11, 3)]);
    expect(successors(g, laneEdge(g, 1, 10))).toEqual([laneEdge(g, 12, 1)]);
    expect(successors(g, laneEdge(g, 10, 0))).toEqual([laneEdge(g, 1, 2)]);
    expect(successors(g, laneEdge(g, 11, 1))).toEqual([laneEdge(g, 1, 4)]);
  });
});

describe('增量编译', () => {
  /** 每做一步就比较一次增量编译与全量编译。 */
  function checkSteps(net: RoadNetwork, steps: ((undo: UndoStack) => void)[]): void {
    const undo = new UndoStack(net);
    const cache = new GeometryCache(net);
    const compiler = new LaneGraphCompiler(net, cache);
    compiler.compile();
    for (const [i, step] of steps.entries()) {
      step(undo);
      const diff = laneGraphDiff(compiler.compile(), compileLaneGraph(net, new GeometryCache(net)));
      expect(diff, `第 ${i + 1} 步`).toBeNull();
    }
    compiler.dispose();
  }

  it('拆匝道、撤销（加回匝道）、重做；切分加速车道所在的主线、撤销、重做', () => {
    const net = mergeNet();
    checkSteps(net, [
      (u) => u.execute('拆入口匝道', removeRampChangeset(net, 4, 2)),
      (u) => u.undo(),
      (u) => u.redo(),
      (u) => u.undo(),
      (u) => u.execute('切分主线', splitStraightChangeset(net, 2, 100)),
      (u) => u.undo(),
      (u) => u.redo(),
    ]);
  });

  it('出口：拆匝道、撤销、切分减速车道下游的主线；交织：拆出口匝道使辅助车道变成加速车道', () => {
    const exit = divergeNet();
    checkSteps(exit, [
      (u) => u.execute('拆出口匝道', removeRampChangeset(exit, 4, 2)),
      (u) => u.undo(),
      (u) => u.execute('切分主线', splitStraightChangeset(exit, 3, 200)),
      (u) => u.undo(),
    ]);
    const weave = weaveNet();
    // 只拆匝道、不动附加车道：路段 2 的附加车道在节点 3 失去去向（数据不合法，但车道图仍要与全量编译一致）
    const dropRamp = (): DraftChangeset => {
      const cs = removeRampChangeset(weave, 5, 2);
      cs.segments.modified.length = 0;
      return cs;
    };
    checkSteps(weave, [(u) => u.execute('拆出口匝道', dropRamp()), (u) => u.undo()]);
  });
});
