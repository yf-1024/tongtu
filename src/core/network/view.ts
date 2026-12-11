import type { Ground } from '../ground';
import type { Vec2 } from '../math/types';
import type { CubicBezier } from '../math/bezier';
import { type SampledCurve, buildSampledCurve } from '../math/curve';
import type { Changeset } from '../commands/Changeset';
import { terrainSurface } from '../geometry/terrainProfile';
import { terrainOf } from './terrainSegment';
import { curvesOffsetAt, hasVerticalCurve, segmentVerticalCurves } from './verticalCurve';
import type { ApproachDegrade, CrosswalkEdit, CrossSection, JoinMode, JunctionControl, LaneLink, MidCrossing, NodeId, RoadNode, RoadSegment, SegmentId, SideOpening, StoredPedestrianLevel, TrafficRules, UturnMode, UturnOpening } from './types';
import { EMPTY_TRAFFIC_RULES } from './trafficSettings';

// 路网的只读视图。几何推导和规划校验都只依赖这个接口，
// 所以规划时可以把"路网 + 尚未应用的变更集"包装成视图，直接复用几何代码做校验。

export interface ReadonlyRoadNode {
  readonly id: NodeId;
  readonly position: Vec2;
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
}

export type ReadonlyRoadSegment = Readonly<RoadSegment>;

export interface NetworkView {
  getNode(id: NodeId): ReadonlyRoadNode | undefined;
  getSegment(id: SegmentId): ReadonlyRoadSegment | undefined;
  getCrossSection(id: string): CrossSection | undefined;
  /** 路段曲线（弧长参数化 + 采样），由实现方缓存。 */
  getCurve(id: SegmentId): SampledCurve | undefined;
  /** 地面高度。节点高程是绝对高度，离地高度 = 高程 − ground.heightAt(x, y)（见 src/core/ground.ts）。 */
  readonly ground: Ground;
  /** 批量规则（各等级默认限速、自动装灯门槛）；没有设定时是空对象。 */
  readonly rules: TrafficRules;
}

/**
 * 路段曲线。有 startShift / endShift 时端点从节点沿右法向移开：
 * p0 = 节点位置 + startShift × 右法向(单位化(c1 − 节点位置))，c1 与节点重合时依次改用 c2、终点节点位置求方向；
 * p3 = 节点位置 + endShift × 右法向(单位化(节点位置 − c2))，c2 与节点重合时依次改用 c1、起点节点位置。
 * 方向只用控制点和节点位置（不用移开后的端点），所以曲线只取决于路段和两端节点，
 * 曲线缓存、空间索引的失效规则与没有偏移时相同。
 * 曲线在端点的切向是 c1 − p0（不是 c1 − 节点位置）；要让匝道与主线相切，用 tangentControlPoint 求控制点。
 */
export function segmentBezier(view: NetworkView, seg: ReadonlyRoadSegment): CubicBezier {
  const a = view.getNode(seg.start);
  const b = view.getNode(seg.end);
  if (!a || !b) throw new Error(`路段 ${seg.id} 的端点节点不存在`);
  const p0 = seg.startShift ? shiftedEnd(a.position, [seg.c1, seg.c2, b.position], 1, seg.startShift) : a.position;
  const p3 = seg.endShift ? shiftedEnd(b.position, [seg.c2, seg.c1, a.position], -1, seg.endShift) : b.position;
  return { p0, p1: seg.c1, p2: seg.c2, p3 };
}

/**
 * 带偏移的端点：离节点 |shift|，且"端点 − 节点"垂直于该端的切向，偏移为正时在切向右侧。
 * 即从控制点向以节点为圆心、半径 |shift| 的圆作切线，取切点。这样匝道与主线相切时，端点正好在主线法向上
 * （附加车道中心），而不是沿"控制点 − 节点"的法向移开、沿主线偏出 shift·sin θ。
 * towards 是按优先顺序求方向用的点；sign = 1 是起点（切向从端点指向控制点），−1 是终点（切向从控制点指向端点）。
 * 取第一个离节点超过 |shift| 的点；都不超过时没有切点，改为沿"点 − 节点"的右法向移开；所有点都与节点重合时不移开。
 */
function shiftedEnd(node: Vec2, towards: readonly Vec2[], sign: 1 | -1, shift: number): Vec2 {
  const r = Math.abs(shift);
  for (const q of towards) {
    const dx = q.x - node.x;
    const dy = q.y - node.y;
    const len = Math.hypot(dx, dy);
    if (len <= r) continue;
    // "端点 − 节点"与"控制点 − 节点"的夹角 α：cos α = r / len；起点右偏移顺时针转，终点相反
    const alpha = Math.acos(r / len);
    const turn = -sign * Math.sign(shift) * alpha;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const ux = dx / len;
    const uy = dy / len;
    return { x: node.x + r * (ux * c - uy * s), y: node.y + r * (ux * s + uy * c) };
  }
  for (const q of towards) {
    const dx = (q.x - node.x) * sign;
    const dy = (q.y - node.y) * sign;
    const len = Math.hypot(dx, dy);
    if (len === 0) continue;
    // 右法向 = (d.y, −d.x)
    return { x: node.x + (shift * dy) / len, y: node.y - (shift * dx) / len };
  }
  return node;
}

/**
 * 带偏移的一端要与给定方向相切时的控制点（起点求 c1，终点求 c2）。
 * tangent 是路段 start → end 方向的单位切向；handle 是控制点到移开后端点的距离，必须大于 0。
 * 按 segmentBezier 的规则移开后，端点正好是 节点 + shift × tangent 的右法向，c1 − p0（或 p3 − c2）等于 handle × tangent。
 */
export function tangentControlPoint(node: Vec2, tangent: Vec2, shift: number, handle: number, end: 'start' | 'end'): Vec2 {
  if (!(handle > 0)) throw new RangeError(`控制点距离 ${handle} 必须大于 0`);
  // 右法向 = (t.y, −t.x)
  const px = node.x + shift * tangent.y;
  const py = node.y - shift * tangent.x;
  const k = end === 'start' ? handle : -handle;
  return { x: px + k * tangent.x, y: py + k * tangent.y };
}

/** 权威高程：沿弧长在两端节点高程之间线性插值，再加两端节点上的竖曲线修正（verticalCurve.ts）；贴地路段沿平顺后的地形（terrainSurface）。 */
export function segmentElevationAt(view: NetworkView, seg: ReadonlyRoadSegment, s: number, length: number): number {
  const a = view.getNode(seg.start)!;
  const b = view.getNode(seg.end)!;
  if (length <= 0) return a.elevation;
  const terrain = terrainOf(view, seg);
  if (terrain) return terrainSurface(s, 0, length, a.elevation, b.elevation, terrain.at);
  const u = Math.min(1, Math.max(0, s / length));
  const z = a.elevation + (b.elevation - a.elevation) * u;
  const curves = segmentVerticalCurves(view, seg);
  return hasVerticalCurve(curves) ? z + curvesOffsetAt(curves, s, length) : z;
}

/**
 * 基础视图 + 一个尚未应用的变更集（正向）。
 * 新增 / 修改过的路段的曲线在这里按需计算并缓存，未改动的路段直接用基础视图的缓存。
 */
export class OverlayView implements NetworkView {
  private readonly nodes = new Map<NodeId, RoadNode | null>();
  private readonly segments = new Map<SegmentId, RoadSegment | null>();
  private readonly curves = new Map<SegmentId, SampledCurve>();
  /** 位置变了的节点：它们关联路段的曲线不能用基础视图的缓存。 */
  private readonly movedNodes = new Set<NodeId>();
  private readonly rulesJSON: TrafficRules;

  constructor(
    private readonly base: NetworkView,
    cs: Changeset,
  ) {
    this.rulesJSON = cs.settings ? (cs.settings.after.rules ?? EMPTY_TRAFFIC_RULES) : base.rules;
    for (const n of cs.nodes.removed) this.nodes.set(n.id, null);
    for (const s of cs.segments.removed) this.segments.set(s.id, null);
    for (const n of cs.nodes.added) this.nodes.set(n.id, n);
    for (const s of cs.segments.added) this.segments.set(s.id, s);
    for (const m of cs.nodes.modified) {
      this.nodes.set(m.after.id, m.after);
      if (m.before.position.x !== m.after.position.x || m.before.position.y !== m.after.position.y) {
        this.movedNodes.add(m.after.id);
      }
    }
    for (const m of cs.segments.modified) this.segments.set(m.after.id, m.after);
  }

  getNode(id: NodeId): ReadonlyRoadNode | undefined {
    const o = this.nodes.get(id);
    if (o === null) return undefined;
    return o ?? this.base.getNode(id);
  }

  getSegment(id: SegmentId): ReadonlyRoadSegment | undefined {
    const o = this.segments.get(id);
    if (o === null) return undefined;
    return o ?? this.base.getSegment(id);
  }

  getCrossSection(id: string): CrossSection | undefined {
    return this.base.getCrossSection(id);
  }

  get ground(): Ground {
    return this.base.ground;
  }

  get rules(): TrafficRules {
    return this.rulesJSON;
  }

  getCurve(id: SegmentId): SampledCurve | undefined {
    const seg = this.getSegment(id);
    if (!seg) return undefined;
    const overridden = this.segments.has(id) || this.movedNodes.has(seg.start) || this.movedNodes.has(seg.end);
    if (!overridden) return this.base.getCurve(id);
    let c = this.curves.get(id);
    if (!c) {
      c = buildSampledCurve(segmentBezier(this, seg));
      this.curves.set(id, c);
    }
    return c;
  }
}
