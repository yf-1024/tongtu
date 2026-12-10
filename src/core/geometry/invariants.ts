import type { Vec2, Vec3 } from '../math/types';
import {
  clipConvex,
  distanceToPolygonBoundary,
  isConvex,
  isSelfIntersecting,
  pointInPolygon,
  polygonsOverlap,
  signedArea,
} from '../math/polygon';
import { distance, dot, normalize, rightNormal, sub } from '../math/vec';
import { laneRefKey } from '../network/laneLinks';
import { GUARDRAIL_TOUCH_TOLERANCE, PARALLEL_TOUCH_ANGLE } from '../network/rules';
import { nearlyParallel } from '../math/vec';
import { laneRoadClass, laneRoadClassesOf } from '../network/segmentSpeed';
import { type LaneInfo, isExpresswayOrHighway, isMotorUse } from '../network/crossSections';
import type { RoadNetwork } from '../network/RoadNetwork';
import { innerPart, mainUnderChains } from '../network/mainCrossSite';
import { endWidths, segmentProfile, segmentProfileLenient } from '../network/segmentProfile';
import type { CrossSectionElement, NodeId, SegmentId } from '../network/types';
import type { GeometryCache } from './GeometryCache';
import { WAITING_ZONE_MIN_LENGTH } from './constants';
import { LAYER_DZ } from './tunnel';
import { type PierObstacle, PIER_COLUMN_RADIUS, PIER_SIDE_CLEARANCE, circleHits, columnPoint, junctionObstacles, segmentObstacles } from './piers';
import { signalPlanProblems } from './signalPlanCheck';
import type { JunctionGeometry, Pier, SegmentEnd, SegmentGeometry, SurfaceStrip } from './types';

// 几何不变量检查（architecture.md 第 12 节）。测试用，也可以在开发时对整张地图跑一遍找 bug。

const TOL = 0.01;

function xy(p: Vec3): Vec2 {
  return { x: p.x, y: p.y };
}

/** 路段整个路面的外轮廓（最左元素的左边缘 + 最右元素的右边缘倒序）。 */
export function segmentOutline(g: SegmentGeometry): Vec3[] {
  const left = g.surfaces[0]!.left;
  const right = g.surfaces[g.surfaces.length - 1]!.right;
  return [...left, ...[...right].reverse()];
}

/**
 * 路段的条带按采样点分组：相邻、点数相同、首点相接的元素条带归为一条连续的带。
 * 没有附加车道渐变、没有三角区裁剪的路段只有一条带（整个路面）；被裁剪或跳过采样点的条带各自成带。
 */
interface Band {
  readonly left: readonly Vec3[];
  readonly right: readonly Vec3[];
  /** 带的左、右边缘是路段最外侧的护栏。 */
  readonly leftBarrier: boolean;
  readonly rightBarrier: boolean;
}

function isBarrier(e: CrossSectionElement): boolean {
  return e.kind === 'median' && e.style === 'barrier';
}

/** holdsMain：路段是辅路组合路段（中间分隔带里有单独下穿、上跨的主幅），宽的分隔带处断开。 */
function segmentBands(g: SegmentGeometry, holdsMain: boolean, mainUnder: boolean): Band[] {
  const strips = g.surfaces;
  const bands: Band[] = [];
  let first = 0;
  let last = strips.length - 1;
  if (mainUnder) {
    // 主幅下穿：横断面外侧那半条绿化带不随主幅下到槽里、留在地面上（#267），不是主路的路面，不参与重叠检查
    const road = (s: SurfaceStrip): boolean => s.element.kind === 'lane' || (s.element.kind === 'median' && s.element.style === 'paint');
    while (first < last && !road(strips[first]!)) first++;
    while (last > first && !road(strips[last]!)) last--;
  }
  const close = (lastIdx: number) => {
    const a = strips[first]!;
    const b = strips[lastIdx]!;
    bands.push({
      left: a.left,
      right: b.right,
      leftBarrier: first === 0 && isBarrier(a.element),
      rightBarrier: lastIdx === strips.length - 1 && isBarrier(b.element),
    });
  };
  let k = first + 1;
  for (; k <= last; k++) {
    if (holdsMain && wideMedian(strips[k]!) && k + 1 < strips.length) {
      // 主幅从这条分隔带的位置穿过，分隔带不参与重叠检查
      close(k - 1);
      first = ++k;
      continue;
    }
    if (!sameSampling(strips[k - 1]!, strips[k]!)) {
      close(k - 1);
      first = k;
    }
  }
  if (first <= last) close(last);
  return bands;
}

/** 能容下一条路的中间分隔带最窄宽度。 */
const WIDE_MEDIAN = 3;

function wideMedian(s: SurfaceStrip): boolean {
  return s.element.kind === 'median' && s.left.length > 0 && distance(xy(s.left[0]!), xy(s.right[0]!)) >= WIDE_MEDIAN;
}

function sameSampling(a: SurfaceStrip, b: SurfaceStrip): boolean {
  if (a.right.length !== b.left.length || a.right.length === 0) return false;
  const p = a.right[0]!;
  const q = b.left[0]!;
  return Math.abs(p.x - q.x) < 1e-9 && Math.abs(p.y - q.y) < 1e-9;
}

/**
 * 参与重叠检查的一块路面。路段按采样区间切成小四边形，各自带局部高程；
 * 路口多边形、人行道转角、三角区是整块。
 */
interface Piece {
  readonly name: string;
  /** 同一路段的小块、同一节点的多边形和转角属于一组，组内不互查。 */
  readonly group: string;
  readonly pts: Vec2[];
  readonly z: number;
  readonly box: [number, number, number, number];
  /** 路段小块：左右边缘线段和两侧是不是护栏（护栏贴合豁免用）。 */
  readonly band?: { readonly l0: Vec2; readonly l1: Vec2; readonly r0: Vec2; readonly r1: Vec2; readonly leftBarrier: boolean; readonly rightBarrier: boolean };
  readonly segment?: SegmentId;
  /** 三角区：与这些路段（节点的臂）沿边缘相接，采样不同造成的毫米级重叠不算。 */
  readonly touches?: ReadonlySet<SegmentId>;
}

function piece(name: string, group: string, pts3: readonly Vec3[], extra: Partial<Piece> = {}): Piece {
  const pts = pts3.map(xy);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let z = 0;
  for (const p of pts3) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
    z += p.z;
  }
  return { name, group, pts, z: z / pts3.length, box: [minX, minY, maxX, maxY], ...extra };
}


export interface InvariantOptions {
  /**
   * 允许退化的路口（JunctionGeometry.degraded）：只能由删除路段产生，规划会拒绝。
   * 允许时退化路口仍须是简单的逆时针多边形，但不检查它与相邻路面是否重叠。
   */
  readonly allowDegraded?: boolean;
}

/** 重叠区域在路段小块横向（垂直于小块方向）上的宽度；q 是另一块的轮廓。 */
function lateralDepth(band: NonNullable<Piece['band']>, quad: readonly Vec2[], other: readonly Vec2[]): number {
  const ccw = signedArea(quad) >= 0 ? quad : [...quad].reverse();
  if (!isConvex(ccw)) return Infinity;
  const o = signedArea(other) >= 0 ? other : [...other].reverse();
  const overlap = clipConvex(o, ccw);
  if (overlap.length < 3) return 0;
  const n = rightNormal(normalize(sub(band.l1, band.l0)));
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of overlap) {
    const v = dot(p, n);
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  return hi - lo;
}

/** 重叠区域靠小块的左边缘还是右边缘。 */
function touchSide(band: NonNullable<Piece['band']>, quad: readonly Vec2[], other: readonly Vec2[]): 'left' | 'right' | null {
  const ccw = signedArea(quad) >= 0 ? quad : [...quad].reverse();
  const o = signedArea(other) >= 0 ? other : [...other].reverse();
  if (!isConvex(ccw)) return null;
  const overlap = clipConvex(o, ccw);
  if (overlap.length === 0) return null;
  let cx = 0;
  let cy = 0;
  for (const p of overlap) {
    cx += p.x;
    cy += p.y;
  }
  const c = { x: cx / overlap.length, y: cy / overlap.length };
  const dl = distanceToPolygonBoundary(c, [band.l0, band.l1]);
  const dr = distanceToPolygonBoundary(c, [band.r0, band.r1]);
  return dl <= dr ? 'left' : 'right';
}

/**
 * 两块路面的重叠可以豁免：
 * - 红线贴合（docs/modules/ramp-geometry.md"分合流节点和分幅点"，与规划时 planBase.ts 的条件相同）：两条路段的小块，重叠深度 ≤ GUARDRAIL_TOUCH_TOLERANCE，
 *   并且接触的两侧都是路段最外侧的护栏，或两小块方向夹角不超过 PARALLEL_TOUCH_ANGLE（弯道上贴合的两条路有毫米到厘米级重叠）；
 * - 三角区与相接的臂：沿边缘相接，两边的采样点不同，重叠深度 ≤ TOL。
 */
function exempt(A: Piece, B: Piece): boolean {
  if (A.band && B.band) {
    const depth = Math.min(lateralDepth(A.band, A.pts, B.pts), lateralDepth(B.band, B.pts, A.pts));
    if (depth > GUARDRAIL_TOUCH_TOLERANCE) return false;
    const sa = touchSide(A.band, A.pts, B.pts);
    const sb = touchSide(B.band, B.pts, A.pts);
    const barrier = (p: Piece, side: 'left' | 'right' | null) => (side === 'left' ? p.band!.leftBarrier : side === 'right' ? p.band!.rightBarrier : false);
    if (barrier(A, sa) && barrier(B, sb)) return true;
    const dir = (b: NonNullable<Piece['band']>) => ({ x: b.l1.x - b.l0.x + b.r1.x - b.r0.x, y: b.l1.y - b.l0.y + b.r1.y - b.r0.y });
    return sa !== null && sb !== null && nearlyParallel(dir(A.band), dir(B.band), PARALLEL_TOUCH_ANGLE);
  }
  const [seg, area] = A.band ? [A, B] : B.band ? [B, A] : [null, null];
  if (!seg || !area?.touches || seg.segment === undefined || !area.touches.has(seg.segment)) return false;
  return lateralDepth(seg.band!, seg.pts, area.pts) <= TOL;
}

/** 检查全部几何不变量，返回违反项（空数组表示通过）。 */
export function checkGeometryInvariants(net: RoadNetwork, cache: GeometryCache, opts: InvariantOptions = {}): string[] {
  const errors: string[] = [];
  const pieces: Piece[] = [];
  const mainUnder = mainUnderChains(net, net.nodeIds());

  for (const sid of net.segmentIds()) {
    const g = cache.getSegment(sid);
    if (!g) {
      errors.push(`路段 ${sid} 没有几何`);
      continue;
    }
    for (const s of g.surfaces) {
      if (s.left.length !== s.right.length) errors.push(`路段 ${sid} 元素 ${s.elementIndex} 左右点数不同`);
    }
    errors.push(...checkSegmentOrder(sid, g));
    const seg = net.getSegment(sid)!;
    const holdsMain = innerPart(net, seg.start, sid) !== null || innerPart(net, seg.end, sid) !== null;
    for (const band of segmentBands(g, holdsMain, mainUnder.has(sid))) {
      const L = band.left;
      const R = band.right;
      if (isSelfIntersecting([...L, ...[...R].reverse()].map(xy))) errors.push(`路段 ${sid} 的路面轮廓自相交（弯道内侧翻折？）`);
      for (let i = 0; i + 1 < L.length; i++) {
        const quad = [L[i]!, L[i + 1]!, R[i + 1]!, R[i]!];
        const b = { l0: xy(L[i]!), l1: xy(L[i + 1]!), r0: xy(R[i]!), r1: xy(R[i + 1]!), leftBarrier: band.leftBarrier, rightBarrier: band.rightBarrier };
        pieces.push(piece(`路段 ${sid}`, `s${sid}`, quad, { band: b, segment: sid }));
      }
    }
  }

  for (const nid of net.nodeIds()) {
    const j = cache.getJunction(nid);
    if (!j) {
      errors.push(`节点 ${nid} 没有路口几何`);
      continue;
    }
    errors.push(...checkJunction(net, cache, j));
    errors.push(...checkControl(j));
    if (j.degraded) {
      if (!opts.allowDegraded) errors.push(`路口 ${nid} 的形状退化了（直线转角或凸包）`);
      continue;
    }
    const touches = j.gore ? new Set(j.arms.map((a) => a.segmentId)) : undefined;
    if (j.polygon.length) pieces.push(piece(j.gore ? `三角区 ${nid}` : `路口 ${nid}`, `n${nid}`, j.polygon, { touches }));
    j.sidewalkCorners.forEach((c, k) => pieces.push(piece(`路口 ${nid} 人行道转角 ${k}`, `n${nid}`, c)));
  }

  errors.push(...checkPierPlacement(net, cache));

  // 不同对象的路面互不重叠；平面上重叠的地方高差必须够净空（立体交叉）
  pieces.sort((p, q) => p.box[0] - q.box[0]);
  const reported = new Set<string>();
  for (let a = 0; a < pieces.length; a++) {
    const A = pieces[a]!;
    for (let b = a + 1; b < pieces.length; b++) {
      const B = pieces[b]!;
      if (B.box[0] > A.box[2]) break;
      if (A.group === B.group) continue;
      if (A.box[1] > B.box[3] || B.box[1] > A.box[3]) continue;
      if (Math.abs(A.z - B.z) >= LAYER_DZ) continue;
      const key = A.name < B.name ? `${A.name}|${B.name}` : `${B.name}|${A.name}`;
      if (reported.has(key)) continue;
      if (polygonsOverlap(A.pts, B.pts) && !exempt(A, B)) {
        reported.add(key);
        errors.push(`${A.name} 与 ${B.name} 的路面重叠（高差 ${Math.abs(A.z - B.z).toFixed(2)} m）`);
      }
    }
  }
  return errors;
}

/**
 * 路段上的元素和中心线不交叉：同一套采样的相邻条带，每个采样点上两条带的宽度都不为负（车道互不重叠，对向两侧车道边不交叉）；
 * 中心黄线两两不相交（双黄线保持平行）。
 */
function checkSegmentOrder(sid: SegmentId, g: SegmentGeometry): string[] {
  const errors: string[] = [];
  const strips = g.surfaces;
  for (let k = 1; k < strips.length; k++) {
    const a = strips[k - 1]!;
    const b = strips[k]!;
    if (!sameSampling(a, b)) continue;
    for (let i = 0; i < a.left.length; i++) {
      const span = sub(xy(b.right[i]!), xy(a.left[i]!));
      if (Math.hypot(span.x, span.y) < TOL) continue;
      const d = normalize(span);
      const wa = dot(sub(xy(a.right[i]!), xy(a.left[i]!)), d);
      const wb = dot(sub(xy(b.right[i]!), xy(b.left[i]!)), d);
      if (wa < -TOL || wb < -TOL) {
        errors.push(`路段 ${sid} 元素 ${a.elementIndex} 与 ${b.elementIndex} 在采样点 ${i} 交叉`);
        break;
      }
    }
  }
  const yellow = g.markings.filter((m) => m.kind === 'center-line').map((m) => m.points.map(xy));
  for (let p = 0; p < yellow.length; p++) {
    for (let q = p + 1; q < yellow.length; q++) {
      if (polylinesCross(yellow[p]!, yellow[q]!)) {
        errors.push(`路段 ${sid} 的中心黄线相交`);
        return errors;
      }
    }
  }
  return errors;
}

/** 两条折线有没有严格相交的线段（端点相接、共线不算）。 */
function polylinesCross(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  const side = (o: Vec2, p: Vec2, q: Vec2) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  for (let i = 0; i + 1 < a.length; i++) {
    const p0 = a[i]!;
    const p1 = a[i + 1]!;
    for (let j = 0; j + 1 < b.length; j++) {
      const q0 = b[j]!;
      const q1 = b[j + 1]!;
      if (Math.max(q0.x, q1.x) < Math.min(p0.x, p1.x) || Math.max(p0.x, p1.x) < Math.min(q0.x, q1.x)) continue;
      if (Math.max(q0.y, q1.y) < Math.min(p0.y, p1.y) || Math.max(p0.y, p1.y) < Math.min(q0.y, q1.y)) continue;
      const d1 = side(p0, p1, q0);
      const d2 = side(p0, p1, q1);
      const d3 = side(q0, q1, p0);
      const d4 = side(q0, q1, p1);
      if (d1 * d2 < -1e-12 && d3 * d4 < -1e-12) return true;
    }
  }
  return false;
}

/**
 * 路段这一端的机动车道（有效横断面），去掉在这一端渐变到 0 的附加车道和变宽点在这一端收掉、新增的车道
 * （它们在节点上没有前后连接）。
 */
function endMotorLanes(net: RoadNetwork, cache: GeometryCache, sid: SegmentId, end: SegmentEnd): LaneInfo[] {
  const seg = net.getSegment(sid)!;
  const p = segmentProfile(net, seg);
  const aux = seg.auxLanes ?? [];
  // 变宽点收掉、新增的车道在 t.end 一端没有；进口道展宽的新车道和出口道展宽车道只在 t.end 一端有
  const gone = new Set(
    (cache.getSegment(sid)?.transitionLanes ?? []).filter((t) => (t.kind === 'approach' || t.kind === 'exit' ? t.end !== end : t.end === end)).map((t) => t.laneIndex),
  );
  return p.lanes.filter((l) => {
    if (!isMotorUse(l.use) || gone.has(l.laneIndex)) return false;
    if (l.laneIndex < p.firstAuxLane) return true;
    const a = aux[l.laneIndex - p.firstAuxLane];
    const taper = end === 'start' ? a?.startTaper : a?.endTaper;
    return !(taper !== undefined && taper > 0);
  });
}

const STOP_KINDS = new Set(['stop-line', 'yield-line', 'stop-sign-line']);

/**
 * 分合流节点、分幅点、匝道分岔节点不是路口（docs/modules/ramp-geometry.md"分合流节点和分幅点"）：没有控制方式、流向、禁行标志、人行道转角，
 * 关联路段在这一端没有停止线、让行线和导向箭头；分合流节点、匝道分岔节点的三角区逆时针、简单、面积 > 0。
 */
function checkNonIntersection(cache: GeometryCache, j: JunctionGeometry): string[] {
  const errors: string[] = [];
  const nid = j.nodeId;
  const name = j.kind === 'dual-split' ? '分幅点' : j.kind === 'transition' ? '变宽点' : j.kind === 'ramp-fork' ? '匝道分岔节点' : '分合流节点';
  if (j.control !== null || j.movements.length || j.approachBans.length) {
    errors.push(`${name} ${nid} 有控制方式、流向、禁行标志`);
  }
  if (j.sidewalkCorners.length) errors.push(`${name} ${nid} 有人行道转角`);
  if (j.kind === 'dual-split' || j.kind === 'transition') {
    if (j.polygon.length) errors.push(`${name} ${nid} 有路口多边形`);
  } else if (!j.gore) {
    errors.push(`${name} ${nid} 没有三角区（形状做不出三角区）`);
  } else {
    const poly = j.polygon.map(xy);
    if (!(poly.length >= 3 && signedArea(poly) > 0)) errors.push(`${name} ${nid} 的三角区不是逆时针或面积为 0`);
    if (isSelfIntersecting(poly)) errors.push(`${name} ${nid} 的三角区自相交`);
  }
  for (const arm of j.arms) {
    const g = cache.getSegment(arm.segmentId);
    if (!g) continue;
    const port = xy(arm.portCenter);
    const near = g.markings.some((m) => STOP_KINDS.has(m.kind) && m.points.some((p) => distance(xy(p), port) < 5));
    if (near) errors.push(`${name} ${nid}：路段 ${arm.segmentId} 在这一端有停止线或让行线`);
    // 导向箭头画在驶入节点的车道上：end 端是 forward 车道，start 端是 backward 车道
    const inboundDir = arm.end === 'end' ? 'forward' : 'backward';
    const arrows = g.laneArrows.some((a) => !a.ramp && g.lanes.find((l) => l.laneIndex === a.laneIndex)?.direction === inboundDir);
    if (arrows) errors.push(`${name} ${nid}：路段 ${arm.segmentId} 在这一端有导向箭头`);
  }
  return errors;
}

function checkJunction(net: RoadNetwork, cache: GeometryCache, j: JunctionGeometry): string[] {
  const errors: string[] = [];
  const nid = j.nodeId;
  if (j.kind === 'merge' || j.kind === 'diverge' || j.kind === 'dual-split' || j.kind === 'transition' || j.kind === 'ramp-fork') errors.push(...checkNonIntersection(cache, j));
  if (j.kind === 'transition') errors.push(...checkTransition(cache, j));
  if (j.kind === 'junction') {
    const poly = j.polygon.map(xy);
    if (poly.length < 3) errors.push(`路口 ${nid} 多边形点数不足`);
    const area = signedArea(poly);
    if (!(area > 0)) errors.push(`路口 ${nid} 多边形不是逆时针或面积为 0（${area}）`);
    if (isSelfIntersecting(poly)) errors.push(`路口 ${nid} 多边形自相交`);
    if (j.polygon.some((p) => p.z !== j.position.z)) errors.push(`路口 ${nid} 多边形高程不等于节点高程`);
    j.sidewalkCorners.forEach((c, k) => {
      const pc = c.map(xy);
      if (!(signedArea(pc) > 0)) errors.push(`路口 ${nid} 人行道转角 ${k} 不是逆时针`);
      if (isSelfIntersecting(pc)) errors.push(`路口 ${nid} 人行道转角 ${k} 自相交`);
    });
    if (j.arms.some((a) => a.capped)) errors.push(`路口 ${nid} 的退让被截断（路段太短）`);
  }

  // 路段端口落在路口边界上
  for (const arm of j.arms) {
    const g = cache.getSegment(arm.segmentId);
    if (!g) continue;
    const idx = arm.end === 'start' ? 0 : g.centerline.points.length - 1;
    const c = g.centerline.points[idx]!;
    if (Math.abs(c.z - j.position.z) > 1e-9) errors.push(`路段 ${arm.segmentId} 在节点 ${nid} 处的高程与节点不一致`);
    if (Math.abs(arm.cutback - (arm.end === 'start' ? g.startCutback : g.endCutback)) > 1e-12) {
      errors.push(`路段 ${arm.segmentId} 的退让与路口 ${nid} 不一致`);
    }
    if (j.kind !== 'junction') continue;
    const poly = j.polygon.map(xy);
    const corners = j.sidewalkCorners.map((cc) => cc.map(xy));
    // 辅路接入口的直通臂由路口里的弯道接过去：断开的元素停在开口边缘（查多边形），其余元素接着画在弯道上（查弯道条带端点）
    const sj = j.sideJoin && j.sideJoin.through.includes(arm.segmentId) ? j.sideJoin : null;
    // 路段表面的元素序号按有效横断面排；进口道展宽在另一端添的车道在这一端宽度为 0、没有端口，
    // 弯道和 drop 按这一端有效的元素排（与 endElements 一致），序号要换算过去
    const seg = net.getSegment(arm.segmentId);
    const profile = seg ? segmentProfileLenient(net, seg) : null;
    const widths = profile ? endWidths(profile, arm.end) : [];
    const junctionIndex = (e: number): number => {
      let k = 0;
      for (let i = 0; i < widths.length; i++) {
        if (i === e) return widths[i]! <= 1e-9 ? -1 : k;
        if (widths[i]! > 1e-9) k++;
      }
      return e;
    };
    for (const s of g.surfaces) {
      const e = junctionIndex(s.elementIndex);
      if (e < 0) continue;
      // 画线分隔把一个元素拆成几条条带：只有靠这一端的那一条接着端口
      const same = g.surfaces.filter((x) => x.elementIndex === s.elementIndex);
      if (same.length > 1 && s !== (arm.end === 'start' ? same[0] : same[same.length - 1])) continue;
      if (sj && !sj.drop.includes(e)) {
        const strip = j.bend?.surfaces.find((b) => b.elementIndex === e);
        const bendEnd = sj.through[0] === arm.segmentId ? 0 : (strip ? strip.left.length - 1 : 0);
        const seam = strip ? [strip.left[bendEnd]!, strip.right[bendEnd]!] : [];
        const k = arm.end === 'start' ? 0 : s.left.length - 1;
        const ok = [s.left[k]!, s.right[k]!].every((p) => seam.some((q) => distance(xy(p), xy(q)) <= TOL));
        if (!ok) errors.push(`路段 ${arm.segmentId} 元素 ${s.elementIndex} 的端口点没有接上路口 ${nid} 里的弯道`);
        continue;
      }
      // 被三角区裁剪的条带点数比中心线少，端口点按条带自己的首末点取
      const k = arm.end === 'start' ? 0 : s.left.length - 1;
      for (const p of [s.left[k]!, s.right[k]!]) {
        const q = xy(p);
        const onPoly = distanceToPolygonBoundary(q, poly) <= TOL;
        const onCorner = corners.some((cc) => distanceToPolygonBoundary(q, cc) <= TOL);
        const ok = s.element.kind === 'sidewalk' ? onPoly || onCorner : onPoly;
        if (!ok) {
          errors.push(`路段 ${arm.segmentId} 元素 ${s.elementIndex} 的端口点不在路口 ${nid} 的边界上`);
          break;
        }
      }
    }
  }

  if (j.kind === 'dead-end') return errors;

  // 车道连接
  // 掉头段里的掉头接在掉头段上游端（SegmentUturnZone.laneSplit）的车道点上，其余连接接在车道端点上
  const laneEnd = (segId: number, laneIndex: number, which: 'first' | 'last', zone = false): Vec3 | null => {
    const g = cache.getSegment(segId);
    const k = g ? g.lanes.findIndex((x) => x.laneIndex === laneIndex) : -1;
    if (k < 0) return null;
    const l = g!.lanes[k]!;
    const pts = l.path.points;
    if (zone) {
      const end = (l.direction === 'forward') === (which === 'last') ? 'end' : 'start';
      const z = g!.uturnZones.find((u) => u.end === end);
      return z ? pts[z.laneSplit[k]!]! : null;
    }
    return which === 'first' ? pts[0]! : pts[pts.length - 1]!;
  };
  const polygon = j.polygon.map(xy);
  for (const c of j.connections) {
    if ((c.from.segment === c.to.segment) !== (c.turn === 'uturn')) errors.push(`路口 ${nid} 的连接转向与臂不符（掉头必须回到同一条臂）`);
    if (c.turn === 'uturn') {
      // 掉头只出现在双向、非快速路的臂上（双向由"从驶入车道到同一条臂的驶出车道"保证）
      const seg = net.getSegment(c.from.segment)!;
      const cs = net.getCrossSection(seg.crossSectionId)!;
      const classes = laneRoadClassesOf(net, seg);
      if ([c.from, c.to].some((r) => isExpresswayOrHighway(laneRoadClass(classes, cs, r.laneIndex)))) errors.push(`路口 ${nid}：快速路或高速公路（路段 ${c.from.segment}）上有掉头连接`);
      const pts = c.path.points.slice(1, -1).map(xy);
      // 掉头段里的掉头在路段上，放不放得下由几何层按掉头段范围检查（uturnZone.ts）
      if (!c.uturnZone && pts.some((p) => !pointInPolygon(p, polygon) && distanceToPolygonBoundary(p, polygon) > TOL)) {
        errors.push(`路口 ${nid}：路段 ${c.from.segment} 的掉头路径超出路口多边形`);
      }
    }
    const a = laneEnd(c.from.segment, c.from.laneIndex, 'last', c.uturnZone);
    const b = laneEnd(c.to.segment, c.to.laneIndex, 'first', c.uturnZone);
    const pts = c.path.points;
    if (!a || !b) {
      errors.push(`路口 ${nid} 的连接引用了不存在的车道`);
      continue;
    }
    if (distance(xy(a), xy(pts[0]!)) > TOL || Math.abs(a.z - pts[0]!.z) > TOL) {
      errors.push(`路口 ${nid} 连接起点与进口车道终点不重合`);
    }
    if (distance(xy(b), xy(pts[pts.length - 1]!)) > TOL || Math.abs(b.z - pts[pts.length - 1]!.z) > TOL) {
      errors.push(`路口 ${nid} 连接终点与出口车道起点不重合`);
    }
  }
  // 每条进口机动车道至少一个去向；每个有出口机动车道的路段至少有一条连接进入
  // 接入口的主路和没有横路那一侧的辅路零长度直连（sideJoin.ts 的 throughLinks），不进路口的连接
  const throughIn = new Set<string>();
  const throughOut = new Set<string>();
  for (const [a, b, c, d] of j.sideJoin?.throughLinks ?? []) {
    throughIn.add(laneRefKey({ segment: a, laneIndex: b }));
    throughOut.add(laneRefKey({ segment: c, laneIndex: d }));
  }
  const lanesAt = (sid: SegmentId, end: SegmentEnd) => endMotorLanes(net, cache, sid, end);
  for (const arm of j.arms) {
    const lanes = lanesAt(arm.segmentId, arm.end);
    const inbound = lanes.filter((l) => (arm.end === 'end' ? l.direction === 'forward' : l.direction === 'backward'));
    const outbound = lanes.filter((l) => (arm.end === 'start' ? l.direction === 'forward' : l.direction === 'backward'));
    const othersHaveExit = j.arms.some((o) => {
      if (o.segmentId === arm.segmentId) return false;
      return lanesAt(o.segmentId, o.end).some((l) => (o.end === 'start' ? l.direction === 'forward' : l.direction === 'backward'));
    });
    if (othersHaveExit) {
      for (const l of inbound) {
        if (throughIn.has(laneRefKey({ segment: arm.segmentId, laneIndex: l.laneIndex }))) continue;
        if (!j.connections.some((c) => c.from.segment === arm.segmentId && c.from.laneIndex === l.laneIndex)) {
          errors.push(`路口 ${nid}：路段 ${arm.segmentId} 的进口车道 ${l.laneIndex} 没有去向`);
        }
      }
    }
    const othersHaveEntry = j.arms.some((o) => {
      if (o.segmentId === arm.segmentId) return false;
      return lanesAt(o.segmentId, o.end).some((l) => (o.end === 'end' ? l.direction === 'forward' : l.direction === 'backward'));
    });
    // 玩家编辑过连接的路口可以不让任何车驶入某条臂
    const edited = net.getNode(nid)!.laneLinks !== undefined;
    const needsEntry = outbound.some((l) => !throughOut.has(laneRefKey({ segment: arm.segmentId, laneIndex: l.laneIndex })));
    if (!edited && needsEntry && othersHaveEntry && !j.connections.some((c) => c.to.segment === arm.segmentId)) {
      errors.push(`路口 ${nid}：没有连接进入路段 ${arm.segmentId}`);
    }
  }
  return errors;
}

/**
 * 流向和生效的控制方式：每条机动车连接恰好属于一个流向，冲突对称，
 * 自动配时（玩家没有存方案）满足修改操作对方案的全部要求。玩家存的方案由修改操作和联动保证。
 */
function checkControl(j: JunctionGeometry): string[] {
  const errors: string[] = [];
  const nid = j.nodeId;
  const seen = new Set<number>();
  for (const m of j.movements) {
    for (const k of m.connections) {
      const c = j.connections[k];
      if (!c || c.from.segment !== m.from || c.to.segment !== m.to) errors.push(`路口 ${nid} 的流向 ${m.from}→${m.to} 含有不属于它的连接 ${k}`);
      if (seen.has(k)) errors.push(`路口 ${nid} 的连接 ${k} 属于不止一个流向`);
      seen.add(k);
    }
  }
  j.movementConflicts.forEach((xs, i) => {
    for (const k of xs) if (!j.movementConflicts[k]?.includes(i)) errors.push(`路口 ${nid} 的流向冲突 ${i}–${k} 不对称`);
  });
  const c = j.control;
  if (c?.kind === 'signal' && c.autoPlan) {
    for (const p of signalPlanProblems(j, c.plan)) errors.push(`路口 ${nid} 的自动配时不合法：${p}`);
  }
  // 待行区只在左转（待转区）、直行（直行待行区）连接上，长度 ≥ 6 m 且在路径以内
  j.connections.forEach((conn, k) => {
    if (conn.waitStop === undefined) return;
    const len = conn.path.lengths[conn.path.lengths.length - 1]!;
    if ((conn.turn !== 'left' && conn.turn !== 'straight') || !(conn.waitStop >= WAITING_ZONE_MIN_LENGTH && conn.waitStop < len)) {
      errors.push(`路口 ${nid} 的连接 ${k} 的待转区不合法（${conn.waitStop} m）`);
    }
  });
  return errors;
}

/** 要检查的桥墩：默认是几何缓存的桥墩层。 */
export interface PierSource {
  segment(id: SegmentId): readonly Pier[];
  junction(id: NodeId): readonly Pier[];
}

/** 网格边长（米）：桥墩检查按它给不能立的路面分桶。 */
const PIER_CHECK_CELL = 32;

/**
 * 桥墩不在不能立的地方：每根柱子（半径 + 安全带）不碰到别的对象比桥面底部低的车道、人行道、画线分隔带、路口多边形、三角区。
 * 与桥墩层的布置用同一套"不能立"的定义，但这里不用路网的空间索引，直接对全部路面分桶查找。
 */
export function checkPierPlacement(net: RoadNetwork, cache: GeometryCache, source?: PierSource): string[] {
  const src: PierSource = source ?? {
    segment: (id) => cache.getSegmentPiers(id)?.piers ?? [],
    junction: (id) => cache.getJunctionPiers(id)?.piers ?? [],
  };
  const owners: { name: string; key: string; piers: readonly Pier[] }[] = [];
  for (const id of net.segmentIds()) owners.push({ name: `路段 ${id}`, key: `s${id}`, piers: src.segment(id) });
  for (const id of net.nodeIds()) owners.push({ name: `路口 ${id}`, key: `n${id}`, piers: src.junction(id) });
  if (owners.every((o) => o.piers.length === 0)) return [];

  const cells = new Map<string, { o: PierObstacle; name: string; key: string }[]>();
  const add = (o: PierObstacle, name: string, key: string) => {
    for (let ix = Math.floor(o.minX / PIER_CHECK_CELL); ix <= Math.floor(o.maxX / PIER_CHECK_CELL); ix++) {
      for (let iy = Math.floor(o.minY / PIER_CHECK_CELL); iy <= Math.floor(o.maxY / PIER_CHECK_CELL); iy++) {
        const k = `${ix},${iy}`;
        let cell = cells.get(k);
        if (!cell) cells.set(k, (cell = []));
        cell.push({ o, name, key });
      }
    }
  };
  for (const id of net.segmentIds()) {
    const g = cache.getSegment(id);
    if (g) for (const o of segmentObstacles(g)) add(o, `路段 ${id}`, `s${id}`);
  }
  for (const id of net.nodeIds()) {
    const j = cache.getJunction(id);
    if (j) for (const o of junctionObstacles(j)) add(o, `路口 ${id}`, `n${id}`);
  }

  // 留一点数值余量：布置时二分细化到的点正好在边界外
  const r = PIER_COLUMN_RADIUS + PIER_SIDE_CLEARANCE - 1e-6;
  const errors: string[] = [];
  for (const owner of owners) {
    owner.piers.forEach((p, k) => {
      for (const u of p.columns) {
        const c = columnPoint(p, u);
        const hit = new Set<string>();
        for (let ix = Math.floor((c.x - r) / PIER_CHECK_CELL); ix <= Math.floor((c.x + r) / PIER_CHECK_CELL); ix++) {
          for (let iy = Math.floor((c.y - r) / PIER_CHECK_CELL); iy <= Math.floor((c.y + r) / PIER_CHECK_CELL); iy++) {
            for (const e of cells.get(`${ix},${iy}`) ?? []) {
              if (e.key === owner.key || e.o.minZ >= p.position.z || !circleHits(e.o, c, r)) continue;
              hit.add(e.name);
            }
          }
        }
        if (hit.size > 0) {
          errors.push(`${owner.name} 的第 ${k} 根桥墩：柱子立在 ${[...hit].sort().join('、')} 的路面上`);
          return;
        }
      }
    });
  }
  return errors;
}

/**
 * 变宽点（docs/modules/ramp-geometry.md"变宽点"）：两条臂在节点处的路面外缘逐个重合（较宽一条渐变到较窄一条的横断面），
 * 较宽一条的元素条带在节点处与较窄一条对应元素的条带端点重合（容差 TOL），较宽路段有渐变段。
 */
function checkTransition(cache: GeometryCache, j: JunctionGeometry): string[] {
  const errors: string[] = [];
  const nid = j.nodeId;
  const ends = j.arms.map((a) => {
    const g = cache.getSegment(a.segmentId);
    if (!g) return null;
    const pick = (pts: readonly Vec3[]) => (a.end === 'start' ? pts[0]! : pts[pts.length - 1]!);
    // 面向离开节点的方向看的左、右外缘
    const first = g.surfaces[0]!;
    const last = g.surfaces[g.surfaces.length - 1]!;
    const segLeft = xy(pick(first.left));
    const segRight = xy(pick(last.right));
    return { g, left: a.end === 'start' ? segLeft : segRight, right: a.end === 'start' ? segRight : segLeft };
  });
  const [a, b] = ends;
  if (!a || !b) return errors;
  // 一条的左外缘接另一条的右外缘
  if (distance(a.left, b.right) > TOL || distance(a.right, b.left) > TOL) errors.push(`变宽点 ${nid}：两条路的外缘在节点处没有对齐`);
  if (a.g.tapers.length + b.g.tapers.length === 0) errors.push(`变宽点 ${nid}：较宽的路段没有渐变段`);
  return errors;
}
