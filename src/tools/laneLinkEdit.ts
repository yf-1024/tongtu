import { TURN_THRESHOLD } from '../core/geometry/constants';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { JunctionGeometry, LaneConnection, TurnType } from '../core/geometry/types';
import { signedAngle } from '../core/math/vec';
import type { Vec2, Vec3 } from '../core/math/types';
import { isExpresswayOrHighway } from '../core/network/crossSections';
import { armMotorLanes, laneRefKey } from '../core/network/laneLinks';
import type { LaneLink, LaneRef, NodeId } from '../core/network/types';
import type { NetworkView } from '../core/network/view';

// 车道连接器（docs/modules/traffic-edit.md"车道功能页"）用到的纯函数：车道端点、当前连接、增删一条连接。进口道的名字见 core 的 directions.ts。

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
      const p = endPoint(k, true);
      if (p) inbound.push({ ref: { segment: arm.segmentId, laneIndex: k }, ...p });
    }
    for (const k of arm.outbound) {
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

// ---------- 车道转向箭头 ----------

/** 转向在箭头里的固定顺序（从左到右）。 */
export const TURN_ORDER: readonly TurnType[] = ['uturn', 'left', 'straight', 'right'];

/** 一条驶入车道的转向箭头：现在放行的转向，和点击时依次切换到的转向组合。 */
export interface LaneTurns {
  readonly ref: LaneRef;
  /** 停止线处的车道端点。 */
  readonly point: Vec3;
  readonly dir: Vec2;
  /** 现在的转向，按 TURN_ORDER 排。 */
  readonly current: readonly TurnType[];
  /** 可切换到的转向组合：这条车道能走的转向里连续的一段，按个数从少到多、从左到右排。 */
  readonly options: readonly (readonly TurnType[])[];
}

const sameLane = (a: LaneRef, b: LaneRef) => a.segment === b.segment && a.laneIndex === b.laneIndex;
const sameTurns = (a: readonly TurnType[], b: readonly TurnType[]) => a.length === b.length && a.every((t, i) => t === b[i]);

/** 路口 j 每条机动车驶入车道的转向箭头。掉头只给面向行驶方向最左的车道，快速路、高速不能掉头；节点禁止掉头时没有掉头。 */
export function junctionLaneTurns(view: NetworkView, geometry: GeometryCache, j: JunctionGeometry): LaneTurns[] {
  const dots = junctionLaneDots(view, geometry, j.nodeId);
  const conns = motorConnections(view, j).filter((c) => !c.alternate);
  const node = view.getNode(j.nodeId);
  const out: LaneTurns[] = [];
  for (const arm of j.arms) {
    const lanes = dots.inbound.filter((d) => d.ref.segment === arm.segmentId);
    if (lanes.length === 0) continue;
    const first = lanes[0]!;
    const left = { x: -first.dir.y, y: first.dir.x };
    // 面向行驶方向，最左的在前
    const sorted = [...lanes].sort((a, b) => (b.point.x - a.point.x) * left.x + (b.point.y - a.point.y) * left.y);
    const exits = new Set<TurnType>();
    for (const other of j.arms) {
      if (!dots.outbound.some((d) => d.ref.segment === other.segmentId)) continue;
      if (other.segmentId === arm.segmentId) {
        const road = view.getSegment(arm.segmentId);
        const cs = road && view.getCrossSection(road.crossSectionId);
        if (cs && !isExpresswayOrHighway(cs.roadClass) && node?.uturnMode !== 'none') exits.add('uturn');
        continue;
      }
      exits.add(turnOf(first.dir, other.direction));
    }
    sorted.forEach((lane, i) => {
      const candidates = TURN_ORDER.filter((t) => exits.has(t) && (t !== 'uturn' || i === 0));
      const options: TurnType[][] = [];
      for (let n = 1; n <= candidates.length; n++) {
        for (let s = 0; s + n <= candidates.length; s++) options.push(candidates.slice(s, s + n));
      }
      const mine = new Set(conns.filter((c) => sameLane(c.from, lane.ref)).map((c) => c.turn));
      out.push({ ref: lane.ref, point: lane.point, dir: lane.dir, current: TURN_ORDER.filter((t) => mine.has(t)), options });
    });
  }
  return out;
}

function turnOf(inDir: Vec2, outDir: Vec2): TurnType {
  const a = signedAngle(inDir, outDir);
  if (a > TURN_THRESHOLD) return 'left';
  if (a < -TURN_THRESHOLD) return 'right';
  return 'straight';
}

/** 点一下箭头换到的下一个转向组合；现在的组合不在可选里（比如手动连成了不连续的）就从第一个开始。 */
export function nextTurns(lane: LaneTurns): readonly TurnType[] | null {
  if (lane.options.length === 0) return null;
  const i = lane.options.findIndex((o) => sameTurns(o, lane.current));
  return lane.options[(i + 1) % lane.options.length]!;
}

/**
 * 把这条车道的转向改成 turns，返回整个路口的主连接。
 * 已有的这个转向的连接保留；新增的转向接到这个转向对应的出口臂里离停止线端点最近的驶出车道。
 */
export function setLaneTurns(view: NetworkView, geometry: GeometryCache, j: JunctionGeometry, lane: LaneTurns, turns: readonly TurnType[]): LaneLink[] {
  const conns = motorConnections(view, j).filter((c) => !c.alternate);
  const dots = junctionLaneDots(view, geometry, j.nodeId);
  const links = conns.filter((c) => !sameLane(c.from, lane.ref)).map((c): LaneLink => ({ from: c.from, to: c.to }));
  for (const t of turns) {
    const kept = conns.filter((c) => sameLane(c.from, lane.ref) && c.turn === t);
    if (kept.length > 0) {
      for (const c of kept) links.push({ from: c.from, to: c.to });
      continue;
    }
    const targets = dots.outbound.filter((d) => {
      if (t === 'uturn') return d.ref.segment === lane.ref.segment;
      if (d.ref.segment === lane.ref.segment) return false;
      const arm = j.arms.find((a) => a.segmentId === d.ref.segment);
      return arm !== undefined && turnOf(lane.dir, arm.direction) === t;
    });
    const near = nearestDot(targets, lane.point, Infinity);
    if (near) links.push({ from: lane.ref, to: near.ref });
  }
  return links;
}
