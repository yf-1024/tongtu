import { Emitter, type Unsubscribe } from '../events';
import type { NetworkChangeEvent, RoadNetwork } from '../network/RoadNetwork';
import { partElements } from '../network/segmentSpeed';
import type { NodeId, SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';
import type { Bounds } from '../math/curve';
import { chainNeighbors, segmentChains } from './approachChain';
import { type ConnectionCrossing, connectionCrossings } from './crossingBands';
import { type CrossingBand, junctionCrossings } from './crossings';
import { type Crosswalk, junctionCrosswalks } from './crosswalkFlow';
import { junctionGeometryFromLayout } from './junction';
import { endCapFor } from './junctionEndCap';
import { type CoreLayouts, type JunctionLayout, computeJunctionLayout, sameTransitionInputs } from './junctionLayout';
import { mainCrossNeighbors, mainCrossStripRanges } from './mainCrossMedian';
import { sameNodeType } from './nodeType';
import { rightYieldLanes } from './controlMarkings';
import { approachLaneTurns } from './laneArrows';
import { zoneUturnInner } from './junctionMarkings';
import { type PierLayout, type PierWorld, PierLayer, junctionBounds, sameJunctionObstacles, sameSegmentObstacles, segmentBounds } from './piers';
import { FREE_END, buildSegmentGeometry } from './segment';
import { auxBasicLink, auxChainSegments, auxLaneRoles } from './segmentAux';
import { type RampSign, rampSigns } from './rampSigns';
import { type BorderSign, borderSigns } from './borderSigns';
import { type SideOpeningSign, sideOpeningSigns } from './sideOpeningSigns';
import { endLanes, segmentProfile } from '../network/segmentProfile';
import { laneInfos } from '../network/crossSections';
import { type CutbackOf, coverRanges, coverSlab } from '../network/coverRanges';
import { mainSplitSite } from '../network/mainCrossSite';
import { segmentVerticalCurves } from '../network/verticalCurve';
import { terrainOf } from '../network/terrainSegment';
import type { JunctionGeometry, LaneConnection, SegmentEnd, SegmentEndCap, SegmentGeometry } from './types';

/** 几何变更事件：只携带 id，id 升序。 */
export interface GeometryChangeEvent {
  readonly segments: { readonly updated: SegmentId[]; readonly removed: SegmentId[] };
  readonly nodes: { readonly updated: NodeId[]; readonly removed: NodeId[] };
  /** 重算了桥墩的高架路段、路口（桥下的路变了，桥墩可能挪了；几何本身可能没变）。 */
  readonly piers: { readonly segments: SegmentId[]; readonly nodes: NodeId[] };
}

export interface GeometryEvents {
  change: GeometryChangeEvent;
}

/**
 * 几何缓存：订阅路网变更，按依赖关系增量重算（docs/modules/geometry.md）。
 *
 * 依赖关系：
 * - 路口几何取决于关联路段的曲线、横断面、节点自身，以及每条关联路段另一端节点的类型
 *   （另一端是路口时退让上限是路段长度的 45%，是延续或断头时接近整段长度；延续节点的折角也计入上限）
 *   和退让，另一端是变宽点时还有渐变段长度和较宽的是哪条（掉头段，uturnZone.ts）。
 * - 路段几何取决于自身曲线和两端路口给出的退让 / 斜接。
 * - 分合流节点给两端路段的平坡段取主线坡度，所以还取决于主线臂另一端节点的高程。
 * - 附加车道的角色取决于整条车道（经满宽的延续节点贯通的几段路段）两头接什么。
 * 所以：路段增删改 → 两端路口重算；节点变化 → 自身路口重算；节点移动 → 关联路段曲线变了，
 * 另一端路口也要重算；节点高程变化 → 关联路段另一端的分合流节点也要重算；
 * 路口重算后类型或折角变了 → 它关联路段另一端的路口也要重算；退让、变宽点的渐变段变了 → 另一端的路口也要重算
 * （掉头段放不放得下看路段扣掉两端退让和渐变段后的长度，退让和渐变段本身不看掉头段，不会循环）；
 * 任何路口重算后，它关联的路段都要重算；重算一段带附加车道的路段，同一条附加车道上的其他路段也重算。
 * 进口道实线、导向箭头和注意车道数变少标志沿延续节点跨到上游路段（approachChain.ts）：链上一条路段的几何取决于
 * 链上离它不到 CHAIN_REACH 的路段和节点，所以每条要重算的路段再沿延续节点往两侧、中间各段合计不到 CHAIN_REACH 的路段也重算。
 * 路段、路口几何算完之后再算桥墩层（piers.ts）：重算过几何的高架对象，以及附近路面变了的高架对象。
 */
const crossingMemo = new WeakMap<JunctionLayout, readonly (readonly ConnectionCrossing[])[]>();

export class GeometryCache {
  readonly events = new Emitter<GeometryEvents>();
  private readonly layouts = new Map<NodeId, JunctionLayout>();
  private readonly junctions = new Map<NodeId, JunctionGeometry>();
  private readonly segments = new Map<SegmentId, SegmentGeometry>();
  /** 上次计算时的节点位置 / 高程，用来判断节点是否移动。 */
  private readonly nodeState = new Map<NodeId, { x: number; y: number; elevation: number }>();
  /** 上次计算时路段的两端节点（路段被删除后事件里只有 id，靠它找到受影响的节点）。 */
  private readonly segmentEnds = new Map<SegmentId, [NodeId, NodeId]>();
  private readonly piers = new PierLayer();
  private readonly unsubscribe: Unsubscribe;

  constructor(private readonly network: RoadNetwork) {
    this.unsubscribe = network.events.on('change', (e) => this.onNetworkChange(e));
    this.rebuildAll(false);
  }

  dispose(): void {
    this.unsubscribe();
    this.events.clear();
  }

  getSegment(id: SegmentId): SegmentGeometry | undefined {
    return this.segments.get(id);
  }

  getJunction(id: NodeId): JunctionGeometry | undefined {
    return this.junctions.get(id);
  }

  /** 节点的人行横道和过街流量（crosswalkFlow.ts）；不是路口或没有横道时为空。 */
  getCrosswalks(id: NodeId): readonly Crosswalk[] {
    const layout = this.layouts.get(id);
    return layout ? junctionCrosswalks(layout) : [];
  }

  /** 节点的人行横道带（crossings.ts），与 getCrosswalks(id) 同序；不是路口或没有横道时为空。 */
  getCrossingBands(id: NodeId): readonly CrossingBand[] {
    const layout = this.layouts.get(id);
    return layout ? junctionCrossings(layout).bands : [];
  }

  /** 节点每条车道连接穿过的人行横道（crossingBands.ts 的 connectionCrossings），与 getJunction(id).connections 同序；同一个布局只算一次。 */
  getConnectionCrossings(id: NodeId): readonly (readonly ConnectionCrossing[])[] {
    const layout = this.layouts.get(id);
    const junction = this.junctions.get(id);
    if (!layout || !junction) return [];
    let memo = crossingMemo.get(layout);
    if (!memo) crossingMemo.set(layout, (memo = connectionCrossings(layout, junction.connections)));
    return memo;
  }

  /** 不在路口几何里的连接（车道图补的自行车连接）穿过的人行横道，与 connections 同序；不是路口时为空。 */
  getExtraCrossings(id: NodeId, connections: readonly LaneConnection[]): readonly (readonly ConnectionCrossing[])[] {
    const layout = this.layouts.get(id);
    return layout && connections.length > 0 ? connectionCrossings(layout, connections) : connections.map(() => []);
  }

  /** 高架路段的实际桥墩；不是高架时为 undefined。 */
  getSegmentPiers(id: SegmentId): PierLayout | undefined {
    return this.piers.segment(id);
  }

  /** 高架路口中心的实际桥墩；不是高架路口时为 undefined。 */
  getJunctionPiers(id: NodeId): PierLayout | undefined {
    return this.piers.junction(id);
  }

  /** 有桥墩的路段、路口，id 升序。 */
  pierOwners(): { segments: SegmentId[]; nodes: NodeId[] } {
    return { segments: this.piers.segmentIds(), nodes: this.piers.nodeIds() };
  }

  /** 对外出入口的指路牌位置（borderSigns.ts），每次现算。 */
  borderSigns(): BorderSign[] {
    return borderSigns(this.network, this.network.nodeIds());
  }

  /** 出入口的预告、注意合流标志位置（rampSigns.ts），每次现算。 */
  rampSigns(): RampSign[] {
    return rampSigns(this.network, this.network.nodeIds());
  }

  /** 主辅路进出口的预告、指路、注意合流标志位置（sideOpeningSigns.ts），每次现算。 */
  sideOpeningSigns(): SideOpeningSign[] {
    return sideOpeningSigns(this.network, this.network.nodeIds(), (id) => this.layouts.get(id));
  }

  segmentIds(): SegmentId[] {
    return [...this.segments.keys()].sort((a, b) => a - b);
  }

  nodeIds(): NodeId[] {
    return [...this.junctions.keys()].sort((a, b) => a - b);
  }

  /** 丢弃全部缓存重新计算；emit = true 时发出包含全部对象的变更事件。 */
  rebuildAll(emit = true): void {
    const oldSegs = [...this.segments.keys()];
    const oldNodes = [...this.junctions.keys()];
    this.layouts.clear();
    this.junctions.clear();
    this.segments.clear();
    this.nodeState.clear();
    this.segmentEnds.clear();
    const nodeIds = this.network.nodeIds();
    const segIds = this.network.segmentIds();
    const cores: CoreLayouts = new Map();
    for (const id of nodeIds) this.computeJunction(id, cores);
    for (const id of segIds) this.computeSegment(id);
    this.piers.rebuild(this.pierWorld(), segIds, nodeIds);
    if (emit) {
      const segSet = new Set(segIds);
      const nodeSet = new Set(nodeIds);
      this.events.emit('change', {
        segments: { updated: segIds, removed: oldSegs.filter((x) => !segSet.has(x)).sort((a, b) => a - b) },
        nodes: { updated: nodeIds, removed: oldNodes.filter((x) => !nodeSet.has(x)).sort((a, b) => a - b) },
        piers: this.pierOwners(),
      });
    }
  }

  private onNetworkChange(e: NetworkChangeEvent): void {
    // 批量规则（默认限速、自动装灯门槛）影响所有路段和路口：全部重算
    if (e.settingsChanged) {
      this.rebuildAll();
      return;
    }
    const net = this.network;
    const dirtyNodes = new Set<NodeId>();
    const dirtySegs = new Set<SegmentId>();
    const removedSegs: SegmentId[] = [];
    const removedNodes: NodeId[] = [];
    // 重算、删除之前的几何：它们的包围盒决定哪些高架的桥墩要重算
    const oldSegs: SegmentGeometry[] = [];
    const oldJunctions: JunctionGeometry[] = [];
    const keepOld = <K, V>(map: Map<K, V>, id: K, out: V[]) => {
      const g = map.get(id);
      if (g) out.push(g);
    };

    for (const sid of e.segments.removed) {
      const ends = this.segmentEnds.get(sid);
      if (ends) {
        dirtyNodes.add(ends[0]);
        dirtyNodes.add(ends[1]);
      }
      keepOld(this.segments, sid, oldSegs);
      this.segments.delete(sid);
      this.segmentEnds.delete(sid);
      removedSegs.push(sid);
    }
    for (const sid of [...e.segments.added, ...e.segments.modified]) {
      const old = this.segmentEnds.get(sid);
      if (old) {
        dirtyNodes.add(old[0]);
        dirtyNodes.add(old[1]);
      }
      const seg = net.getSegment(sid);
      if (seg) {
        dirtyNodes.add(seg.start);
        dirtyNodes.add(seg.end);
        dirtySegs.add(sid);
      }
      // 主幅路段的高程、纵断面变了，辅路组合路段另一端路口的掉头段跟着变：掉头段要落在暗埋段顶上，得看主幅的高程（#305）
      for (const other of mainCrossNeighbors(net, sid)) {
        const neighbor = net.getSegment(other);
        if (!neighbor) continue;
        for (const nid of [neighbor.start, neighbor.end]) {
          if ((net.getNode(nid)?.segments.length ?? 0) >= 3) dirtyNodes.add(nid);
        }
      }
    }
    for (const nid of e.nodes.removed) {
      keepOld(this.junctions, nid, oldJunctions);
      this.layouts.delete(nid);
      this.junctions.delete(nid);
      this.nodeState.delete(nid);
      removedNodes.push(nid);
      dirtyNodes.delete(nid);
    }
    for (const nid of [...e.nodes.added, ...e.nodes.modified]) {
      dirtyNodes.add(nid);
      const node = net.getNode(nid);
      const prev = this.nodeState.get(nid);
      if (node && prev && (prev.x !== node.position.x || prev.y !== node.position.y)) {
        // 节点移动：关联路段曲线变了，另一端路口也受影响
        for (const sid of node.segments) {
          const seg = net.getSegment(sid);
          if (!seg) continue;
          dirtyNodes.add(seg.start);
          dirtyNodes.add(seg.end);
        }
      } else if (node && prev && prev.elevation !== node.elevation) {
        // 节点高程变化：关联路段的坡度变了，另一端是分合流节点、匝道分岔节点时它给平坡段的坡度跟着变；
        // 另一端是延续节点、变宽点时它的竖曲线（坡度差）也跟着变，路面高程和路口高程都要重算
        for (const sid of node.segments) {
          const seg = net.getSegment(sid);
          if (!seg) continue;
          const far = seg.start === nid ? seg.end : seg.start;
          const kind = this.layouts.get(far)?.kind;
          if (kind === 'merge' || kind === 'diverge' || kind === 'ramp-fork' || kind === 'continuation' || kind === 'transition') dirtyNodes.add(far);
        }
      }
    }
    for (const nid of removedNodes) dirtyNodes.delete(nid);

    // 节点类型或折角变了，关联路段另一端路口的退让上限跟着变；被牵连的节点类型不会因此改变，
    // 但仍按同样规则检查，直到没有新的节点加入
    const pending = [...dirtyNodes].filter((id) => net.getNode(id) !== undefined).sort((a, b) => a - b);
    const done = new Set<NodeId>();
    const cores: CoreLayouts = new Map();
    while (pending.length) {
      const nid = pending.shift()!;
      if (done.has(nid)) continue;
      done.add(nid);
      keepOld(this.junctions, nid, oldJunctions);
      const before = this.layouts.get(nid);
      this.computeJunction(nid, cores);
      const after = this.layouts.get(nid);
      const node = net.getNode(nid)!;
      for (const sid of node.segments) dirtySegs.add(sid);
      // 类型没变时只有变宽点和路口受牵连：变宽点的渐变段可用长度看另一端路口的实际退让、变宽点的渐变段长度；
      // 路口的掉头段放不放得下看路段扣掉另一端退让和渐变段后的长度
      // 路口的退让变了：另一端是延续节点、变宽点时，那里竖曲线的可用长度（扣掉路口退让）跟着变
      if (after?.kind === 'junction' && (!before || before.cuts.length !== after.cuts.length || before.cuts.some((c, i) => c.cutback !== after.cuts[i]!.cutback))) {
        for (const sid of node.segments) {
          const seg = net.getSegment(sid);
          if (!seg) continue;
          const far = seg.start === nid ? seg.end : seg.start;
          const farKind = this.layouts.get(far)?.kind;
          if ((farKind === 'continuation' || farKind === 'transition') && !done.has(far)) pending.push(far);
        }
      }
      const onlyTransitions = before !== undefined && after !== undefined && sameNodeType(before, after);
      if (onlyTransitions && sameTransitionInputs(before!, after!)) continue;
      for (const sid of node.segments) {
        const seg = net.getSegment(sid);
        if (!seg) continue;
        const far = seg.start === nid ? seg.end : seg.start;
        const farKind = this.layouts.get(far)?.kind;
        if (onlyTransitions && farKind !== 'transition' && farKind !== 'junction') continue;
        if (!done.has(far)) pending.push(far);
      }
    }
    // 被下穿路口的退让变了，主路下穿链路盖多长跟着变（与 mainCrossNeighbors 方向相反的依赖）
    for (const nid of done) {
      const site = mainSplitSite(net, nid);
      if (site) for (const sid of site.mainChain) dirtySegs.add(sid);
    }
    const nodes = [...done].sort((a, b) => a - b);
    const layoutOf = (nid: NodeId) => this.layouts.get(nid);
    for (const sid of [...dirtySegs]) for (const other of chainNeighbors(net, sid, layoutOf)) dirtySegs.add(other);
    for (const sid of [...dirtySegs]) for (const other of auxChainSegments(net, sid)) dirtySegs.add(other);
    for (const sid of [...dirtySegs]) for (const other of mainCrossNeighbors(net, sid)) dirtySegs.add(other);
    const segs = [...dirtySegs].filter((id) => net.getSegment(id) !== undefined).sort((a, b) => a - b);
    for (const sid of segs) {
      keepOld(this.segments, sid, oldSegs);
      this.computeSegment(sid);
    }
    const piers = this.piers.update(this.pierWorld(), {
      segments: segs,
      nodes,
      removedSegments: removedSegs,
      removedNodes,
      boxes: () => {
        // 不能立路面前后相同的对象不影响附近高架的桥墩，前后两个包围盒都不算
        const out: (Bounds | null)[] = [];
        const oldSeg = new Map(oldSegs.map((g) => [g.segmentId, g]));
        const oldJunction = new Map(oldJunctions.map((j) => [j.nodeId, j]));
        const sameSeg = new Set(segs.filter((sid) => {
          const a = oldSeg.get(sid);
          const b = this.segments.get(sid);
          return a !== undefined && b !== undefined && sameSegmentObstacles(a, b);
        }));
        const sameJunction = new Set(nodes.filter((nid) => {
          const a = oldJunction.get(nid);
          const b = this.junctions.get(nid);
          return a !== undefined && b !== undefined && sameJunctionObstacles(a, b);
        }));
        for (const g of oldSegs) if (!sameSeg.has(g.segmentId)) out.push(segmentBounds(g));
        for (const j of oldJunctions) if (!sameJunction.has(j.nodeId)) out.push(junctionBounds(j));
        for (const sid of segs) if (!sameSeg.has(sid) && this.segments.has(sid)) out.push(segmentBounds(this.segments.get(sid)!));
        for (const nid of nodes) if (!sameJunction.has(nid) && this.junctions.has(nid)) out.push(junctionBounds(this.junctions.get(nid)!));
        return out.filter((b): b is Bounds => b !== null);
      },
    });

    this.events.emit('change', {
      segments: { updated: segs, removed: removedSegs.sort((a, b) => a - b) },
      nodes: { updated: nodes, removed: removedNodes.sort((a, b) => a - b) },
      piers,
    });
  }

  private pierWorld(): PierWorld {
    return {
      view: this.network,
      querySegments: (b) => this.network.querySegments(b),
      segment: (id) => this.segments.get(id),
      junction: (id) => this.junctions.get(id),
    };
  }

  private computeJunction(nid: NodeId, cores: CoreLayouts): void {
    const layout = computeJunctionLayout(this.network, nid, cores);
    if (!layout) return;
    this.layouts.set(nid, layout);
    this.junctions.set(nid, junctionGeometryFromLayout(layout));
    this.nodeState.set(nid, { x: layout.node.position.x, y: layout.node.position.y, elevation: layout.node.elevation });
  }

  private computeSegment(sid: SegmentId): void {
    const geo = computeSegmentGeometry(
      this.network,
      sid,
      (nid) => this.layouts.get(nid),
      (nid) => this.junctions.get(nid),
    );
    if (!geo) return;
    const seg = this.network.getSegment(sid)!;
    this.segments.set(sid, geo);
    this.segmentEnds.set(sid, [seg.start, seg.end]);
  }
}

/** 用给定的路口布局和路口几何（没有时现算）计算一条路段的几何。 */
export function computeSegmentGeometry(
  view: NetworkView,
  sid: SegmentId,
  layoutOf: (nid: NodeId) => JunctionLayout | undefined = () => undefined,
  junctionOf: (nid: NodeId) => JunctionGeometry | undefined = () => undefined,
): SegmentGeometry | null {
  const seg = view.getSegment(sid);
  const curve = view.getCurve(sid);
  if (!seg || !curve) return null;
  const cs = view.getCrossSection(seg.crossSectionId);
  const a = view.getNode(seg.start);
  const b = view.getNode(seg.end);
  if (!cs || !a || !b) return null;
  const terrain = terrainOf(view, seg);
  const resolve = (nid: NodeId) => layoutOf(nid) ?? computeJunctionLayout(view, nid) ?? undefined;
  const la = resolve(seg.start);
  const lb = resolve(seg.end);
  // 主路下穿链路：暗埋段读到端口线外 22.2 m（洞口），退让取路口布局
  const cutbackOf: CutbackOf = (node, id) => {
    const l = resolve(node);
    if (!l) return null;
    const i = l.arms.findIndex((x) => x.segmentId === id);
    return i >= 0 ? l.cuts[i]!.cutback : null;
  };
  const cover = coverRanges(view, sid, cutbackOf);
  const slab = coverSlab(view, sid, cutbackOf);
  // 路口进口道的端口带上每条驶入车道的实际转向（导向箭头用），取自路口几何的车道连接
  const capAt = (layout: JunctionLayout | undefined, end: SegmentEnd): SegmentEndCap => {
    if (!layout) return FREE_END;
    const cap = endCapFor(layout, sid, end);
    if (cap.kind !== 'junction' || cap.armCount < 3) return cap;
    // 辅路接入口的直通臂：主路和辅路连续通过，不生成导向箭头和右转让行车道
    if (cap.sideJoinPass) return cap;
    const j = junctionOf(layout.nodeId) ?? junctionGeometryFromLayout(layout);
    const p = seg.startApproach || seg.endApproach ? segmentProfile(view, seg) : null;
    const lanes = p?.approaches[end] ? endLanes(p, seg, end) : laneInfos(cs);
    const laneTurns = approachLaneTurns(j, lanes, sid, end);
    const rightYield = rightYieldLanes(j, sid, laneTurns).map((i) => lanes.find((l) => l.laneIndex === i)!.elementIndex);
    // 掉头段上游端沿掉头路径伸进掉头段
    const inner = cap.uturnZone ? zoneUturnInner(j.connections, lanes, sid) : null;
    return { ...cap, laneTurns, rightYieldLanes: rightYield, ...(inner ? { uturnInner: inner } : {}) };
  };
  const startCap = capAt(la, 'start');
  const endCap = capAt(lb, 'end');
  const hasAux = seg.auxLanes !== undefined && seg.auxLanes.length > 0;
  // 附加车道接节点的一端：匝道（入口）的粗实线长度按节点三角区的长度取；主辅路进出口的三角地带长度按开口的弯道几何取，
  // 辅路一侧的新增车道按自己的开口后、开口前实线段和可跨越虚线段画
  let startGoreLength: number | undefined;
  let partGoreLength: number | undefined;
  let sideOpeningEnd: SegmentEnd | undefined;
  const auxLayout = hasAux ? (startCap.auxLink ? la : endCap.auxLink ? lb : undefined) : undefined;
  if (auxLayout) {
    const linkEnd: SegmentEnd = startCap.auxLink ? 'start' : 'end';
    const armIndex = auxLayout.arms.findIndex((x) => x.segmentId === sid && x.end === linkEnd);
    if (auxLayout.side?.sideLane?.arm === armIndex) sideOpeningEnd = linkEnd;
    else {
      const j = junctionOf(auxLayout.nodeId) ?? junctionGeometryFromLayout(auxLayout);
      if (startCap.auxLink) startGoreLength = j.gore?.mainClip;
      partGoreLength = j.bend?.sideGoreLength;
    }
  }
  const geo = buildSegmentGeometry({
    segmentId: sid,
    curve,
    crossSection: cs,
    startElevation: a.elevation,
    endElevation: b.elevation,
    vertical: segmentVerticalCurves(view, seg),
    ...(terrain ? { terrain: terrain.at } : {}),
    startCap,
    endCap,
    approachSolidLength: seg.approachSolidLength,
    ...(seg.ring ? { ring: true } : {}),
    noLaneChange: seg.noLaneChange,
    ...(seg.partNoLaneChange ? { noLaneChangeElements: partElements(view, seg.crossSectionId, seg.partNoLaneChange) } : {}),
    speedLimitKmh: seg.speedLimitKmh,
    ground: view.ground,
    cover,
    chains: segmentChains(view, sid, resolve, junctionOf),
    ...(hasAux ? { auxLanes: seg.auxLanes, profile: segmentProfile(view, seg), auxRoles: auxLaneRoles(view, seg), auxBasic: auxBasicLink(view, seg), startGoreLength, partGoreLength, sideOpeningEnd } : {}),
    ...(!hasAux && (seg.startApproach || seg.endApproach) ? { profile: segmentProfile(view, seg) } : {}),
  });
  const { hiddenStrips, coveredStrips, marginStrips } = mainCrossStripRanges(view, sid, geo, slab);
  if (hiddenStrips.length === 0 && coveredStrips.length === 0) return geo;
  return {
    ...geo,
    ...(hiddenStrips.length > 0 ? { hiddenStrips } : {}),
    ...(coveredStrips.length > 0 ? { coveredStrips } : {}),
    ...(marginStrips.length > 0 ? { marginStrips } : {}),
  };
}

/**
 * 规划时算过的路段几何：按路段对象缓存，两端节点的路口布局对象不变时直接复用。每条路段留最近 PLAN_SEGMENT_KEEP 份：
 * 桥墩检查同时读改前、改后两个世界，两边的布局对象不同，只留一份会互相挤掉。
 */
const planSegmentMemo = new WeakMap<object, { start: JunctionLayout | null; end: JunctionLayout | null; geometry: SegmentGeometry | undefined }[]>();
const PLAN_SEGMENT_KEEP = 4;
/** 规划时算过的路口几何：按路口布局对象缓存。不算标线：桥墩检查和路段几何都不用路口标线。 */
const planJunctionMemo = new WeakMap<JunctionLayout, JunctionGeometry>();

/**
 * 规划时的桥墩世界：在一个规划基座（路网或叠加了变更集的视图）上按需计算路段、路口几何，给"桥墩无处落地"警告用（piers.ts 的 newMissingPiers）。
 * 绘制工具在鼠标移动时反复规划，所以几何跨规划缓存：路段对象和两端路口布局对象都没变（路网没变、也不受这次修改影响）时复用上次的结果。
 * 只比较这三者，附加车道的角色（取决于同一条附加车道上的其他路段）不在比较之内；桥墩检查只用路面条带和理想桥墩，与角色无关。
 */
export function planPierWorld(
  view: NetworkView & { querySegments(b: Bounds): SegmentId[]; layout(nid: NodeId): JunctionLayout | null },
): PierWorld {
  const junction = (nid: NodeId): JunctionGeometry | undefined => {
    const l = view.layout(nid);
    if (!l) return undefined;
    let j = planJunctionMemo.get(l);
    if (!j) {
      j = junctionGeometryFromLayout(l, false);
      planJunctionMemo.set(l, j);
    }
    return j;
  };
  return {
    view,
    querySegments: (b) => view.querySegments(b),
    segment: (sid) => {
      const seg = view.getSegment(sid);
      if (!seg) return undefined;
      const start = view.layout(seg.start);
      const end = view.layout(seg.end);
      let list = planSegmentMemo.get(seg);
      const hit = list?.find((m) => m.start === start && m.end === end);
      if (hit) return hit.geometry;
      const geometry = computeSegmentGeometry(view, sid, (n) => view.layout(n) ?? undefined, junction) ?? undefined;
      if (!list) {
        list = [];
        planSegmentMemo.set(seg, list);
      }
      list.push({ start, end, geometry });
      if (list.length > PLAN_SEGMENT_KEEP) list.shift();
      return geometry;
    },
    junction,
  };
}

