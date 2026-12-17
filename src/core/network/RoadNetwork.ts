import { Emitter } from '../events';
import { FLAT_GROUND, type Ground } from '../ground';
import type { Bounds, SampledCurve } from '../math/curve';
import { type TerrainJSON, groundFromTerrain, parseTerrain } from '../terrain/terrain';
import { buildSampledCurve } from '../math/curve';
import {
  type ApplyDirection,
  type Changeset,
  type SegmentSplit,
  cloneLaneLinks,
  cloneNode,
  cloneSegment,
  invertChangeset,
  isParcelOnlyChangeset,
  sameNode,
  sameSegment,
} from '../commands/Changeset';
import { BANNABLE_VEHICLE_TYPES } from '../vehicleTypes';
import { type ParcelDataJSON, ParcelStore } from '../parcels/ParcelStore';
import {
  BUILTIN_CROSS_SECTIONS,
  BUILTIN_CROSS_SECTION_IDS,
  HALF_CELL,
  OLD_CROSS_SECTION_IDS,
  allowsHalfCell,
  isValidWidth,
  totalWidth,
} from './crossSections';
import { crossSectionProblems, isCustomSectionId, nextCustomSectionId, rejectProblems } from './customSection';
import { combineSections, isCombinedSectionId, isMainSideSectionId, mainSideSection, parseCombinedSectionId, parseMainSideSectionId } from './combinedSection';
import { parseControl } from './controlJSON';
import { cloneControl } from './signals';
import { SPEED_LIMIT_MAX_KMH, SPEED_LIMIT_MIN_KMH } from './rules';
import { SpatialGrid } from './SpatialGrid';
import { EMPTY_TRAFFIC_RULES, cloneNetworkSettings, parseNetworkSettings, sameNetworkSettings, sameTrafficRules } from './trafficSettings';
import type { ApproachDegrade, ApproachWidening, AuxLane, CrossSection, CrossSectionElement, CrosswalkEdit, GreenWaveId, JoinMode, JunctionControl, LaneLink, MidCrossing, MidCrossingControl, NetworkSettings, NodeId, RoadClass, RoadNode, RingInfo, RoadSegment, SegmentId, SideOpening, StoredPedestrianLevel, TrafficRules, UturnMode, UturnOpening } from './types';
import { type NetworkView, type ReadonlyRoadNode, type ReadonlyRoadSegment, segmentBezier } from './view';

/** 路网变更事件：只携带 id，接收方自己查最新数据。id 都是升序。 */
export interface NetworkChangeEvent {
  readonly nodes: { readonly added: NodeId[]; readonly removed: NodeId[]; readonly modified: NodeId[] };
  readonly segments: { readonly added: SegmentId[]; readonly removed: SegmentId[]; readonly modified: SegmentId[] };
  /** 按应用方向的切分、合并记录（撤销切分时是合并）。模拟据此把车辆和路线搬到新路段上。 */
  readonly splits: readonly SegmentSplit[];
  readonly merges: readonly SegmentSplit[];
  /** 批量规则变了：速度、自动装灯门槛影响整个路网的几何和模拟，接收方要全部重算。没有这个字段表示没变。 */
  readonly settingsChanged?: true;
}

export interface NetworkEvents {
  /** 路段、节点或交通设定变了。只改切分线、标记点的变更集不发这个事件。 */
  change: NetworkChangeEvent;
  /** 切分线或标记点变了。 */
  parcels: void;
}

export const NETWORK_JSON_VERSION = 1;

/** 路网内容：节点、路段、横断面（不含 id 计数器）。用于比较"两个状态是否相同"。 */
export interface NetworkContentJSON {
  readonly version: number;
  /** 只保存非内置的横断面（M5 起玩家自定义）。 */
  readonly crossSections: readonly CrossSection[];
  /** 地形参数；没有这个字段（旧存档、测试场景）就是平地。 */
  readonly terrain?: TerrainJSON;
  /** 全局交通设定（批量规则、绿波记录）；默认状态不写这个字段。 */
  readonly settings?: NetworkSettings;
  /** 切分线；没有时不写。 */
  readonly splitLines?: ParcelDataJSON['splitLines'];
  /** 地块标记点；没有时不写。 */
  readonly parcelMarkers?: ParcelDataJSON['parcelMarkers'];
  readonly nodes: readonly {
    readonly id: NodeId;
    readonly x: number;
    readonly y: number;
    readonly elevation: number;
    readonly segments: readonly SegmentId[];
    readonly laneLinks?: readonly LaneLink[];
    readonly control?: JunctionControl;
    readonly uturnOpening?: UturnOpening;
    readonly sideOpening?: SideOpening;
    readonly pedestrianLevel?: StoredPedestrianLevel;
    readonly midCrossing?: MidCrossing;
    readonly splitPoint?: true;
    readonly uturnMode?: UturnMode;
    readonly uturnZoneLength?: number;
    readonly crosswalkEdits?: readonly CrosswalkEdit[];
    readonly joinMode?: JoinMode;
    readonly approachDegrades?: readonly ApproachDegrade[];
  }[];
  readonly segments: readonly {
    readonly id: SegmentId;
    readonly start: NodeId;
    readonly end: NodeId;
    readonly c1: { readonly x: number; readonly y: number };
    readonly c2: { readonly x: number; readonly y: number };
    readonly crossSectionId: string;
    readonly name?: string;
    readonly profile?: 'terrain';
    readonly speedLimitKmh?: number;
    readonly partSpeedsKmh?: readonly number[];
    readonly approachSolidLength?: number;
    readonly noLaneChange?: boolean;
    readonly otherSpeedLimitKmh?: number;
    readonly bannedVehicleTypes?: number;
    readonly partBannedVehicleTypes?: readonly number[];
    readonly partNoLaneChange?: readonly boolean[];
    readonly auxLanes?: readonly AuxLane[];
    readonly startShift?: number;
    readonly endShift?: number;
    readonly startApproach?: ApproachWidening;
    readonly endApproach?: ApproachWidening;
    readonly ring?: RingInfo;
  }[];
}

/**
 * 存档格式：路网内容 + id 计数器。只有权威数据，不含几何。
 * 计数器必须跨存档保持单调（architecture.md 第 6 节"id 永不复用"）：
 * 否则读档后新对象可能拿到已删除对象的 id，没清理干净的旧引用会悄悄指向错误的对象。
 */
export interface NetworkJSON extends NetworkContentJSON {
  readonly nextNodeId: NodeId;
  readonly nextSegmentId: SegmentId;
  /** 绿波 id 计数器；没有这个字段（旧存档）时按已有绿波的最大 id + 1。 */
  readonly nextGreenWaveId?: GreenWaveId;
  readonly nextSplitLineId?: number;
  readonly nextParcelMarkerId?: number;
}

/**
 * 路网：权威数据的唯一持有者。
 * 唯一的修改入口是 applyChangeset；查询返回内部对象的只读视图，调用方不得修改。
 */
export class RoadNetwork implements NetworkView {
  readonly events = new Emitter<NetworkEvents>();

  private readonly nodes = new Map<NodeId, RoadNode>();
  private readonly segments = new Map<SegmentId, RoadSegment>();
  private readonly crossSections = new Map<string, CrossSection>();
  private readonly curves = new Map<SegmentId, SampledCurve>();
  private readonly index = new SpatialGrid(64);
  // id 只增不减：撤销不回退计数器，所以撤销后再做新操作也不会复用被撤销对象的 id
  private nextNodeId = 1;
  private nextSegmentId = 1;
  private nextGreenWaveId = 1;
  /** 全局交通设定；默认状态是空对象。 */
  private settingsJSON: NetworkSettings = {};
  /** 地块的切分线和标记点（只读；修改走 applyChangeset）。 */
  readonly parcelData = new ParcelStore();

  /**
   * 地面高度。有 terrain 时 ground 由它生成（fromJSON、建有地形的路网时用 groundFromTerrain 得到）；
   * 只给 ground 不给 terrain 时 ground 不进存档（测试里的替身地面）。
   */
  constructor(
    readonly ground: Ground = FLAT_GROUND,
    /** 地形参数：写进存档。 */
    readonly terrain?: TerrainJSON,
  ) {
    for (const cs of BUILTIN_CROSS_SECTIONS) this.crossSections.set(cs.id, cs);
  }

  // ---------- 查询 ----------

  getNode(id: NodeId): ReadonlyRoadNode | undefined {
    return this.nodes.get(id);
  }

  getSegment(id: SegmentId): ReadonlyRoadSegment | undefined {
    return this.segments.get(id);
  }

  /**
   * 没注册的组合横断面和派生主幅横断面（combinedSection.ts）按 id 生成并注册：规划在叠加视图上引用新的横断面时不必先注册，
   * 应用变更集时同样查得到；存档里只引用 id 时读档后也能重新生成。
   */
  getCrossSection(id: string): CrossSection | undefined {
    const cs = this.crossSections.get(id);
    if (cs) return cs;
    const lookup = (x: string) => this.getCrossSection(x);
    let built: CrossSection | null | undefined;
    if (isCombinedSectionId(id)) {
      const parsed = parseCombinedSectionId(id);
      built = parsed && combineSections(lookup, parsed.parts, parsed.gaps);
    } else {
      const main = parseMainSideSectionId(id);
      const plain = main && lookup(main.plainId);
      built = main && plain ? mainSideSection(lookup, plain) : undefined;
    }
    if (!built) return undefined;
    this.crossSections.set(id, built);
    return built;
  }

  /** 下一个没用过的自定义横断面 id（`custom-N`）。 */
  nextCustomSectionId(): string {
    return nextCustomSectionId(this.crossSections.keys());
  }

  /** 全部横断面（内置在前，按注册顺序）。 */
  listCrossSections(): CrossSection[] {
    return [...this.crossSections.values()];
  }

  getCurve(id: SegmentId): SampledCurve | undefined {
    let c = this.curves.get(id);
    if (c) return c;
    const seg = this.segments.get(id);
    if (!seg) return undefined;
    c = buildSampledCurve(segmentBezier(this, seg));
    this.curves.set(id, c);
    return c;
  }

  /** 全局交通设定（批量规则、绿波记录），只读。 */
  get settings(): NetworkSettings {
    return this.settingsJSON;
  }

  /** 几何、规划读的批量规则；没设定时是空对象。 */
  get rules(): TrafficRules {
    return this.settingsJSON.rules ?? EMPTY_TRAFFIC_RULES;
  }

  peekNextGreenWaveId(): GreenWaveId {
    return this.nextGreenWaveId;
  }

  /** 节点 id，升序。 */
  nodeIds(): NodeId[] {
    return [...this.nodes.keys()].sort((a, b) => a - b);
  }

  /** 路段 id，升序。 */
  segmentIds(): SegmentId[] {
    return [...this.segments.keys()].sort((a, b) => a - b);
  }

  get nodeCount(): number {
    return this.nodes.size;
  }

  get segmentCount(): number {
    return this.segments.size;
  }

  /** 下一个新节点 id（规划函数用它分配 id，不会消耗计数器）。 */
  peekNextNodeId(): NodeId {
    return this.nextNodeId;
  }

  peekNextSegmentId(): SegmentId {
    return this.nextSegmentId;
  }

  /** 路面（含路宽）包围盒与 b 有交集的候选路段，升序。 */
  querySegments(b: Bounds): SegmentId[] {
    return this.index.query(b);
  }

  // ---------- 修改 ----------

  /**
   * 横断面注册（M5 自定义横断面用）。不属于变更集，因为横断面一旦注册就不会被删除。
   * 不能覆盖内置预设；总宽度（红线宽度）必须是整格，单幅快速路和匝道可以是半格（isValidWidth）。
   * 组合横断面免查：相邻两条路之间的红线间距不一定是整格。
   */
  registerCrossSection(cs: CrossSection): void {
    if (BUILTIN_CROSS_SECTION_IDS.has(cs.id)) throw new Error(`不能覆盖内置横断面 ${cs.id}`);
    if (isCustomSectionId(cs.id)) {
      if (this.crossSections.has(cs.id)) throw new Error('横断面名称已存在');
      const rejects = rejectProblems(crossSectionProblems(cs));
      if (rejects.length > 0) throw new Error(`横断面 ${cs.id} 不合格：${rejects.map((p) => p.message).join('；')}`);
      this.crossSections.set(cs.id, cs);
      return;
    }
    if (!isCombinedSectionId(cs.id) && !isValidWidth(cs)) {
      const w = totalWidth(cs);
      throw new Error(
        allowsHalfCell(cs)
          ? `横断面 ${cs.id} 的总宽度 ${w} m 不是 ${HALF_CELL} m 的整数倍`
          : `横断面总宽度要是 ${HALF_CELL} m 的整数倍`,
      );
    }
    this.crossSections.set(cs.id, cs);
  }

  /**
   * 唯一的修改入口。forward = 执行 / 重做，backward = 撤销。
   * 应用前检查变更集与当前状态一致（要删除 / 修改的对象必须与快照完全相同），不一致直接抛错，
   * 因为那意味着变更集过期或有 bug，继续应用会破坏路网。
   */
  applyChangeset(changeset: Changeset, direction: ApplyDirection): NetworkChangeEvent {
    const cs = direction === 'forward' ? changeset : invertChangeset(changeset);
    this.checkPreconditions(cs);
    const parcelsChanged = this.parcelData.apply(cs.splitLines, cs.parcelMarkers);

    const settingsChanged = cs.settings !== undefined && !sameTrafficRules(cs.settings.before.rules, cs.settings.after.rules);
    if (cs.settings) {
      this.settingsJSON = cloneNetworkSettings(cs.settings.after);
      for (const w of this.settingsJSON.greenWaves ?? []) if (w.id >= this.nextGreenWaveId) this.nextGreenWaveId = w.id + 1;
    }

    const touchedSegments = new Set<SegmentId>();

    for (const s of cs.segments.removed) {
      this.segments.delete(s.id);
      this.curves.delete(s.id);
      this.index.remove(s.id);
    }
    for (const n of cs.nodes.removed) this.nodes.delete(n.id);
    for (const n of cs.nodes.added) {
      this.nodes.set(n.id, cloneNode(n));
      if (n.id >= this.nextNodeId) this.nextNodeId = n.id + 1;
    }
    for (const m of cs.nodes.modified) {
      this.nodes.set(m.after.id, cloneNode(m.after));
      const moved = m.before.position.x !== m.after.position.x || m.before.position.y !== m.after.position.y;
      if (moved) for (const sid of m.after.segments) touchedSegments.add(sid);
    }
    for (const s of cs.segments.added) {
      this.segments.set(s.id, cloneSegment(s));
      if (s.id >= this.nextSegmentId) this.nextSegmentId = s.id + 1;
      touchedSegments.add(s.id);
    }
    for (const id of cs.tempSegments ?? []) if (id >= this.nextSegmentId) this.nextSegmentId = id + 1;
    for (const m of cs.segments.modified) {
      this.segments.set(m.after.id, cloneSegment(m.after));
      touchedSegments.add(m.after.id);
    }
    for (const sid of touchedSegments) {
      this.curves.delete(sid);
      if (this.segments.has(sid)) this.reindex(sid);
    }

    const ids = <T extends { id: number }>(xs: readonly T[]) => xs.map((x) => x.id).sort((a, b) => a - b);
    const event: NetworkChangeEvent = {
      nodes: { added: ids(cs.nodes.added), removed: ids(cs.nodes.removed), modified: ids(cs.nodes.modified.map((m) => m.after)) },
      segments: {
        added: ids(cs.segments.added),
        removed: ids(cs.segments.removed),
        modified: ids(cs.segments.modified.map((m) => m.after)),
      },
      splits: cs.splits ?? [],
      merges: cs.merges ?? [],
      ...(settingsChanged ? { settingsChanged: true as const } : {}),
    };
    if (!isParcelOnlyChangeset(cs)) this.events.emit('change', event);
    if (parcelsChanged) this.events.emit('parcels', undefined);
    return event;
  }

  private checkPreconditions(cs: Changeset): void {
    const fail = (msg: string): never => {
      throw new Error(`变更集与路网状态不一致：${msg}`);
    };
    if (cs.settings && !sameNetworkSettings(this.settingsJSON, cs.settings.before)) fail('待修改的全局交通设定已变化');
    const parcelProblem = this.parcelData.problem(cs.splitLines, cs.parcelMarkers);
    if (parcelProblem) fail(parcelProblem);
    for (const n of cs.nodes.removed) {
      const cur = this.nodes.get(n.id);
      if (!cur || !sameNode(cur, n)) fail(`待删除的节点 ${n.id} 不存在或已变化`);
    }
    for (const s of cs.segments.removed) {
      const cur = this.segments.get(s.id);
      if (!cur || !sameSegment(cur, s)) fail(`待删除的路段 ${s.id} 不存在或已变化`);
    }
    for (const m of cs.nodes.modified) {
      const cur = this.nodes.get(m.before.id);
      if (!cur || !sameNode(cur, m.before) || m.before.id !== m.after.id) fail(`待修改的节点 ${m.before.id} 不存在或已变化`);
    }
    for (const m of cs.segments.modified) {
      const cur = this.segments.get(m.before.id);
      if (!cur || !sameSegment(cur, m.before) || m.before.id !== m.after.id) fail(`待修改的路段 ${m.before.id} 不存在或已变化`);
    }
    const removedNodes = new Set(cs.nodes.removed.map((n) => n.id));
    const removedSegs = new Set(cs.segments.removed.map((s) => s.id));
    for (const n of cs.nodes.added) if (this.nodes.has(n.id) && !removedNodes.has(n.id)) fail(`节点 ${n.id} 已存在`);
    for (const s of cs.segments.added) if (this.segments.has(s.id) && !removedSegs.has(s.id)) fail(`路段 ${s.id} 已存在`);
    for (const s of [...cs.segments.added, ...cs.segments.modified.map((m) => m.after)]) {
      if (!this.getCrossSection(s.crossSectionId)) fail(`横断面 ${s.crossSectionId} 未注册`);
    }
    const addedSegs = new Set(cs.segments.added.map((s) => s.id));
    const temp = new Set(cs.tempSegments ?? []);
    for (const id of temp) {
      if (this.segments.has(id) || addedSegs.has(id) || removedSegs.has(id)) fail(`临时路段 ${id} 与路网中的路段重复`);
    }
    // whole 也可以是临时路段：同一次修改里先合成、再与下一段合成（planAlongRoad 逐段续画时接缝依次合并）
    const mismatch = (x: SegmentSplit, wholeIn: ReadonlySet<SegmentId>, piecesIn: ReadonlySet<SegmentId>) =>
      (!wholeIn.has(x.whole) && !temp.has(x.whole)) || x.pieces.some((p) => !piecesIn.has(p) && !temp.has(p)) || x.at.length !== x.pieces.length - 1;
    for (const x of cs.splits ?? []) if (mismatch(x, removedSegs, addedSegs)) fail(`路段 ${x.whole} 的切分记录与删除、新增的路段对不上`);
    for (const x of cs.merges ?? []) if (mismatch(x, addedSegs, removedSegs)) fail(`路段 ${x.whole} 的合并记录与删除、新增的路段对不上`);
  }

  private reindex(sid: SegmentId): void {
    const seg = this.segments.get(sid)!;
    const curve = this.getCurve(sid)!;
    const cs = this.getCrossSection(seg.crossSectionId);
    let half = cs ? totalWidth(cs) / 2 : 0;
    // 附加车道向一侧加宽：取满宽时那一侧的外缘（sideExtentsAt 的最大值）。
    // 偏移端的节点不在曲线上（离曲线端点 |偏移|），包围盒再放大偏移量，按节点和三角区的位置查询时也能查到这条路段。
    if (seg.auxLanes) for (const a of seg.auxLanes) half += a.width;
    if (seg.startShift || seg.endShift) half += Math.max(Math.abs(seg.startShift ?? 0), Math.abs(seg.endShift ?? 0));
    const pad = half + 1;
    const b = curve.bounds;
    this.index.insert(sid, { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad });
  }

  // ---------- 序列化 ----------

  /** 存档：路网内容 + id 计数器。按 id 排序输出，同样的状态总是得到完全相同的 JSON。 */
  toJSON(): NetworkJSON {
    const { nextSplitLineId, nextParcelMarkerId } = this.parcelData.toJSON();
    return {
      ...this.contentJSON(),
      nextNodeId: this.nextNodeId,
      nextSegmentId: this.nextSegmentId,
      nextGreenWaveId: this.nextGreenWaveId,
      ...(nextSplitLineId !== undefined ? { nextSplitLineId } : {}),
      ...(nextParcelMarkerId !== undefined ? { nextParcelMarkerId } : {}),
    };
  }

  /**
   * 只导出路网内容（节点、路段、横断面），不含 id 计数器。
   * 撤销后内容与执行前完全相同，但计数器不回退，所以比较状态时用它而不是 toJSON。
   */
  contentJSON(): NetworkContentJSON {
    // 组合横断面、派生主幅横断面（按 id 现生成的）只写被路段引用的（不再引用就等于注销），按 id 排在其他自定义横断面之后：
    // 它们按需生成，注册先后取决于规划过程，不排序时同样的路网会写出不同的 JSON
    const used = new Set([...this.segments.values()].map((s) => s.crossSectionId));
    const generated = (c: CrossSection) => isCombinedSectionId(c.id) || isMainSideSectionId(c.id);
    const all = [...this.crossSections.values()].filter((c) => !BUILTIN_CROSS_SECTION_IDS.has(c.id));
    const combined = all.filter((c) => generated(c) && used.has(c.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const custom = [...all.filter((c) => !generated(c)), ...combined];
    return {
      version: NETWORK_JSON_VERSION,
      ...(this.terrain ? { terrain: { ...this.terrain } } : {}),
      ...(Object.keys(this.settingsJSON).length > 0 ? { settings: cloneNetworkSettings(this.settingsJSON) } : {}),
      ...this.parcelData.contentJSON(),
      crossSections: custom.map(cloneCrossSection),
      nodes: this.nodeIds().map((id) => {
        const n = this.nodes.get(id)!;
        const out: NetworkContentJSON['nodes'][number] = {
          id: n.id,
          x: n.position.x,
          y: n.position.y,
          elevation: n.elevation,
          segments: [...n.segments],
          // 可选字段没有值时不写键，旧存档与新存档在默认状态下逐字相同
          ...(n.laneLinks ? { laneLinks: cloneLaneLinks(n.laneLinks) } : {}),
          ...(n.control ? { control: cloneControl(n.control) } : {}),
          ...(n.uturnOpening ? { uturnOpening: { from: [...n.uturnOpening.from] } } : {}),
          ...(n.sideOpening ? { sideOpening: { from: n.sideOpening.from, to: n.sideOpening.to } } : {}),
          ...(n.pedestrianLevel ? { pedestrianLevel: n.pedestrianLevel } : {}),
          ...(n.midCrossing ? { midCrossing: { control: n.midCrossing.control } } : {}),
          ...(n.splitPoint ? { splitPoint: true as const } : {}),
          ...(n.uturnMode ? { uturnMode: n.uturnMode } : {}),
          ...(n.uturnZoneLength !== undefined ? { uturnZoneLength: n.uturnZoneLength } : {}),
          ...(n.crosswalkEdits ? { crosswalkEdits: n.crosswalkEdits.map((e) => ({ ...e })) } : {}),
          ...(n.joinMode ? { joinMode: n.joinMode } : {}),
          ...(n.approachDegrades ? { approachDegrades: n.approachDegrades.map((d) => ({ ...d })) } : {}),
        };
        return out;
      }),
      segments: this.segmentIds().map((id) => {
        const s = this.segments.get(id)!;
        const c = cloneSegment(s);
        return { ...c, c1: { x: c.c1.x, y: c.c1.y }, c2: { x: c.c2.x, y: c.c2.y } };
      }),
    };
  }

  /**
   * 从存档恢复。结构不合法时抛错（错误信息为中文）。
   * id 计数器取存档里的值；没有该字段（旧存档）或值小于"现有最大 id + 1"时取后者。
   */
  static fromJSON(data: unknown): RoadNetwork {
    const terrain = isObject(data) && data['terrain'] !== undefined ? parseTerrain(data['terrain']) : undefined;
    const net = terrain ? new RoadNetwork(groundFromTerrain(terrain), terrain) : new RoadNetwork();
    const fail = (msg: string): never => {
      throw new Error(`路网存档格式错误：${msg}`);
    };
    if (!isObject(data)) return fail('根节点不是对象');
    if (data['version'] !== NETWORK_JSON_VERSION) fail(`不支持的版本 ${String(data['version'])}`);
    if (data['settings'] !== undefined) net.settingsJSON = parseNetworkSettings(data['settings'], fail);
    const css = data['crossSections'];
    const nodes = data['nodes'];
    const segs = data['segments'];
    if (!Array.isArray(css) || !Array.isArray(nodes) || !Array.isArray(segs)) return fail('缺少 crossSections / nodes / segments 数组');
    for (const c of css) net.registerCrossSection(parseCrossSection(c, fail));
    for (const n of nodes) {
      if (!isObject(n)) fail('节点不是对象');
      const nn = n as Record<string, unknown>;
      const id = num(nn['id'], 'node.id', fail);
      const segList = nn['segments'];
      if (!Array.isArray(segList)) fail(`节点 ${id} 缺少 segments`);
      if (net.nodes.has(id)) fail(`节点 id ${id} 重复`);
      const node: RoadNode = {
        id,
        position: { x: num(nn['x'], 'node.x', fail), y: num(nn['y'], 'node.y', fail) },
        elevation: num(nn['elevation'], 'node.elevation', fail),
        segments: (segList as unknown[]).map((x) => num(x, 'node.segments', fail)),
      };
      const links = nn['laneLinks'];
      if (links !== undefined) {
        if (!Array.isArray(links)) fail(`节点 ${id} 的 laneLinks 不是数组`);
        node.laneLinks = (links as unknown[]).map((l) => parseLaneLink(l, fail));
      }
      if (nn['control'] !== undefined) node.control = parseControl(nn['control'], fail);
      const opening = nn['uturnOpening'];
      if (opening !== undefined) {
        const from = isObject(opening) ? (opening as Record<string, unknown>)['from'] : undefined;
        if (!Array.isArray(from)) fail(`节点 ${id} 的 uturnOpening.from 不是数组`);
        node.uturnOpening = { from: (from as unknown[]).map((x) => num(x, 'uturnOpening.from', fail)) };
      }
      const side = nn['sideOpening'];
      if (side !== undefined) {
        if (!isObject(side)) fail(`节点 ${id} 的 sideOpening 不是对象`);
        const so = side as Record<string, unknown>;
        node.sideOpening = { from: num(so['from'], 'sideOpening.from', fail), to: num(so['to'], 'sideOpening.to', fail) };
      }
      const level = nn['pedestrianLevel'];
      if (level !== undefined) {
        if (level !== 'low' && level !== 'high') fail(`节点 ${id} 的 pedestrianLevel 只能是 low 或 high`);
        node.pedestrianLevel = level as StoredPedestrianLevel;
      }
      const mode = nn['uturnMode'];
      if (mode !== undefined) {
        if (mode !== 'inside' && mode !== 'none') fail(`节点 ${id} 的 uturnMode 只能是 inside 或 none`);
        node.uturnMode = mode as UturnMode;
      }
      if (nn['uturnZoneLength'] !== undefined) node.uturnZoneLength = num(nn['uturnZoneLength'], 'uturnZoneLength', fail);
      const edits = nn['crosswalkEdits'];
      if (edits !== undefined) {
        if (!Array.isArray(edits)) fail(`节点 ${id} 的 crosswalkEdits 不是数组`);
        node.crosswalkEdits = (edits as unknown[]).map((e) => {
          if (!isObject(e)) return fail(`节点 ${id} 的 crosswalkEdits 元素不是对象`);
          const r = e as Record<string, unknown>;
          if (r['removed'] !== undefined && r['removed'] !== true) fail(`节点 ${id} 的 crosswalkEdits.removed 只能是 true`);
          return {
            segment: num(r['segment'], 'crosswalkEdits.segment', fail),
            ...(r['removed'] === true ? { removed: true as const } : {}),
            ...(r['shift'] !== undefined ? { shift: num(r['shift'], 'crosswalkEdits.shift', fail) } : {}),
          };
        });
      }
      const mid = nn['midCrossing'];
      if (mid !== undefined) {
        const control = isObject(mid) ? (mid as Record<string, unknown>)['control'] : undefined;
        if (control !== 'zebra' && control !== 'button') fail(`节点 ${id} 的 midCrossing.control 只能是 zebra 或 button`);
        node.midCrossing = { control: control as MidCrossingControl };
      }
      if (nn['splitPoint'] !== undefined) {
        if (nn['splitPoint'] !== true) fail(`节点 ${id} 的 splitPoint 只能是 true`);
        node.splitPoint = true;
      }
      const join = nn['joinMode'];
      if (join !== undefined) {
        if (join !== 'full' && join !== 'side') fail(`节点 ${id} 的 joinMode 只能是 full 或 side`);
        // 'side' 与没有值相同（旧存档）：默认就是仅辅路，读入时丢掉，存回去不再有
        if (join === 'full') node.joinMode = 'full';
      }
      const degrades = nn['approachDegrades'];
      if (degrades !== undefined) {
        if (!Array.isArray(degrades)) fail(`节点 ${id} 的 approachDegrades 不是数组`);
        node.approachDegrades = (degrades as unknown[]).map((d) => {
          if (!isObject(d)) return fail(`节点 ${id} 的 approachDegrades 元素不是对象`);
          const r = d as Record<string, unknown>;
          if (typeof r['text'] !== 'string') fail(`节点 ${id} 的 approachDegrades.text 不是字符串`);
          return { segment: num(r['segment'], 'approachDegrades.segment', fail), text: r['text'] as string };
        });
      }
      net.nodes.set(id, node);
      if (id >= net.nextNodeId) net.nextNodeId = id + 1;
    }
    for (const s of segs) {
      if (!isObject(s)) fail('路段不是对象');
      const ss = s as Record<string, unknown>;
      const id = num(ss['id'], 'segment.id', fail);
      if (net.segments.has(id)) fail(`路段 id ${id} 重复`);
      let csId = ss['crossSectionId'];
      // 存档自己注册了同 id 的横断面时用存档里的，只有找不到时才按旧预设 id 换名
      if (typeof csId === 'string' && !net.crossSections.has(csId)) csId = OLD_CROSS_SECTION_IDS.get(csId) ?? csId;
      if (typeof csId !== 'string' || !net.crossSections.has(csId)) fail(`路段 ${id} 的横断面不存在`);
      const start = num(ss['start'], 'segment.start', fail);
      const end = num(ss['end'], 'segment.end', fail);
      if (!net.nodes.has(start) || !net.nodes.has(end)) fail(`路段 ${id} 的端点节点不存在`);
      const seg: RoadSegment = {
        id,
        start,
        end,
        c1: vec(ss['c1'], 'segment.c1', fail),
        c2: vec(ss['c2'], 'segment.c2', fail),
        crossSectionId: csId as string,
      };
      if (ss['name'] !== undefined) {
        if (typeof ss['name'] !== 'string' || ss['name'].trim() === '') fail(`路段 ${id} 的 name 不是非空字符串`);
        seg.name = ss['name'] as string;
      }
      if (ss['profile'] !== undefined) {
        if (ss['profile'] !== 'terrain') fail(`路段 ${id} 的 profile 不是 terrain`);
        seg.profile = 'terrain';
      }
      if (ss['speedLimitKmh'] !== undefined) seg.speedLimitKmh = num(ss['speedLimitKmh'], 'segment.speedLimitKmh', fail);
      const partSpeeds = ss['partSpeedsKmh'];
      if (partSpeeds !== undefined) {
        if (!Array.isArray(partSpeeds)) fail(`路段 ${id} 的 partSpeedsKmh 不是数组`);
        seg.partSpeedsKmh = (partSpeeds as unknown[]).map((x) => num(x, 'segment.partSpeedsKmh', fail));
        const parts = parseCombinedSectionId(seg.crossSectionId)?.parts.length;
        if (parts === undefined) fail(`路段 ${id} 不是组合路段，不能有 partSpeedsKmh`);
        else if (seg.partSpeedsKmh.length !== parts) fail(`路段 ${id} 的 partSpeedsKmh 长度与幅数不符`);
        else if (seg.partSpeedsKmh.some((v) => !(v >= SPEED_LIMIT_MIN_KMH && v <= SPEED_LIMIT_MAX_KMH))) fail(`路段 ${id} 的 partSpeedsKmh 超出限速范围`);
      }
      if (ss['approachSolidLength'] !== undefined) {
        seg.approachSolidLength = num(ss['approachSolidLength'], 'segment.approachSolidLength', fail);
      }
      if (ss['noLaneChange'] !== undefined) {
        if (typeof ss['noLaneChange'] !== 'boolean') fail(`路段 ${id} 的 noLaneChange 不是布尔值`);
        seg.noLaneChange = ss['noLaneChange'] as boolean;
      }
      if (ss['otherSpeedLimitKmh'] !== undefined) seg.otherSpeedLimitKmh = num(ss['otherSpeedLimitKmh'], 'segment.otherSpeedLimitKmh', fail);
      if (ss['bannedVehicleTypes'] !== undefined) seg.bannedVehicleTypes = num(ss['bannedVehicleTypes'], 'segment.bannedVehicleTypes', fail);
      const partBans = ss['partBannedVehicleTypes'];
      if (partBans !== undefined) {
        if (!Array.isArray(partBans)) fail(`路段 ${id} 的 partBannedVehicleTypes 不是数组`);
        seg.partBannedVehicleTypes = (partBans as unknown[]).map((x) => num(x, 'segment.partBannedVehicleTypes', fail));
        const parts = parseCombinedSectionId(seg.crossSectionId)?.parts.length;
        if (parts === undefined) fail(`路段 ${id} 不是组合路段，不能有 partBannedVehicleTypes`);
        else if (seg.partBannedVehicleTypes.length !== parts) fail(`路段 ${id} 的 partBannedVehicleTypes 长度与幅数不符`);
        else if (seg.bannedVehicleTypes !== undefined) fail(`路段 ${id} 不能同时有 bannedVehicleTypes 和 partBannedVehicleTypes`);
        else if (seg.partBannedVehicleTypes.some((b) => !Number.isInteger(b) || (b & ~BANNABLE_VEHICLE_TYPES) !== 0)) fail(`路段 ${id} 的 partBannedVehicleTypes 不合法`);
      }
      const partNoChange = ss['partNoLaneChange'];
      if (partNoChange !== undefined) {
        if (!Array.isArray(partNoChange) || partNoChange.some((x) => typeof x !== 'boolean')) fail(`路段 ${id} 的 partNoLaneChange 不是布尔值数组`);
        seg.partNoLaneChange = [...(partNoChange as boolean[])];
        const parts = parseCombinedSectionId(seg.crossSectionId)?.parts.length;
        if (parts === undefined) fail(`路段 ${id} 不是组合路段，不能有 partNoLaneChange`);
        else if (seg.partNoLaneChange.length !== parts) fail(`路段 ${id} 的 partNoLaneChange 长度与幅数不符`);
        else if (seg.noLaneChange !== undefined) fail(`路段 ${id} 不能同时有 noLaneChange 和 partNoLaneChange`);
      }
      const aux = ss['auxLanes'];
      if (aux !== undefined) {
        if (!Array.isArray(aux)) fail(`路段 ${id} 的 auxLanes 不是数组`);
        seg.auxLanes = (aux as unknown[]).map((a) => parseAuxLane(a, fail));
      }
      if (ss['startShift'] !== undefined) seg.startShift = num(ss['startShift'], 'segment.startShift', fail);
      if (ss['endShift'] !== undefined) seg.endShift = num(ss['endShift'], 'segment.endShift', fail);
      if (ss['startApproach'] !== undefined) seg.startApproach = parseApproach(ss['startApproach'], fail);
      if (ss['endApproach'] !== undefined) seg.endApproach = parseApproach(ss['endApproach'], fail);
      if (ss['ring'] !== undefined) seg.ring = parseRing(ss['ring'], id, fail);
      net.segments.set(id, seg);
      if (id >= net.nextSegmentId) net.nextSegmentId = id + 1;
    }
    // 存档里的计数器只能让 id 更大，不能让它回到已用过的范围
    const savedNode = data['nextNodeId'];
    const savedSeg = data['nextSegmentId'];
    if (savedNode !== undefined) net.nextNodeId = Math.max(net.nextNodeId, num(savedNode, 'nextNodeId', fail));
    if (savedSeg !== undefined) net.nextSegmentId = Math.max(net.nextSegmentId, num(savedSeg, 'nextSegmentId', fail));
    for (const w of net.settingsJSON.greenWaves ?? []) net.nextGreenWaveId = Math.max(net.nextGreenWaveId, w.id + 1);
    const savedWave = data['nextGreenWaveId'];
    if (savedWave !== undefined) net.nextGreenWaveId = Math.max(net.nextGreenWaveId, num(savedWave, 'nextGreenWaveId', fail));
    net.parcelData.load(data, fail);
    for (const id of net.segments.keys()) net.reindex(id);
    return net;
  }
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function num(x: unknown, what: string, fail: (m: string) => never): number {
  if (typeof x !== 'number' || !Number.isFinite(x)) return fail(`${what} 不是有限数字`);
  return x;
}

function parseRing(x: unknown, segmentId: SegmentId, fail: (m: string) => never): RingInfo {
  if (!isObject(x)) return fail(`路段 ${segmentId} 的 ring 不是对象`);
  const r = x as Record<string, unknown>;
  const center = vec(r['center'], 'ring.center', fail);
  return { id: num(r['id'], 'ring.id', fail), center: { x: center.x, y: center.y }, islandRadius: num(r['islandRadius'], 'ring.islandRadius', fail) };
}

function parseLaneLink(x: unknown, fail: (m: string) => never): LaneLink {
  if (!isObject(x)) return fail('车道连接不是对象');
  const ref = (r: unknown, what: string) => {
    if (!isObject(r)) return fail(`${what} 不是车道引用`);
    return { segment: num(r['segment'], `${what}.segment`, fail), laneIndex: num(r['laneIndex'], `${what}.laneIndex`, fail) };
  };
  return { from: ref(x['from'], 'laneLink.from'), to: ref(x['to'], 'laneLink.to') };
}

/** 只查结构；宽度、渐变长度的取值范围由 validateNetwork（rampRules.ts）检查。 */
function parseAuxLane(x: unknown, fail: (m: string) => never): AuxLane {
  if (!isObject(x)) return fail('附加车道不是对象');
  const out: { width: number; startTaper?: number; endTaper?: number; left?: true; part?: number } = { width: num(x['width'], 'auxLane.width', fail) };
  if (x['part'] !== undefined) {
    out.part = num(x['part'], 'auxLane.part', fail);
    if (!Number.isInteger(out.part) || out.part < 0) fail('auxLane.part 不是非负整数');
  }
  if (x['startTaper'] !== undefined) out.startTaper = num(x['startTaper'], 'auxLane.startTaper', fail);
  if (x['endTaper'] !== undefined) out.endTaper = num(x['endTaper'], 'auxLane.endTaper', fail);
  if (x['left'] !== undefined) {
    if (x['left'] !== true) fail('auxLane.left 只能是 true');
    out.left = true;
  }
  return out;
}

function parseApproach(x: unknown, fail: (m: string) => never): ApproachWidening {
  if (!isObject(x)) return fail('进口道展宽不是对象');
  const turn = x['turn'];
  if (turn !== 'left' && turn !== 'right') return fail('进口道展宽的 turn 不是 left 或 right');
  const method = x['method'];
  if (method !== undefined && method !== 'median' && method !== 'shift' && method !== 'narrow') return fail('进口道展宽的 method 不是 median、shift 或 narrow');
  const count = (key: 'lanes' | 'exitLanes', min: number) => {
    const v = x[key];
    if (v === undefined) return {};
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > 3) return fail(`进口道展宽的 ${key} 不是 ${min}～3 的整数`);
    return { [key]: v };
  };
  const width = (key: 'newLaneWidth' | 'exitLaneWidth') => {
    if (x[key] === undefined) return undefined;
    const v = num(x[key], `approach.${key}`, fail);
    if (!(v > 0)) return fail(`approach.${key} 不是正数`);
    return v;
  };
  const newLaneWidth = width('newLaneWidth');
  const exitLaneWidth = width('exitLaneWidth');
  return {
    turn,
    length: num(x['length'], 'approach.length', fail),
    taper: num(x['taper'], 'approach.taper', fail),
    ...(method !== undefined ? { method } : {}),
    ...count('lanes', 1),
    ...count('exitLanes', 1),
    ...(newLaneWidth !== undefined ? { newLaneWidth } : {}),
    ...(exitLaneWidth !== undefined ? { exitLaneWidth } : {}),
  };
}

function vec(x: unknown, what: string, fail: (m: string) => never): { x: number; y: number } {
  if (!isObject(x)) return fail(`${what} 不是坐标`);
  return { x: num(x['x'], `${what}.x`, fail), y: num(x['y'], `${what}.y`, fail) };
}

function parseCrossSection(x: unknown, fail: (m: string) => never): CrossSection {
  if (!isObject(x)) return fail('横断面不是对象');
  const id = x['id'];
  const name = x['name'];
  const elements = x['elements'];
  if (typeof id !== 'string' || typeof name !== 'string' || !Array.isArray(elements)) return fail('横断面字段不完整');
  const parsed: CrossSectionElement[] = elements.map((e: unknown) => {
    if (!isObject(e)) return fail('横断面元素不是对象');
    const width = num(e['width'], 'element.width', fail);
    if (e['kind'] === 'lane') {
      const direction = e['direction'];
      const use = e['use'];
      if (direction !== 'forward' && direction !== 'backward') return fail('车道方向不合法');
      if (use !== 'car' && use !== 'bus' && use !== 'bike') return fail('车道用途不合法');
      return { kind: 'lane', direction, use, width };
    }
    if (e['kind'] === 'median') {
      const style = e['style'];
      if (style !== 'paint' && style !== 'green' && style !== 'barrier') return fail('分隔带样式不合法');
      return { kind: 'median', style, width };
    }
    if (e['kind'] === 'sidewalk') return { kind: 'sidewalk', width };
    return fail('未知的横断面元素');
  });
  const roadClass = x['roadClass'];
  if (!isRoadClass(roadClass)) return fail('道路分类不合法');
  return { id, name, roadClass, elements: parsed, speedLimitKmh: num(x['speedLimitKmh'], 'speedLimitKmh', fail) };
}

const ROAD_CLASSES: readonly string[] = ['local', 'collector', 'arterial', 'expressway', 'highway', 'ramp'] satisfies RoadClass[];

function isRoadClass(v: unknown): v is RoadClass {
  return typeof v === 'string' && ROAD_CLASSES.includes(v);
}

function cloneCrossSection(c: CrossSection): CrossSection {
  return {
    id: c.id,
    name: c.name,
    roadClass: c.roadClass,
    speedLimitKmh: c.speedLimitKmh,
    elements: c.elements.map((e) => ({ ...e })),
  };
}
