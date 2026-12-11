import { normalizeAngle } from '../math/vec';
import { isCombinedSectionId } from '../network/combinedSection';
import { mainCrossTrench } from '../network/mainCrossTrench';
import { RAMP_TANGENT_TOLERANCE } from '../network/rampConstants';
import { DEFAULT_AUTO_SIGNAL_CLASS } from '../network/trafficSettings';
import type { AutoSignalClass, MidCrossingControl, NodeId } from '../network/types';
import type { NetworkView, ReadonlyRoadNode } from '../network/view';
import {
  CUTBACK_FREE_END_MARGIN,
  CUTBACK_MAX_FRACTION,
  CROSSWALK_OFFSET,
  CUTBACK_SMALL,
  ESSENTIAL_MARGIN,
  TAPER_MAX_ANGLE,
  TAPER_RATIO,
  UTURN_OPENING_HALF,
  UTURN_ZONE_LENGTH,
  UTURN_ZONE_LENGTH_MIN,
  UTURN_ZONE_NEAR,
  uturnZoneMinSegment,
  crosswalkWidthFor,
} from './constants';
import { type CornerCurb, cornerCurbs, crosswalkPort, crosswalkSetbacks, edgeIntersection, edgeLineMemo, outerOffset, widenCorners } from './corners';
import { type GoreLayout, computeGore, forkGoreRoles } from './gore';
import { type ArmContext, armGrade, collectArms, cornerHasSidewalk, padArm, withNodeEdges } from './junctionArms';
import { sidewalkStarts } from './junctionCorners';
import { continuationMiters, rampMiters, transitionMiters } from './junctionMiters';
import { isTerrainSegment } from '../network/terrainSegment';
import { nodeSurfaceElevation } from '../network/verticalCurve';
import { mainCrossCoveredReach } from './mainCrossMedian';
import { splitProblem, taperProblem } from './junctionProblems';
import type { ForkRoles, RampRoles, SplitRoles } from './laneConnections';
import { type SideOpeningLayout, classify, crossingFrom, nodeType, openingFrom, orderBySide, sideOpeningFrom } from './nodeType';
import { type SideJoinPlan, type SideJoinSite, sideJoinChosen, sideJoinPlan, sideJoinSite } from './sideJoin';
import { type TransitionRoles, endExtension, laneReductionSignDistance } from './transition';
import type { JunctionKind, Miter, SegmentEnd } from './types';
import { type UturnZoneShape, armAllowsUturn, uturnZoneShape } from './uturnZone';

export interface ArmCut {
  readonly cutback: number;
  readonly required: number;
  readonly capped: boolean;
  /** capped 时：这条臂的路段至少还要加长多少米才放得下（往远离本节点的方向）；没截断时不设。 */
  readonly grow?: number;
}

export interface JunctionLayout {
  readonly nodeId: NodeId;
  readonly node: ReadonlyRoadNode;
  readonly kind: JunctionKind;
  /** 延续节点的折角（弧度）；分合流节点是主线两臂的折角，分幅点是各幅与主干方向偏差的最大值；其他类型为 0。 */
  readonly bend: number;
  /** 逆时针排序（分合流节点、分幅点、匝道分岔节点上切向相同的几条臂按左右排，见 orderBySide）。 */
  readonly arms: readonly ArmContext[];
  readonly cuts: readonly ArmCut[];
  /** 延续节点、分合流节点主线臂的斜接（与 arms 对应），否则为 null。 */
  readonly miters: readonly (Miter | null)[];
  /** 分合流节点各臂的角色，其他类型为 null。 */
  readonly ramp: RampRoles | null;
  /** 分幅点各臂的角色，其他类型为 null。 */
  readonly split: SplitRoles | null;
  /** 匝道分岔节点各臂的角色，其他类型为 null。 */
  readonly fork: ForkRoles | null;
  /** 分合流节点、匝道分岔节点的三角区；三角区做不出来（见 problem）或不是这两种节点时为 null。 */
  readonly gore: GoreLayout | null;
  /** 变宽点的角色和渐变段，其他类型为 null。 */
  readonly transition: TransitionLayout | null;
  /** 分合流节点、分幅点的形状问题、变宽点的渐变段放不下（规划时拒绝）；没有问题时为 null。 */
  readonly problem: string | null;
  /** 节点处的地面高程（view.ground）：路口桥墩按离地高度判断。 */
  readonly groundHeight: number;  /** 有贴地路段（RoadSegment.profile = terrain）接在这个节点上：路口按地面路口画，不立桥墩。 */
  readonly onGround: boolean;
  /** 这个节点按批量规则自动装信号灯的道路等级门槛（capControl、junctionControlData 读它）。 */
  readonly autoSignalClass: AutoSignalClass;
  /** 节点处的路面高程：节点高程加竖曲线修正（verticalCurve.ts）；没有竖曲线时等于节点高程。路口、端口、车道连接的 z 都取它。只有 computeJunctionLayout 的结果带修正，核心布局里等于节点高程。 */
  readonly surfaceZ: number;
  /** ≥ 3 条臂的路口每个转角（臂 c 与臂 c+1 之间）的路缘弧，没有弧的转角为 null；其他节点为空数组。 */
  readonly curbs: readonly (CornerCurb | null)[];
  /** 生效的掉头开口（见 openingFrom），其他节点为 null。 */
  readonly opening: OpeningLayout | null;
  /** 生效的主辅路进出口（见 sideOpeningFrom）：kind 是 2 条臂的 'junction'，两条臂各退让开口长度的一半；其他节点为 null。 */
  readonly side: SideOpeningLayout | null;
  /** 生效的路段人行横道（见 crossingFrom）：kind 是 2 条臂的 'junction'，横道带居中，两条臂各退让 CROSSWALK_OFFSET + 横道宽 / 2；其他节点为 null。 */
  readonly crossing: CrossingLayout | null;
  /** 生效的辅路接入口（见 sideJoin.ts）：kind 是 3 或 4 条臂的 'junction'，主路和没有横路那一侧的辅路从节点上直通；其他节点为 null。 */
  readonly sideJoin: SideJoinPlan | null;
  /**
   * ≥ 3 条臂的路口每条臂放得下的掉头段（uturnZone.ts 的 uturnZoneShape），与 arms 对应，放不下为 null；其他节点为空数组。
   * 车道连接编辑按它检查掉头放不放得下（不论这条臂现在能不能掉头）。
   */
  readonly zoneRoom: readonly (UturnZoneShape | null)[];
  /** 生效的掉头段：放得下、这条臂能掉头（armAllowsUturn）；与 arms 对应，没有为 null；其他节点为空数组。 */
  readonly zones: readonly (UturnZoneShape | null)[];
  /**
   * 环岛进口臂：环道车行道边缘（路缘石延长线）与臂边缘交点离节点的最大距离，与 arms 对应；不是环岛进口臂时为 null，
   * 其他节点为空数组。分向岛导流线（junctionMarkings.ts）按它定位。
   */
  readonly ringEdges: readonly (number | null)[];
}

/** 生效的掉头开口：kind 是 2 条臂的 'junction'，两条臂各退让 UTURN_OPENING_HALF。 */
export interface OpeningLayout {
  /** 允许掉头的臂在 arms 里的序号，升序。 */
  readonly from: readonly number[];
}

export interface CrossingLayout {
  readonly control: MidCrossingControl;
  /** 横道宽度（米，沿路段方向）：按道路等级，见 crosswalkWidthFor。 */
  readonly width: number;
}

/** 变宽点的渐变段：角色、元素对应之外，加上较宽路段上实际可用的长度。 */
export interface TransitionLayout extends TransitionRoles, TransitionRoom {
  /** 实际画的渐变段长度：required 放不下时截到 available（只会出现在旧存档或删路之后，规划时拒绝）。 */
  readonly taper: number;
  /** 缩减侧终点标线延长距离 D。 */
  readonly extension: number;
  /** 换道线的起点离节点的距离：渐变段长 + 注意车道数变少标志的前置距离 M。 */
  readonly changeLineFrom: number;
}

/** 较宽路段上放渐变段的余地，以及挡住它的是什么（报错用）。 */
export interface TransitionRoom {
  /** 较宽路段上可用的渐变段长度（见 transitionAvailable）。 */
  readonly available: number;
  /** 较宽路段的另一端节点、它的类型和离变宽点的距离（较宽路段的长度）。 */
  readonly farNode: NodeId;
  readonly farKind: JunctionKind;
  readonly farDistance: number;
  /** 另一端是路口时那个路口在这条路段上占去的长度（退让和转角路缘弧起点的较大者），另一端是同样较宽的变宽点时它的渐变段长度；其他为 0。 */
  readonly farUsed: number;
}

/**
 * 一条臂的退让上限。
 * 路段另一端是路口时两端都要退让，各自最多占路段长度的 45%。
 * 另一端是延续或断头时那一端退让恒为 0，这一端可以用到接近整段长度：
 * 留出的长度 = 固定余量 + 延续节点斜接在路段方向上占去的长度（边缘点比中心线往回缩 半宽 × tan(折角 / 2)），
 * 保证剩下的路面条带不翻折。首尾是同一节点的路段（环）按另一端是路口处理。
 */
function cutbackLimit(view: NetworkView, nodeId: NodeId, arm: ArmContext): number {
  const L = arm.curve.length;
  const shared = L * CUTBACK_MAX_FRACTION;
  const seg = arm.segment;
  const farId = arm.end === 'start' ? seg.end : seg.start;
  if (farId === nodeId) return shared;
  const far = nodeType(view, farId);
  // 分合流节点、分幅点、变宽点的退让也恒为 0，按延续处理。变宽点的渐变段反过来按这个路口的实际退让量可用长度
  // （transitionAvailable），放不下时由变宽点报问题，不在这里预先分走一部分
  if (!far || far.kind === 'junction') return shared;
  const miterBack = arm.halfWidth * Math.tan(far.bend / 2);
  return Math.max(shared, L - CUTBACK_FREE_END_MARGIN - miterBack);
}

/** 路段要加长到退让上限不小于 need，需要多加多少米（cutbackLimit 的反算）。 */
function growToFit(view: NetworkView, nodeId: NodeId, arm: ArmContext, need: number): number {
  const L = arm.curve.length;
  const seg = arm.segment;
  const farId = arm.end === 'start' ? seg.end : seg.start;
  const sharedL = need / CUTBACK_MAX_FRACTION;
  const far = farId === nodeId ? null : nodeType(view, farId);
  if (!far || far.kind === 'junction') return Math.max(0, sharedL - L);
  const freeL = need + CUTBACK_FREE_END_MARGIN + arm.halfWidth * Math.tan(far.bend / 2);
  return Math.max(0, Math.min(sharedL, freeL) - L);
}

/**
 * 同一个路网状态下已算过的节点布局（不含掉头段）。路口的掉头段和变宽点的渐变段要读另一端节点的布局，
 * 一次算很多节点时（几何全量重算、一次增量更新、一次规划）同一节点只算一次。路网变了就不能再用。
 */
export type CoreLayouts = Map<NodeId, JunctionLayout | null>;

function coreOf(view: NetworkView, nodeId: NodeId, cores: CoreLayouts | undefined): JunctionLayout | null {
  if (!cores) return coreLayout(view, nodeId, undefined);
  let l = cores.get(nodeId);
  if (l === undefined) {
    l = coreLayout(view, nodeId, cores);
    cores.set(nodeId, l);
  }
  return l;
}

/**
 * 计算节点的布局：类型、臂、每条臂的退让距离。
 * 规划校验只需要这一步（比完整的路口几何便宜得多）。cores 见 CoreLayouts，只在路网不变的一段计算里共用。
 */
export function computeJunctionLayout(view: NetworkView, nodeId: NodeId, cores?: CoreLayouts): JunctionLayout | null {
  const layout = coreOf(view, nodeId, cores);
  if (!layout) return layout;
  // 路面高程（竖曲线）只在完整布局里算：竖曲线的可用长度要读相邻路口的退让，核心布局里算会互相递归
  if (layout.kind === 'continuation' || layout.kind === 'transition') return { ...layout, surfaceZ: nodeSurfaceElevation(view, layout.node, layout.kind) };
  if (layout.kind !== 'junction' || layout.arms.length < 3) return layout;
  // 接入口没有掉头段：主路和没有横路那一侧的辅路从节点上直通
  if (layout.sideJoin) return layout;
  return withZones(view, layout, cores);
}

/**
 * 路口每条臂的掉头段（docs/design/lanes.md"掉头有三种"）。放不放得下取决于路段扣掉这一端退让和另一端占用的长度（farReserve）后的长度；
 * 另一端只算到退让和渐变段为止（coreLayout），退让和渐变段都不依赖掉头段，不会循环。
 */
function withZones(view: NetworkView, layout: JunctionLayout, cores: CoreLayouts | undefined): JunctionLayout {
  const length = layout.node.uturnZoneLength ?? UTURN_ZONE_LENGTH;
  const roomFor = (a: ArmContext, cut: number, len: number) => {
    const L = a.curve.length;
    // 另一端的退让不超过路段长度的 45%（cutbackLimit），按这个上限也放得下时不用算另一端；
    // 另一端是变宽点时渐变段可以超过 45%，要算
    const bound = L * CUTBACK_MAX_FRACTION;
    const quick =
      L - cut - bound >= uturnZoneMinSegment(len) && nodeType(view, farNodeOf(a))?.kind !== 'transition' && !a.profile.approaches[a.end === 'start' ? 'end' : 'start'];
    return uturnZoneShape(a, cut, quick ? bound : farReserve(view, layout, a, cores), len);
  };
  const room = layout.arms.map((a, i): UturnZoneShape | null => {
    const cut = layout.cuts[i]!.cutback;
    // 主路下穿处有槽的辅路臂：掉头段和它上游端的端头都要落在暗埋段上（不进敞开槽）。
    // 暗埋段从端口起放不下先缩短掉头段（整数米，最短 10 m），10 m 也放不下才退回路口里掉头（#305）
    const covered = isCombinedSectionId(view.getSegment(a.segmentId)!.crossSectionId) && mainCrossTrench(view, layout.node.id, a.segmentId) !== null;
    if (covered) {
      const reach = mainCrossCoveredReach(view, a.segmentId, a.curve, a.end, cut);
      if (reach === null) return null;
      const len = Math.min(length, Math.floor(reach - UTURN_ZONE_NEAR + 1e-9));
      if (len < UTURN_ZONE_LENGTH_MIN) return null;
      return roomFor(a, cut, len);
    }
    return roomFor(a, cut, length);
  });
  // 掉头方式为路口内掉头或禁止掉头时都没有掉头段；zoneRoom 照常算，车道连接编辑用它检查放不放得下
  const useZone = layout.node.uturnMode === undefined;
  const zones = room.map((z, i) => (useZone && z && armAllowsUturn(layout.arms[i]!, layout.node.laneLinks) ? z : null));
  return { ...layout, zoneRoom: room, zones };
}

/** 臂 arm 所在路段的另一端节点。 */
function farNodeOf(arm: ArmContext): NodeId {
  return arm.end === 'start' ? arm.segment.end : arm.segment.start;
}

/**
 * 臂 arm 所在路段另一端节点在这条路段上占用的长度：退让；另一端是变宽点、这条路段是较宽的一条时再加渐变段，
 * 渐变段里车道宽度和位置在变，掉头段不能伸进去（掉头连接按满宽横断面的车道位置生成）。另一端有进口道展宽时再加展宽段和渐变段。
 */
function farReserve(view: NetworkView, layout: JunctionLayout, arm: ArmContext, cores: CoreLayouts | undefined): number {
  const farId = farNodeOf(arm);
  const farEnd: SegmentEnd = arm.end === 'start' ? 'end' : 'start';
  const far = farId === layout.nodeId ? layout : coreOf(view, farId, cores);
  // 另一端的进口道展宽：展宽段和渐变段里车道位置与这一端不同，掉头段不能落进去
  const a = arm.profile.approaches[farEnd];
  const widened = a ? a.widening.length + a.widening.taper : 0;
  const i = far ? far.arms.findIndex((x) => x.segmentId === arm.segmentId && x.end === farEnd) : -1;
  if (i < 0) return widened;
  const taper = far!.transition && far!.transition.wide === i ? far!.transition.taper : 0;
  return far!.cuts[i]!.cutback + taper + widened;
}

/** 节点的类型、臂和退让（不含掉头段）。 */
function coreLayout(view: NetworkView, nodeId: NodeId, cores: CoreLayouts | undefined): JunctionLayout | null {
  const node = view.getNode(nodeId);
  if (!node) return null;
  const sorted = collectArms(view, node);
  const first = classify(sorted);
  const arms = orderBySide(sorted, first);
  // 换了顺序时各角色的序号跟着变；类型和折角与顺序无关
  const type = arms === sorted ? first : classify(arms);
  const n = arms.length;
  const groundHeight = view.ground.heightAt(node.position.x, node.position.y);
  const none = {
    ramp: null,
    split: null,
    fork: null,
    gore: null,
    transition: null,
    problem: null,
    groundHeight,
    onGround: arms.some((a) => isTerrainSegment(view, a.segment)),
    autoSignalClass: view.rules.autoSignalClass ?? DEFAULT_AUTO_SIGNAL_CLASS,
    surfaceZ: node.elevation,
    curbs: [] as readonly (CornerCurb | null)[],
    opening: null,
    side: null,
    crossing: null,
    sideJoin: null,
    zoneRoom: [] as readonly (UturnZoneShape | null)[],
    zones: [] as readonly (UturnZoneShape | null)[],
    ringEdges: [] as readonly (number | null)[],
  };
  const zeroCuts = () => arms.map(() => ({ cutback: 0, required: 0, capped: false }));
  // 每条臂退让 half；放不下时截断并标记，规划时按 junctionShapeProblem 拒绝
  const cutsFor = (half: number) =>
    arms.map((a) => {
      const limit = cutbackLimit(view, nodeId, a);
      const capped = limit < half;
      return { cutback: Math.min(half, limit), required: half, capped, ...(capped ? { grow: growToFit(view, nodeId, a, half) } : {}) };
    });
  const opening = openingFrom(view, node, arms, type);
  if (opening) {
    const cuts = cutsFor(UTURN_OPENING_HALF);
    return { nodeId, node, kind: 'junction', bend: 0, arms, cuts, miters: arms.map(() => null), ...none, opening: { from: opening } };
  }
  const side = sideOpeningFrom(view, node, arms, type);
  if (side) {
    const half = side.length / 2;
    const cuts = cutsFor(half);
    const padded = padSideArms(arms, side);
    return { nodeId, node, kind: 'junction', bend: 0, arms: padded, cuts, miters: arms.map(() => null), ...none, side };
  }
  if (crossingFrom(view, node, arms, type)) {
    const width = crosswalkWidthFor(arms[0]!.crossSection.roadClass);
    const half = CROSSWALK_OFFSET + width / 2;
    const cuts = cutsFor(half);
    return { nodeId, node, kind: 'junction', bend: 0, arms, cuts, miters: arms.map(() => null), ...none, crossing: { control: node.midCrossing!.control, width } };
  }
  // 辅路接入口：放不下（退让超过上限）或形状做不出来时按完整路口处理
  const site = sideJoinSite(view, node, arms);
  if (site && sideJoinChosen(node)) {
    const fit = sideJoinFit(view, nodeId, node, arms, site);
    if (fit) {
      const cuts = fit.need.map((d) => ({ cutback: d, required: d, capped: false }));
      return { nodeId, node, kind: 'junction', bend: 0, arms, cuts, miters: arms.map(() => null), ...none, sideJoin: fit.plan };
    }
  }
  if (type.kind === 'dead-end') {
    return { nodeId, node, kind: 'dead-end', bend: 0, arms, cuts: zeroCuts(), miters: arms.map(() => null), ...none };
  }
  if (type.kind === 'continuation') {
    const miters = continuationMiters(arms[0]!, arms[1]!);
    const zero = { cutback: 0, required: 0, capped: false };
    return { nodeId, node, kind: 'continuation', bend: type.bend, arms, cuts: [zero, zero], miters, ...none };
  }
  if (type.ramp) {
    const r = type.ramp;
    const miters = rampMiters(arms, r);
    const grade = (i: number) => armGrade(view, node, arms[i]!);
    const left = arms[r.ramp]!.shift! < 0;
    const g = computeGore({ node, arms, roles: r, miters, mainGrade: grade(r.gore), left });
    return { nodeId, node, kind: r.kind, bend: type.bend, arms, cuts: zeroCuts(), miters, ...none, ramp: r, gore: g.gore, problem: g.problem };
  }
  if (type.transition) {
    const t = transitionLayout(view, nodeId, arms, type.transition, cores);
    const wideArm = withNodeEdges(arms[t.wide]!, t);
    const out = arms.map((a, i) => (i === t.wide ? wideArm : a));
    const miters = transitionMiters(out, t);
    const problem = t.required > t.available + 1e-6 ? taperProblem(t, out) : null;
    return { nodeId, node, kind: 'transition', bend: type.bend, arms: out, cuts: zeroCuts(), miters, ...none, transition: t, problem };
  }
  if (type.fork) {
    // 三角区夹在左分支车行道右缘与右分支车行道左缘之间，按分合流节点的算法求：右分支当匝道、左分支当三角区一侧的主线臂
    const f = type.fork;
    const r = forkGoreRoles(f);
    const miters = rampMiters(arms, r);
    const grade = (i: number) => armGrade(view, node, arms[i]!);
    const g = computeGore({ node, arms, roles: r, miters, mainGrade: grade(r.gore), fork: true });
    const problem = type.bend > RAMP_TANGENT_TOLERANCE ? '匝道分岔节点处分支与主干的方向不一致（必须相切）' : g.problem;
    return { nodeId, node, kind: 'ramp-fork', bend: type.bend, arms, cuts: zeroCuts(), miters, ...none, fork: f, gore: g.gore, problem };
  }
  if (type.split) {
    const problem = splitProblem(arms, type.split, type.bend);
    return { nodeId, node, kind: 'dual-split', bend: type.bend, arms, cuts: zeroCuts(), miters: arms.map(() => null), ...none, split: type.split, problem };
  }

  const limits = arms.map((a) => cutbackLimit(view, nodeId, a));
  const edgeOf = edgeLineMemo();
  const left = arms.map((a, i) => edgeOf(a, outerOffset(a, 'left'), limits[i]!));
  const right = arms.map((a, i) => edgeOf(a, outerOffset(a, 'right'), limits[i]!));
  // ≥ 3 条臂的路口：转角按路缘弧（corners.ts），端口由人行横道位置反推；2 条臂的路口仍按 cornerRadius 留圆角
  const crossing = n >= 3;
  // want = 期望的退让（含转角半径、渐变段），超过上限时可以截断；
  // need = 必需的退让（路面不重叠、圆角不打结），超过上限说明这个路口放不下
  const want = arms.map(() => CUTBACK_SMALL);
  const need = arms.map(() => 0);
  const require = (idx: number, essential: number, desired: number) => {
    need[idx] = Math.max(need[idx]!, essential);
    want[idx] = Math.max(want[idx]!, desired);
  };

  for (let i = 0; i < n; i++) {
    const a = arms[i]!;
    for (let k = 1; k < n; k++) {
      const j = (i + k) % n;
      const b = arms[j]!;
      // 夹角区域：从 a 逆时针转到 b
      // 方向完全相同的两条臂 gap = 0：边缘交点落在很远处，自然触发上限
      const gap = normalizeAngle(b.angle - a.angle);
      const adjacent = k === 1;
      // 不相邻的两条臂只需保证路面不重叠（正向交点），不需要圆角
      if (!adjacent && gap >= Math.PI) continue;
      const hits = edgeIntersection(left[i]!, right[j]!);
      if (hits.forward) {
        const r = adjacent && !crossing ? Math.max(a.cornerRadius, b.cornerRadius) : 0;
        require(i, hits.forward.da + ESSENTIAL_MARGIN, hits.forward.da + r);
        require(j, hits.forward.db + ESSENTIAL_MARGIN, hits.forward.db + r);
        continue;
      }
      if (!adjacent) continue;
      const lineAngle = Math.abs(gap - Math.PI);
      if (hits.mixed && lineAngle >= TAPER_MAX_ANGLE) {
        // 交点在一条臂外侧、另一条臂的延长线上：端口要退到交点之外，圆角才不会打结。
        // 放不下（路段太短）时退回到渐变段规则
        const m = hits.mixed;
        const fits = (m.da < 0 || m.da + ESSENTIAL_MARGIN <= limits[i]!) && (m.db < 0 || m.db + ESSENTIAL_MARGIN <= limits[j]!);
        if (fits) {
          const r = crossing ? 0 : Math.max(a.cornerRadius, b.cornerRadius);
          if (m.da >= 0) require(i, m.da + ESSENTIAL_MARGIN, m.da + r);
          if (m.db >= 0) require(j, m.db + ESSENTIAL_MARGIN, m.db + r);
          continue;
        }
      } else if (lineAngle >= Math.PI / 6) {
        continue;
      }
      // 接近直线的两条臂宽度不同：留出渐变段，避免边缘突变
      const taper = TAPER_RATIO * Math.abs(a.halfWidth - b.halfWidth);
      require(i, 0, taper);
      require(j, 0, taper);
    }
  }
  if (!crossing) {
    const cuts = arms.map((a, i) => {
      const limit = limits[i]!;
      const capped = need[i]! > limit;
      return { cutback: Math.min(Math.max(want[i]!, need[i]!), limit), required: Math.max(want[i]!, need[i]!), capped, ...(capped ? { grow: growToFit(view, nodeId, a, need[i]!) } : {}) };
    });
    return { nodeId, node, kind: 'junction', bend: 0, arms, cuts, miters: arms.map(() => null), ...none };
  }
  // 端口 = max(人行横道反推的位置, 路面不重叠所需, 渐变段)，超过上限时截到上限（横道带放不下时由 crossings.ts 逐级让）；
  // 路面不重叠所需和转角路缘弧的起点超过上限时路口放不下（转角半径不因路段短而减小）
  const curbs = cornerCurbs(arms, limits, edgeOf);
  const portOf = (i: number, setback: number) => Math.max(want[i]!, need[i]!, crosswalkPort(arms, i, setback));
  const drawn = arms.map((_, i) => cornerHasSidewalk(arms, i) && cornerHasSidewalk(arms, (i + n - 1) % n));
  const ringEdges: (number | null)[] = arms.map(() => null);
  const setbacks = widenCorners(arms, crosswalkSetbacks(arms, limits, curbs, edgeOf, ringEdges), curbs, portOf, drawn);
  const cuts = arms.map((a, i) => {
    const limit = limits[i]!;
    const port = portOf(i, setbacks[i]!);
    const before = curbs[(i + n - 1) % n];
    const after = curbs[i];
    const curbReach = Math.max(after?.from ?? 0, before?.to ?? 0);
    const need2 = Math.max(need[i]!, curbReach);
    const capped = need2 > limit;
    return { cutback: Math.min(port, limit), required: Math.max(port, curbReach), capped, ...(capped ? { grow: growToFit(view, nodeId, a, need2) } : {}) };
  });
  return { nodeId, node, kind: 'junction', bend: 0, arms, cuts, miters: arms.map(() => null), ...none, curbs, ringEdges };
}

/**
 * 主辅路进出口两臂的元素补成同样的个数：这一臂没有、另一臂有的车道槽位补一条 PAD_LANE_WIDTH 的窄车道，
 * 被占用的分隔带相应变窄。两臂元素一一对应后，弯道两端的条带才接得上。
 */
function padSideArms(arms: readonly ArmContext[], side: SideOpeningLayout): ArmContext[] {
  const slots = side.slots;
  if (!slots) return [...arms];
  const need = [slots.main, slots.side].filter((x): x is number => x !== null);
  return arms.map((a, i) => {
    const own = side.speedChange?.arm === i ? slots.main : side.sideLane?.arm === i ? slots.side : null;
    const inserted = own === null ? [] : [own];
    let out = a;
    for (const x of need.filter((y) => y !== own).sort((p, q) => p - q)) {
      const at = x + inserted.filter((y) => y <= x).length;
      const medianAt = slots.median + inserted.filter((y) => y <= slots.median).length;
      // 补入的位置在分隔带之前（含）时分隔带往后挪一格
      const median = at <= medianAt ? medianAt + 1 : medianAt;
      out = padArm(out, at, median);
      inserted.push(x);
    }
    return out;
  });
}

/** 接入口的开口放得下：画得出、两条组合臂和每条横路的退让都不超过各自的路段能给的极限（斜交时一侧组合臂可以完全不被横路覆盖，退让为 0）。 */
function sideJoinFit(
  view: NetworkView,
  nodeId: NodeId,
  node: ReadonlyRoadNode,
  arms: readonly ArmContext[],
  site: SideJoinSite,
): { readonly plan: SideJoinPlan; readonly need: readonly number[] } | null {
  const plan = sideJoinPlan(node, arms, site);
  if (!plan) return null;
  const need = arms.map((_, i) => {
    if (i === site.through[0]) return plan.clip[0];
    if (i === site.through[1]) return plan.clip[1];
    return plan.sides.find((s) => s.cross === i)!.port;
  });
  const limits = arms.map((a) => cutbackLimit(view, nodeId, a));
  return need.every((d, i) => d <= limits[i]!) ? { plan, need } : null;
}

/** 路口能切换到的接法：站点（站位）、现在的接法；不能切换时为 null。 */
export interface SideJoinSwitch {
  readonly site: SideJoinSite;
  readonly chosen: 'side' | 'full';
}

/** 这个节点能不能做接入口、现在选的是哪一种：能时返回站位和 'side'（接入口）或 'full'（平交），不能时返回 null。 */
export function sideJoinSwitchOf(view: NetworkView, nodeId: NodeId): SideJoinSwitch | null {
  const node = view.getNode(nodeId);
  // 接入口最多 4 条臂、来自 4 条路段，路段更多的节点不可能做接入口，先便宜地排除
  if (!node || node.segments.length > 4) return null;
  const arms = collectArms(view, node);
  const site = sideJoinSite(view, node, arms);
  if (!site || !sideJoinFit(view, nodeId, node, arms, site)) return null;
  return { site, chosen: sideJoinChosen(node) ? 'side' : 'full' };
}

/** 变宽点的渐变段：可用长度见 transitionAvailable。 */
function transitionLayout(view: NetworkView, nodeId: NodeId, arms: readonly ArmContext[], t: TransitionRoles, cores: CoreLayouts | undefined): TransitionLayout {
  const room = transitionAvailable(view, nodeId, arms[t.wide]!, cores);
  const taper = Math.min(t.required, room.available);
  return {
    ...t,
    ...room,
    taper,
    extension: endExtension(t.speedKmh),
    changeLineFrom: taper + laneReductionSignDistance(t.speedKmh),
  };
}

/**
 * 较宽路段上放得下的渐变段长度：
 * - 另一端是路口：路段长度 − 那个路口在这条路段上的实际退让 − 余量（路口的退让上限反过来不为渐变段预留，见 cutbackLimit）；
 * - 另一端是变宽点、这条路段在那里也是较宽的一条：路段长度 − 那边需要的渐变段长度 − 余量（两边都放得下时互不影响）；
 * - 另一端是延续、断头、分合流节点、分幅点，或在那边是较窄的一条：与路口退让上限的"另一端退让为 0"相同；
 * - 首尾同点的环：路段长度的 45%。
 * 只量这一条路段：渐变段画在一条路段里，跨过接缝时由规划先合掉接缝（seamCleanup.ts 的 mergeForTaper）。
 */
function transitionAvailable(view: NetworkView, nodeId: NodeId, wide: ArmContext, cores: CoreLayouts | undefined): TransitionRoom {
  const L = wide.curve.length;
  const seg = wide.segment;
  const farId = wide.end === 'start' ? seg.end : seg.start;
  const farEnd: SegmentEnd = wide.end === 'start' ? 'end' : 'start';
  const farNode = farId === nodeId ? undefined : view.getNode(farId);
  if (!farNode) return { available: L * CUTBACK_MAX_FRACTION, farNode: farId, farKind: 'junction', farDistance: L, farUsed: 0 };
  const arms = collectArms(view, farNode);
  const c = classify(arms);
  const room = (used: number, back = 0): TransitionRoom => ({
    available: Math.max(0, L - used - CUTBACK_FREE_END_MARGIN - back),
    farNode: farId,
    farKind: c.kind,
    farDistance: L,
    farUsed: used,
  });
  if (c.kind === 'junction') {
    // 只要退让和转角，不要掉头段：路口的掉头段要读这一端变宽点的布局，这里再算掉头段会互相调用下去
    const l = coreOf(view, farId, cores);
    const i = l ? l.arms.findIndex((a) => a.segmentId === seg.id && a.end === farEnd) : -1;
    if (i < 0) return room(0);
    // 转角路缘弧起点在端口外时，端口到弧起点之间路段的人行道被裁、高程是平坡段，渐变段不能伸进来
    const st = sidewalkStarts(l!)[i]!;
    return room(Math.max(l!.cuts[i]!.cutback, st.left, st.right));
  }
  const w = c.transition ? arms[c.transition.wide] : undefined;
  if (w && w.segmentId === seg.id && w.end === farEnd) return room(c.transition!.required);
  return room(0, wide.halfWidth * Math.tan(c.bend / 2));
}

/**
 * 相邻节点布局里被读到的量：路口的退让（变宽点的可用长度），变宽点需要的渐变段长度（另一端变宽点的可用长度）、
 * 实际渐变段长度和较宽一臂（路口的掉头段）。这些变了，相邻的变宽点和路口要重算。
 */
export function sameTransitionInputs(a: JunctionLayout, b: JunctionLayout): boolean {
  if (a.cuts.length !== b.cuts.length || a.cuts.some((c, i) => c.cutback !== b.cuts[i]!.cutback)) return false;
  const ta = a.transition;
  const tb = b.transition;
  if (!ta || !tb) return ta === tb;
  return ta.required === tb.required && ta.taper === tb.taper && a.arms[ta.wide]!.segmentId === b.arms[tb.wide]!.segmentId;
}
