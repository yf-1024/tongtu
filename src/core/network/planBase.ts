import { MAP_HALF_SIZE, insideMap } from '../mapBounds';
import { nodeHeightAboveGround } from '../ground';
import type { Vec2 } from '../math/types';
import { bezierDerivative } from '../math/bezier';
import type { Bounds, SampledCurve } from '../math/curve';
import { chunkBoxes, forEachNearSegmentPair, projectOnPolyline, segmentIntersection } from '../math/polyline';
import { clipConvex, convexHull, distanceToSegment, polygonsOverlap } from '../math/polygon';
import { distance, nearlyParallel, signedAngle, sub } from '../math/vec';
import { type Changeset, type Modification, cloneNode } from '../commands/Changeset';
import { hasJunctionSettings, resetJunctionSettings } from './controlLinkage';
import { endCapFor } from '../geometry/junctionEndCap';
import { type JunctionLayout, computeJunctionLayout } from '../geometry/junctionLayout';
import { junctionOutlineShapes } from '../geometry/junctionOutline';
import { junctionShapeProblem } from '../geometry/junctionProblems';
import { COVER_MIN_DEPTH, GROUND_BAND } from '../geometry/tunnel';
import { nodeType, sameNodeType } from '../geometry/nodeType';
import { sideJoinAt, sideJoinSite } from '../geometry/sideJoin';
import { planPierWorld } from '../geometry/GeometryCache';
import { portalWarnings } from './portalRules';
import { TUNNEL_JUNCTION_MESSAGE, checkTunnels, junctionInTunnel } from './tunnelRules';
import { coverRanges, isMainCrossPair, plannedCutbackOf } from './coverRanges';
import { newMissingPiers } from '../geometry/piers';
import { FREE_END, profileElevation } from '../geometry/segment';
import { terrainSurface } from '../geometry/terrainProfile';
import { terrainMaxGrade, terrainOf } from './terrainSegment';
import { approachGradeWarnings, terrainSegmentErrors } from './terrainRules';
import { planWaterErrors } from './waterRules';
import { curvesOffsetAt, hasVerticalCurve, segmentVerticalCurves, verticalCurveWarnings } from './verticalCurve';
import { urbanGradeWarnings } from './alignment';
import type { JunctionKind } from '../geometry/types';
import { isFreewayLink } from '../geometry/junctionControl';
import { isMotorUse, isSingleCarriageway, laneInfos, totalWidth } from './crossSections';
import { urbanLineWarnings } from './alignment';
import { approachFixes } from './approachRules';
import { plannedLayout } from './planLayouts';
import type { RoadNetwork } from './RoadNetwork';
import {
  EXPRESSWAY_AT_GRADE_ADVICE,
  EXPRESSWAY_AT_GRADE_MESSAGE,
  GRADE_MAX,
  GRADE_WARN,
  GROUND_TOLERANCE,
  GUARDRAIL_TOUCH_TOLERANCE,
  PARALLEL_TOUCH_ANGLE,
  MIN_ANGLE,
  MIN_CLEARANCE,
  clearanceShortText,
  MIN_HEIGHT_ABOVE_GROUND,
  MIN_SEGMENT_LENGTH,
  tooDeepMessage,
  AT_GRADE_MAX_DZ,
} from './rules';
import { isShiftedTransition } from './rampRules';
import { type SegmentProfile, auxOnLeft, segmentProfile, sideExtentsAt } from './segmentProfile';
import { sideJoinSpacingWarnings } from './sideJoinRules';
import { type PlanBlocker, cutbackBlocker, edgeNormals, shapeBlocker, markBlocker, normalOf, overlapBlocker, separation, withElevation } from './planBlocker';
import type { CrossSection, CrossSectionElement, NodeId, RoadNode, RoadSegment, SegmentId } from './types';
import { speedOf } from './segmentSpeed';
import { type NetworkView, OverlayView, type ReadonlyRoadSegment } from './view';

// 规划基座：规划函数读取的"路网 + 若干尚未应用的变更集"，以及规划结果的校验（长度、坡度、夹角、
// 高速公路禁止平交、快速路平交建议、路口形状、路面重叠）。修双幅路时第二幅在"路网 + 第一幅的变更集"上规划，
// 匝道操作也在这里校验自己的变更集。

/** 规划时读取的路网状态。RoadNetwork 用 networkBase 包装，再叠加变更集用 extendBase。 */
export interface PlanBase extends NetworkView {
  /** 路面（含路宽）包围盒与 b 有交集的候选路段，升序；包括叠加的变更集里新增、修改过的路段。 */
  querySegments(b: Bounds): SegmentId[];
  /** 下一个新节点、路段 id：接着路网计数器和叠加的变更集里用过的 id 往后分配。 */
  peekNextNodeId(): NodeId;
  peekNextSegmentId(): SegmentId;
  /** 节点在这个基座上的路口布局（按需计算并缓存）。 */
  layout(nid: NodeId): JunctionLayout | null;
}

/**
 * 路网级的路口布局缓存：绘制工具在鼠标移动时会对同一个路网反复规划和计算吸附，
 * 附近已有路口的布局每次都一样。路网有任何变化就整个清空（简单、不会过期）。
 */
const layoutCaches = new WeakMap<RoadNetwork, Map<NodeId, JunctionLayout | null>>();

export function cachedLayout(net: RoadNetwork, nid: NodeId): JunctionLayout | null {
  let cache = layoutCaches.get(net);
  if (!cache) {
    const c = new Map<NodeId, JunctionLayout | null>();
    net.events.on('change', () => c.clear());
    layoutCaches.set(net, c);
    cache = c;
  }
  let l = cache.get(nid);
  if (l === undefined) {
    l = computeJunctionLayout(net, nid);
    cache.set(nid, l);
  }
  return l;
}

class NetworkBase implements PlanBase {
  constructor(private readonly net: RoadNetwork) {}
  getNode(id: NodeId) {
    return this.net.getNode(id);
  }
  getSegment(id: SegmentId) {
    return this.net.getSegment(id);
  }
  getCrossSection(id: string) {
    return this.net.getCrossSection(id);
  }
  getCurve(id: SegmentId) {
    return this.net.getCurve(id);
  }
  get ground() {
    return this.net.ground;
  }
  get rules() {
    return this.net.rules;
  }
  querySegments(b: Bounds): SegmentId[] {
    return this.net.querySegments(b);
  }
  peekNextNodeId(): NodeId {
    return this.net.peekNextNodeId();
  }
  peekNextSegmentId(): SegmentId {
    return this.net.peekNextSegmentId();
  }
  layout(nid: NodeId): JunctionLayout | null {
    // 缓存的路口布局只留在模块级的复用缓存里，不留在路网上：规划时按旧布局算出的撤销判断也会用到它
    return plannedLayout(this, nid);
  }
}

const networkBases = new WeakMap<RoadNetwork, NetworkBase>();

/** 路网本身作为规划基座（同一个路网总是返回同一个对象）。 */
export function networkBase(net: RoadNetwork): PlanBase {
  let b = networkBases.get(net);
  if (!b) {
    b = new NetworkBase(net);
    networkBases.set(net, b);
  }
  return b;
}

/** 空间索引里路段包围盒的外扩量：右侧按附加车道满宽算，与左侧取大。 */
function indexPad(view: NetworkView, seg: ReadonlyRoadSegment): number {
  let aux = 0;
  for (const a of seg.auxLanes ?? []) aux += a.width;
  // 先读路段、后读横断面：复用缓存按读取顺序记横断面，顺序不同算出来的路口布局并不一样（看同一组顶层路段，见 planLayouts.ts）
  const cs = view.getCrossSection(seg.crossSectionId)!;
  return totalWidth(cs) / 2 + aux + 1;
}

class PendingBase implements PlanBase {
  private readonly view: OverlayView;
  private readonly removed = new Set<SegmentId>();
  /** 包围盒与基座索引里的不同：新增、修改过的路段，以及端点节点移动过的路段。 */
  private readonly dirty: SegmentId[];
  /** 布局可能与基座不同的节点：变更集涉及的节点和它们的相邻节点（退让上限取决于相邻节点的类型）。 */
  private readonly affected = new Set<NodeId>();
  private readonly layouts = new Map<NodeId, JunctionLayout | null>();
  private readonly nextNode: NodeId;
  private readonly nextSeg: SegmentId;

  constructor(
    private readonly base: PlanBase,
    cs: Changeset,
  ) {
    this.view = new OverlayView(base, cs);
    for (const s of cs.segments.removed) this.removed.add(s.id);
    const dirty = new Set<SegmentId>();
    for (const s of cs.segments.added) dirty.add(s.id);
    for (const m of cs.segments.modified) dirty.add(m.after.id);
    for (const m of cs.nodes.modified) {
      if (m.before.position.x === m.after.position.x && m.before.position.y === m.after.position.y) continue;
      for (const sid of m.after.segments) dirty.add(sid);
    }
    for (const sid of dirty) this.removed.delete(sid);
    this.dirty = [...dirty].filter((sid) => this.view.getSegment(sid)).sort((a, b) => a - b);

    const near = new Set<NodeId>();
    for (const n of cs.nodes.added) near.add(n.id);
    for (const n of cs.nodes.removed) near.add(n.id);
    for (const m of cs.nodes.modified) near.add(m.after.id);
    for (const s of [...cs.segments.added, ...cs.segments.removed, ...cs.segments.modified.flatMap((m) => [m.before, m.after])]) {
      near.add(s.start);
      near.add(s.end);
    }
    for (const nid of near) {
      this.affected.add(nid);
      const node = this.view.getNode(nid);
      if (!node) continue;
      for (const sid of node.segments) {
        const seg = this.view.getSegment(sid)!;
        this.affected.add(seg.start);
        this.affected.add(seg.end);
      }
    }

    let nextNode = base.peekNextNodeId();
    for (const n of cs.nodes.added) nextNode = Math.max(nextNode, n.id + 1);
    let nextSeg = base.peekNextSegmentId();
    for (const s of cs.segments.added) nextSeg = Math.max(nextSeg, s.id + 1);
    for (const id of cs.tempSegments ?? []) nextSeg = Math.max(nextSeg, id + 1);
    this.nextNode = nextNode;
    this.nextSeg = nextSeg;
  }

  getNode(id: NodeId) {
    return this.view.getNode(id);
  }
  getSegment(id: SegmentId) {
    return this.view.getSegment(id);
  }
  getCrossSection(id: string) {
    return this.view.getCrossSection(id);
  }
  getCurve(id: SegmentId) {
    return this.view.getCurve(id);
  }
  get ground() {
    return this.view.ground;
  }
  get rules() {
    return this.view.rules;
  }

  querySegments(b: Bounds): SegmentId[] {
    const out = new Set<SegmentId>();
    const dirty = new Set(this.dirty);
    for (const sid of this.base.querySegments(b)) if (!this.removed.has(sid) && !dirty.has(sid)) out.add(sid);
    for (const sid of this.dirty) {
      const c = this.view.getCurve(sid)!.bounds;
      const h = indexPad(this.view, this.view.getSegment(sid)!);
      if (c.minX - h <= b.maxX && c.maxX + h >= b.minX && c.minY - h <= b.maxY && c.maxY + h >= b.minY) out.add(sid);
    }
    return [...out].sort((x, y) => x - y);
  }

  peekNextNodeId(): NodeId {
    return this.nextNode;
  }
  peekNextSegmentId(): SegmentId {
    return this.nextSeg;
  }

  layout(nid: NodeId): JunctionLayout | null {
    if (!this.affected.has(nid)) return this.base.layout(nid);
    let l = this.layouts.get(nid);
    if (l === undefined) {
      l = plannedLayout(this.view, nid);
      this.layouts.set(nid, l);
    }
    return l;
  }
}

/** 在基座上叠加一个尚未应用的变更集（正向），得到新的基座。 */
export function extendBase(base: PlanBase, cs: Changeset): PlanBase {
  return new PendingBase(base, cs);
}

/** 规划函数的参数：路网本身或已经叠加了变更集的基座。 */
export function toPlanBase(x: RoadNetwork | PlanBase): PlanBase {
  return 'layout' in x ? x : networkBase(x);
}

// ---------- 规划结果的校验 ----------

const fmt = (x: number, digits = 1) => x.toFixed(digits);
const deg = (rad: number) => (rad * 180) / Math.PI;

/** 不允许平面相交的道路：高速公路（全部控制出入）。快速路平交只给建议（advisesAgainstAtGrade）。 */
export function forbidsAtGrade(cs: CrossSection): boolean {
  return cs.roadClass === 'highway';
}

/** 平交时给建议的道路：快速路等级的横断面，包括单幅、双向的 expressway-6 和含快速路幅的组合横断面。 */
export function advisesAgainstAtGrade(cs: CrossSection): boolean {
  return cs.roadClass === 'expressway';
}

/** 节点的臂数（首尾都在这个节点上的路段算两条）。 */
function armCount(view: NetworkView, nid: NodeId): number {
  const node = view.getNode(nid);
  if (!node) return 0;
  let n = 0;
  for (const sid of node.segments) {
    const seg = view.getSegment(sid)!;
    if (seg.start === nid) n++;
    if (seg.end === nid) n++;
  }
  return n;
}

/** 分合流节点、分幅点：车道直通、不是平面路口，不受禁止平交和最小夹角的限制。 */
function passesThrough(kind: JunctionKind | undefined): boolean {
  return kind === 'merge' || kind === 'diverge' || kind === 'dual-split' || kind === 'ramp-fork';
}

/** 路段曲线的最大曲率对应的最小半径（米）；直线为 null。 */
function maxCurvatureOf(c: SampledCurve): number | null {
  return c.maxCurvature > 1e-9 ? 1 / c.maxCurvature : null;
}

/**
 * 新路的线形与规范对照：只提示、不拦（M5-P58 调查问题 5 定 (a)）。匝道横断面跳过，按自己的表在 planRamp 里查。
 * 平曲线长度按"首尾相接的连续弯道路段"累计：同一条弯道会被路口切开，双幅路每幅的弯道由多段曲线拼成，
 * 按单段判会把一条够长的弯道报成"低于极限值"。最小半径取这一串里最小的。segmentIds 按修路方向排列。
 */
export function urbanRunWarnings(view: NetworkView, segmentIds: readonly SegmentId[]): string[] {
  interface Run {
    radius: number;
    length: number;
    speed: number;
    /** 这一串还能往下接的端点。只有一段时两端都算：合成接缝后的路段方向可能与修路方向相反。 */
    ends: NodeId[];
  }
  const runs: Run[] = [];
  let last: Run | null = null;
  for (const sid of segmentIds) {
    const seg = view.getSegment(sid);
    const c = view.getCurve(sid);
    const cs = seg ? view.getCrossSection(seg.crossSectionId) : undefined;
    const radius = c ? maxCurvatureOf(c) : null;
    if (!seg || !c || !cs || cs.roadClass === 'ramp' || radius === null) {
      last = null;
      continue;
    }
    const speed = speedOf(view, seg);
    const joint: NodeId | undefined = last && last.speed === speed ? last.ends.find((n) => n === seg.start || n === seg.end) : undefined;
    if (last && joint !== undefined) {
      last.radius = Math.min(last.radius, radius);
      last.length += c.length;
      last.ends = [joint === seg.start ? seg.end : seg.start];
    } else {
      last = { radius, length: c.length, speed, ends: [seg.start, seg.end] };
      runs.push(last);
    }
  }
  return runs.flatMap((r) => urbanLineWarnings({ radius: r.radius, length: r.length, speedKmh: r.speed }));
}

/**
 * 快速路平交的检查：这次修改让节点的臂数增加到 ≥ 3、其中有高速公路或快速路、并且不是分合流节点或分幅点时，
 * 有高速公路返回错误（拒绝），只有快速路返回建议。
 * 只看臂数增加的节点，所以旧存档里已有的平交、只是换了路段编号的节点（切分）不报。
 */
export function expresswayAtGradeProblem(
  base: PlanBase,
  view: NetworkView,
  nodes: Iterable<NodeId>,
): { error: string | null; advice: string | null } {
  let advice: string | null = null;
  for (const nid of [...nodes].sort((a, b) => a - b)) {
    const after = armCount(view, nid);
    if (after < 3 || after <= armCount(base, nid)) continue;
    const node = view.getNode(nid)!;
    const sections = node.segments.map((sid) => view.getCrossSection(view.getSegment(sid)!.crossSectionId)!);
    const hasHighway = sections.some(forbidsAtGrade);
    if (!hasHighway && !sections.some(advisesAgainstAtGrade)) continue;
    if (passesThrough(nodeType(view, nid)?.kind)) continue;
    if (!hasHighway && isFreewayLink(sections.map((cs) => cs.roadClass))) continue;
    if (hasHighway) return { error: EXPRESSWAY_AT_GRADE_MESSAGE, advice: null };
    advice = EXPRESSWAY_AT_GRADE_ADVICE;
  }
  return { error: null, advice };
}

/** 路超出地图范围时的提示。 */
export const OUTSIDE_MAP_MESSAGE = `道路不能超出地图边界（地图范围 ±${MAP_HALF_SIZE / 1000} km）`;

/** 规划让一个节点按默认变成仅辅路时给玩家的提示。 */
export const SIDE_JOIN_DEFAULT_WARNING = '路口改为仅辅路，点路口可切换接法';

/**
 * 校验一个规划好的变更集，问题写进 errors、warnings。newSegmentIds 是这次新修的路段
 * （夹角检查只看与新路段有关的夹角，交角警告比较新旧两类臂）。
 * 检查：新节点不低于离地下限、隧道（tunnelRules.ts）、节点和新路段不出地图、新路段长度和坡度、高速公路禁止平交和快速路平交建议、夹角、路口放得下和形状、路面与路口的同层重叠和净空。
 * 发现错误就停止（后面的检查依赖前面的结果合法）。
 */
export function checkPlannedChange(
  base: PlanBase,
  changeset: Changeset,
  newSegmentIds: readonly SegmentId[],
  errors: string[],
  warnings: string[],
  /** 被拒原因是"离某个对象太近"时，把最近的一处冲突记在这里（见 PlanBlocker）。 */
  blockers?: PlanBlocker[],
): void {
  checkPlannedChangeInner(base, changeset, newSegmentIds, errors, warnings, blockers);
  if (blockers && blockers.length > 0) {
    const view = new OverlayView(base, changeset);
    for (let i = 0; i < blockers.length; i++) blockers[i] = withElevation(view, blockers[i]!);
  }
}

function checkPlannedChangeInner(
  base: PlanBase,
  changeset: Changeset,
  newSegmentIds: readonly SegmentId[],
  errors: string[],
  warnings: string[],
  blockers?: PlanBlocker[],
): void {
  // 新节点不能低于该处地面：端点在规划前已查过，这里兜住切分已有路段时在路段中间新建的节点
  for (const n of changeset.nodes.added) {
    const above = nodeHeightAboveGround(base, n);
    if (above < MIN_HEIGHT_ABOVE_GROUND - GROUND_TOLERANCE) {
      errors.push(`${tooDeepMessage('道路')}（离地 ${fmt(above)} m）`);
      return;
    }
  }
  // 路不能修出地图：新建、挪动的节点和新路段的曲线都要在图内（修路画到图外已在 planAddRoad 截在边界上）
  const moved = changeset.nodes.modified.filter((m) => m.after.position.x !== m.before.position.x || m.after.position.y !== m.before.position.y);
  for (const n of [...changeset.nodes.added, ...moved.map((m) => m.after)]) {
    if (!insideMap(n.position)) {
      errors.push(OUTSIDE_MAP_MESSAGE);
      return;
    }
  }
  let view = new OverlayView(base, changeset);
  for (const sid of newSegmentIds) {
    if (!view.getCurve(sid)!.points.every(insideMap)) {
      errors.push(OUTSIDE_MAP_MESSAGE);
      return;
    }
  }
  const newSegSet = new Set(newSegmentIds);
  // 隧道：同孔人行道的长度、接地点离路口；纵坡用哪本规范
  const tunnels = checkTunnels(view, newSegmentIds);
  if (tunnels.errors.length) {
    errors.push(...tunnels.errors);
    return;
  }
  warnings.push(...tunnels.warnings);
  for (const run of tunnels.runs) warnings.push(...portalWarnings(view, run));
  // 水上：路不能压在水里，桥底净空、隧道覆土、离岸线（waterRules.ts）
  const waterErrors = planWaterErrors(base, view, changeset, newSegmentIds);
  if (waterErrors.length) {
    errors.push(...waterErrors);
    return;
  }
  // 变更集里不是新修的贴地路段（被新路切开的旧路各段、挪动节点后改变的路段）：路面按各自的新长度重新平顺，路基高度和坡度要重新检查
  for (const sid of [...changeset.segments.added.map((x) => x.id), ...changeset.segments.modified.map((m) => m.after.id)]) {
    if (newSegSet.has(sid)) continue;
    // 原来就不合格的路段（旧存档）不因相邻编辑被拦
    const before = base.getSegment(sid);
    if (before && terrainSegmentErrors(base, before).length) continue;
    const terrainErrors = terrainSegmentErrors(view, view.getSegment(sid)!);
    if (terrainErrors.length) errors.push(...terrainErrors.map((e) => `切开或改动后的已有道路：${e}`));
  }
  if (errors.length) return;
  const urbanGrades: { grade: number; speedKmh: number; tunnel: boolean }[] = [];
  for (const sid of newSegmentIds) {
    const seg = view.getSegment(sid)!;
    const c = view.getCurve(sid)!;
    if (c.length < MIN_SEGMENT_LENGTH - 1e-3) errors.push(`路段太短（${fmt(c.length)} m，至少 ${MIN_SEGMENT_LENGTH} m）`);
    const terrainErrors = terrainSegmentErrors(view, seg);
    if (terrainErrors.length) {
      errors.push(...terrainErrors);
      continue;
    }
    const rise = view.getNode(seg.end)!.elevation - view.getNode(seg.start)!.elevation;
    // 贴地路段按平顺后路面上坡度最大的一处对照规范
    const terrainGrade = terrainMaxGrade(view, seg);
    const slope = terrainGrade ?? rise / c.length;
    const grade = Math.abs(slope);
    if (grade > GRADE_MAX) {
      // 往哪挪：高差不变时路段要拉长到多少，或两端高差减到多少；贴地路段的坡度是最陡一处，平均坡度的算法不适用
      const fix = terrainGrade !== null ? '' : `：两端高差 ${fmt(Math.abs(rise))} m，路段至少要 ${Math.ceil(Math.abs(rise) / GRADE_MAX)} m 长，或高差减到 ${fmt(Math.floor(c.length * GRADE_MAX * 10) / 10)} m 以内`;
      errors.push(`坡度过大（${fmt(grade * 100)}%，最大 ${GRADE_MAX * 100}%，超 ${fmt((grade - GRADE_MAX) * 100)} 个百分点）${fix}`);
    }
    else if (view.getCrossSection(seg.crossSectionId)?.roadClass === 'ramp') {
      // 匝道按 CJJ 152 表 5.3.3-1 或 JTG/T D21 表 8.3.1 逐段对照（rampCode.ts），由匝道规划给出；这里只留不分等级的粗提示
      if (grade > GRADE_WARN) warnings.push(`坡度较大（${fmt(grade * 100)}%，超过 ${GRADE_WARN * 100}%）`);
    } else {
      // 带方向的纵坡（上坡为正）：双向路段总有一个方向是上坡；单向路段只看行车方向，下坡不降速
      const cs = view.getCrossSection(seg.crossSectionId)!;
      const dirs = laneInfos(cs).filter((l) => isMotorUse(l.use));
      const forward = dirs.some((l) => l.direction === 'forward');
      const backward = dirs.some((l) => l.direction === 'backward');
      const signed = forward && backward ? grade : forward ? slope : -slope;
      urbanGrades.push({ grade: signed * 100, speedKmh: speedOf(view, seg), tunnel: tunnels.tunnelGrade.has(sid) });
    }
  }
  // 普通路每个路段单独对照 CJJ 37 表 6.3.1（隧道按 CJJ 221 表 5.2.2）；匝道在匝道规划里对照
  warnings.push(...urbanGradeWarnings(urbanGrades));
  // 新增、修改过的路段：重新算路面，端点节点要检查
  const changedSegs: RoadSegment[] = [...changeset.segments.added, ...changeset.segments.modified.map((m) => m.after)];
  const touched = new Set<NodeId>();
  for (const s of changedSegs) {
    touched.add(s.start);
    touched.add(s.end);
  }
  // 切换接法改变路口占地（完整路口比接入口开口大）：节点参与后面的布局和重叠检查
  for (const m of changeset.nodes.modified) {
    if (m.before.joinMode !== m.after.joinMode) touched.add(m.after.id);
  }
  // 设定保护（决策记录第 1 节）：臂没变的规划让一个没有 joinMode 的节点从平交变成仅辅路时，
  // 节点上有玩家设定就写 joinMode = 'full' 保持平交；没有设定就按默认变成仅辅路并提示可以切回。
  // 臂变了（接上新路、拆掉一条臂）由 carryJunctionSettings 清设定、按默认，不在这里保护。
  const modified = changeset.nodes.modified as Modification<RoadNode>[];
  const modifiedById = new Map(modified.map((m) => [m.after.id, m]));
  // 节点可能只是被改路段的一端、本身没有别的改动：要写字段时新加一条 modified
  const ensureNodeEntry = (nid: NodeId): Modification<RoadNode> | null => {
    const existing = modifiedById.get(nid);
    if (existing) return existing;
    const before = base.getNode(nid);
    if (!before) return null;
    const entry = { before: cloneNode(before as RoadNode), after: cloneNode(before as RoadNode) };
    modified.push(entry);
    modifiedById.set(nid, entry);
    return entry;
  };
  let protectedAny = false;
  let sideJoinChanged = false;
  for (const nid of touched) {
    const before = base.getNode(nid);
    const node = view.getNode(nid);
    if (!before || !node || before.joinMode) continue;
    if (before.segments.length !== node.segments.length) continue;
    // 先看规划后的布局：拖动的大部分节点不会变成接入口，不必再算一遍基础路网的布局
    if (!plannedLayout(view, nid)?.sideJoin) continue;
    if (base.layout(nid)?.sideJoin) continue;
    if (!hasJunctionSettings(node)) {
      sideJoinChanged = true;
      continue;
    }
    ensureNodeEntry(nid)!.after.joinMode = 'full';
    protectedAny = true;
  }
  if (protectedAny) view = new OverlayView(base, changeset);
  if (sideJoinChanged) warnings.push(SIDE_JOIN_DEFAULT_WARNING);
  // 两端节点上的竖曲线：半径、长度低于规范时提示（只警告，不拒绝）
  for (const nid of touched) warnings.push(...verticalCurveWarnings(view, nid), ...approachGradeWarnings(view, nid));
  const atGrade = expresswayAtGradeProblem(base, view, touched);
  if (atGrade.error) {
    errors.push(atGrade.error);
    return;
  }
  if (atGrade.advice) warnings.push(atGrade.advice);
  // 带偏移的变宽点（边缘对齐）上不能再接路：带偏移的一端只在变宽点（2 条臂）上合法
  for (const nid of touched) {
    if (isShiftedTransition(base, nid) && armCount(view, nid) > armCount(base, nid)) {
      errors.push('边缘对齐的变宽点上不能再接路（先改成中心对齐，或把接点挪开）');
      return;
    }
  }
  for (const nid of [...touched].sort((a, b) => a - b)) {
    const node = view.getNode(nid)!;
    const dirs: { dir: Vec2; isNew: boolean }[] = [];
    for (const sid of node.segments) {
      const seg = view.getSegment(sid)!;
      const c = view.getCurve(sid)!;
      const isNew = newSegSet.has(sid);
      if (seg.start === nid) dirs.push({ dir: tangentAt(c, 0), isNew });
      if (seg.end === nid) dirs.push({ dir: negate(tangentAt(c, 1)), isNew });
    }
    let minAngle = Infinity;
    for (let i = 0; i < dirs.length; i++) {
      for (let j = i + 1; j < dirs.length; j++) {
        if (!dirs[i]!.isNew && !dirs[j]!.isNew) continue;
        const a = Math.abs(signedAngle(dirs[i]!.dir, dirs[j]!.dir));
        minAngle = Math.min(minAngle, a);
      }
    }
    if (minAngle < MIN_ANGLE) {
      // 分合流节点的匝道与主线、分幅点的两幅与双向路近乎平行，不受最小夹角限制
      if (!passesThrough(nodeType(view, nid)?.kind)) {
        errors.push(`与已有道路夹角太小（${fmt(deg(minAngle))}°，至少 ${fmt(deg(MIN_ANGLE), 0)}°，还差 ${fmt(deg(MIN_ANGLE - minAngle))}°）`);
      }
    }
  }
  if (errors.length) return;
  // 规划没有处理的进口道展宽（例如修匝道接到路口上）：不合法时拒绝
  const approach = approachFixes(view, touched);
  if (approach.warnings.length) {
    errors.push(...approach.warnings.map((w) => w.replace('已取消', '放不下')));
    return;
  }
  // 路口放得下、形状合法（退让没被截断、多边形不自相交）
  const layouts = new Map<NodeId, JunctionLayout>();
  for (const nid of [...touched].sort((a, b) => a - b)) {
    const layout = plannedLayout(view, nid);
    if (layout) layouts.set(nid, layout);
    // 车道数步长只报这次修改新接成的：旧存档里已有的变宽点不挡在它旁边做的无关修改
    const step = layout ? laneStepProblem(layout) : null;
    const stepBefore = step ? base.layout(nid) : null;
    const problem = layout ? (junctionShapeProblem(layout) ?? (step && !(stepBefore && laneStepProblem(stepBefore) === step) ? step : null)) : null;
    if (problem) {
      errors.push(problem);
      noteCutback(blockers, layout, problem);
      return;
    }
    // 隧道里只能分流、合流，不能有平面路口（三条臂以上的普通路口）
    if (junctionInTunnel(view, nid)) {
      errors.push(TUNNEL_JUNCTION_MESSAGE);
      return;
    }
  }
  // 辅路接入口：条件不再满足（换了横断面、拖到交角不够的地方）时清掉 joinMode（'full' 表示平交），
  // 原来是接入口的还要清掉按接入口设的玩家设定并提示。
  // 只看 sideJoinSite 的条件，开口放不下（退让超过上限）不算失效：那只是暂时画成完整路口，路段拉长后还能恢复接入口。
  // 节点可能只是被改路段的一端、本身没有别的改动，清掉 joinMode 后要新加一条 modified
  let cleared = false;
  for (const nid of touched) {
    const node = view.getNode(nid);
    if (!node || (!node.joinMode && !hasJunctionSettings(node))) continue;
    // 上面已经算过这个节点的布局，直接用它算过的臂
    const layout = layouts.get(nid);
    if ((layout ? sideJoinSite(view, node, layout.arms) : sideJoinAt(view, nid)) !== null) continue;
    // base 的布局按当时的 joinMode 算过：有 sideJoin 就是当时显示成接入口
    const wasSide = base.layout(nid)?.sideJoin != null;
    if (!wasSide && !node.joinMode) continue;
    // 接法真的变了才按完整路口重排查一次；它放不下时拒绝这次规划，不留重叠的路口
    const problem = wasSide && layout ? junctionShapeProblem(layout) : null;
    if (problem) {
      const before = base.layout(nid);
      if (!before || junctionShapeProblem(before) !== problem) {
        errors.push(problem);
        noteCutback(blockers, layout, problem);
        return;
      }
    }
    const entry = ensureNodeEntry(nid);
    if (!entry) continue;
    delete entry.after.joinMode;
    if (!wasSide) continue;
    // 接法变了，原来按接入口设的车道连接、控制、掉头、人行横道和新接法对不上，同圆盘切换
    const reset = resetJunctionSettings(entry.after);
    warnings.push(
      reset
        ? '路口的辅路接入口已取消：横路接主辅路的条件不再满足，车道连接、信号与让行、掉头、人行横道设定已恢复默认'
        : '路口的辅路接入口已取消：横路接主辅路的条件不再满足',
    );
    cleared = true;
  }
  if (cleared) view = new OverlayView(base, changeset);
  // 节点类型或折角变了（例如延续节点接上新路成了路口），关联路段另一端路口的退让上限跟着变，
  // 与几何缓存的增量重算范围一致。这些路口自身的臂没变，类型不会再变，只需要一轮。
  // 只报这次修改新产生的问题：删路后可能留下已经截断或退化的路口，不应挡住无关的修路。
  // 类型没变时另一端的变宽点也要查：它的渐变段可用长度看这个路口的实际退让（junctionLayout.ts 的 transitionAvailable）
  const farNodes = new Set<NodeId>();
  for (const nid of touched) {
    const sameType = sameNodeType(nodeType(base, nid), nodeType(view, nid));
    for (const sid of view.getNode(nid)!.segments) {
      const seg = view.getSegment(sid)!;
      const far = seg.start === nid ? seg.end : seg.start;
      if (touched.has(far)) continue;
      if (!sameType || nodeType(view, far)?.kind === 'transition') farNodes.add(far);
    }
  }
  for (const nid of [...farNodes].sort((a, b) => a - b)) {
    const layout = plannedLayout(view, nid);
    if (!layout) continue;
    layouts.set(nid, layout);
    const problem = junctionShapeProblem(layout);
    if (!problem) continue;
    const before = base.layout(nid);
    if (before && junctionShapeProblem(before) === problem) continue;
    errors.push(problem);
    noteCutback(blockers, layout, problem);
    return;
  }
  // 辅路接入口：与相邻路口、同侧进出口太近只建议（sideJoinRules.ts）
  const joinNodes = new Set<NodeId>(changeset.nodes.added.map((n) => n.id));
  for (const m of changeset.nodes.modified) {
    if (m.before.position.x !== m.after.position.x || m.before.position.y !== m.after.position.y || m.before.segments.length !== m.after.segments.length) joinNodes.add(m.after.id);
  }
  for (const nid of [...touched].sort((a, b) => a - b)) {
    const before = base.layout(nid)?.sideJoin ?? null;
    const after = layouts.get(nid)?.sideJoin ?? null;
    if (!joinNodes.has(nid) && (before === null) === (after === null)) continue;
    warnings.push(...sideJoinSpacingWarnings(view, nid));
  }
  const layoutChanged = new Set([...touched, ...farNodes]);
  // 新路的路面不能与不共享节点的其他道路重叠（平行贴得太近、端点戳进别的路面等）
  // 需要检查的路段：新增、修改过的路段，以及关联到受影响节点的路段（含竖曲线跟着变的相邻路段）
  // （节点的退让变了，路面高程剖面跟着变，原来够的净空可能不够了）
  const stale = new Set<SegmentId>(changeset.segments.removed.map((s) => s.id));
  for (const s of changedSegs) stale.add(s.id);
  const checkSet = new Set<SegmentId>(changedSegs.map((s) => s.id));
  for (const nid of layoutChanged) {
    for (const sid of view.getNode(nid)!.segments) {
      const seg = view.getSegment(sid)!;
      checkSet.add(sid);
      // 节点的退让变了，它另一端的 2 臂延续节点的竖曲线长度跟着变，那个节点另一侧的路段也要查
      const farNode = view.getNode(seg.start === nid ? seg.end : seg.start)!;
      if (farNode.segments.length === 2) for (const o of farNode.segments) checkSet.add(o);
    }
  }
  // 新增、修改过的路段不在基座的空间索引里（或者索引里的包围盒过期了），按"包围盒外扩路宽"单独筛选
  const changedBoxes = changedSegs.map((sg) => {
    const b = view.getCurve(sg.id)!.bounds;
    const h = indexPad(view, sg);
    return { id: sg.id, minX: b.minX - h, minY: b.minY - h, maxX: b.maxX + h, maxY: b.maxY + h };
  });
  const inBox = (b: Bounds): SegmentId[] => {
    const out = new Set<SegmentId>();
    for (const a of changedBoxes) {
      if (a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY) out.add(a.id);
    }
    for (const o of base.querySegments(b)) if (!stale.has(o)) out.add(o);
    return [...out].sort((x, y) => x - y);
  };
  const neighbours = (sid: SegmentId): SegmentId[] => {
    const c = view.getCurve(sid)!;
    const h = indexPad(view, view.getSegment(sid)!);
    const b = c.bounds;
    return inBox({ minX: b.minX - h, minY: b.minY - h, maxX: b.maxX + h, maxY: b.maxY + h }).filter((o) => o !== sid);
  };
  const ctx = new SurfaceContext(view, layouts, base, layoutChanged);
  const others = new Set<SegmentId>();
  const checkedPairs = new Set<string>();
  for (const sid of [...checkSet].sort((a, b) => a - b)) {
    for (const oid of neighbours(sid)) {
      if (newSegSet.has(sid)) others.add(oid);
      const key = sid < oid ? `${sid}:${oid}` : `${oid}:${sid}`;
      if (checkedPairs.has(key)) continue;
      checkedPairs.add(key);
      const clash = surfaceConflict(ctx, sid, oid);
      if (clash) {
        if ((globalThis as any).__planDebug) console.log('clash', sid, oid, clash.kind, 'dz', 'dz' in clash ? clash.dz.toFixed(3) : '-');
        errors.push(clash.kind === 'trench' ? TRENCH_OVERLAP_MESSAGE : conflictMessage(clash.dz, '道路'));
        blockers?.push(segmentBlocker(clash, sid, oid, newSegSet));
        return;
      }
    }
  }
  // 路口多边形（尤其是外侧圆角）会略微超出路面带：新路口 vs 旁边的路段、旁边的路口 vs 新路段
  const jclash = junctionConflict(ctx, touched, [...checkSet].sort((a, b) => a - b), others, inBox, newSegSet);
  if (jclash !== null) {
    errors.push(conflictMessage(jclash.dz, '路口'));
    blockers?.push(jclash.blocker);
    return;
  }
  // 附近高架的桥墩挪不开、门式墩也跨不过去：只警告，不拒绝（docs/modules/road-planning.md"校验"第 8 条）
  const lost = newMissingPiers(planPierWorld(base), planPierWorld(extendBase(base, changeset)), changeset);
  if (lost > 0) warnings.push(`桥墩无处落地（${lost} 处）`);
}

/** 路口放不下：退让被截断时记下要加长多少、往哪挪；形状退化（没有退让被截断）这类算不出差值的，只圈出路口并写原因。 */
function noteCutback(blockers: PlanBlocker[] | undefined, layout: JunctionLayout | null | undefined, problem: string): void {
  if (!blockers || !layout) return;
  const b = cutbackBlocker(layout) ?? shapeBlocker(layout, problem);
  blockers.push(b);
}

/** 路面带外扩的余量：两条同层道路之间至少留出这么宽的空隙，也覆盖路口圆角略微超出路面带的部分。 */
export const BAND_MARGIN = 0.5;

/** 路段的路面宽度：左右外缘到中心线的距离沿路变化（附加车道渐变）。 */
class SegmentBand {
  readonly profile: SegmentProfile;
  readonly length: number;
  /** 左右外缘的最大值（包围盒筛选用）。 */
  readonly maxLeft: number;
  readonly maxRight: number;
  /** 渐变段的分界弧长：外缘宽度在这些点之间线性变化。 */
  private readonly breaks: number[] = [];
  /** 两侧最外元素是不是护栏。 */
  readonly leftBarrier: boolean;
  readonly rightBarrier: boolean;

  constructor(
    view: NetworkView,
    readonly segment: ReadonlyRoadSegment,
    curve: SampledCurve,
  ) {
    this.profile = segmentProfile(view, segment);
    this.length = curve.length;
    const half = totalWidth(this.profile.base) / 2;
    let aux = 0;
    for (const a of segment.auxLanes ?? []) {
      aux += a.width;
      if (a.startTaper) this.breaks.push(a.startTaper);
      if (a.endTaper) this.breaks.push(curve.length - a.endTaper);
    }
    const onLeft = auxOnLeft(segment);
    this.maxLeft = onLeft ? half + aux : half;
    this.maxRight = onLeft ? half : half + aux;
    const els = this.profile.elements;
    this.leftBarrier = isBarrier(els[0]);
    this.rightBarrier = isBarrier(els[els.length - 1]);
  }

  /** 弧长区间 [s0, s1] 内左右外缘的最大值。 */
  extentsOver(s0: number, s1: number): { left: number; right: number } {
    if (!this.segment.auxLanes?.length) return { left: this.maxLeft, right: this.maxRight };
    let left = 0;
    let right = 0;
    for (const s of [s0, s1, ...this.breaks.filter((b) => b > s0 && b < s1)]) {
      const e = sideExtentsAt(this.profile, this.segment, s, this.length);
      left = Math.max(left, e.left);
      right = Math.max(right, e.right);
    }
    return { left, right };
  }
}

function isBarrier(e: CrossSectionElement | undefined): boolean {
  return e !== undefined && e.kind === 'median' && e.style === 'barrier';
}

/** 路面重叠的两种：同层靠得太近（高差小于净空）、地面道路压在主路下穿的敞开槽上方。 */
type SurfaceClash =
  | { readonly kind: 'clearance'; readonly dz: number; readonly quadA: readonly Vec2[]; readonly quadB: readonly Vec2[]; readonly dirA: Vec2; readonly dirB: Vec2; readonly overlap: readonly Vec2[] }
  | { readonly kind: 'trench'; readonly at: Vec2 };

/** 主路下穿链路的敞开槽上方修地面道路、路口、路段人行横道或掉头开口时的拒绝说明（决策记录"主路下穿暗埋段盖住路口和掉头段"）。 */
export const TRENCH_OVERLAP_MESSAGE = '与主路下穿的敞开槽重叠（槽上方不能修地面道路、路口、路段人行横道或掉头开口）';

/**
 * 两条路段的路面（中心线左右各到外缘）是否在同一层上重叠。
 * 路面近似为中心线的等距带（左右宽度可以不同），所以"带的四边形相交"就是重叠；在路段端点附近偏保守。
 * 共享节点时，节点附近（退让 + 两个外缘宽度以内）由路口退让保证不重叠，只检查更远处
 * （例如两条路从同一个路口出发，走远后又贴到一起）。
 * 主路下穿链路的敞开槽上方只要压着地面道路、又不在分隔带里，不管净空多少都算重叠。
 * 红线贴合不算重叠：重叠深度 ≤ 2 × BAND_MARGIN + GUARDRAIL_TOUCH_TOLERANCE，并且接触一侧两条路的最外元素都是护栏
 * （双幅快速路两幅贴合），或者两小段方向夹角不超过 PARALLEL_TOUCH_ANGLE（平行路贴合，外侧是人行道、绿化带等）。
 */
function surfaceConflict(ctx: SurfaceContext, aId: SegmentId, bId: SegmentId): SurfaceClash | null {
  const view = ctx.view;
  if (aId === bId) return null;
  const a = view.getSegment(aId);
  const b = view.getSegment(bId);
  if (!a || !b) return null;
  const ca = view.getCurve(aId)!;
  const cb = view.getCurve(bId)!;
  const bandA = new SegmentBand(view, a, ca);
  const bandB = new SegmentBand(view, b, cb);
  const ha = Math.max(bandA.maxLeft, bandA.maxRight);
  const hb = Math.max(bandB.maxLeft, bandB.maxRight);
  const limit = ha + hb + 2 * BAND_MARGIN;
  const ba = ca.bounds;
  const bb = cb.bounds;
  if (ba.minX - limit > bb.maxX || bb.minX - limit > ba.maxX || ba.minY - limit > bb.maxY || bb.minY - limit > ba.maxY) return null;
  // 主幅从这条辅路组合路段的中间分隔带（或挖开的槽）里穿过：同一个下穿结构，路面带重合不算两段道路重叠
  if (isMainCrossPair(view, aId, bId)) return null;
  // 共享节点附近的排除区间：[0, exStart) 和 (L - exEnd, L]
  let aStartEx = -1;
  let aEndEx = -1;
  let bStartEx = -1;
  let bEndEx = -1;
  for (const n of [a.start, a.end]) {
    if (n !== b.start && n !== b.end) continue;
    const layout = ctx.layoutOf(n);
    // 分合流节点退让为 0，三角区一侧的主线臂和匝道臂在三角区范围内本来就贴在一起，排除到三角区末端
    const cutOf = (sid: SegmentId, end: 'start' | 'end') => {
      const i = layout ? layout.arms.findIndex((x) => x.segmentId === sid && x.end === end) : -1;
      if (i < 0) return 0;
      const gore = layout!.gore;
      if (gore && i === gore.mainArm) return gore.mainClip;
      if (gore && i === gore.rampArm) return gore.rampClip;
      return layout!.cuts[i]!.cutback;
    };
    const ex = (sid: SegmentId, end: 'start' | 'end') => cutOf(sid, end) + ha + hb;
    if (a.start === n) aStartEx = Math.max(aStartEx, ex(aId, 'start'));
    if (a.end === n) aEndEx = Math.max(aEndEx, ex(aId, 'end'));
    if (b.start === n) bStartEx = Math.max(bStartEx, ex(bId, 'start'));
    if (b.end === n) bEndEx = Math.max(bEndEx, ex(bId, 'end'));
  }
  const excluded = (st: readonly number[], i: number, L: number, ex0: number, ex1: number) =>
    st[i + 1]! <= ex0 || st[i]! >= L - ex1;
  const pa = ca.points;
  const pb = cb.points;
  const za = (i: number) => ctx.surfaceZ(aId, ca.stations[i]!);
  const zb = (j: number) => ctx.surfaceZ(bId, cb.stations[j]!);
  /** 点落在路段 sid 的主路下穿敞开槽上方：在可盖范围外、路面离地低于地面带。 */
  const overOpenTrench = (sid: SegmentId, curve: SampledCurve, p: Vec2): boolean => {
    const cover = ctx.trenchOf(sid);
    if (cover === null) return false;
    const pr = projectOnPolyline(curve.points, curve.stations, p);
    if (cover.some(([x, y]) => pr.s >= x - 1e-6 && pr.s <= y + 1e-6)) return false;
    return ctx.surfaceZ(sid, pr.s) - view.ground.heightAt(p.x, p.y) < -GROUND_BAND;
  };
  /** 点处的路面在地面带以内（地面道路、路口；上跨的桥不算）。 */
  const atGround = (sid: SegmentId, curve: SampledCurve, p: Vec2): boolean => {
    const pr = projectOnPolyline(curve.points, curve.stations, p);
    return Math.abs(ctx.surfaceZ(sid, pr.s) - view.ground.heightAt(p.x, p.y)) <= GROUND_BAND;
  };
  /** 点在该路段暗埋段的盖板顶下：在可盖范围里、路面离地深于 COVER_MIN_DEPTH。 */
  const underCover = (sid: SegmentId, curve: SampledCurve, p: Vec2): boolean => {
    const cover = ctx.trenchOf(sid);
    if (cover === null) return false;
    const pr = projectOnPolyline(curve.points, curve.stations, p);
    // 路面带比可盖范围宽出 BAND_MARGIN，端点落在洞口外一点点也算在顶板上；那里在坡上，比洞口浅最多 0.1 m
    if (!cover.some(([x, y]) => pr.s >= x - BAND_MARGIN && pr.s <= y + BAND_MARGIN)) return false;
    return ctx.surfaceZ(sid, pr.s) - view.ground.heightAt(p.x, p.y) <= -COVER_MIN_DEPTH + 0.1;
  };
  let result: SurfaceClash | null = null;
  const quadsA = new Map<number, Vec2[]>();
  const quadsB = new Map<number, Vec2[]>();
  forEachNearSegmentPair(chunkBoxes(pa, limit / 2), chunkBoxes(pb, limit / 2), (i, j) => {
    if (excluded(ca.stations, i, ca.length, aStartEx, aEndEx)) return;
    if (excluded(cb.stations, j, cb.length, bStartEx, bEndEx)) return;
    const a0 = pa[i]!;
    const a1 = pa[i + 1]!;
    const b0 = pb[j]!;
    const b1 = pb[j + 1]!;
    const gap = segmentDistance(a0, a1, b0, b1);
    if (gap >= limit) return;
    // 两条路这一小段的路面带（凸四边形）求交；高程在交集内是仿射的，极值在顶点上
    const extA = bandA.extentsOver(ca.stations[i]!, ca.stations[i + 1]!);
    const extB = bandB.extentsOver(cb.stations[j]!, cb.stations[j + 1]!);
    let quadA = quadsA.get(i);
    if (!quadA) {
      quadA = bandQuad(a0, a1, extA.left + BAND_MARGIN, extA.right + BAND_MARGIN);
      quadsA.set(i, quadA);
    }
    let quadB = quadsB.get(j);
    if (!quadB) {
      quadB = bandQuad(b0, b1, extB.left + BAND_MARGIN, extB.right + BAND_MARGIN);
      quadsB.set(j, quadB);
    }
    const overlap = clipConvex(quadA, quadB);
    if (overlap.length < 3) return;
    if (edgeTouch(a0, a1, b0, b1, gap, extA, extB, bandA, bandB)) return;
    if (insideMedian(a0, a1, b0, b1, bandA, extB) || insideMedian(b0, b1, a0, a1, bandB, extA)) return;
    const za0 = za(i);
    const za1 = za(i + 1);
    const zb0 = zb(j);
    const zb1 = zb(j + 1);
    for (const v of overlap) {
      const zA = za0 + (za1 - za0) * segmentParam(a0, a1, v);
      const zB = zb0 + (zb1 - zb0) * segmentParam(b0, b1, v);
      // 暗埋段盖板顶上的地面道路（被下穿路口面、辅路组合路段）：顶板上方没有要净空的对象，不算重叠
      if ((underCover(aId, ca, v) && atGround(bId, cb, v)) || (underCover(bId, cb, v) && atGround(aId, ca, v))) continue;
      // 同一层才算重叠：高差够净空的是立体交叉
      if (Math.abs(zA - zB) < MIN_CLEARANCE) {
        result = { kind: 'clearance', dz: Math.abs(zA - zB), quadA, quadB, dirA: sub(a1, a0), dirB: sub(b1, b0), overlap };
        return true;
      }
      // 主路下穿的敞开槽上方：深度够也没有暗埋段顶，地面道路、路口、路段人行横道、掉头开口压在上面就是重叠
      if ((overOpenTrench(aId, ca, v) && atGround(bId, cb, v)) || (overOpenTrench(bId, cb, v) && atGround(aId, ca, v))) {
        result = { kind: 'trench', at: v };
        return true;
      }
    }
    return;
  });
  return result;
}

/**
 * 两小段路面是否只是红线贴合：b 在 a 的哪一侧、a 在 b 的哪一侧决定接触的两侧，重叠深度（两侧外缘宽度 + 2 × 余量 − 中心线距离）
 * 不超过 2 × 余量 + 容差，并且两侧最外元素都是护栏或两小段方向夹角不超过 PARALLEL_TOUCH_ANGLE。
 * 中心线相交（距离为 0）时深度就是两侧宽度之和，不会豁免。
 */
function edgeTouch(
  a0: Vec2,
  a1: Vec2,
  b0: Vec2,
  b1: Vec2,
  gap: number,
  extA: { left: number; right: number },
  extB: { left: number; right: number },
  bandA: SegmentBand,
  bandB: SegmentBand,
): boolean {
  const ma = { x: (a0.x + a1.x) / 2, y: (a0.y + a1.y) / 2 };
  const mb = { x: (b0.x + b1.x) / 2, y: (b0.y + b1.y) / 2 };
  // 叉积 > 0：对方在左侧
  const bOnLeftOfA = (a1.x - a0.x) * (mb.y - a0.y) - (a1.y - a0.y) * (mb.x - a0.x) > 0;
  const aOnLeftOfB = (b1.x - b0.x) * (ma.y - b0.y) - (b1.y - b0.y) * (ma.x - b0.x) > 0;
  const sideA = bOnLeftOfA ? extA.left : extA.right;
  const sideB = aOnLeftOfB ? extB.left : extB.right;
  const depth = sideA + sideB + 2 * BAND_MARGIN - gap;
  if (depth > 2 * BAND_MARGIN + GUARDRAIL_TOUCH_TOLERANCE) return false;
  const barrierA = bOnLeftOfA ? bandA.leftBarrier : bandA.rightBarrier;
  const barrierB = aOnLeftOfB ? bandB.leftBarrier : bandB.rightBarrier;
  return (barrierA && barrierB) || nearlyParallel(sub(a1, a0), sub(b1, b0), PARALLEL_TOUCH_ANGLE);
}


/**
 * 小段 b 的路面是否整个落在路段 a 的一条中间分隔带里：主路单独下穿、上跨时，主幅从两侧辅路合成的组合路段中间穿过，
 * 主幅在分隔带的位置上，不算重叠（docs/modules/road-planning-combine-main-cross.md）。
 */
function insideMedian(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2, bandA: SegmentBand, extB: { left: number; right: number }): boolean {
  const dir = sub(a1, a0);
  const len = Math.hypot(dir.x, dir.y);
  if (len === 0) return false;
  // 右为正的横向位置
  const lateral = (p: Vec2) => -(dir.x * (p.y - a0.y) - dir.y * (p.x - a0.x)) / len;
  const same = dir.x * (b1.x - b0.x) + dir.y * (b1.y - b0.y) >= 0;
  const lo = Math.min(lateral(b0), lateral(b1)) - (same ? extB.left : extB.right);
  const hi = Math.max(lateral(b0), lateral(b1)) + (same ? extB.right : extB.left);
  return bandA.profile.spans.some((sp) => sp.element.kind === 'median' && sp.left <= lo + 1e-6 && sp.right >= hi - 1e-6);
}

/**
 * 路口轮廓与不关联它的路段的路面是否在同一层上重叠。
 * 检查两类：受影响的路口 vs 附近所有路段；附近已有路口 vs 新路段。
 */
function junctionConflict(
  ctx: SurfaceContext,
  touched: ReadonlySet<NodeId>,
  changedSegs: readonly SegmentId[],
  others: ReadonlySet<SegmentId>,
  inBox: (b: Bounds) => SegmentId[],
  newSegs: ReadonlySet<SegmentId>,
): { dz: number; blocker: PlanBlocker } | null {
  const view = ctx.view;
  const check = (nid: NodeId, segsOrAll: readonly SegmentId[] | null): { dz: number; blocker: PlanBlocker } | null => {
    const node = view.getNode(nid);
    if (!node || node.segments.length < 2) return null;
    const layout = ctx.layoutOf(nid);
    if (!layout || layout.kind !== 'junction') return null;
    const shapes = junctionOutlineShapes(layout);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const sh of shapes) {
      for (const p of sh) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    }
    const segs = segsOrAll ?? inBox({ minX, minY, maxX, maxY });
    for (const sid of segs) {
      const seg = view.getSegment(sid);
      if (!seg || seg.start === nid || seg.end === nid) continue;
      const c = view.getCurve(sid)!;
      const band = new SegmentBand(view, seg, c);
      const h = Math.max(band.maxLeft, band.maxRight) + BAND_MARGIN;
      const b = c.bounds;
      if (b.minX - h > maxX || b.maxX + h < minX || b.minY - h > maxY || b.maxY + h < minY) continue;
      const pts = c.points;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a0 = pts[i]!;
        const a1 = pts[i + 1]!;
        if (Math.max(a0.x, a1.x) + h < minX || Math.min(a0.x, a1.x) - h > maxX) continue;
        if (Math.max(a0.y, a1.y) + h < minY || Math.min(a0.y, a1.y) - h > maxY) continue;
        const z0 = ctx.surfaceZ(sid, c.stations[i]!);
        const z1 = ctx.surfaceZ(sid, c.stations[i + 1]!);
        // 四边形内高程在 [z0, z1] 之间变化，取最接近路口高程的值（偏保守）
        const zNear = Math.min(Math.max(node.elevation, Math.min(z0, z1)), Math.max(z0, z1));
        if (Math.abs(zNear - node.elevation) >= MIN_CLEARANCE) continue;
        const ext = band.extentsOver(c.stations[i]!, c.stations[i + 1]!);
        const quad = bandQuad(a0, a1, ext.left + BAND_MARGIN, ext.right + BAND_MARGIN);
        const hit = shapes.find((sh) => polygonsOverlap(quad, sh));
        if (hit) {
          const dz = Math.abs(zNear - node.elevation);
          return { dz, blocker: junctionClashBlocker(node.position, node.id, sid, quad, hit, shapes, dz, newSegs.has(sid), sub(a1, a0)) };
        }
      }
    }
    return null;
  };
  // 受影响的路口 vs 它附近的所有路段
  for (const nid of [...touched].sort((a, b) => a - b)) {
    const hit = check(nid, null);
    if (hit !== null) return hit;
  }
  // 新路段附近的已有路口
  const nearby = new Set<NodeId>();
  for (const sid of others) {
    const seg = view.getSegment(sid);
    if (!seg) continue;
    if (!touched.has(seg.start)) nearby.add(seg.start);
    if (!touched.has(seg.end)) nearby.add(seg.end);
  }
  for (const nid of [...nearby].sort((a, b) => a - b)) {
    const hit = check(nid, changedSegs);
    if (hit !== null) return hit;
  }
  return null;
}

function overlapBox(poly: readonly Vec2[]): { cx: number; cy: number; r: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, r: Math.hypot(maxX - minX, maxY - minY) / 2 };
}

/** 两条路段路面重叠：圈出被撞的那一条（不是新修、被拖动的一方），能算出挪多远的写差值和方向。 */
function segmentBlocker(clash: SurfaceClash, sid: SegmentId, oid: SegmentId, newSegs: ReadonlySet<SegmentId>): PlanBlocker {
  // sid 是新修的一方就挪 sid，否则挪 oid；两边都不是新修的（路口退让变了牵连的旧路）按 sid 算
  const moverIsA = newSegs.has(sid) || !newSegs.has(oid);
  const fixedId = moverIsA ? oid : sid;
  const object = { kind: 'segment', id: fixedId } as const;
  if (clash.kind === 'trench') return markBlocker(object, clash.at, 6, TRENCH_OVERLAP_MESSAGE);
  const box = overlapBox(clash.overlap);
  const radius = Math.max(6, box.r + 3);
  const at = { x: box.cx, y: box.cy };
  if (clash.dz >= AT_GRADE_MAX_DZ) return markBlocker(object, at, radius, conflictMessage(clash.dz, '道路'));
  const axes = [normalOf(clash.dirA), normalOf(clash.dirB)].filter((n): n is Vec2 => n !== null);
  const sep = moverIsA ? separation(clash.quadA, clash.quadB, axes) : separation(clash.quadB, clash.quadA, axes);
  if (!sep) return markBlocker(object, at, radius, conflictMessage(clash.dz, '道路'));
  return overlapBlocker(object, '道路', clash.overlap, sep, radius);
}

/**
 * 路口轮廓与路段路面重叠。路段是新修的一方时路口是被撞的对象（圈路口），否则路段是被撞的对象（圈重叠处）。
 */
function junctionClashBlocker(
  junctionAt: Vec2,
  nodeId: NodeId,
  sid: SegmentId,
  quad: readonly Vec2[],
  shape: readonly Vec2[],
  shapes: readonly (readonly Vec2[])[],
  dz: number,
  segmentMoves: boolean,
  pieceDir: Vec2,
): PlanBlocker {
  const overlap = clipConvex(quad, convexHull([...shape]));
  const box = overlap.length >= 3 ? overlapBox(overlap) : overlapBox(quad);
  const at = { x: box.cx, y: box.cy };
  let reach = 0;
  for (const sh of shapes) for (const p of sh) reach = Math.max(reach, distance(p, junctionAt));
  const object = segmentMoves ? ({ kind: 'node', id: nodeId } as const) : ({ kind: 'segment', id: sid } as const);
  const position = segmentMoves ? junctionAt : at;
  const radius = segmentMoves ? Math.max(8, reach + 2) : Math.max(6, box.r + 3);
  const what = segmentMoves ? '路口' : '道路';
  if (dz >= AT_GRADE_MAX_DZ) return markBlocker(object, position, radius, conflictMessage(dz, '路口'));
  // 路段小段四边形只取垂直于路的轴；路口轮廓取凸包各边的轴
  const pieceAxis = normalOf(pieceDir);
  const axes = [...(pieceAxis ? [pieceAxis] : []), ...edgeNormals(shape)];
  const sep = segmentMoves ? separation(quad, shape, axes) : separation(shape, quad, axes);
  if (!sep) return markBlocker(object, position, radius, conflictMessage(dz, '路口'));
  return overlapBlocker(object, what, overlap, sep, radius, position);
}

function conflictMessage(dz: number, what: string): string {
  if (dz < AT_GRADE_MAX_DZ) return `与旁边的${what}靠得太近（路面会重叠）`;
  return `与旁边的${what}净空不足：${clearanceShortText(dz)}`;
}

/**
 * 规划校验时按需计算并缓存路口布局和路面高程剖面。
 * 路面高程用与几何层相同的剖面（裁剪区间内线性、路口内等于节点高程），净空检查才与实际路面一致。
 */
class SurfaceContext {
  private readonly profiles = new Map<SegmentId, (s: number) => number>();
  /** 主路下穿链路的可盖弧长区间（coverRanges.ts）；不是主路下穿链路的路段为 null。 */
  private readonly trenches = new Map<SegmentId, [number, number][] | null>();

  constructor(
    readonly view: NetworkView,
    private readonly layouts: Map<NodeId, JunctionLayout>,
    /** 布局没有受这次修改影响的节点用基座（路网）的布局。 */
    private readonly base: PlanBase,
    private readonly changed: ReadonlySet<NodeId>,
  ) {}

  trenchOf(sid: SegmentId): [number, number][] | null {
    let c = this.trenches.get(sid);
    if (c === undefined) {
      c = coverRanges(this.view, sid, plannedCutbackOf(this.view));
      this.trenches.set(sid, c);
    }
    return c;
  }

  layoutOf(nid: NodeId): JunctionLayout | null {
    let l = this.layouts.get(nid);
    if (!l) {
      // 基座（路网）上的旧布局也走 plannedLayout：同样带内容记下的复用缓存，不把按旧路段读出来的横断面留在路网上
      const c = this.changed.has(nid) ? plannedLayout(this.view, nid) : this.base.layout(nid);
      if (!c) return null;
      this.layouts.set(nid, c);
      l = c;
    }
    return l;
  }

  surfaceZ(sid: SegmentId, s: number): number {
    let f = this.profiles.get(sid);
    if (!f) {
      f = this.buildProfile(sid);
      this.profiles.set(sid, f);
    }
    return f(s);
  }

  private buildProfile(sid: SegmentId): (s: number) => number {
    return surfaceProfile(this.view, sid, (nid) => this.layoutOf(nid));
  }
}

/**
 * 路段的路面高程剖面（弧长 → 高程），与几何层相同：裁剪区间内线性、路口内等于节点高程，平坡段（SegmentEndCap.flat）按几何层的规则。
 * 净空检查和修路时的中心线重叠检查都用它。
 */
export function surfaceProfile(view: NetworkView, sid: SegmentId, layoutOf: (nid: NodeId) => JunctionLayout | null): (s: number) => number {
  const seg = view.getSegment(sid)!;
  const z0 = view.getNode(seg.start)!.elevation;
  const z1 = view.getNode(seg.end)!.elevation;
  const terrain = terrainOf(view, seg);
  if (terrain) {
    const L = view.getCurve(sid)!.length;
    const cut = (nid: NodeId, end: 'start' | 'end') => {
      const l = layoutOf(nid);
      return l ? endCapFor(l, sid, end).cutback : 0;
    };
    const s0 = cut(seg.start, 'start');
    const s1 = L - cut(seg.end, 'end');
    return (s) => terrainSurface(s, s0, s1, z0, z1, terrain.at);
  }
  const vertical = segmentVerticalCurves(view, seg);
  const curved = hasVerticalCurve(vertical);
  // 水平且两端没有竖曲线的路段不需要路口布局
  if (z0 === z1 && !curved) return () => z0;
  const L = view.getCurve(sid)!.length;
  const cap = (nid: NodeId, end: 'start' | 'end') => {
    const l = layoutOf(nid);
    return l ? endCapFor(l, sid, end) : FREE_END;
  };
  const a = cap(seg.start, 'start');
  const b = cap(seg.end, 'end');
  const flats = a.flat || b.flat ? { start: a.flat, end: b.flat, length: L } : undefined;
  if (!curved) return (s) => profileElevation(s, a.cutback, L - b.cutback, z0, z1, flats);
  return (s) => profileElevation(s, a.cutback, L - b.cutback, z0, z1, flats) + curvesOffsetAt(vertical, s, L);
}

/** 线段 a0a1 左侧宽 left、右侧宽 right 的矩形（逆时针）。 */
function bandQuad(a0: Vec2, a1: Vec2, left: number, right: number): Vec2[] {
  const dx = a1.x - a0.x;
  const dy = a1.y - a0.y;
  const len = Math.hypot(dx, dy) || 1;
  // 右侧单位法向 (d.y, -d.x)
  const nx = dy / len;
  const ny = -dx / len;
  return [
    { x: a0.x + nx * right, y: a0.y + ny * right },
    { x: a1.x + nx * right, y: a1.y + ny * right },
    { x: a1.x - nx * left, y: a1.y - ny * left },
    { x: a0.x - nx * left, y: a0.y - ny * left },
  ];
}

/** 点 v 投影到线段 a0a1 上的参数，夹到 [0, 1]。 */
function segmentParam(a0: Vec2, a1: Vec2, v: Vec2): number {
  const dx = a1.x - a0.x;
  const dy = a1.y - a0.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return 0;
  const t = ((v.x - a0.x) * dx + (v.y - a0.y) * dy) / l2;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

function segmentDistance(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): number {
  const hit = segmentIntersection(a0, a1, b0, b1);
  if (hit) return 0;
  return Math.min(
    distanceToSegment(a0, b0, b1),
    distanceToSegment(a1, b0, b1),
    distanceToSegment(b0, a0, a1),
    distanceToSegment(b1, a0, a1),
  );
}

/** 曲线在参数 t 处的单位切向；导数退化时用采样折线的首段或末段。 */
export function tangentAt(c: SampledCurve, t: number): Vec2 {
  const d = bezierDerivative(c.bezier, t);
  const len = Math.hypot(d.x, d.y);
  if (len > 1e-9) return { x: d.x / len, y: d.y / len };
  const p = c.points;
  const a = t < 0.5 ? p[0]! : p[p.length - 2]!;
  const b = t < 0.5 ? p[1]! : p[p.length - 1]!;
  const l = distance(a, b);
  return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
}

function negate(v: Vec2): Vec2 {
  return { x: -v.x, y: -v.y };
}

/**
 * 两条单幅快速路接成的变宽点，车道数相差不得大于 1（JTG D20-2017 第 11.4.1 条"相邻两路段一个方向的基本车道数变化不得大于 1"，
 * JTG/T D21-2014 第 5.8.1 条；公路规范，城市快速路参照）。只在规划时查，旧存档照常读。
 */
function laneStepProblem(layout: JunctionLayout): string | null {
  if (layout.kind !== 'transition' || layout.arms.length !== 2) return null;
  const [a, b] = layout.arms as [JunctionLayout['arms'][number], JunctionLayout['arms'][number]];
  if (!isSingleCarriageway(a.crossSection) || !isSingleCarriageway(b.crossSection)) return null;
  const count = (cs: CrossSection) => laneInfos(cs).filter((l) => isMotorUse(l.use)).length;
  const d = Math.abs(count(a.crossSection) - count(b.crossSection));
  if (d <= 1) return null;
  return `快速路相邻两段的车道数相差 ${d} 条，每次只能增减 1 条（参照公路规范 JTG D20 第 11.4.1 条），请中间接一段车道数居中的快速路`;
}
