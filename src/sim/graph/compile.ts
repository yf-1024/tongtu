import { pedestrianSetting } from '../../core/geometry/constants';
import type { GeometryCache, GeometryChangeEvent } from '../../core/geometry/GeometryCache';
import type { SegmentGeometry } from '../../core/geometry/types';
import type { Unsubscribe } from '../../core/events';
import type { RoadNetwork } from '../../core/network/RoadNetwork';
import type { NodeId, SegmentId } from '../../core/network/types';
import { findBorderNodes } from './border';
import { type NodePart, buildNodePart } from './nodePart';
import { packLaneGraph } from './pack';
import { type CompileOptions, DEFAULT_COMPILE_OPTIONS, type SegmentPart, buildSegmentPart } from './segmentPart';
import { sameData } from './sameData';
import type { LaneGraph } from './types';
import { packWalk } from './packWalk';
import { type WalkNodePart, type WalkSegmentPart, buildWalkNodePart, buildWalkSegmentPart } from './walkPart';

/**
 * 把路网编译成车道图（docs/modules/sim-graph.md）。全量编译，结果只取决于路网和几何，同样的输入得到逐项相同的输出。
 * cache 必须与 network 同步（GeometryCache 订阅路网事件，正常情况下总是同步的）。
 */
export function compileLaneGraph(network: RoadNetwork, cache: GeometryCache, options: CompileOptions = DEFAULT_COMPILE_OPTIONS): LaneGraph {
  const segmentParts = new Map<SegmentId, SegmentPart>();
  const nodeParts = new Map<NodeId, NodePart>();
  const segmentIds = network.segmentIds();
  const nodeIds = network.nodeIds();
  for (const sid of segmentIds) segmentParts.set(sid, buildSegmentPart(network, cache, sid, options));
  for (const nid of nodeIds) nodeParts.set(nid, buildNodePart(cache, nid, (sid) => segmentParts.get(sid)));
  const graph = packLaneGraph(segmentIds, segmentParts, nodeIds, nodeParts, findBorderNodes(network, nodeIds));
  if (!pedestrianSetting.enabled) return graph;
  const walkSegments = new Map<SegmentId, WalkSegmentPart>();
  const walkNodes = new Map<NodeId, WalkNodePart>();
  for (const sid of segmentIds) walkSegments.set(sid, buildWalkSegmentPart(network, cache, sid));
  for (const nid of nodeIds) walkNodes.set(nid, buildWalkNodePart(cache, nid, (sid) => walkSegments.get(sid)));
  return { ...graph, walk: packWalk(segmentIds, walkSegments, nodeIds, walkNodes) };
}

/**
 * 增量编译车道图（docs/modules/sim-graph.md"语义"的"增量编译"）：按路段、按节点缓存中间结果，几何变更事件里涉及的才重算，打包仍是整图一次。
 * 结果与同一时刻的 compileLaneGraph 逐字段相同。
 *
 * 失效规则（只扩展一层，依据是两种中间结果各自取决于什么，见 segmentPart.ts、nodePart.ts）：
 * - 事件里的路段（更新或删除）重算，它新旧两端的节点也重算（节点的连接边要用路段的车道边数据）；
 * - 事件里的节点（更新或删除）重算，关联的路段也重算（车道边的实线区取决于终点路口的臂数）。
 * 步行网络（walkPart.ts）的中间结果按同样的规则失效：转角要用路段人行道的端点，人行道的裁剪取决于路口。
 * 是否编步行网络（pedestrianSetting.enabled）在创建时定下，与几何缓存一样不随开关变化。
 */
export class LaneGraphCompiler {
  private readonly segmentParts = new Map<SegmentId, SegmentPart>();
  private readonly nodeParts = new Map<NodeId, NodePart>();
  /** 不编步行网络时为 null。 */
  private readonly walk: { segments: Map<SegmentId, WalkSegmentPart>; nodes: Map<NodeId, WalkNodePart> } | null = pedestrianSetting.enabled
    ? { segments: new Map(), nodes: new Map() }
    : null;
  /** 编译各路段时读到的几何对象（GeometryCache 每次重算都换新对象），判断重建的路段变没变用。 */
  private readonly segmentGeometry = new Map<SegmentId, SegmentGeometry>();
  private readonly dirtySegments = new Set<SegmentId>();
  private readonly dirtyNodes = new Set<NodeId>();
  /** 还没有编译过，或上次编译出错：下次全部重算。 */
  private rebuildAll = true;
  private readonly unsubscribe: Unsubscribe;

  constructor(
    private readonly network: RoadNetwork,
    private readonly cache: GeometryCache,
    private readonly options: CompileOptions = DEFAULT_COMPILE_OPTIONS,
  ) {
    this.unsubscribe = cache.events.on('change', (e) => this.onGeometryChange(e));
  }

  dispose(): void {
    this.unsubscribe();
  }

  /** 当前路网的车道图。出错时抛出，下次编译全部重算。 */
  compile(): LaneGraph {
    try {
      if (this.rebuildAll) this.buildAll();
      else this.buildDirty();
      this.rebuildAll = false;
      const nodeIds = this.network.nodeIds();
      const segmentIds = this.network.segmentIds();
      const graph = packLaneGraph(segmentIds, this.segmentParts, nodeIds, this.nodeParts, findBorderNodes(this.network, nodeIds));
      return this.walk ? { ...graph, walk: packWalk(segmentIds, this.walk.segments, nodeIds, this.walk.nodes) } : graph;
    } catch (err) {
      this.rebuildAll = true;
      this.segmentParts.clear();
      this.segmentGeometry.clear();
      this.nodeParts.clear();
      this.walk?.segments.clear();
      this.walk?.nodes.clear();
      throw err;
    } finally {
      this.dirtySegments.clear();
      this.dirtyNodes.clear();
    }
  }

  private onGeometryChange(e: GeometryChangeEvent): void {
    if (this.rebuildAll) return;
    for (const id of e.segments.updated) this.dirtySegments.add(id);
    for (const id of e.segments.removed) this.dirtySegments.add(id);
    for (const id of e.nodes.updated) this.dirtyNodes.add(id);
    for (const id of e.nodes.removed) this.dirtyNodes.add(id);
  }

  private buildAll(): void {
    this.segmentParts.clear();
    this.segmentGeometry.clear();
    this.nodeParts.clear();
    this.walk?.segments.clear();
    this.walk?.nodes.clear();
    for (const sid of this.network.segmentIds()) this.buildSegment(sid);
    for (const nid of this.network.nodeIds()) this.buildNode(nid);
  }

  private buildDirty(): void {
    const net = this.network;
    const segments = new Set(this.dirtySegments);
    const nodes = new Set(this.dirtyNodes);
    for (const nid of this.dirtyNodes) {
      for (const sid of net.getNode(nid)?.segments ?? []) segments.add(sid);
    }
    // 先路段后节点：节点的中间结果读路段的
    for (const sid of segments) {
      const old = this.segmentParts.get(sid);
      const oldWalk = this.walk?.segments.get(sid);
      const oldGeometry = this.segmentGeometry.get(sid);
      const seg = net.getSegment(sid);
      if (seg) this.buildSegment(sid);
      else {
        this.segmentParts.delete(sid);
        this.segmentGeometry.delete(sid);
        this.walk?.segments.delete(sid);
      }
      if (!this.dirtySegments.has(sid)) continue;
      // 几何重算过、但节点读到的东西都没变（例如只改了车道连接，臂上的路段只变了导向箭头）：另一端的节点不用重建
      if (seg && old && this.segmentUnchanged(sid, old, oldWalk, oldGeometry)) continue;
      if (old) nodes.add(old.start).add(old.end);
      if (seg) nodes.add(seg.start).add(seg.end);
    }
    for (const nid of nodes) {
      if (net.getNode(nid)) this.buildNode(nid);
      else {
        this.nodeParts.delete(nid);
        this.walk?.nodes.delete(nid);
      }
    }
  }

  /** 重建后的路段与重建前相比，节点的中间结果用到的都相同：路段和人行道的中间结果，以及车道路径点和宽度（nodePart.ts 的 lanePath、laneWidth）。 */
  private segmentUnchanged(sid: SegmentId, old: SegmentPart, oldWalk: WalkSegmentPart | undefined, oldGeometry: SegmentGeometry | undefined): boolean {
    if (!sameData(this.segmentParts.get(sid), old)) return false;
    if (this.walk && !sameData(this.walk.segments.get(sid), oldWalk)) return false;
    const a = oldGeometry?.lanes;
    const b = this.segmentGeometry.get(sid)?.lanes;
    if (!a || !b || a.length !== b.length) return false;
    return a.every((l, i) => {
      const m = b[i]!;
      return l.laneIndex === m.laneIndex && Object.is(l.width, m.width) && sameData(l.path.points, m.path.points);
    });
  }

  private buildSegment(sid: SegmentId): void {
    this.segmentParts.set(sid, buildSegmentPart(this.network, this.cache, sid, this.options));
    this.segmentGeometry.set(sid, this.cache.getSegment(sid)!);
    this.walk?.segments.set(sid, buildWalkSegmentPart(this.network, this.cache, sid));
  }

  private buildNode(nid: NodeId): void {
    this.nodeParts.set(nid, buildNodePart(this.cache, nid, (sid) => this.segmentParts.get(sid)));
    const walk = this.walk;
    if (walk) walk.nodes.set(nid, buildWalkNodePart(this.cache, nid, (sid) => walk.segments.get(sid)));
  }
}
