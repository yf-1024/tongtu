import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { JunctionGeometry, LaneConnection } from '../core/geometry/types';
import type { Vec2, Vec3 } from '../core/math/types';
import { armMotorLanes, laneRefKey } from '../core/network/laneLinks';
import type { LaneLink, LaneRef, NodeId } from '../core/network/types';
import type { NetworkView } from '../core/network/view';

// 车道连接（docs/modules/junction-detail.md"车道连接"）用到的纯函数：车道端点、当前连接、增删一条连接。

/** 车道在路口处的端点：驶入车道是停止线处的终点，驶出车道是起点。 */
export interface LaneDot {
  readonly ref: LaneRef;
  readonly point: Vec3;
  /** 车道在端点处的行驶方向（单位向量）。 */
  readonly dir: Vec2;
}

export interface JunctionLaneDots {
  readonly inbound: readonly LaneDot[];
  readonly outbound: readonly LaneDot[];
}

/** 路口每条驶入、驶出机动车道的端点。车道路径按行驶方向排列，所以驶入车道取最后一点、驶出车道取第一点。 */
export function junctionLaneDots(view: NetworkView, geometry: GeometryCache, nodeId: NodeId): JunctionLaneDots {
  const inbound: LaneDot[] = [];
  const outbound: LaneDot[] = [];
  // 接入口零长度直连的车道（主路；丁字还有没有横路那一侧辅路）在节点上直通、不在编辑器里编辑，不给连接点（docs/modules/side-join.md）
  const pass = new Set<string>();
  for (const [a, b, c, d] of geometry.getJunction(nodeId)?.sideJoin?.throughLinks ?? []) {
    pass.add(laneRefKey({ segment: a, laneIndex: b }));
    pass.add(laneRefKey({ segment: c, laneIndex: d }));
  }
  for (const arm of armMotorLanes(view, nodeId)) {
    const g = geometry.getSegment(arm.segmentId);
    if (!g) continue;
    const endPoint = (laneIndex: number, last: boolean): { point: Vec3; dir: Vec2 } | null => {
      const pts = g.lanes.find((l) => l.laneIndex === laneIndex)?.path.points;
      if (!pts || pts.length < 2) return null;
      const a = last ? pts[pts.length - 2]! : pts[0]!;
      const b = last ? pts[pts.length - 1]! : pts[1]!;
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { point: last ? b : a, dir: { x: (b.x - a.x) / len, y: (b.y - a.y) / len } };
    };
    for (const k of arm.inbound) {
      if (pass.has(laneRefKey({ segment: arm.segmentId, laneIndex: k }))) continue;
      const p = endPoint(k, true);
      if (p) inbound.push({ ref: { segment: arm.segmentId, laneIndex: k }, ...p });
    }
    for (const k of arm.outbound) {
      if (pass.has(laneRefKey({ segment: arm.segmentId, laneIndex: k }))) continue;
      const p = endPoint(k, false);
      if (p) outbound.push({ ref: { segment: arm.segmentId, laneIndex: k }, ...p });
    }
  }
  return { inbound, outbound };
}

/** 路口当前的机动车道连接（非机动车道不在编辑范围内）。 */
export function motorConnections(view: NetworkView, j: JunctionGeometry): LaneConnection[] {
  const inbound = new Set<string>();
  for (const arm of armMotorLanes(view, j.nodeId)) {
    for (const k of arm.inbound) inbound.add(laneRefKey({ segment: arm.segmentId, laneIndex: k }));
  }
  return j.connections.filter((c) => inbound.has(laneRefKey(c.from)));
}

/**
 * 驶入车道在停止线上游 maxLength 米内的中线点（末点是停止线处的端点）和车道宽；选中进口车道时整条高亮用。
 * 车道比 maxLength 短时取整条，没有这条车道时为 null。
 */
export function laneEndShape(
  geometry: GeometryCache,
  ref: LaneRef,
  maxLength: number,
): { readonly points: readonly Vec3[]; readonly width: number } | null {
  const lane = geometry.getSegment(ref.segment)?.lanes.find((l) => l.laneIndex === ref.laneIndex);
  if (!lane || lane.path.points.length < 2) return null;
  return { points: tailPolyline(lane.path.points, maxLength), width: lane.width };
}

/** 折线从末端往回取 total 米，截断处插值。 */
function tailPolyline(points: readonly Vec3[], total: number): Vec3[] {
  const out: Vec3[] = [points[points.length - 1]!];
  let left = total;
  for (let i = points.length - 1; i > 0; i--) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len >= left) {
      const t = len > 0 ? left / len : 0;
      out.push({ x: b.x + (a.x - b.x) * t, y: b.y + (a.y - b.y) * t, z: b.z + (a.z - b.z) * t });
      return out.reverse();
    }
    out.push(a);
    left -= len;
  }
  return out.reverse();
}

/** 离 p 最近、距离不超过 maxDist 的端点。 */
export function nearestDot(dots: readonly LaneDot[], p: Vec2, maxDist: number): LaneDot | null {
  let best: LaneDot | null = null;
  let bestD = maxDist;
  for (const d of dots) {
    const dist = Math.hypot(d.point.x - p.x, d.point.y - p.y);
    if (dist <= bestD) {
      best = d;
      bestD = dist;
    }
  }
  return best;
}

// ---------- 增删一条连接 ----------

export type LinkEditResult = { readonly ok: true; readonly links: LaneLink[] } | { readonly ok: false; readonly error: string };

const sameLane = (a: LaneRef, b: LaneRef) => a.segment === b.segment && a.laneIndex === b.laneIndex;

/** 加上 from → to 这条连接；已经连着时说明。 */
export function addLaneLink(links: readonly LaneLink[], from: LaneRef, to: LaneRef): LinkEditResult {
  if (links.some((l) => sameLane(l.from, from) && sameLane(l.to, to))) return { ok: false, error: '这两条车道已经连着' };
  return { ok: true, links: [...links, { from, to }] };
}

/** 删掉 from → to 这条连接。驶入车道的最后一条连接不能删，否则车开到停止线没有去处。 */
export function removeLaneLink(links: readonly LaneLink[], from: LaneRef, to: LaneRef): LinkEditResult {
  const i = links.findIndex((l) => sameLane(l.from, from) && sameLane(l.to, to));
  if (i < 0) return { ok: false, error: '没有这条连接' };
  if (links.filter((l) => sameLane(l.from, from)).length <= 1) {
    return { ok: false, error: '不能删掉这条车道的最后一条连接：车开到停止线会没有去处' };
  }
  return { ok: true, links: links.filter((_, k) => k !== i) };
}

/** 路口现在的主连接（不含额外落点），作为增删的起点。 */
export function primaryLinks(view: NetworkView, j: JunctionGeometry): LaneLink[] {
  return motorConnections(view, j)
    .filter((c) => !c.alternate)
    .map((c) => ({ from: c.from, to: c.to }));
}

/** 点 p 到折线 points 的平面距离。 */
export function distanceToPath(points: readonly Vec2[], p: Vec2): number {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y));
  }
  return best;
}
