import { UndoStack } from '../../core/commands/UndoStack';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { isIntersection } from '../../core/geometry/types';
import { planSetJunctionControl } from '../../core/network/controlOperations';
import { planSetJoinMode } from '../../core/network/joinMode';
import { RoadNetwork } from '../../core/network/RoadNetwork';
import { planAddRoad } from '../../core/network/operations';
import { isMotorUse } from '../../core/network/crossSections';
import { segmentProfile } from '../../core/network/segmentProfile';
import type { CrossSection, NodeId, SegmentId } from '../../core/network/types';
import { type ScenarioName, addRoad, buildScenario, v } from '../../core/testing/scenarios';
import { type SimConfig } from '../engine/config';
import { Simulation } from '../engine/Simulation';
import { syncNetworkParcels } from '../parcelDoorSync';
import { compileLaneGraph } from './compile';
import { EDGE_CONNECTION, type LaneGraph } from './types';

// 车道图测试共用的工具（只给测试用）。

export interface Compiled {
  readonly net: RoadNetwork;
  readonly cache: GeometryCache;
  readonly g: LaneGraph;
}

export function compileNetwork(net: RoadNetwork): Compiled {
  const cache = new GeometryCache(net);
  return { net, cache, g: compileLaneGraph(net, cache) };
}

/** 新建模拟；路网有地块（如 demo）时同步车行门和出行计划，与浏览器一致，没有地块时与直接 new Simulation 相同。 */
export function newSimulation(c: Compiled, config: Partial<SimConfig>, seed: number): Simulation {
  const sim = new Simulation(c.g, config, seed);
  syncNetworkParcels(sim, c.net, c.cache);
  return sim;
}

export function compileScenario(name: ScenarioName): Compiled {
  return compileNetwork(buildScenario(name));
}

/** 场景里能切接法的节点都改成完整路口（平交）再编译；测完整路口的车道图规则用（默认接法可能是辅路接入口）。 */
export function compileScenarioFullJunctions(name: ScenarioName): Compiled {
  const net = buildScenario(name);
  for (const id of net.nodeIds()) {
    if (net.getNode(id)!.segments.length < 3) continue;
    const r = planSetJoinMode(net, id, 'full');
    if (r.ok) net.applyChangeset(r.changeset, 'forward');
  }
  return compileNetwork(net);
}

/**
 * 自动方式下按道路等级默认设了让行标志的路口（支路接次干路以上），都改成玩家设的"无信号、没有标志"后重新编译：
 * 这些路口按 M2 的让行规则（先到先走或主干路优先）通行。测 M2 让行机制本身的用例用它，结果与默认让行之前相同。
 */
export function withoutDefaultSigns(c: Compiled): Compiled {
  for (const id of c.net.nodeIds()) {
    const control = c.cache.getJunction(id)?.control;
    if (control?.kind !== 'unsignalized' || !control.auto || control.signs.length === 0) continue;
    const r = planSetJunctionControl(c.net, id, { kind: 'unsignalized', signs: [] });
    if (!r.ok) throw new Error(r.errors.join('；'));
    new UndoStack(c.net).execute('去掉默认让行', r.changeset);
  }
  return { net: c.net, cache: c.cache, g: compileLaneGraph(c.net, c.cache) };
}

/** 按 M2 的让行规则（没有默认让行标志）编译测试场景。 */
export function compileScenarioWithoutSigns(name: ScenarioName): Compiled {
  return withoutDefaultSigns(compileScenario(name));
}

/** 与 node 相连、另一端在 node 的 (dx, dy) 方向上的路段（按方向余弦最大选取）。 */
export function armSegment(net: RoadNetwork, node: NodeId, dx: number, dy: number): SegmentId {
  const n = net.getNode(node)!;
  let best: SegmentId = -1;
  let bestCos = -Infinity;
  for (const sid of n.segments) {
    const seg = net.getSegment(sid)!;
    const other = net.getNode(seg.start === node ? seg.end : seg.start)!;
    const vx = other.position.x - n.position.x;
    const vy = other.position.y - n.position.y;
    const cos = (vx * dx + vy * dy) / Math.hypot(vx, vy) / Math.hypot(dx, dy);
    if (cos > bestCos) {
      bestCos = cos;
      best = sid;
    }
  }
  return best;
}

/** 唯一一个路口（isIntersection）。 */
export function junctionNode(c: Compiled): NodeId {
  const ids = c.net.nodeIds().filter((id) => isIntersection(c.cache.getJunction(id)!));
  if (ids.length !== 1) throw new Error(`期望一个路口，实际 ${ids.length} 个`);
  return ids[0]!;
}

/** 从 inSeg 驶入、从 outSeg 驶出的连接边。 */
export function connectionsBetween(g: LaneGraph, inSeg: SegmentId, outSeg: SegmentId): number[] {
  const out: number[] = [];
  for (let e = g.laneEdgeCount; e < g.bikeEdgeStart; e++) {
    if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
    if (g.edgeSegment[e] === inSeg && g.edgeSegment[g.edgeOutLane[e]!] === outSeg) out.push(e);
  }
  return out;
}

/** 两条边之间的冲突编号；没有返回 -1。 */
export function conflictBetween(g: LaneGraph, a: number, b: number): number {
  for (let k = g.edgeConflictStart[a]!; k < g.edgeConflictStart[a + 1]!; k++) {
    const c = g.edgeConflicts[k]!;
    if ((g.conflictA[c] === a && g.conflictB[c] === b) || (g.conflictA[c] === b && g.conflictB[c] === a)) return c;
  }
  return -1;
}

/** 冲突 c 中优先的那条边。 */
export function conflictWinnerEdge(g: LaneGraph, c: number): number {
  return g.conflictWinner[c] === 0 ? g.conflictA[c]! : g.conflictB[c]!;
}

/**
 * 两份车道图逐字段比较：每个计数、每个数组的类型、长度和每一项（Object.is，区分 0 与 -0）、每个稳定键。
 * 相同返回 null，否则返回第一处差异的说明。
 */
export function laneGraphDiff(a: LaneGraph, b: LaneGraph): string | null {
  return objectDiff(a as unknown as Record<string, unknown>, b as unknown as Record<string, unknown>, '');
}

/** 逐字段比较；嵌套的普通对象（步行网络 walk）递归比较，差异前面带字段路径。 */
function objectDiff(a: Record<string, unknown>, b: Record<string, unknown>, prefix: string): string | null {
  const fields = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const f of [...fields].sort()) {
    const x = a[f];
    const y = b[f];
    const name = prefix + f;
    if (ArrayBuffer.isView(x) || Array.isArray(x)) {
      if (Object.getPrototypeOf(x) !== Object.getPrototypeOf(y)) return `${name}：类型不同`;
      const xs = x as ArrayLike<unknown>;
      const ys = y as ArrayLike<unknown>;
      if (xs.length !== ys.length) return `${name}：长度 ${xs.length} ≠ ${ys.length}`;
      for (let i = 0; i < xs.length; i++) {
        if (!Object.is(xs[i], ys[i])) return `${name}[${i}]：${String(xs[i])} ≠ ${String(ys[i])}`;
      }
    } else if (typeof x === 'object' && x !== null && typeof y === 'object' && y !== null) {
      const d = objectDiff(x as Record<string, unknown>, y as Record<string, unknown>, name + '.');
      if (d !== null) return d;
    } else if (!Object.is(x, y)) {
      return `${name}：${String(x)} ≠ ${String(y)}`;
    }
  }
  return null;
}

/** 单向 3 车道（24 m）：左人行道 3.5、3 条 3.5 m 车道、非机动车道 3、右人行道 7；与 local-oneway-2 右侧红线对齐时收掉最左一条。 */
export const ONEWAY_3: CrossSection = {
  id: 'test-oneway-3',
  name: '测试单行 3 车道',
  roadClass: 'local',
  speedLimitKmh: 40,
  elements: [
    { kind: 'sidewalk', width: 3.5 },
    { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
    { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
    { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
    { kind: 'lane', direction: 'forward', use: 'bike', width: 3 },
    { kind: 'sidewalk', width: 7 },
  ],
};

/** 单行 3 车道从 x = −400 到 0，在 0 处按右侧红线对齐接单行 2 车道（local-oneway-2）到 x = 200。 */
export function onewayRightAligned(): { net: RoadNetwork; node: NodeId } {
  const net = new RoadNetwork();
  net.registerCrossSection(ONEWAY_3);
  addRoad(net, v(-400, 0), v(0, 0), { cs: ONEWAY_3.id });
  const node = net.nodeIds().find((id) => net.getNode(id)!.position.x === 0)!;
  const r = planAddRoad(net, {
    start: { kind: 'node', nodeId: node },
    end: { kind: 'point', position: v(200, -4) },
    crossSectionId: 'local-oneway-2',
    startElevation: 0,
    endElevation: 0,
    startAlign: 'right',
  });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return { net, node };
}

/** 车道边 e 后继里的掉头段车道边（docs/modules/sim-graph.md"掉头段"）；没有为 -1。 */
export function zoneSuccessor(g: LaneGraph, e: number): number {
  for (let k = g.succStart[e]!; k < g.succStart[e + 1]!; k++) if (g.edgeUturnZone[g.succ[k]!] === 1) return g.succ[k]!;
  return -1;
}

/** 掉头段车道边 e 上游的那一段车道边（左右邻道在这一段上）；e 不是掉头段车道边时返回 e 本身。 */
export function upPiece(g: LaneGraph, e: number): number {
  if (g.edgeUturnZone[e] !== 1) return e;
  for (let p = 0; p < g.laneEdgeCount; p++) if (zoneSuccessor(g, p) === e) return p;
  return e;
}

/** 从几何层独立数出的掉头段车道边数：每个掉头段一端的每条驶入机动车道一条（含进口道展宽的新车道）。 */
export function zoneLaneCount(net: RoadNetwork, cache: GeometryCache): number {
  let n = 0;
  for (const sid of net.segmentIds()) {
    const seg = net.getSegment(sid)!;
    const lanes = segmentProfile(net, seg).lanes.filter((l) => isMotorUse(l.use));
    for (const z of cache.getSegment(sid)!.uturnZones) n += lanes.filter((l) => l.direction === (z.end === 'end' ? 'forward' : 'backward')).length;
  }
  return n;
}

/** 四条臂各 50 m 的主干路（6 车道）× 支路十字路口，掉头在路口里（测路口内掉头的优先权）。 */
export function compileShortArmMixed(): Compiled {
  const net = new RoadNetwork();
  addRoad(net, v(-50, 0), v(50, 0), { cs: 'arterial-3board-6' });
  addRoad(net, v(0, -50), v(0, 50), { cs: 'local-2' });
  const c = compileNetwork(net);
  const j = c.cache.getJunction(junctionNode(c))!;
  if (!j.connections.some((x) => x.turn === 'uturn' && !x.uturnZone) || j.connections.some((x) => x.uturnZone)) throw new Error('短臂路口应只有路口里的掉头');
  return c;
}

/**
 * 四条臂各 50 m 的次干路十字路口：扣掉退让后放不下掉头段（`uturnZoneMinSegment`），掉头在路口里（docs/design/lanes.md"掉头有三种"）。
 * 测路口内掉头的用例用它；测试场景的臂都放得下掉头段。
 */
export function compileShortArmCross(): Compiled {
  const net = new RoadNetwork();
  addRoad(net, v(-50, 0), v(50, 0));
  addRoad(net, v(0, -50), v(0, 50));
  const c = compileNetwork(net);
  const j = c.cache.getJunction(junctionNode(c))!;
  if (!j.connections.some((x) => x.turn === 'uturn' && !x.uturnZone) || j.connections.some((x) => x.uturnZone)) throw new Error('短臂十字路口应只有路口里的掉头');
  return c;
}
