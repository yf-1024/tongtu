import { CELL_SIZE } from '../units';
import { endCapFor } from '../geometry/junctionEndCap';
import { heightAboveGround } from '../ground';
import { bezierPoint, bezierTangent, lengthAtT, tAtLength } from '../math/bezier';
import type { SampledCurve } from '../math/curve';
import { distanceToSegment } from '../math/polygon';
import { type Projection, projectOnPolyline } from '../math/polyline';
import type { Vec2 } from '../math/types';
import { addScaled, cross, distance, dot, leftNormal, normalize, rotate, signedAngle, sub } from '../math/vec';
import { HALF_CELL, isHalfCellWidth, totalWidth } from '../network/crossSections';
import { type SnapResult as ObjectHit, type SnapTarget, cachedLayout } from '../network/operations';
import type { RoadNetwork } from '../network/RoadNetwork';
import { AT_GRADE_MAX_DZ, MIN_CLEARANCE, MIN_SEGMENT_LENGTH, NODE_REUSE_DISTANCE } from '../network/rules';
import type { NodeId, SegmentId } from '../network/types';
import { segmentProfile, sideExtentsAt } from '../network/segmentProfile';
import { type ReadonlyRoadSegment, segmentElevationAt } from '../network/view';
import { findRoadEndAlign } from './roadEndAlign';
import { type WalkStop, isJunctionNode, outgoingTangent, walkRoad } from './roadWalk';
import { OFFSET_SNAP_REACH, buildPathLine, locateOnLine, offsetPathLine, pointAtLength, roadChainPieces } from './offsetLine';
import type { GuideLine, ParallelRef, PlacedPoint, SnapKind, SnapQuery, SnapResult } from './types';

export { extendFromRoadEnd } from './extend';
export { measureRoad } from './measure';
export { ALIGN_NOTES, type RoadEndAlignPoint, roadEndAlignPoints } from './roadEndAlign';

// 吸附与对齐引擎（docs/modules/snapping.md，决策记录"吸附与对齐"）。
// 按优先级取第一个命中的结果：宽度不同的路端的对齐点 → 已有道路 → 路口对位 → 引导线交点 → 单条引导线 → 角度锁定 → 格点 → 自由。
// 绘制工具每帧都调用它：候选路段只从空间索引里取，不遍历整个路网。
// 纯函数、不带状态：同样的路网和查询总是得到同样的结果，平局一律按固定的顺序（来源 id）打破。

/** 路口对位的搜索距离（沿道路）：3 格。 */
export const JUNCTION_ALIGN_DISTANCE = 3 * CELL_SIZE;
/** 引导线的搜索范围 = 对象吸附半径 × 此值，但不超过 GUIDE_RANGE_MAX。 */
export const GUIDE_RANGE_FACTOR = 8;
/** 引导线搜索范围的上限（米）：拉得很远时吸附半径变大，范围不能跟着无限变大。 */
export const GUIDE_RANGE_MAX = 200;
/** 角度锁定的步长与容差（度）。 */
export const ANGLE_STEP_DEG = 15;
export const ANGLE_TOLERANCE_DEG = 4;

/** 两条引导线夹角小于此值时不求交点：交点对光标的微小移动太敏感。 */
const MIN_GUIDE_CROSSING = (10 * Math.PI) / 180;
/** 端点外已有一条路段在这个角度以内继续延伸时，不再给这个端点画延长线（延长线就是那条路）。 */
const EXTENSION_BLOCK_ANGLE = (5 * Math.PI) / 180;
/** 控制点偏离弦线不超过此值（米）的路段算"接近直线"，可以给平行线。 */
const STRAIGHT_TOLERANCE = 0.25;
/**
 * 单条引导线的选择：得分 = 光标到线的距离 + 偏置 × 吸附半径，取最小。
 * 平行线在每条直路两侧每隔一格就有一条，离光标总不超过半格，给它一点偏置，
 * 让玩家明确瞄准的延长线、垂线优先；偏置是固定的，所以选择仍是光标位置的确定函数。
 */
const GUIDE_BIAS: Record<GuideLine['kind'], number> = { extension: 0, perpendicular: 0, parallel: 0.25, angle: 0 };
/** 弯曲偏移线显示时的采样间距（米）。 */
const OFFSET_DRAW_STEP = 4;
/** 起点在不在一条偏移线上的判断误差（米）。 */
const ON_LINE_TOLERANCE = 0.05;
/** 引导线显示时越过吸附点再画出的长度。 */
const GUIDE_MARGIN = 2 * CELL_SIZE;
/** "距相邻路口"沿道路最多找多远。 */
const NOTE_WALK_DISTANCE = 2000;
/** 路口对位时，另一条路与本路的夹角至少这么大才算在"某一侧"。 */
const SIDE_MIN_SIN = Math.sin((15 * Math.PI) / 180);
/** 沿路对齐时角度锁定的全部方向（相对参考方向，度），(-180°, 180°]。 */
const ANGLE_STEPS = Array.from({ length: 360 / ANGLE_STEP_DEG }, (_, i) => -180 + (i + 1) * ANGLE_STEP_DEG);
/** 弦线与坐标轴的夹角（弧度）不超过此值的直路才按格点对齐。 */
const AXIS_TOLERANCE = 1e-6;

interface Guide {
  readonly kind: GuideLine['kind'];
  /** 线上一点；射线时是射线起点。 */
  readonly origin: Vec2;
  /** 单位方向。 */
  readonly dir: Vec2;
  /** 只取 origin 沿 dir 的一侧（延长线、角度射线）。 */
  readonly ray: boolean;
  /** 来源：同一来源的两条线不求交点（例如同一个节点的两条延长线交在节点本身）。 */
  readonly source: string;
  /** 生成顺序：平局时的确定性次序。 */
  readonly order: number;
  readonly label: string;
  /** 显示范围（沿 dir 的参数），吸附点会再并进来。 */
  readonly span: readonly [number, number];
  /** 平行线：所沿的路段和偏移量。 */
  readonly parallel?: ParallelRef;
}

/** 弯路旁的偏移线候选：按光标处的横向距离估出偏移量，选中后再精确求线。 */
interface CurvedOffset {
  readonly sid: SegmentId;
  /** 向右为正。 */
  readonly offset: number;
  /** 红线间距的格数。 */
  readonly k: number;
  /** 光标到偏移线的距离（按光标处横向距离估算）。 */
  readonly d: number;
}

interface AngleLock {
  readonly guide: Guide;
  readonly position: Vec2;
  /** 曲线控制点与上一段相切：硬约束，单条引导线不能把它拉离这条射线。 */
  readonly tangent: boolean;
}

export function computeSnap(net: RoadNetwork, q: SnapQuery): SnapResult {
  // 0. 宽度不同的路端：中心、左右红线三个点，吸到哪个就按哪种方式对齐（Alt 时也保留，它就是已有道路的吸附）
  const end = findRoadEndAlign(net, q);
  if (end) return end;
  // 1. 已有道路（Alt 时也保留）
  const hit = findRoadHit(net, q.cursor, q.radius, q.elevation);
  if (hit) return objectResult(net, q, hit);
  // 1'. 已有道路正上方或正下方（双层道路）。它不连通路网，Alt 时关掉，玩家可以偏开中心线画
  if (q.role !== 'control' && !q.free) {
    const along = findAlongHit(net, q);
    if (along) return along;
  }
  if (q.free) return pointResult(net, q, q.cursor, 'free', [], []);

  const width = snapWidth(net, q);
  const newHalfWidth = width / 2;
  const lock = q.settings.angle ? computeAngleLock(net, q) : null;

  if (q.settings.align) {
    const { guides, curved } = collectGuides(net, q, newHalfWidth);
    const near = guides.filter((g) => guideDistance(g, q.cursor) <= q.radius);
    // 3. 引导线交点（角度射线也参与：既保持角度又落在引导线上）
    const exclude = q.role === 'start' ? null : (q.start?.position ?? null);
    const crossing = bestIntersection(lock ? [...near, lock.guide] : near, q.cursor, q.radius, exclude);
    if (crossing) {
      const [g1, g2] = crossing.guides;
      const res = pointResult(net, q, crossing.position, 'guide-intersection', [display(g1, crossing.position), display(g2, crossing.position)], []);
      const ref = g1.parallel ?? g2.parallel;
      return ref ? { ...res, parallelTo: ref } : res;
    }
    // 4. 单条引导线（直线引导线和弯路偏移线一起比得分）
    if (!lock?.tangent) {
      const single = bestSingle(near, q.cursor, q.radius);
      const singleScore = single ? guideDistance(single, q.cursor) + GUIDE_BIAS[single.kind] * q.radius : Infinity;
      const offsetHit = curvedOffsetSnap(net, q, curved, singleScore);
      if (offsetHit) return offsetHit;
      if (single) {
        const p = placeOnGuide(single, q, width);
        const res = pointResult(net, q, p, single.kind as SnapKind, [display(single, p)], []);
        return single.parallel ? { ...res, parallelTo: single.parallel } : res;
      }
    }
  }
  // 5. 角度锁定
  if (lock) return pointResult(net, q, lock.position, 'angle', [display(lock.guide, lock.position)], []);
  // 6. 格点
  if (q.settings.grid) return pointResult(net, q, gridPoint(q.cursor, width, drawDirection(q)), 'grid', [], []);
  // 7. 自由
  return pointResult(net, q, q.cursor, 'free', [], []);
}

/** 吸附到空地上的点：保持光标处的离地高度（地面起伏时，挪到格点、引导线上的点高程跟着地面变）。 */
function pointResult(net: RoadNetwork, q: SnapQuery, position: Vec2, kind: SnapKind, guides: GuideLine[], notes: string[]): SnapResult {
  const target: SnapTarget = { kind: 'point', position };
  const elevation = heightAboveGround(net, q.cursor, q.elevation) + net.ground.heightAt(position.x, position.y);
  return { position, elevation, kind, target, guides, notes };
}

// ---------- 1–2. 已有道路、路口对位 ----------

/**
 * 已有道路的命中：节点优先（离节点中心不超过 radius），其次路段。
 * 路段按路面判断：光标离路面不超过 radius 就命中，宽路的整个路面都能吸附上；
 * 几条路段都命中时取离路面最近的，再比离中心线的距离，最后比路段 id。
 * findSnap 按中心线判断，测试场景靠它按坐标精确取目标，所以这里不复用它。
 */
function findRoadHit(net: RoadNetwork, cursor: Vec2, radius: number, elevation: number): ObjectHit | null {
  // 空间索引里路段的包围盒已经含半个路宽，所以按 radius 查到的就是路面可能在 radius 以内的路段
  const box = { minX: cursor.x - radius, minY: cursor.y - radius, maxX: cursor.x + radius, maxY: cursor.y + radius };
  const segIds = net.querySegments(box);
  const okZ = (z: number) => Math.abs(z - elevation) <= AT_GRADE_MAX_DZ;

  let bestNode: { id: NodeId; d: number } | null = null;
  for (const sid of segIds) {
    const seg = net.getSegment(sid)!;
    for (const nid of [seg.start, seg.end]) {
      const n = net.getNode(nid)!;
      const d = distance(n.position, cursor);
      if (d > radius || !okZ(n.elevation)) continue;
      if (!bestNode || d < bestNode.d || (d === bestNode.d && nid < bestNode.id)) bestNode = { id: nid, d };
    }
  }
  if (bestNode) {
    const n = net.getNode(bestNode.id)!;
    return { target: { kind: 'node', nodeId: n.id }, position: n.position, elevation: n.elevation, distance: bestNode.d };
  }

  let best: { sid: SegmentId; pr: Projection; gap: number; z: number } | null = null;
  for (const sid of segIds) {
    const seg = net.getSegment(sid)!;
    const c = net.getCurve(sid)!;
    const cs = net.getCrossSection(seg.crossSectionId);
    const pr = projectOnPolyline(c.points, c.stations, cursor);
    const ext = cs ? sideExtentsAt(segmentProfile(net, seg), seg, pr.s, c.length) : { left: 0, right: 0 };
    const gap = surfaceGap(c, pr, cursor, isRightOf(c, pr, cursor) ? ext.right : ext.left);
    if (gap > radius) continue;
    const z = segmentElevationAt(net, seg, pr.s, c.length);
    if (!okZ(z)) continue;
    if (
      !best ||
      gap < best.gap ||
      (gap === best.gap && (pr.distance < best.pr.distance || (pr.distance === best.pr.distance && sid < best.sid)))
    ) {
      best = { sid, pr, gap, z };
    }
  }
  if (!best) return null;
  const c = net.getCurve(best.sid)!;
  const t = tAtLength(c.table, best.pr.s);
  const position = bezierPoint(c.bezier, t);
  return { target: { kind: 'segment', segmentId: best.sid, t }, position, elevation: best.z, distance: distance(position, cursor) };
}

/**
 * 双层道路的吸附（docs/modules/snapping.md"语义"）：绘制高程与某条路段的路面高差 ≥ MIN_CLEARANCE、光标离它的中心线
 * 不超过 radius 时，吸到中心线正上方（或正下方）的点，高程保持绘制高度。几条都命中时取离中心线最近的，再比路段 id。
 * 离路段端点不到 MIN_SEGMENT_LENGTH 时挪到端点正上方：沿路修的新路在下层节点处分段，短于它的一段修不成。
 */
function findAlongHit(net: RoadNetwork, q: SnapQuery): SnapResult | null {
  const r = q.radius;
  const segIds = net.querySegments({ minX: q.cursor.x - r, minY: q.cursor.y - r, maxX: q.cursor.x + r, maxY: q.cursor.y + r });
  let best: { sid: SegmentId; pr: Projection; z: number } | null = null;
  for (const sid of segIds) {
    const seg = net.getSegment(sid)!;
    const c = net.getCurve(sid)!;
    const pr = projectOnPolyline(c.points, c.stations, q.cursor);
    if (pr.distance > r) continue;
    const z = segmentElevationAt(net, seg, pr.s, c.length);
    if (Math.abs(z - q.elevation) < MIN_CLEARANCE) continue;
    if (!best || pr.distance < best.pr.distance || (pr.distance === best.pr.distance && sid < best.sid)) best = { sid, pr, z };
  }
  if (!best) return null;
  const c = net.getCurve(best.sid)!;
  let t = tAtLength(c.table, best.pr.s);
  const s = lengthAtT(c.table, t);
  if (s < MIN_SEGMENT_LENGTH && s <= c.length - s) t = 0;
  else if (c.length - s < MIN_SEGMENT_LENGTH) t = 1;
  const position = t === 0 ? c.bezier.p0 : t === 1 ? c.bezier.p3 : bezierPoint(c.bezier, t);
  const res = pointResult(net, q, position, 'along-segment', [], []);
  const cs = net.getCrossSection(net.getSegment(best.sid)!.crossSectionId);
  const where = res.elevation > best.z ? '正上方' : '正下方';
  return { ...res, notes: [`沿${cs ? `「${cs.name}」` : '已有道路'}${where}`], along: { segmentId: best.sid, t } };
}

/** 点在路段中心线（投影处的采样折线段）的右侧。 */
function isRightOf(c: SampledCurve, pr: Projection, p: Vec2): boolean {
  const i = Math.min(pr.index, c.points.length - 2);
  return cross(sub(c.points[i + 1]!, c.points[i]!), sub(p, pr.point)) < 0;
}

/**
 * 光标到路段路面的水平距离，在路面上为 0。路面是中心线两侧的条带，两端在端点处平齐；
 * halfWidth 取光标所在一侧的外缘宽度（有附加车道时右侧更宽）。
 */
function surfaceGap(c: SampledCurve, pr: Projection, p: Vec2, halfWidth: number): number {
  // 投影落在端点上时光标可能在端点外侧：按端点切线分出纵向超出量和横向偏移
  let over = 0;
  if (pr.s <= 0) over = -dot(sub(p, c.bezier.p0), bezierTangent(c.bezier, 0));
  else if (pr.s >= c.length) over = dot(sub(p, c.bezier.p3), bezierTangent(c.bezier, 1));
  over = Math.max(0, over);
  const lateral = Math.sqrt(Math.max(0, pr.distance * pr.distance - over * over));
  return Math.hypot(over, Math.max(0, lateral - halfWidth));
}

/**
 * 路段上弧长 s 处如果在某个端点的范围内，返回那个节点。s 必须用 lengthAtT 由结果的 t 求出，与 planAddRoad 一致。
 * - 路口节点：端口退让距离以内（宽路路口里光标大多落在这里），在那里分割路段会与路口重叠，修路必然失败；
 *   离节点不超过 NODE_REUSE_DISTANCE 时修路本来就会复用节点。
 * - 延续节点和断头：离节点不到 MIN_SEGMENT_LENGTH，在那里分割会留下过短的路段，修路必然报"离已有路口太近"。
 */
function junctionAreaNode(net: RoadNetwork, sid: SegmentId, s: number, elevation: number): NodeId | null {
  const seg = net.getSegment(sid)!;
  const length = net.getCurve(sid)!.length;
  const inArea = (nid: NodeId, end: 'start' | 'end', d: number) => {
    const layout = cachedLayout(net, nid);
    const cutback = layout ? endCapFor(layout, sid, end).cutback : 0;
    if (isJunctionNode(net, nid)) return d <= Math.max(cutback, NODE_REUSE_DISTANCE);
    return d <= cutback || d < MIN_SEGMENT_LENGTH;
  };
  const ends = [
    { node: seg.start, d: s, end: 'start' as const },
    { node: seg.end, d: length - s, end: 'end' as const },
  ].filter(
    (e) => Math.abs(net.getNode(e.node)!.elevation - elevation) <= AT_GRADE_MAX_DZ && inArea(e.node, e.end, e.d),
  );
  if (!ends.length) return null;
  ends.sort((a, b) => a.d - b.d || a.node - b.node);
  return ends[0]!.node;
}

function nodeResult(net: RoadNetwork, nid: NodeId, kind: 'node' | 'junction-align', notes: string[]): SnapResult {
  const n = net.getNode(nid)!;
  return { position: n.position, elevation: n.elevation, kind, target: { kind: 'node', nodeId: n.id }, guides: [], notes };
}

function objectResult(net: RoadNetwork, q: SnapQuery, hit: ObjectHit): SnapResult {
  if (hit.target.kind !== 'segment') {
    return { position: hit.position, elevation: hit.elevation, kind: hit.target.kind, target: hit.target, guides: [], notes: [] };
  }
  const sid = hit.target.segmentId;
  const curve = net.getCurve(sid)!;
  const s = lengthAtT(curve.table, hit.target.t);
  const area = junctionAreaNode(net, sid, s, q.elevation);
  if (q.role !== 'control') {
    // 新路以丁字形接在道路 R 上：沿 R 两个方向找节点
    const walks = !q.free && q.settings.align ? walksAt(net, sid, s) : null;
    const align = walks ? findAlignNode(net, q, hit, bezierTangent(curve.bezier, hit.target.t), walks) : null;
    // 光标在路口范围内就接这个路口，不对位到别的节点；这个路口本身就是对位目标时仍按对位给出说明
    if (area !== null && area !== align?.node) return nodeResult(net, area, 'node', []);
    if (walks && align) {
      return nodeResult(net, align.node, 'junction-align', ['对位：与对面道路成十字', ...junctionDistanceNote(net, walks, align)]);
    }
  } else if (area !== null) {
    return nodeResult(net, area, 'node', []);
  }

  let point: RoadPoint = { t: hit.target.t, s, position: hit.position, elevation: hit.elevation, guide: null };
  const aligned = q.free ? null : alignOnRoad(net, q, sid, hit.position);
  if (aligned) {
    const node = junctionAreaNode(net, sid, aligned.s, q.elevation);
    if (node !== null) return nodeResult(net, node, 'node', []);
    point = aligned;
  }
  return {
    position: point.position,
    elevation: point.elevation,
    kind: 'segment',
    target: { kind: 'segment', segmentId: sid, t: point.t },
    guides: point.guide ? [point.guide] : [],
    notes: q.role === 'control' ? [] : junctionDistanceNote(net, walksAt(net, sid, point.s), null),
  };
}

function walksAt(net: RoadNetwork, sid: SegmentId, s: number): [WalkStop[], WalkStop[]] {
  return [walkRoad(net, sid, s, false, NOTE_WALK_DISTANCE), walkRoad(net, sid, s, true, NOTE_WALK_DISTANCE)];
}

/** 路段上的一个吸附点。s 由 t 经 lengthAtT 求出，与 planAddRoad 解析端点的方式相同。 */
interface RoadPoint {
  readonly t: number;
  readonly s: number;
  readonly position: Vec2;
  readonly elevation: number;
  readonly guide: GuideLine | null;
}

/**
 * 吸附到路段上的点之后沿这条路再对齐一次，没有可用的对齐点时返回 null。
 * 有起点且开了角度：取"角度锁定方向与这条路的交点"和"起点到这条路的垂足"中离 p 最近、且在 radius 以内的一个，
 * 起点、参考方向与第 5 级角度锁定相同（曲线终点从控制点量起）；
 * 都不在范围内时，开了格点仍按格点对齐（与引擎里角度锁定落空后用格点的顺序相同）。
 * 格点只对与坐标轴平行的直路做：斜路上的格点不在中心线上。
 */
function alignOnRoad(net: RoadNetwork, q: SnapQuery, sid: SegmentId, p: Vec2): RoadPoint | null {
  const seg = net.getSegment(sid)!;
  const c = net.getCurve(sid)!;
  const at = (s: number, guide: (position: Vec2) => GuideLine | null): RoadPoint => {
    const t = tAtLength(c.table, s);
    const s2 = lengthAtT(c.table, t);
    const position = bezierPoint(c.bezier, t);
    return { t, s: s2, position, elevation: segmentElevationAt(net, seg, s2, c.length), guide: guide(position) };
  };

  const frame = q.settings.angle ? angleFrame(net, q) : null;
  if (frame) {
    const hit = angleOnRoad(c, frame, p, q.radius);
    if (hit) {
      return at(hit.s, (position) => ({ kind: hit.kind, from: frame.anchor, to: position, label: hit.label }));
    }
  }

  if (q.settings.grid) {
    const { p0, p1, p2, p3 } = c.bezier;
    if (!isStraight(p0, p1, p2, p3)) return null;
    const chord = sub(p3, p0);
    const len = Math.hypot(chord.x, chord.y);
    const alongX = Math.abs(chord.y) <= AXIS_TOLERANCE * len;
    const alongY = Math.abs(chord.x) <= AXIS_TOLERANCE * len;
    if (!alongX && !alongY) return null;
    const g = gridPoint(p, snapWidth(net, q), drawDirection(q));
    const pr = projectOnPolyline(c.points, c.stations, alongX ? { x: g.x, y: p.y } : { x: p.x, y: g.y });
    if (distance(pr.point, p) > q.radius) return null;
    return at(pr.s, () => null);
  }
  return null;
}

/**
 * 从 frame.anchor 出发的角度锁定方向、以及 anchor 的垂足，落在路段中心线（采样折线）上的点。
 * 先找垂足再找交点，距离相同时垂足优先（平行道路之间 90° 方向和垂足是同一个点，说明用"垂直于道路"）。
 */
function angleOnRoad(
  c: SampledCurve,
  frame: AngleFrame,
  p: Vec2,
  radius: number,
): { s: number; kind: 'angle' | 'perpendicular'; label: string } | null {
  const { points, stations } = c;
  const a0 = frame.anchor;
  let best: { s: number; d: number; kind: 'angle' | 'perpendicular'; m: number; dir: Vec2 } | null = null;
  const consider = (s: number, point: Vec2, kind: 'angle' | 'perpendicular', m: number, dir: Vec2) => {
    const d = distance(point, p);
    // 落在起点本身（起点就在这条路上）不是有用的落点
    if (d > radius || distance(point, a0) < 1e-6) return;
    if (!best || d < best.d - 1e-9) best = { s, d, kind, m, dir };
  };
  const near: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    if (distanceToSegment(p, points[i]!, points[i + 1]!) <= radius) near.push(i);
  }
  if (!frame.tangent) {
    for (const i of near) {
      const a = points[i]!;
      const ab = sub(points[i + 1]!, a);
      const l2 = dot(ab, ab);
      if (l2 < 1e-18) continue;
      const u = dot(sub(a0, a), ab) / l2;
      if (u < 0 || u > 1) continue;
      consider(stations[i]! + (stations[i + 1]! - stations[i]!) * u, addScaled(a, ab, u), 'perpendicular', 0, ab);
    }
  }
  const dirs = frame.tangent
    ? [{ m: 0, dir: frame.ref }]
    : ANGLE_STEPS.map((m) => ({ m, dir: rotate(frame.ref, (m * Math.PI) / 180) }));
  for (const i of near) {
    const a = points[i]!;
    const ab = sub(points[i + 1]!, a);
    const w = sub(a, a0);
    for (const { m, dir } of dirs) {
      const den = cross(dir, ab);
      if (Math.abs(den) < 1e-12) continue;
      const lambda = cross(w, ab) / den;
      const u = cross(w, dir) / den;
      if (lambda <= 0 || u < 0 || u > 1) continue;
      consider(stations[i]! + (stations[i + 1]! - stations[i]!) * u, addScaled(a, ab, u), 'angle', m, dir);
    }
  }
  if (!best) return null;
  const b: { s: number; kind: 'angle' | 'perpendicular'; m: number; dir: Vec2 } = best;
  const label = b.kind === 'perpendicular' ? '垂直于道路' : frame.tangent ? '与上一段相切' : angleLabel(frame.refKind, b.m, b.dir);
  return { s: b.s, kind: b.kind, label };
}

interface AlignHit {
  readonly node: NodeId;
  /** 在哪个方向的行走里（0 = 朝路段 start，1 = 朝 end），第几站。 */
  readonly walk: 0 | 1;
  readonly index: number;
  readonly dist: number;
}

/**
 * 路口对位：R 上 24 m 以内、在 R 的"另一侧"接着别的道路的节点。
 * 放终点时"另一侧"是起点所在一侧的对面；放起点时哪一侧都算（但只能有一侧有路）。
 * 侧别统一按命中路段的方向（start → end）判断：朝 start 方向行走时行进方向反了，叉积要取反。
 */
function findAlignNode(
  net: RoadNetwork,
  q: SnapQuery,
  hit: ObjectHit,
  hitTangent: Vec2,
  walks: readonly [WalkStop[], WalkStop[]],
): AlignHit | null {
  let wanted = 0;
  if (q.role === 'end' && q.start) {
    const d = sub(q.start.position, hit.position);
    const len = Math.hypot(d.x, d.y);
    if (len > 1e-6) {
      const sin = cross(hitTangent, d) / len;
      if (Math.abs(sin) >= SIDE_MIN_SIN) wanted = sin > 0 ? -1 : 1;
    }
  }
  const startNode = q.start?.target.kind === 'node' ? q.start.target.nodeId : null;
  let best: AlignHit | null = null;
  walks.forEach((stops, w) => {
    const flip = w === 0 ? -1 : 1;
    stops.forEach((st, index) => {
      if (st.dist > JUNCTION_ALIGN_DISTANCE) return;
      if (st.node === startNode) return;
      const node = net.getNode(st.node)!;
      if (Math.abs(node.elevation - q.elevation) > AT_GRADE_MAX_DZ) return;
      let left = false;
      let right = false;
      for (const o of node.segments) {
        if (o === st.inSeg || o === st.nextSeg) continue;
        const side = cross(st.tangent, outgoingTangent(net, o, st.node)) * flip;
        if (side >= SIDE_MIN_SIN) left = true;
        else if (side <= -SIDE_MIN_SIN) right = true;
      }
      // 只对位到"一侧有路、新路这一侧还空着"的节点：两侧都有路的已经是十字，再接上去就成了五路路口
      const ok = wanted === 0 ? left !== right : wanted > 0 ? left && !right : right && !left;
      if (!ok) return;
      if (!best || st.dist < best.dist || (st.dist === best.dist && st.node < best.node)) {
        best = { node: st.node, walk: w as 0 | 1, index, dist: st.dist };
      }
    });
  });
  return best;
}

/** "距相邻路口 a m / b m"：从接入点（或对位的节点）沿 R 两个方向到最近路口的距离。 */
function junctionDistanceNote(net: RoadNetwork, walks: readonly [WalkStop[], WalkStop[]], align: AlignHit | null): string[] {
  const firstJunction = (stops: readonly WalkStop[], from: number, offset: number): number | null => {
    for (let i = from; i < stops.length; i++) {
      const st = stops[i]!;
      if (st.dist > NOTE_WALK_DISTANCE) return null;
      const d = st.dist + offset;
      if (d > NODE_REUSE_DISTANCE && isJunctionNode(net, st.node)) return d;
    }
    return null;
  };
  const ds: number[] = [];
  for (const w of [0, 1] as const) {
    let d: number | null;
    if (!align) d = firstJunction(walks[w], 0, 0);
    else if (w === align.walk) d = firstJunction(walks[w], align.index + 1, -align.dist);
    else d = firstJunction(walks[w], 0, align.dist);
    if (d !== null) ds.push(d);
  }
  if (!ds.length) return [];
  ds.sort((a, b) => a - b);
  return [`距相邻路口 ${ds.map((d) => `${Math.round(d)} m`).join(' / ')}`];
}

// ---------- 3–4. 引导线 ----------

function collectGuides(net: RoadNetwork, q: SnapQuery, newHalfWidth: number): { guides: Guide[]; curved: CurvedOffset[] } {
  const out: Guide[] = [];
  const curved: CurvedOffset[] = [];
  const push = (g: Omit<Guide, 'order'>) => out.push({ ...g, order: out.length });
  const c = q.cursor;

  // 垂线：过起点、垂直于起点所在道路
  if (q.start && q.role !== 'start') {
    const seen: Vec2[] = [];
    for (const t of roadDirectionsAt(net, q.start.target)) {
      const d = leftNormal(t);
      if (seen.some((x) => Math.abs(cross(x, d)) < 1e-3)) continue;
      seen.push(d);
      push({ kind: 'perpendicular', origin: q.start.position, dir: d, ray: false, source: 'perpendicular', label: '垂直', span: [0, 0] });
    }
  }

  const range = Math.min(q.radius * GUIDE_RANGE_FACTOR, GUIDE_RANGE_MAX);
  // 平行线按两条路红线之间的距离和 range 比，光标离已有路面最远可到 range + 新路半宽；
  // 索引里的包围盒已含已有道路的半宽，查询框只需再放大新路半宽
  const reach = range + newHalfWidth;
  const box = { minX: c.x - reach, minY: c.y - reach, maxX: c.x + reach, maxY: c.y + reach };
  const parallelKeys = new Set<string>();
  for (const sid of net.querySegments(box)) {
    const seg = net.getSegment(sid)!;
    const bez = net.getCurve(sid)!.bezier;
    // 延长线：端点处沿切线向外
    for (const nid of [seg.start, seg.end]) {
      const node = net.getNode(nid)!;
      if (distance(node.position, c) > range) continue;
      const out0 = outgoingTangent(net, sid, nid);
      const dir = { x: -out0.x, y: -out0.y };
      const blocked = node.segments.some(
        (o) => o !== sid && Math.abs(signedAngle(dir, outgoingTangent(net, o, nid))) < EXTENSION_BLOCK_ANGLE,
      );
      if (blocked) continue;
      // 起点是按红线对齐挪开的点时，延长线从这个点出发、平行于较宽的路；从节点中心出发会让新路斜着接出去（M5-P10）
      const aligned = q.role !== 'start' && q.start?.align && q.start.align !== 'center' && q.start.target.kind === 'node' && q.start.target.nodeId === nid;
      push({ kind: 'extension', origin: aligned ? q.start!.position : node.position, dir, ray: true, source: `node:${nid}`, label: '延长线', span: [0, 0] });
    }
    // 平行线：接近直线的路段，红线间距取整格（k ≥ 1，取离光标最近的 k），只给光标所在的一侧；弯路给偏移线候选，规则相同
    if (!isStraight(bez.p0, bez.p1, bez.p2, bez.p3)) {
      const cand = curvedOffsetAt(net, seg, c, newHalfWidth, range);
      if (cand) curved.push(cand);
      continue;
    }
    const chord = sub(bez.p3, bez.p0);
    const len = Math.hypot(chord.x, chord.y);
    if (len < 1e-6) continue;
    const dir = { x: chord.x / len, y: chord.y / len };
    const nL = leftNormal(dir);
    const o = dot(sub(c, bez.p0), nL);
    const side = o >= 0 ? 1 : -1;
    // 已有道路这一侧的外缘：附加车道只向右加宽，平行线按满宽时的外缘量
    const ext = fullSideExtents(net, seg);
    const clearance = (side > 0 ? ext.left : ext.right) + newHalfWidth;
    // 按红线之间的距离判断：宽路的第一条平行线离中心线很远，按中心线量会在拉近时整条漏掉
    if (distanceToSegment(c, bez.p0, bez.p3) - clearance > range) continue;
    const k = Math.max(1, Math.round((Math.abs(o) - clearance) / CELL_SIZE));
    const origin = addScaled(bez.p0, nL, side * (clearance + k * CELL_SIZE));
    // 被路口分成几段的同一条直路给出的是同一条线，只留第一条
    const key = lineKey(origin, dir);
    if (parallelKeys.has(key)) continue;
    parallelKeys.add(key);
    const parallel = { segmentId: sid, offset: -side * (clearance + k * CELL_SIZE) };
    push({ kind: 'parallel', origin, dir, ray: false, source: `parallel:${sid}`, label: parallelLabel(k), span: [0, len], parallel });
  }
  return { guides: out, curved };
}

function parallelLabel(k: number): string {
  return `平行 · 间隔 ${k} 格（${k * CELL_SIZE} m）`;
}

/**
 * 弯路 seg 在光标处的偏移线候选：光标投影在路段两端之外时不给（相邻路段会给）。横向距离按光标处的中心线算，
 * 红线间距取整格，与直路平行线相同。
 */
function curvedOffsetAt(net: RoadNetwork, seg: ReadonlyRoadSegment, cursor: Vec2, newHalfWidth: number, range: number): CurvedOffset | null {
  const c = net.getCurve(seg.id)!;
  const pr = projectOnPolyline(c.points, c.stations, cursor);
  if (pr.s <= 0 || pr.s >= c.length) return null;
  const right = isRightOf(c, pr, cursor);
  const ext = fullSideExtents(net, seg);
  const clearance = (right ? ext.right : ext.left) + newHalfWidth;
  if (pr.distance - clearance > range) return null;
  const k = Math.max(1, Math.round((pr.distance - clearance) / CELL_SIZE));
  const off = clearance + k * CELL_SIZE;
  return { sid: seg.id, offset: right ? off : -off, k, d: Math.abs(pr.distance - off) };
}

/**
 * 弯路偏移线的吸附：得分（距离 + 平行线偏置）比直线引导线低、并在吸附半径内时，求这条路（向两端各串 OFFSET_SNAP_REACH）的
 * 偏移线，光标落到线上最近的点。起点在同一条线上且开了角度时，沿线到起点的弧长取整格。偏移线折叠时不给。
 */
function curvedOffsetSnap(net: RoadNetwork, q: SnapQuery, curved: readonly CurvedOffset[], beat: number): SnapResult | null {
  let best: CurvedOffset | null = null;
  for (const c of curved) {
    if (c.d > q.radius) continue;
    if (!best || c.d < best.d - 1e-9 || (Math.abs(c.d - best.d) <= 1e-9 && c.sid < best.sid)) best = c;
  }
  if (!best || best.d + GUIDE_BIAS.parallel * q.radius >= beat) return null;
  const line = offsetPathLine(buildPathLine(roadChainPieces(net, best.sid, OFFSET_SNAP_REACH)), best.offset);
  if (!line) return null;
  const hit = locateOnLine(line, q.cursor);
  if (hit.distance > q.radius) return null;
  let s = hit.s;
  let lo = s;
  let hi = s;
  if (q.start && q.role !== 'start') {
    const from = locateOnLine(line, q.start.position);
    if (from.distance <= ON_LINE_TOLERANCE) {
      if (q.settings.angle) {
        const l = Math.round((s - from.s) / CELL_SIZE) * CELL_SIZE;
        s = Math.min(line.length, Math.max(0, from.s + (l === 0 ? (s < from.s ? -CELL_SIZE : CELL_SIZE) : l)));
      }
      lo = Math.min(s, from.s);
      hi = Math.max(s, from.s);
    }
  }
  const position = pointAtLength(line, s).point;
  const a = Math.max(0, Math.min(lo, s) - GUIDE_MARGIN);
  const b = Math.min(line.length, Math.max(hi, s) + GUIDE_MARGIN);
  const n = Math.max(1, Math.ceil((b - a) / OFFSET_DRAW_STEP));
  const path = Array.from({ length: n + 1 }, (_, i) => pointAtLength(line, a + ((b - a) * i) / n).point);
  const guide: GuideLine = { kind: 'parallel', from: path[0]!, to: path[path.length - 1]!, label: parallelLabel(best.k), path };
  return { ...pointResult(net, q, position, 'parallel', [guide], []), parallelTo: { segmentId: best.sid, offset: best.offset } };
}

/** 路段满宽时左右外缘到中心线的距离：sideExtentsAt 在附加车道满宽处的值。 */
function fullSideExtents(net: RoadNetwork, seg: ReadonlyRoadSegment): { left: number; right: number } {
  const half = totalWidth(net.getCrossSection(seg.crossSectionId)!) / 2;
  let aux = 0;
  for (const a of seg.auxLanes ?? []) aux += a.width;
  return seg.auxLanes?.[0]?.left ? { left: half + aux, right: half } : { left: half, right: half + aux };
}

/** 起点所在道路在起点处的方向（节点处每条关联路段各一个，按路段 id 升序）。 */
function roadDirectionsAt(net: RoadNetwork, target: SnapTarget): Vec2[] {
  if (target.kind === 'node') {
    const n = net.getNode(target.nodeId);
    if (!n) return [];
    return [...n.segments].sort((a, b) => a - b).map((sid) => outgoingTangent(net, sid, n.id));
  }
  if (target.kind === 'segment') {
    const c = net.getCurve(target.segmentId);
    return c ? [bezierTangent(c.bezier, target.t)] : [];
  }
  return [];
}

function isStraight(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2): boolean {
  const chord = sub(p3, p0);
  const len = Math.hypot(chord.x, chord.y);
  if (len < 1e-9) return false;
  // 贝塞尔曲线在控制多边形的凸包里：控制点离弦线近，整条曲线就离弦线近
  const off = (p: Vec2) => Math.abs(cross(chord, sub(p, p0))) / len;
  return off(p1) <= STRAIGHT_TOLERANCE && off(p2) <= STRAIGHT_TOLERANCE;
}

/** 无向直线的规范化键：方向取到半平面，加上直线到原点的有向距离。 */
function lineKey(origin: Vec2, dir: Vec2): string {
  const d = dir.x > 1e-12 || (Math.abs(dir.x) <= 1e-12 && dir.y > 0) ? dir : { x: -dir.x, y: -dir.y };
  return `${Math.round(Math.atan2(d.y, d.x) * 1e4)}:${Math.round(cross(d, origin) * 1e2)}`;
}

function guideParam(g: Guide, p: Vec2): number {
  return dot(sub(p, g.origin), g.dir);
}

function guideDistance(g: Guide, p: Vec2): number {
  const u = guideParam(g, p);
  if (g.ray && u < 0) return Infinity;
  return Math.abs(cross(g.dir, sub(p, g.origin)));
}

/** exclude：起点。过起点的几条线（垂线、角度射线、起点节点的延长线）交在起点本身，那不是有用的落点。 */
function bestIntersection(
  guides: readonly Guide[],
  cursor: Vec2,
  radius: number,
  exclude: Vec2 | null,
): { position: Vec2; guides: [Guide, Guide] } | null {
  let best: { position: Vec2; guides: [Guide, Guide]; d: number } | null = null;
  const minSin = Math.sin(MIN_GUIDE_CROSSING);
  for (let i = 0; i < guides.length; i++) {
    for (let j = i + 1; j < guides.length; j++) {
      const a = guides[i]!;
      const b = guides[j]!;
      if (a.source === b.source) continue;
      const den = cross(a.dir, b.dir);
      if (Math.abs(den) < minSin) continue;
      const w = sub(b.origin, a.origin);
      const ua = cross(w, b.dir) / den;
      const ub = cross(w, a.dir) / den;
      if ((a.ray && ua < -1e-9) || (b.ray && ub < -1e-9)) continue;
      const p = addScaled(a.origin, a.dir, ua);
      const d = distance(p, cursor);
      if (d > radius || (exclude && distance(p, exclude) < 1e-6)) continue;
      // 平局按生成顺序：guides 本身是确定顺序的
      if (!best || d < best.d - 1e-9) best = { position: p, guides: [a, b], d };
    }
  }
  return best ? { position: best.position, guides: best.guides } : null;
}

function bestSingle(guides: readonly Guide[], cursor: Vec2, radius: number): Guide | null {
  let best: Guide | null = null;
  let bestScore = Infinity;
  for (const g of guides) {
    const score = guideDistance(g, cursor) + GUIDE_BIAS[g.kind] * radius;
    if (score < bestScore - 1e-9) {
      best = g;
      bestScore = score;
    }
  }
  return best;
}

/**
 * 光标投影到引导线上，再沿线取整：
 * - 有起点且开了角度：从起点在线上的垂足量起，长度取整格（线过起点时至少 1 格）；
 * - 否则开了格点：与坐标轴平行的线把沿线坐标吸到格点（与格点吸附同样的奇偶规则），斜线从线的基准点量起取整格。
 */
function placeOnGuide(g: Guide, q: SnapQuery, width: number): Vec2 {
  const u = guideParam(g, q.cursor);
  let v = u;
  if (q.start && q.role !== 'start' && q.settings.angle) {
    const uf = guideParam(g, q.start.position);
    const off = Math.abs(cross(g.dir, sub(q.start.position, g.origin)));
    let l = Math.round((u - uf) / CELL_SIZE) * CELL_SIZE;
    if (l === 0 && off < 1e-6) l = u - uf < 0 ? -CELL_SIZE : CELL_SIZE;
    v = uf + l;
  } else if (q.settings.grid) {
    const p = addScaled(g.origin, g.dir, u);
    const snapped = gridPoint(p, width, null);
    if (Math.abs(g.dir.y) < 1e-9) return { x: snapped.x, y: p.y };
    if (Math.abs(g.dir.x) < 1e-9) return { x: p.x, y: snapped.y };
    v = Math.round(u / CELL_SIZE) * CELL_SIZE;
  }
  if (g.ray && v < 0) v = u;
  return addScaled(g.origin, g.dir, v);
}

function display(g: Guide, p: Vec2): GuideLine {
  const up = guideParam(g, p);
  let lo = Math.min(g.span[0], up);
  let hi = Math.max(g.span[1], up);
  if (up >= hi - 1e-9) hi = up + GUIDE_MARGIN;
  if (up <= lo + 1e-9 && !g.ray) lo = up - GUIDE_MARGIN;
  if (g.ray) lo = Math.max(lo, 0);
  return { kind: g.kind, from: addScaled(g.origin, g.dir, lo), to: addScaled(g.origin, g.dir, hi), label: g.label };
}

// ---------- 5. 角度锁定 ----------

type RefKind = 'curve' | 'previous' | 'road' | 'east';

/** 角度锁定的基准：从 anchor 出发，按 ref 的 15° 倍数取方向。 */
interface AngleFrame {
  readonly anchor: Vec2;
  readonly ref: Vec2;
  readonly refKind: RefKind;
  /** 曲线控制点与上一段相切：只有 ref 这一个方向。 */
  readonly tangent: boolean;
}

function angleFrame(net: RoadNetwork, q: SnapQuery): AngleFrame | null {
  if (!q.start || q.role === 'start') return null;
  const start = q.start.position;
  const pd = q.previousDirection ? normalize(q.previousDirection) : null;
  const prev = pd && (pd.x !== 0 || pd.y !== 0) ? pd : null;
  // 曲线控制点：锁定在上一段末端的切线射线上
  if (q.role === 'control' && prev) return { anchor: start, ref: prev, refKind: 'previous', tangent: true };
  // 参考方向：曲线终点相对起点切线（控制点 → 终点的方向决定终点切线）；否则上一段；否则起点所在道路；否则正东
  if (q.role === 'end' && q.control) {
    const d = sub(q.control, start);
    if (Math.hypot(d.x, d.y) > 1e-6) return { anchor: q.control, ref: normalize(d), refKind: 'curve', tangent: false };
  }
  if (prev) return { anchor: start, ref: prev, refKind: 'previous', tangent: false };
  const dirs = roadDirectionsAt(net, q.start.target);
  if (dirs.length) return { anchor: start, ref: dirs[0]!, refKind: 'road', tangent: false };
  return { anchor: start, ref: { x: 1, y: 0 }, refKind: 'east', tangent: false };
}

function computeAngleLock(net: RoadNetwork, q: SnapQuery): AngleLock | null {
  const frame = angleFrame(net, q);
  if (!frame) return null;
  const { anchor, ref } = frame;
  const roundLength = (l: number) => Math.max(CELL_SIZE, Math.round(l / CELL_SIZE) * CELL_SIZE);
  const ray = (dir: Vec2, label: string): Guide => ({
    kind: 'angle',
    origin: anchor,
    dir,
    ray: true,
    source: 'angle',
    order: Number.MAX_SAFE_INTEGER,
    label,
    span: [0, 0],
  });

  if (frame.tangent) {
    const guide = ray(ref, '与上一段相切');
    return { guide, position: addScaled(anchor, ref, roundLength(dot(sub(q.cursor, anchor), ref))), tangent: true };
  }

  const w = sub(q.cursor, anchor);
  if (Math.hypot(w.x, w.y) < 1e-9) return null;
  const theta = (signedAngle(ref, w) * 180) / Math.PI;
  const m = Math.round(theta / ANGLE_STEP_DEG) * ANGLE_STEP_DEG;
  if (Math.abs(theta - m) > ANGLE_TOLERANCE_DEG) return null;
  const dir = rotate(ref, (m * Math.PI) / 180);
  const guide = ray(dir, angleLabel(frame.refKind, m, dir));
  return { guide, position: addScaled(anchor, dir, roundLength(dot(w, dir))), tangent: false };
}

function angleLabel(refKind: RefKind, m: number, dir: Vec2): string {
  const a = Math.abs(m);
  const turn = m > 0 ? '左转' : '右转';
  switch (refKind) {
    case 'previous':
      if (a === 0) return '沿上一段方向';
      if (a === 180) return '与上一段反向';
      return `相对上一段${turn} ${a}°`;
    case 'curve':
      if (a === 0) return '沿起点方向';
      return `相对起点方向${turn} ${a}°`;
    case 'road': {
      const r = Math.min(a, 180 - a);
      if (r === 0) return '沿道路方向';
      if (r === 90) return '垂直于道路';
      return `与道路成 ${r}°`;
    }
    case 'east':
      return bearingLabel(dir);
  }
}

/** 方向的中文方位："正北"、"北偏东 30°"。 */
function bearingLabel(d: Vec2): string {
  let b = Math.round((Math.atan2(d.x, d.y) * 180) / Math.PI);
  b = ((b % 360) + 360) % 360;
  const exact: Record<number, string> = { 0: '正北', 90: '正东', 180: '正南', 270: '正西' };
  if (exact[b]) return exact[b]!;
  if (b < 90) return `北偏东 ${b}°`;
  if (b < 180) return `南偏东 ${180 - b}°`;
  if (b < 270) return `南偏西 ${b - 180}°`;
  return `北偏西 ${360 - b}°`;
}

// ---------- 6. 格点 ----------

/** 偶数格宽吸附到格点，奇数格宽吸附到格子中心：两种情况下红线都落在格线上。 */
export function snapToGrid(p: Vec2, cells: number): Vec2 {
  const offset = cells % 2 === 1 ? CELL_SIZE / 2 : 0;
  const s = (v: number) => Math.round((v - offset) / CELL_SIZE) * CELL_SIZE + offset;
  return { x: s(p.x), y: s(p.y) };
}

/** 新路的宽度（格点奇偶、平行线间距用）：平行修路时按整组的总宽算，整组外侧红线落在格线上。 */
function snapWidth(net: RoadNetwork, q: SnapQuery): number {
  const cs = net.getCrossSection(q.crossSectionId);
  if (!cs) return 2 * CELL_SIZE;
  return q.width ?? totalWidth(cs);
}

/** 新路在这个点上的大致画线方向：起点只在连续绘制时知道（上一段末端方向），控制点从起点量，终点从控制点（或起点）量。 */
function drawDirection(q: SnapQuery): Vec2 | null {
  if (q.role === 'start') return q.previousDirection;
  if (!q.start) return null;
  const from = q.role === 'end' && q.control ? q.control : q.start.position;
  const d = sub(q.cursor, from);
  return Math.hypot(d.x, d.y) > 1e-9 ? d : null;
}

/**
 * 按新路宽度吸附到格点上的中心点。整格宽度见 snapToGrid。
 * 半格宽（单独修一幅单幅快速路、匝道，12 m、20 m）两侧红线不能同时在格线上：
 * - 知道画线方向时，横向坐标让外侧（右侧，单幅快速路的路肩一侧）红线落在格线上，沿路方向按半格取整：
 *   两幅分开各修时外侧红线整齐，内侧两幅之间的护栏带不在格线上（M5 第二部分提案第 8 条 (a)）；
 * - 不知道方向时（放起点）两个坐标都按半格取整、落在"红线一侧在格线上"的位置（离格线 2 m），
 *   方向定下来后由 alignHalfCellStart 把起点挪到外侧红线在格线上的位置。
 * 方向取离它最近的坐标轴；斜着画的路红线本来就不和格线平行。
 */
export function gridPoint(p: Vec2, width: number, dir: Vec2 | null): Vec2 {
  if (!isHalfCellWidth(width)) return snapToGrid(p, Math.round(width / CELL_SIZE));
  const quarter = HALF_CELL / 2;
  const half = (v: number) => Math.round((v - quarter) / HALF_CELL) * HALF_CELL + quarter;
  const out = { x: half(p.x), y: half(p.y) };
  if (!dir) return out;
  const h = width / 2;
  // 右法向 (d.y, -d.x)：沿 x 轴画时外侧红线在 y − sign(d.x)·h，沿 y 轴画时在 x + sign(d.y)·h
  const onGrid = (v: number) => Math.round(v / CELL_SIZE) * CELL_SIZE;
  if (Math.abs(dir.x) >= Math.abs(dir.y)) {
    const k = -Math.sign(dir.x) * h;
    return { x: out.x, y: onGrid(p.y + k) - k };
  }
  const k = Math.sign(dir.y) * h;
  return { x: onGrid(p.x + k) - k, y: out.y };
}

/**
 * 单独修一幅半格宽的路、起点吸在格点上（gridPoint 不知道方向）时：画线方向定下来后，
 * 起点横向挪半格，让外侧红线落在格线上。不需要挪时返回 null。
 * 只给吸在格点上的起点用：吸在引导线、道路上的起点挪了就离开了对齐的位置，由调用方判断。
 */
export function alignHalfCellStart(net: RoadNetwork, start: PlacedPoint, toward: Vec2, crossSectionId: string): PlacedPoint | null {
  if (start.target.kind !== 'point') return null;
  const cs = net.getCrossSection(crossSectionId);
  if (!cs || !isHalfCellWidth(totalWidth(cs))) return null;
  const d = sub(toward, start.position);
  if (Math.hypot(d.x, d.y) < 1e-6) return null;
  const p = start.position;
  const target = gridPoint(p, totalWidth(cs), d);
  const alongX = Math.abs(d.x) >= Math.abs(d.y);
  const lateral = alongX ? target.y - p.y : target.x - p.x;
  if (Math.abs(lateral) < 1e-9) return null;
  // 起点在半格点上时，正确的位置在两侧各半格处；固定挪向左侧，同一个起点挪到哪里与光标的细微位置无关
  const left = alongX ? Math.sign(d.x) : -Math.sign(d.y);
  const position = alongX ? { x: p.x, y: p.y + left * HALF_CELL } : { x: p.x + left * HALF_CELL, y: p.y };
  const elevation = start.elevation - net.ground.heightAt(p.x, p.y) + net.ground.heightAt(position.x, position.y);
  return { position, elevation, target: { kind: 'point', position } };
}
