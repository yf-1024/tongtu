import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { JunctionGeometry, LaneConnection } from '../core/geometry/types';
import type { Vec2, Vec3 } from '../core/math/types';
import { armMotorLanes, laneRefKey } from '../core/network/laneLinks';
import type { LaneLink, LaneRef, NodeId } from '../core/network/types';
import type { NetworkView } from '../core/network/view';

// 车道连接器（docs/modules/traffic-edit.md"车道功能页"）用到的纯函数：车道端点、当前连接、增删一条连接。进口道的名字见 core 的 directions.ts。

/** 车道在路口处的端点：驶入车道是停止线处的终点，驶出车道是起点。 */
export interface LaneDot {
  readonly ref: LaneRef;
  readonly point: Vec3;
}

export interface JunctionLaneDots {
  readonly inbound: readonly LaneDot[];
  readonly outbound: readonly LaneDot[];
}

/** 路口每条驶入、驶出机动车道的端点。车道路径按行驶方向排列，所以驶入车道取最后一点、驶出车道取第一点。 */
export function junctionLaneDots(view: NetworkView, geometry: GeometryCache, nodeId: NodeId): JunctionLaneDots {
  const inbound: LaneDot[] = [];
  const outbound: LaneDot[] = [];
  for (const arm of armMotorLanes(view, nodeId)) {
    const g = geometry.getSegment(arm.segmentId);
    if (!g) continue;
    const endPoint = (laneIndex: number, last: boolean): Vec3 | null => {
      const pts = g.lanes.find((l) => l.laneIndex === laneIndex)?.path.points;
      if (!pts || pts.length === 0) return null;
      return last ? pts[pts.length - 1]! : pts[0]!;
    };
    for (const k of arm.inbound) {
      const p = endPoint(k, true);
      if (p) inbound.push({ ref: { segment: arm.segmentId, laneIndex: k }, point: p });
    }
    for (const k of arm.outbound) {
      const p = endPoint(k, false);
      if (p) outbound.push({ ref: { segment: arm.segmentId, laneIndex: k }, point: p });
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

export type ToggleResult =
  | { readonly ok: true; readonly links: LaneLink[]; readonly added: boolean }
  | { readonly ok: false; readonly error: string };

/** 有 from → to 这条连接就删掉，没有就加上。驶入车道的最后一条连接不能删，否则车开到停止线没有去处。 */
export function toggleLaneLink(links: readonly LaneLink[], from: LaneRef, to: LaneRef): ToggleResult {
  const same = (a: LaneRef, b: LaneRef) => a.segment === b.segment && a.laneIndex === b.laneIndex;
  const existing = links.findIndex((l) => same(l.from, from) && same(l.to, to));
  if (existing < 0) return { ok: true, links: [...links, { from, to }], added: true };
  if (links.filter((l) => same(l.from, from)).length <= 1) {
    return { ok: false, error: '不能删掉这条车道的最后一个连接：车开到停止线会没有去处' };
  }
  return { ok: true, links: links.filter((_, i) => i !== existing), added: false };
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
