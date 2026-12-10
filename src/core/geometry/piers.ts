import type { Changeset } from '../commands/Changeset';
import type { Ground } from '../ground';
import { type Bounds, type SampledCurve, frameAt } from '../math/curve';
import { distanceToPolygonBoundary, pointInPolygon, signedArea, triangulate } from '../math/polygon';
import type { Vec2, Vec3 } from '../math/types';
import { rightNormal } from '../math/vec';
import { hasWater, pierBlockedByWater } from '../water';
import { totalWidth } from '../network/crossSections';
import { SpatialGrid } from '../network/SpatialGrid';
import type { CrossSectionElement, NodeId, SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';
import { DECK_THICKNESS, PIER_MAX_SPACING, PIER_MIN_ELEVATION } from './constants';
import { TUNNEL_WALL_THICKNESS, widenEdges } from './tunnel';
import type { JunctionGeometry, Pier, PierSpan, SegmentGeometry, SurfaceStrip } from './types';

// 桥墩层（决策记录"桥墩立墩规则"）：桥墩只立在路外空地或桥下道路的实体分隔带里。
// 路段、路口几何只给出理想位置（只看高度和间距）；这里在全部路段、路口几何算完之后，
// 对照桥下的路面决定实际位置：理想位置能立就不动，不能立就沿高架挪到最近能立的点，挪不开改用门式墩，仍然放不下就记为缺墩。
// 一个高架对象的桥墩只取决于它自己的几何和附近的路面，所以路面变化时只重算附近的高架。

/** 相邻两墩的最大跨径（米）：理想位置不能立、挪位之后允许的上限。常规仍按 PIER_MAX_SPACING 均分。 */
export const PIER_MAX_SPAN = 60;
/** 墩柱半径（米）。 */
export const PIER_COLUMN_RADIUS = 0.7;
/** 柱子边缘到车道、人行道等不能立墩的路面至少留的宽度：CJJ 37-2012（2016 年版）表 5.3.5 的安全带宽度 0.25 m。 */
export const PIER_SIDE_CLEARANCE = 0.25;
/** 桥面宽于此值时普通墩用两根柱子（横向 ±0.25 × 桥宽）。 */
export const PIER_TWIN_WIDTH = 14;
/** 门式墩横梁的最大跨度（两根柱子中心之间，米）。 */
export const PIER_GANTRY_MAX_SPAN = 40;
/** 柱子中心离高架中心线（路口桥墩是节点）的最远距离：附近路面的变化只影响这个范围内的高架。 */
export const PIER_REACH = PIER_GANTRY_MAX_SPAN + PIER_COLUMN_RADIUS + PIER_SIDE_CLEARANCE;

/** 柱子中心到不能立的路面至少这么远。 */
const CLEAR_RADIUS = PIER_COLUMN_RADIUS + PIER_SIDE_CLEARANCE;
/** 挪位时沿高架试探的步长（米）；找到能立的点后再朝理想位置二分细化。 */
const MOVE_STEP = 0.5;
/** 门式墩沿高架试探的步长（米）。 */
const GANTRY_STEP = 2;
/** 二分细化的次数：0.5 m 的步长细化到约 1.6 cm。 */
const REFINE_STEPS = 5;
/** 横向找柱位时，柱子中心放在不能立区间端点外这么远，避开端点上的舍入误差。 */
const EDGE_EPS = 1e-6;
/** 找路口多边形时查询范围外扩的距离：路口多边形可能伸出关联路段的索引包围盒。 */
const JUNCTION_PAD = 30;

// ---------- 理想位置（路段、路口几何调用） ----------

/** 普通墩柱子的横向偏移（向右为正，从左到右）。 */
export function standardColumns(width: number): number[] {
  return width > PIER_TWIN_WIDTH ? [-width * 0.25, width * 0.25] : [0];
}

/**
 * 路段的理想桥墩：离地高度按两端线性近似，高于 PIER_MIN_ELEVATION 的连续区间按 ≤ PIER_MAX_SPACING 均分，每份中点一根
 * （相邻间距 ≤ 40 m，离区间两端 ≤ 20 m，跨过延续节点时间距也不超过 40 m）。桥墩画到地面由渲染层负责。
 */
export function idealSegmentPiers(
  curve: SampledCurve,
  s0: number,
  s1: number,
  zAt: (s: number) => number,
  width: number,
  ground: Ground,
): { piers: Pier[]; span: PierSpan | null } {
  const groundAt = (s: number) => {
    const p = frameAt(curve, s).point;
    return ground.heightAt(p.x, p.y);
  };
  const none = { piers: [], span: null };
  const za = zAt(s0) - groundAt(s0);
  const zb = zAt(s1) - groundAt(s1);
  if (Math.max(za, zb) <= PIER_MIN_ELEVATION || s1 <= s0) return none;
  let a = s0;
  let b = s1;
  if (za <= PIER_MIN_ELEVATION) a = s0 + ((PIER_MIN_ELEVATION - za) / (zb - za)) * (s1 - s0);
  if (zb <= PIER_MIN_ELEVATION) b = s0 + ((PIER_MIN_ELEVATION - za) / (zb - za)) * (s1 - s0);
  const len = b - a;
  if (len <= 0) return none;
  const n = Math.max(1, Math.ceil(len / PIER_MAX_SPACING));
  const columns = standardColumns(width);
  const piers: Pier[] = [];
  for (let k = 0; k < n; k++) {
    const s = a + ((k + 0.5) * len) / n;
    const f = frameAt(curve, s);
    const p: Vec2 = f.point;
    piers.push({ position: { x: p.x, y: p.y, z: zAt(s) - DECK_THICKNESS }, direction: f.tangent, width, columns, gantry: false, station: s });
  }
  return { piers, span: { from: a, to: b } };
}

/** 高架路口中心的理想桥墩。 */
export function idealJunctionPier(position: Vec2, z: number, direction: Vec2, width: number): Pier {
  return {
    position: { x: position.x, y: position.y, z: z - DECK_THICKNESS },
    direction,
    width,
    columns: standardColumns(width),
    gantry: false,
    station: null,
  };
}

// ---------- 能不能立 ----------

/** 能立墩的横断面元素：实体分隔带（绿化带、护栏带）。画线分隔带、车道、人行道都不能立。 */
export function standable(e: CrossSectionElement): boolean {
  return e.kind === 'median' && e.style !== 'paint';
}

/** 一块不能立墩的路面（平面多边形）及其最低高程。 */
export interface PierObstacle {
  readonly pts: readonly Vec2[];
  readonly minZ: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function obstacle(pts3: readonly Vec3[]): PierObstacle {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  const pts: Vec2[] = [];
  for (const p of pts3) {
    pts.push({ x: p.x, y: p.y });
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z;
  }
  return { pts, minZ, minX, minY, maxX, maxY };
}

/**
 * 路段上不能立墩的路面：除实体分隔带以外每个元素条带的每个采样区间；隧道的暗埋段上面是地面，照常能立（铺满整条路段的条带两端都在暗埋段的区间跳过），
 * 敞开段整个挖开范围（路面外缘加挡墙厚）都不能立。
 */
export function segmentObstacles(g: SegmentGeometry): PierObstacle[] {
  const out: PierObstacle[] = [];
  const layers = g.tunnel?.layers;
  const covered = (strip: SurfaceStrip, i: number) => !!layers && strip.left.length === layers.length && layers[i] === 'covered' && layers[i + 1] === 'covered';
  for (const strip of g.surfaces) {
    if (standable(strip.element)) continue;
    const L = strip.left;
    const R = strip.right;
    for (let i = 0; i + 1 < L.length; i++) if (!covered(strip, i)) out.push(obstacle([L[i]!, L[i + 1]!, R[i + 1]!, R[i]!]));
  }
  for (const piece of g.tunnel?.pieces ?? []) {
    if (piece.kind !== 'open') continue;
    const { left: L, right: R } = widenEdges(piece.left, piece.right, TUNNEL_WALL_THICKNESS);
    for (let i = 0; i + 1 < L.length; i++) out.push(obstacle([L[i]!, L[i + 1]!, R[i + 1]!, R[i]!]));
  }
  return out;
}

/** 路口上不能立墩的路面：路口多边形（分合流节点是三角区）、人行道转角。 */
export function junctionObstacles(j: JunctionGeometry): PierObstacle[] {
  const out: PierObstacle[] = [];
  if (j.polygon.length >= 3) out.push(obstacle(j.polygon));
  for (const c of j.sidewalkCorners) if (c.length >= 3) out.push(obstacle(c));
  return out;
}

/** 半径 r 的圆（圆心 c）是否碰到这块路面。 */
export function circleHits(o: PierObstacle, c: Vec2, r: number): boolean {
  if (c.x + r < o.minX || c.x - r > o.maxX || c.y + r < o.minY || c.y - r > o.maxY) return false;
  return pointInPolygon(c, o.pts) || distanceToPolygonBoundary(c, o.pts) < r;
}

/** 路面的三角形（凸），横向找柱位时用；按需计算并缓存。 */
const triangleCache = new WeakMap<PierObstacle, readonly (readonly Vec2[])[]>();

function obstacleTriangles(o: PierObstacle): readonly (readonly Vec2[])[] {
  let t = triangleCache.get(o);
  if (!t) {
    const pts = o.pts;
    if (pts.length === 4) t = [[pts[0]!, pts[1]!, pts[2]!], [pts[0]!, pts[2]!, pts[3]!]];
    else t = triangulate(signedArea(pts) >= 0 ? pts : [...pts].reverse());
    triangleCache.set(o, t);
  }
  return t;
}

/** 直线 o + n·u 上满足 base + rate·u ∈ [min, max] 的 u 区间与 [a, b] 的交（每个约束 k 是一个方向，p 是基点）。 */
function clipLine(o: Vec2, n: Vec2, cons: readonly (readonly [Vec2, Vec2, number, number])[]): [number, number] | null {
  let a = -Infinity;
  let b = Infinity;
  for (const [k, p, min, max] of cons) {
    const base = (o.x - p.x) * k.x + (o.y - p.y) * k.y;
    const rate = n.x * k.x + n.y * k.y;
    if (Math.abs(rate) < 1e-15) {
      if (base < min || base > max) return null;
      continue;
    }
    const u1 = (min - base) / rate;
    const u2 = (max - base) / rate;
    a = Math.max(a, Math.min(u1, u2));
    b = Math.min(b, Math.max(u1, u2));
  }
  return a < b ? [a, b] : null;
}

/**
 * 直线 o + n·u（n 是单位向量）上离三角形 t 小于 r 的 u 区间。t 的 r 邻域是凸集（三角形本身、各边两侧 r 宽的矩形、各顶点半径 r 的圆的并），
 * 所以是一个区间，取各部分区间的最小、最大端点；不相交时为 null。
 */
function lineNearTriangle(t: readonly Vec2[], o: Vec2, n: Vec2, r: number): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  const take = (iv: [number, number] | null) => {
    if (!iv) return;
    lo = Math.min(lo, iv[0]);
    hi = Math.max(hi, iv[1]);
  };
  for (const c of t) {
    const dx = c.x - o.x;
    const dy = c.y - o.y;
    const along = dx * n.x + dy * n.y;
    const off2 = dx * dx + dy * dy - along * along;
    if (off2 < r * r) {
      const h = Math.sqrt(r * r - off2);
      take([along - h, along + h]);
    }
  }
  const ccw = signedArea(t) >= 0 ? 1 : -1;
  const inner: [Vec2, Vec2, number, number][] = [];
  for (let i = 0; i < t.length; i++) {
    const p = t[i]!;
    const q = t[(i + 1) % t.length]!;
    const L = Math.hypot(q.x - p.x, q.y - p.y);
    if (L < 1e-12) continue;
    const e = { x: (q.x - p.x) / L, y: (q.y - p.y) / L };
    const m = { x: -e.y, y: e.x };
    take(clipLine(o, n, [[e, p, 0, L], [m, p, -r, r]]));
    inner.push([{ x: m.x * ccw, y: m.y * ccw }, p, 0, Infinity]);
  }
  if (inner.length === 3) take(clipLine(o, n, inner));
  return lo < hi ? [lo, hi] : null;
}

/** 柱子中心的平面位置。 */
export function columnPoint(p: Pier, u: number): Vec2 {
  const n = rightNormal(p.direction);
  return { x: p.position.x + n.x * u, y: p.position.y + n.y * u };
}

/** 桥墩层读取的世界：路网、路面空间索引、已经算好的路段和路口几何。 */
export interface PierWorld {
  readonly view: NetworkView;
  /** 路面包围盒与 b 有交集的候选路段。 */
  querySegments(b: Bounds): readonly SegmentId[];
  segment(id: SegmentId): SegmentGeometry | undefined;
  junction(id: NodeId): JunctionGeometry | undefined;
}

type Owner = { readonly kind: 'segment' | 'junction'; readonly id: number };

/** 一个对象的不能立路面，带整体包围盒（先用它排除远处的对象）。 */
interface ObjectObstacles {
  readonly box: Bounds | null;
  readonly list: readonly PierObstacle[];
}

function objectObstacles(list: PierObstacle[]): ObjectObstacles {
  const b = new BoundsBuilder();
  for (const o of list) {
    b.add({ x: o.minX, y: o.minY });
    b.add({ x: o.maxX, y: o.maxY });
  }
  return { box: b.result(), list };
}

const NO_OBSTACLES: ObjectObstacles = { box: null, list: [] };

/** 每份几何的不能立路面只提取一次（几何对象不可变，按对象缓存）。 */
const segmentObstacleCache = new WeakMap<SegmentGeometry, ObjectObstacles>();
const junctionObstacleCache = new WeakMap<JunctionGeometry, ObjectObstacles>();

/** 一次计算读取的路面：按世界里当前的几何取不能立路面。 */
class Obstacles {
  constructor(readonly world: PierWorld) {}

  /** 柱子立在 c、桥面底部在 top 时，周围 CLEAR_RADIUS 内没有比 top 低的、别的对象的不能立路面。 */
  clear(owner: Owner, c: Vec2, top: number): boolean {
    if (pierBlockedByWater(this.world.view.ground, c.x, c.y)) return false;
    const r = CLEAR_RADIUS;
    const pad = r + JUNCTION_PAD;
    const sids = this.world.querySegments({ minX: c.x - pad, minY: c.y - pad, maxX: c.x + pad, maxY: c.y + pad });
    const seen = new Set<NodeId>();
    for (const sid of sids) {
      if (!(owner.kind === 'segment' && owner.id === sid) && hitsAny(this.ofSegment(sid), c, r, top)) return false;
      const seg = this.world.view.getSegment(sid);
      if (!seg) continue;
      for (const nid of [seg.start, seg.end]) {
        if (seen.has(nid)) continue;
        seen.add(nid);
        if (owner.kind === 'junction' && owner.id === nid) continue;
        if (hitsAny(this.ofJunction(nid), c, r, top)) return false;
      }
    }
    return true;
  }

  fits(owner: Owner, p: Pier): boolean {
    return p.columns.every((u) => this.clear(owner, columnPoint(p, u), p.position.z));
  }

  /**
   * 桥墩 base 的横向线（过 base.position、沿右法向）上 [uMin, uMax] 内不能立柱子的区间：合并后按 u 升序。
   * 区间是开的，端点上离路面正好 CLEAR_RADIUS。
   */
  blocked(owner: Owner, base: Pier, uMin: number, uMax: number): [number, number][] {
    const r = CLEAR_RADIUS;
    const o: Vec2 = { x: base.position.x, y: base.position.y };
    const n = rightNormal(base.direction);
    const top = base.position.z;
    const ax = o.x + n.x * uMin;
    const ay = o.y + n.y * uMin;
    const bx = o.x + n.x * uMax;
    const by = o.y + n.y * uMax;
    const box = { minX: Math.min(ax, bx) - r, minY: Math.min(ay, by) - r, maxX: Math.max(ax, bx) + r, maxY: Math.max(ay, by) + r };
    const out: [number, number][] = [];
    const scan = (obj: ObjectObstacles) => {
      const b = obj.box;
      if (!b || !overlaps(b, box)) return;
      for (const ob of obj.list) {
        if (ob.minZ >= top || ob.minX > box.maxX || ob.maxX < box.minX || ob.minY > box.maxY || ob.maxY < box.minY) continue;
        for (const t of obstacleTriangles(ob)) {
          const iv = lineNearTriangle(t, o, n, r);
          if (iv && iv[1] > uMin && iv[0] < uMax) out.push(iv);
        }
      }
    };
    const seen = new Set<NodeId>();
    for (const sid of this.world.querySegments(pad(box, JUNCTION_PAD))) {
      if (!(owner.kind === 'segment' && owner.id === sid)) scan(this.ofSegment(sid));
      const seg = this.world.view.getSegment(sid);
      if (!seg) continue;
      for (const nid of [seg.start, seg.end]) {
        if (seen.has(nid)) continue;
        seen.add(nid);
        if (!(owner.kind === 'junction' && owner.id === nid)) scan(this.ofJunction(nid));
      }
    }
    out.push(...waterBlocked(this.world.view.ground, o, n, uMin, uMax));
    out.sort((p, q) => p[0] - q[0]);
    const merged: [number, number][] = [];
    for (const iv of out) {
      const last = merged[merged.length - 1];
      if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
      else merged.push([iv[0], iv[1]]);
    }
    return merged;
  }

  private ofSegment(id: SegmentId): ObjectObstacles {
    const g = this.world.segment(id);
    return g ? segmentObstaclesOf(g) : NO_OBSTACLES;
  }

  private ofJunction(id: NodeId): ObjectObstacles {
    const j = this.world.junction(id);
    return j ? junctionObstaclesOf(j) : NO_OBSTACLES;
  }
}

/** 水里柱子立不了的步长（米）：沿横向线逐点查，边界再二分细化。 */
const WATER_STEP = 1;

/**
 * 横向线 o + n·u 上 [uMin, uMax] 内被水挡住的区间（水太深或在通航孔里）。区间端点是边界处能立的一侧，
 * 与路面的不能立区间一样是开区间。没有水系的地面直接返回空。
 */
function waterBlocked(ground: Ground, o: Vec2, n: Vec2, uMin: number, uMax: number): [number, number][] {
  if (!hasWater(ground)) return [];
  const blockedAt = (u: number) => pierBlockedByWater(ground, o.x + n.x * u, o.y + n.y * u);
  // 边界在 free（能立）和 blocked（不能立）之间：二分到 1.6 cm，返回能立一侧的点
  const edge = (free: number, blocked: number): number => {
    for (let i = 0; i < 6; i++) {
      const mid = (free + blocked) / 2;
      if (blockedAt(mid)) blocked = mid;
      else free = mid;
    }
    return free;
  };
  const out: [number, number][] = [];
  let runStart: number | null = null;
  let prev = uMin;
  for (let u = uMin; ; u = Math.min(u + WATER_STEP, uMax)) {
    const b = blockedAt(u);
    if (b && runStart === null) runStart = u === uMin ? uMin - WATER_STEP : edge(prev, u);
    if (!b && runStart !== null) {
      out.push([runStart, edge(u, prev)]);
      runStart = null;
    }
    prev = u;
    if (u >= uMax) break;
  }
  if (runStart !== null) out.push([runStart, uMax + WATER_STEP]);
  return out;
}

function segmentObstaclesOf(g: SegmentGeometry): ObjectObstacles {
  let o = segmentObstacleCache.get(g);
  if (!o) {
    o = objectObstacles(segmentObstacles(g));
    segmentObstacleCache.set(g, o);
  }
  return o;
}

function junctionObstaclesOf(j: JunctionGeometry): ObjectObstacles {
  let o = junctionObstacleCache.get(j);
  if (!o) {
    o = objectObstacles(junctionObstacles(j));
    junctionObstacleCache.set(j, o);
  }
  return o;
}

function sameObstacles(a: ObjectObstacles, b: ObjectObstacles): boolean {
  if (a.list.length !== b.list.length) return false;
  return a.list.every((o, i) => {
    const q = b.list[i]!;
    return Object.is(o.minZ, q.minZ) && o.pts.length === q.pts.length && o.pts.every((p, k) => Object.is(p.x, q.pts[k]!.x) && Object.is(p.y, q.pts[k]!.y));
  });
}

/**
 * 重算前后路段的不能立路面是否相同。相同时附近高架的桥墩不用跟着重算（桥墩只读别的对象的这些路面）：
 * 只改车道连接时臂上的路段要重算导向箭头，路面没变（M5.7-P23）。
 */
export function sameSegmentObstacles(a: SegmentGeometry, b: SegmentGeometry): boolean {
  return sameObstacles(segmentObstaclesOf(a), segmentObstaclesOf(b));
}

/** 重算前后路口的不能立路面是否相同，用法同 sameSegmentObstacles。 */
export function sameJunctionObstacles(a: JunctionGeometry, b: JunctionGeometry): boolean {
  return sameObstacles(junctionObstaclesOf(a), junctionObstaclesOf(b));
}

/** 圆是否碰到这个对象里比 top 低的不能立路面。 */
function hitsAny(obj: ObjectObstacles, c: Vec2, r: number, top: number): boolean {
  const b = obj.box;
  if (!b || c.x + r < b.minX || c.x - r > b.maxX || c.y + r < b.minY || c.y - r > b.maxY) return false;
  for (const o of obj.list) if (o.minZ < top && circleHits(o, c, r)) return true;
  return false;
}

// ---------- 布置 ----------

/** 一个高架对象（路段或路口）的实际桥墩。 */
export interface PierLayout {
  readonly piers: readonly Pier[];
  /** 放不下桥墩的理想位置（桥面底部中心）：挪不开、门式墩也跨不过去。 */
  readonly missing: readonly Vec3[];
}

const EMPTY: PierLayout = { piers: [], missing: [] };

/** 路段曲线上弧长 s 处的路面高程：在裁剪后的中心线采样之间线性插值。 */
function centerZ(g: SegmentGeometry, s: number): number {
  const st = g.stations;
  const pts = g.centerline.points;
  if (s <= st[0]!) return pts[0]!.z;
  const last = st.length - 1;
  if (s >= st[last]!) return pts[last]!.z;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (st[mid]! <= s) lo = mid;
    else hi = mid;
  }
  const t = (s - st[lo]!) / (st[hi]! - st[lo]!);
  return pts[lo]!.z + (pts[hi]!.z - pts[lo]!.z) * t;
}

/** u 是否落在某个开区间里。 */
function inside(blocked: readonly [number, number][], u: number): boolean {
  return blocked.some(([a, b]) => u > a && u < b);
}

/**
 * 横向线上 [lo, hi] 内离 0 最近的能立点（距离相同时取左侧）；没有时 null。
 * 候选是 0 和各个不能立区间外侧紧挨端点的点；最后用逐柱检查确认。
 */
function nearestFree(obs: Obstacles, owner: Owner, base: Pier, lo: number, hi: number): number | null {
  const blocked = obs.blocked(owner, base, lo, hi);
  const cands = [0];
  for (const [a, b] of blocked) cands.push(a - EDGE_EPS, b + EDGE_EPS);
  const ok = cands
    .filter((u) => u >= lo && u <= hi && !inside(blocked, u))
    .sort((p, q) => Math.abs(p) - Math.abs(q) || p - q);
  for (const u of ok) if (obs.clear(owner, columnPoint(base, u), base.position.z)) return u;
  return null;
}

/**
 * 门式墩的两根柱子：沿横向线从中心向两侧各取最近的能立点，两根柱子中心的距离不超过 PIER_GANTRY_MAX_SPAN；
 * 中心本身能立（不需要门式墩）或找不到时返回 null。
 */
function gantryColumns(obs: Obstacles, owner: Owner, base: Pier): [number, number] | null {
  const M = PIER_GANTRY_MAX_SPAN;
  const blocked = obs.blocked(owner, base, -M, M);
  if (!inside(blocked, 0)) return null;
  const ends = blocked.flatMap(([a, b]) => [a - EDGE_EPS, b + EDGE_EPS]).filter((u) => u >= -M && u <= M && !inside(blocked, u));
  const right = Math.min(...ends.filter((u) => u > 0));
  const left = Math.max(...ends.filter((u) => u < 0));
  if (!Number.isFinite(right) || !Number.isFinite(left) || right - left > M) return null;
  const top = base.position.z;
  if (!obs.clear(owner, columnPoint(base, left), top) || !obs.clear(owner, columnPoint(base, right), top)) return null;
  return [left, right];
}

/** 路段上弧长 s 处的桥墩（柱子按 columns）。 */
function segmentPierAt(g: SegmentGeometry, curve: SampledCurve, ideal: Pier, s: number, columns: readonly number[], gantry: boolean): Pier {
  const f = frameAt(curve, s);
  return {
    position: { x: f.point.x, y: f.point.y, z: centerZ(g, s) - DECK_THICKNESS },
    direction: f.tangent,
    width: ideal.width,
    columns,
    gantry,
    station: s,
  };
}

/** 依次试探的弧长：先理想位置，再向两侧按 step 外扩（距离相同时先试靠路段起点一侧），限定在 [lo, hi] 内。 */
function candidates(t: number, lo: number, hi: number, step: number): number[] {
  const out = t >= lo && t <= hi ? [t] : [];
  for (let k = 1; ; k++) {
    const a = t - k * step;
    const b = t + k * step;
    if (a < lo && b > hi) break;
    if (a >= lo && a <= hi) out.push(a);
    if (b >= lo && b <= hi) out.push(b);
  }
  return out;
}

/**
 * 路段的实际桥墩。理想位置能立、与前一根跨径不超过 PIER_MAX_SPAN 的原样保留；其余在窗口内找最近能立的点：
 * 窗口保证与前一根（已定）和后一根（理想位置）的跨径都 ≤ PIER_MAX_SPAN，离高架区间两端 ≤ PIER_MAX_SPAN / 2
 * （所以跨过延续节点时两边加起来也 ≤ PIER_MAX_SPAN）。挪不开时在窗口内找门式墩；仍然不行时窗口下限放宽到前一根
 * （不是最后一根时），这一根往前挪，后一根因跨径超限随之往回挪；都不行就记为缺墩。
 */
function layoutSegment(obs: Obstacles, sid: SegmentId, g: SegmentGeometry): PierLayout {
  const ideal = g.piers;
  const span = g.pierSpan;
  const curve = obs.world.view.getCurve(sid);
  if (ideal.length === 0 || !span || !curve) return EMPTY;
  const owner: Owner = { kind: 'segment', id: sid };
  const piers: Pier[] = [];
  const missing: Vec3[] = [];
  let prev = span.from - PIER_MAX_SPAN / 2;
  for (let k = 0; k < ideal.length; k++) {
    const p = ideal[k]!;
    const t = p.station!;
    if (obs.fits(owner, p) && t - prev <= PIER_MAX_SPAN) {
      piers.push(p);
      prev = t;
      continue;
    }
    const last = k + 1 === ideal.length;
    const next = last ? span.to + PIER_MAX_SPAN / 2 : ideal[k + 1]!.station!;
    const lo = Math.max(span.from, next - PIER_MAX_SPAN, prev);
    const hi = Math.min(span.to, prev + PIER_MAX_SPAN, next);
    // 窗口里立不下时（如理想位置落在宽于 PIER_MAX_SPAN - PIER_MAX_SPACING 的被交路上），窗口向前一根延伸，
    // 后一根随后因跨径超限按同样的窗口往回挪
    const lo2 = last ? lo : Math.max(span.from, prev);
    const placed =
      movedPier(obs, owner, g, curve, p, lo, hi) ??
      gantryPier(obs, owner, g, curve, p, lo, hi) ??
      (lo2 < lo ? (movedPier(obs, owner, g, curve, p, lo2, hi) ?? gantryPier(obs, owner, g, curve, p, lo2, hi)) : null);
    if (placed) {
      piers.push(placed);
      prev = placed.station!;
    } else {
      missing.push(p.position);
      prev = t;
    }
  }
  return { piers, missing };
}

/**
 * 挪位：先保持原来的柱子沿高架挪到最近能立的点（朝理想位置二分细化）；
 * 不行再试一根柱子、横向偏离中心不超过 0.25 × 桥宽（双层道路的墩落进地面道路的中央分隔带）。
 */
function movedPier(obs: Obstacles, owner: Owner, g: SegmentGeometry, curve: SampledCurve, ideal: Pier, lo: number, hi: number): Pier | null {
  const t = ideal.station!;
  const list = candidates(t, lo, hi, MOVE_STEP);
  const at = (x: number) => segmentPierAt(g, curve, ideal, x, ideal.columns, false);
  for (const s of list) {
    if (!obs.fits(owner, at(s))) continue;
    if (s === t) return at(s);
    // 上一个试探点（离理想位置近一步）立不下；理想位置可能在窗口外（窗口放宽到前一根时），细化不出窗口
    let ok = s;
    let blocked = s < t ? Math.min(t, hi, s + MOVE_STEP) : Math.max(t, lo, s - MOVE_STEP);
    for (let i = 0; i < REFINE_STEPS; i++) {
      const mid = (ok + blocked) / 2;
      if (obs.fits(owner, at(mid))) ok = mid;
      else blocked = mid;
    }
    return at(ok);
  }
  const reach = ideal.width * 0.25;
  for (const s of list) {
    const base = segmentPierAt(g, curve, ideal, s, [], false);
    const u = nearestFree(obs, owner, base, -reach, reach);
    if (u !== null) return { ...base, columns: [u] };
  }
  return null;
}

function gantryPier(obs: Obstacles, owner: Owner, g: SegmentGeometry, curve: SampledCurve, ideal: Pier, lo: number, hi: number): Pier | null {
  for (const s of candidates(ideal.station!, lo, hi, GANTRY_STEP)) {
    const base = segmentPierAt(g, curve, ideal, s, [], true);
    const cols = gantryColumns(obs, owner, base);
    if (cols) return { ...base, columns: cols };
  }
  return null;
}

/** 路口中心的实际桥墩：理想位置能立就不动；再试一根横向偏离中心不超过 0.25 × 桥宽的柱子；再试横梁垂直于各条臂的门式墩，取横梁最短的。 */
function layoutJunction(obs: Obstacles, nid: NodeId, j: JunctionGeometry): PierLayout {
  const p = j.pier;
  if (!p) return EMPTY;
  const owner: Owner = { kind: 'junction', id: nid };
  if (obs.fits(owner, p)) return { piers: [p], missing: [] };
  const u = nearestFree(obs, owner, p, -p.width * 0.25, p.width * 0.25);
  if (u !== null) return { piers: [{ ...p, columns: [u] }], missing: [] };
  let best: Pier | null = null;
  for (const arm of j.arms) {
    const base: Pier = { ...p, direction: arm.direction, columns: [], gantry: true };
    const cols = gantryColumns(obs, owner, base);
    if (cols && (!best || cols[1] - cols[0] < best.columns[1]! - best.columns[0]!)) best = { ...base, columns: cols };
  }
  return best ? { piers: [best], missing: [] } : { piers: [], missing: [p.position] };
}

// ---------- 增量维护 ----------

/** 几何的平面包围盒（路面条带、路口多边形和端口）。 */
export function segmentBounds(g: SegmentGeometry): Bounds | null {
  const b = new BoundsBuilder();
  for (const s of g.surfaces) {
    b.addAll(s.left);
    b.addAll(s.right);
  }
  b.addAll(g.centerline.points);
  return b.result();
}

export function junctionBounds(j: JunctionGeometry): Bounds | null {
  const b = new BoundsBuilder();
  b.add(j.position);
  b.addAll(j.polygon);
  for (const c of j.sidewalkCorners) b.addAll(c);
  for (const a of j.arms) {
    b.add(a.portLeft);
    b.add(a.portRight);
  }
  return b.result();
}

class BoundsBuilder {
  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;
  add(p: Vec2): void {
    if (p.x < this.minX) this.minX = p.x;
    if (p.y < this.minY) this.minY = p.y;
    if (p.x > this.maxX) this.maxX = p.x;
    if (p.y > this.maxY) this.maxY = p.y;
  }
  addAll(ps: readonly Vec2[]): void {
    for (const p of ps) this.add(p);
  }
  result(): Bounds | null {
    return this.minX <= this.maxX ? { minX: this.minX, minY: this.minY, maxX: this.maxX, maxY: this.maxY } : null;
  }
}

function pad(b: Bounds, d: number): Bounds {
  return { minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d };
}

function overlaps(a: Bounds, b: Bounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/** 一次路面变化：重算过和删掉的路段、路口，以及它们变化前后的包围盒。 */
export interface PierChange {
  readonly segments: readonly SegmentId[];
  readonly nodes: readonly NodeId[];
  readonly removedSegments: readonly SegmentId[];
  readonly removedNodes: readonly NodeId[];
  /** 变化前后路面的包围盒（不能立路面没变的对象不算）；只在已有高架时才需要，所以按需计算。 */
  readonly boxes: () => readonly Bounds[];
}

/** 重算了桥墩的高架对象（包括刚变得不是高架、桥墩被清掉的），id 升序。 */
export interface PierUpdate {
  readonly segments: SegmentId[];
  readonly nodes: NodeId[];
}

interface Entry {
  readonly layout: PierLayout;
  /** 这个对象的柱子可能用到的范围：包围盒外扩 PIER_REACH。与它相交的路面变化才需要重算。 */
  readonly reach: Bounds;
}

/**
 * 桥墩层：每个高架对象（有理想桥墩的路段、路口）一份实际桥墩，按空间索引增量重算。
 * 依赖：高架对象自己的几何，以及 PIER_REACH 范围内别的对象的路面。所以一次变化要重算：重算过几何的对象本身，
 * 和"作用范围"与变化前后的路面包围盒相交的高架对象。
 */
export class PierLayer {
  private readonly segs = new Map<SegmentId, Entry>();
  private readonly nodes = new Map<NodeId, Entry>();
  /** 高架对象的作用范围索引：路段登记为 2 × id，路口为 2 × id + 1。 */
  private readonly index = new SpatialGrid(64);

  segment(id: SegmentId): PierLayout | undefined {
    return this.segs.get(id)?.layout;
  }

  junction(id: NodeId): PierLayout | undefined {
    return this.nodes.get(id)?.layout;
  }

  /** 有桥墩的路段、路口，id 升序。 */
  segmentIds(): SegmentId[] {
    return [...this.segs.keys()].sort((a, b) => a - b);
  }

  nodeIds(): NodeId[] {
    return [...this.nodes.keys()].sort((a, b) => a - b);
  }

  clear(): void {
    for (const id of this.segs.keys()) this.index.remove(2 * id);
    for (const id of this.nodes.keys()) this.index.remove(2 * id + 1);
    this.segs.clear();
    this.nodes.clear();
  }

  /** 全部重算。 */
  rebuild(world: PierWorld, segments: readonly SegmentId[], nodes: readonly NodeId[]): void {
    this.clear();
    const obs = new Obstacles(world);
    for (const id of segments) this.computeSegment(obs, id);
    for (const id of nodes) this.computeJunction(obs, id);
  }

  update(world: PierWorld, change: PierChange): PierUpdate {
    const segOut = new Set<SegmentId>();
    const nodeOut = new Set<NodeId>();
    for (const id of change.removedSegments) this.dropSegment(id);
    for (const id of change.removedNodes) this.dropJunction(id);
    const segs = new Set(change.segments);
    const nodes = new Set(change.nodes);
    const elevated = (ids: readonly SegmentId[], nids: readonly NodeId[]) =>
      ids.some((id) => (world.segment(id)?.piers.length ?? 0) > 0) || nids.some((id) => world.junction(id)?.pier);
    if (this.segs.size + this.nodes.size > 0 || elevated(change.segments, change.nodes)) {
      for (const box of change.boxes()) {
        for (const key of this.index.query(box)) {
          const isNode = key % 2 === 1;
          const id = isNode ? (key - 1) / 2 : key / 2;
          const entry = isNode ? this.nodes.get(id) : this.segs.get(id);
          if (!entry || !overlaps(entry.reach, box)) continue;
          (isNode ? nodes : segs).add(id);
        }
      }
    }
    const obs = new Obstacles(world);
    for (const id of [...segs].sort((a, b) => a - b)) {
      const had = this.segs.has(id);
      if (this.computeSegment(obs, id) || had) segOut.add(id);
    }
    for (const id of [...nodes].sort((a, b) => a - b)) {
      const had = this.nodes.has(id);
      if (this.computeJunction(obs, id) || had) nodeOut.add(id);
    }
    return { segments: [...segOut].sort((a, b) => a - b), nodes: [...nodeOut].sort((a, b) => a - b) };
  }

  /** 重算一条路段；返回它现在是不是高架。 */
  private computeSegment(obs: Obstacles, id: SegmentId): boolean {
    const g = obs.world.segment(id);
    const box = g && g.piers.length > 0 ? segmentBounds(g) : null;
    if (!g || !box) {
      this.dropSegment(id);
      return false;
    }
    const reach = pad(box, PIER_REACH);
    this.segs.set(id, { layout: layoutSegment(obs, id, g), reach });
    this.index.insert(2 * id, reach);
    return true;
  }

  private computeJunction(obs: Obstacles, id: NodeId): boolean {
    const j = obs.world.junction(id);
    const box = j?.pier ? junctionBounds(j) : null;
    if (!j || !box) {
      this.dropJunction(id);
      return false;
    }
    const reach = pad(box, PIER_REACH);
    this.nodes.set(id, { layout: layoutJunction(obs, id, j), reach });
    this.index.insert(2 * id + 1, reach);
    return true;
  }

  private dropSegment(id: SegmentId): void {
    if (this.segs.delete(id)) this.index.remove(2 * id);
  }

  private dropJunction(id: NodeId): void {
    if (this.nodes.delete(id)) this.index.remove(2 * id + 1);
  }
}

// ---------- 规划时的警告 ----------

/**
 * 一次规划会不会产生新的"桥墩无处落地"：数出变化附近的高架（变化前后的路面 PIER_REACH 范围内）规划后缺墩的数目，
 * 减去同一批对象规划前就缺的数目（只报这次修改新产生的问题）。返回新增的缺墩数。
 */
export function newMissingPiers(before: PierWorld, after: PierWorld, changeset: Changeset): number {
  const boxes: Bounds[] = [];
  const addBox = (w: PierWorld, sid: SegmentId) => {
    const b = planSegmentBox(w.view, sid);
    if (b) boxes.push(b);
  };
  for (const s of changeset.segments.added) addBox(after, s.id);
  for (const s of changeset.segments.removed) addBox(before, s.id);
  for (const m of changeset.segments.modified) {
    addBox(before, m.before.id);
    addBox(after, m.after.id);
  }
  for (const m of changeset.nodes.modified) {
    for (const sid of m.before.segments) addBox(before, sid);
    for (const sid of m.after.segments) addBox(after, sid);
  }
  if (boxes.length === 0) return 0;
  const missingIn = (w: PierWorld, only?: { segs: Set<SegmentId>; nodes: Set<NodeId> }) => {
    const segs = new Map<SegmentId, number>();
    const nodes = new Map<NodeId, number>();
    const obs = new Obstacles(w);
    const cand = only ?? elevatedNear(w, boxes);
    for (const sid of [...cand.segs].sort((a, b) => a - b)) {
      const g = w.segment(sid);
      if (g) segs.set(sid, layoutSegment(obs, sid, g).missing.length);
    }
    for (const nid of [...cand.nodes].sort((a, b) => a - b)) {
      const j = w.junction(nid);
      if (j) nodes.set(nid, layoutJunction(obs, nid, j).missing.length);
    }
    return { segs, nodes };
  };
  const now = missingIn(after);
  let total = 0;
  for (const n of now.segs.values()) total += n;
  for (const n of now.nodes.values()) total += n;
  if (total === 0) return 0;
  const old = missingIn(before, {
    segs: new Set([...now.segs.keys()].filter((id) => before.view.getSegment(id))),
    nodes: new Set([...now.nodes.keys()].filter((id) => before.view.getNode(id))),
  });
  let added = 0;
  for (const [id, n] of now.segs) added += Math.max(0, n - (old.segs.get(id) ?? 0));
  for (const [id, n] of now.nodes) added += Math.max(0, n - (old.nodes.get(id) ?? 0));
  return added;
}

/** 规划时路段路面的包围盒（曲线包围盒外扩半个路宽和附加车道宽度）。 */
function planSegmentBox(view: NetworkView, sid: SegmentId): Bounds | null {
  const seg = view.getSegment(sid);
  const curve = view.getCurve(sid);
  const cs = seg && view.getCrossSection(seg.crossSectionId);
  if (!seg || !curve || !cs) return null;
  let aux = 0;
  for (const a of seg.auxLanes ?? []) aux += a.width;
  return pad(curve.bounds, totalWidth(cs) / 2 + aux + 1);
}

/** 节点离地高度超过桥墩下限（留 1 m 余量）：两端都不够高的路段没有理想桥墩，不用算它的几何。 */
function highNode(view: NetworkView, nid: NodeId): boolean {
  const n = view.getNode(nid);
  return n !== undefined && n.elevation - view.ground.heightAt(n.position.x, n.position.y) > PIER_MIN_ELEVATION - 1;
}

/** 包围盒 PIER_REACH 范围内的高架路段和路口（有理想桥墩的）。 */
function elevatedNear(w: PierWorld, boxes: readonly Bounds[]): { segs: Set<SegmentId>; nodes: Set<NodeId> } {
  const segs = new Set<SegmentId>();
  const nodes = new Set<NodeId>();
  const seen = new Set<SegmentId>();
  for (const box of boxes) {
    for (const sid of w.querySegments(pad(box, PIER_REACH))) {
      if (seen.has(sid)) continue;
      seen.add(sid);
      const seg = w.view.getSegment(sid);
      if (!seg) continue;
      const hs = highNode(w.view, seg.start);
      const he = highNode(w.view, seg.end);
      if (!hs && !he) continue;
      if ((w.segment(sid)?.piers.length ?? 0) > 0) segs.add(sid);
      if (hs && w.junction(seg.start)?.pier) nodes.add(seg.start);
      if (he && w.junction(seg.end)?.pier) nodes.add(seg.end);
    }
  }
  return { segs, nodes };
}
