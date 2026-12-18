import { isGroundRoad } from '../blocks/groundRoad';
import type { GeometryCache } from '../geometry/GeometryCache';
import type { Vec3 } from '../math/types';
import type { Bounds } from '../math/curve';
import { convexHull, distanceToPolygonBoundary, isConvex, pointInPolygon, signedArea, triangulate } from '../math/polygon';
import type { Vec2 } from '../math/types';
import type { RoadNetwork } from '../network/RoadNetwork';

// 不参与街坊围合的道路（高架、一端在地面的坡道、下穿路、隧道）在地面上的投影，作为排法的禁排区和开门时要避开的地方。
// 每块是凸多边形（三角形或四边形），世界坐标；路段的每条路面条带按采样点连成四边形，非地面路口取路口多边形和人行道转角。
// 投影本身不含退让，退让由用到它的地方按地块的退让加到距离上。

/** 查询范围外扩这么多米：最大退让 8 m 加余量，把投影在范围外、但退让伸进来的路也收进来。 */
const QUERY_PAD = 16;
/** 小于这个面积（米²）的条带碎片丢掉。 */
const MIN_AREA = 1e-3;

export type RoadKeepOut = readonly Vec2[];

/** 与 bounds（外扩 QUERY_PAD）相交的不参与围合的道路投影。 */
export function roadKeepOuts(network: RoadNetwork, geometry: GeometryCache, bounds: Bounds): RoadKeepOut[] {
  const query: Bounds = { minX: bounds.minX - QUERY_PAD, minY: bounds.minY - QUERY_PAD, maxX: bounds.maxX + QUERY_PAD, maxY: bounds.maxY + QUERY_PAD };
  const out: RoadKeepOut[] = [];
  for (const sid of network.querySegments(query)) {
    const seg = network.getSegment(sid);
    if (!seg || isGroundRoad(network, seg)) continue;
    const geo = geometry.getSegment(sid);
    if (!geo) continue;
    for (const { left, right } of segmentStrips(geo)) addStrip(out, left, right, query);
    for (const piece of geo.tunnel?.pieces ?? []) addStrip(out, piece.left, piece.right, query);
  }
  for (const nid of network.nodeIds()) {
    const node = network.getNode(nid)!;
    if (node.segments.some((sid) => {
      const seg = network.getSegment(sid);
      return seg !== undefined && isGroundRoad(network, seg);
    })) continue;
    const j = geometry.getJunction(nid);
    if (!j) continue;
    for (const poly of [j.polygon, ...j.sidewalkCorners]) addPolygon(out, poly, query);
  }
  return out;
}

interface StripPoints {
  readonly left: readonly Vec3[];
  readonly right: readonly Vec3[];
}

/**
 * 路段的路面条带：整条路段长的条带按横断面合成一条外缘带（最左条带的左缘到最右条带的右缘），
 * 三角区里截短的条带各自保留。
 */
function segmentStrips(geo: NonNullable<ReturnType<GeometryCache['getSegment']>>): StripPoints[] {
  const out: StripPoints[] = [];
  const full = geo.surfaces.filter((s) => s.left.length === geo.stations.length);
  const first = full[0];
  const last = full[full.length - 1];
  if (first && last) {
    const left = first.left;
    const right = last.right;
    const n = geo.stations.length;
    const l: Vec3[] = [];
    const r: Vec3[] = [];
    for (let i = 0; i < n; i++) {
      l.push(left[i]!);
      r.push(right[i]!);
    }
    if (n >= 2) out.push({ left: l, right: r });
  }
  for (const s of geo.surfaces) {
    if (s.left.length !== geo.stations.length && s.left.length >= 2) out.push(s);
  }
  return out;
}

function addStrip(out: RoadKeepOut[], left: readonly Vec3[], right: readonly Vec3[], query: Bounds): void {
  for (let i = 0; i + 1 < left.length; i++) addPolygon(out, [left[i]!, left[i + 1]!, right[i + 1]!, right[i]!], query);
}

function addPolygon(out: RoadKeepOut[], poly3: readonly Vec3[], query: Bounds): void {
  if (poly3.length < 3) return;
  const pts: Vec2[] = poly3.map((p) => ({ x: p.x, y: p.y }));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (maxX < query.minX || minX > query.maxX || maxY < query.minY || minY > query.maxY) return;
  const area = signedArea(pts);
  if (Math.abs(area) < MIN_AREA) return;
  const ccw = area > 0 ? pts : [...pts].reverse();
  if (isConvex(ccw)) {
    out.push(ccw);
    return;
  }
  // 自交、凹的条带（极窄的退化四边形、转弯口的三角区）取凸包或三角化，都保持覆盖原多边形
  if (ccw.length <= 4) {
    const hull = convexHull(ccw);
    if (signedArea(hull) >= MIN_AREA) out.push(hull);
    return;
  }
  for (const tri of triangulate(ccw)) out.push(tri);
}

/** 禁排区的点查询：按 16 m 方格分块存投影块，判断一点离最近投影是否不小于 margin。 */
export class KeepOutChecker {
  private readonly cells = new Map<string, number[]>();
  private static readonly CELL = 16;

  constructor(private readonly polys: readonly RoadKeepOut[]) {
    const c = KeepOutChecker.CELL;
    polys.forEach((poly, index) => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of poly) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      for (let ix = Math.floor(minX / c); ix <= Math.floor(maxX / c); ix++) {
        for (let iy = Math.floor(minY / c); iy <= Math.floor(maxY / c); iy++) {
          const key = `${ix},${iy}`;
          let list = this.cells.get(key);
          if (!list) this.cells.set(key, (list = []));
          list.push(index);
        }
      }
    });
  }

  /** p 离所有投影块都不小于 margin（在投影块里也算不满足）。 */
  clear(p: Vec2, margin: number): boolean {
    const c = KeepOutChecker.CELL;
    const seen = new Set<number>();
    for (let ix = Math.floor((p.x - margin) / c); ix <= Math.floor((p.x + margin) / c); ix++) {
      for (let iy = Math.floor((p.y - margin) / c); iy <= Math.floor((p.y + margin) / c); iy++) {
        const list = this.cells.get(`${ix},${iy}`);
        if (!list) continue;
        for (const i of list) {
          if (seen.has(i)) continue;
          seen.add(i);
          const poly = this.polys[i]!;
          if (pointInPolygon(p, poly) || distanceToPolygonBoundary(p, poly) < margin) return false;
        }
      }
    }
    return true;
  }
}
