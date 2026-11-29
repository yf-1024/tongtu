import { heightAboveGround, nodeHeightAboveGround } from '../ground';
import { nodeType } from '../geometry/nodeType';
import { COVER_MIN_DEPTH, GROUND_BAND, inTunnel } from '../geometry/tunnel';
import { TUNNEL_GRADE_MIN_LENGTH } from './alignment';
import { speedOf } from './segmentSpeed';
import type { NodeId, SegmentId } from './types';
import type { NetworkView, ReadonlyRoadSegment } from './view';

// 隧道的修路规则（决策记录"下穿隧道"）：隧道里不修平面路口、纵坡按 CJJ 221、接地点离路口的距离、同孔的人行道和非机动车道长度。
// 规划时用路网数据（节点高程按路段线性插值，不含竖曲线）：这里的长度只用来和 100 m、500 m、1000 m、3 s 行程比较，竖曲线的差别可以忽略。

/** 隧道里修平面路口时的提示。 */
export const TUNNEL_JUNCTION_MESSAGE = '隧道里不能修平面路口（只能分流、合流或接匝道）';
/** 同孔设人行道、非机动车道的隧道，暗埋段总长超过此值（米）时拒绝（GB 55011-2021 第 3.4.7 条"严禁"）。 */
export const TUNNEL_SHARED_MAX = 1000;
/** 超过此值（米）时警告（CJJ 221-2015 第 4.3.3 条"宜不超过"）。 */
export const TUNNEL_SHARED_WARN = 500;
/** 接地点到相邻路口的最短距离：设计速度下的行程时间（秒，GB 55011 第 7.1.4 条，游戏取值）。 */
export const PORTAL_JUNCTION_SECONDS = 3;

/** 节点在隧道里（离地低于 −GROUND_BAND）。 */
export function nodeInTunnel(view: NetworkView, nid: NodeId): boolean {
  return inTunnel(nodeHeightAboveGround(view, view.getNode(nid)!));
}

/**
 * 路段有隧道部分：一端节点在隧道里。两端都在地面上的路段，路面可能被相邻节点的竖曲线拉到地面以下（几何层的 tunnel 有敞开段），
 * 这里不算：拉低的深度远不到暗埋段（12% 的坡约 1.4 m），不影响暗埋段长度和纵坡对照；平面路口、横道按节点判断。
 */
export function segmentInTunnel(view: NetworkView, seg: ReadonlyRoadSegment): boolean {
  return nodeInTunnel(view, seg.start) || nodeInTunnel(view, seg.end);
}

/** 路段离地高度沿曲线采样点的剖面（高程按两端节点线性插值）。 */
function heights(view: NetworkView, seg: ReadonlyRoadSegment): { s: number[]; h: number[] } {
  const c = view.getCurve(seg.id)!;
  const z0 = view.getNode(seg.start)!.elevation;
  const z1 = view.getNode(seg.end)!.elevation;
  const L = c.length;
  const s = c.stations as number[];
  return { s, h: c.points.map((p, i) => heightAboveGround(view, p, z0 + ((z1 - z0) * s[i]!) / L)) };
}

/** 离地高度低于 threshold 的长度（采样点之间线性插值）。 */
function lengthBelow(prof: { s: readonly number[]; h: readonly number[] }, threshold: number): number {
  let sum = 0;
  for (let i = 0; i + 1 < prof.s.length; i++) {
    const a = prof.h[i]! - threshold;
    const b = prof.h[i + 1]! - threshold;
    const ds = prof.s[i + 1]! - prof.s[i]!;
    if (a <= 0 && b <= 0) sum += ds;
    else if (a < 0 || b < 0) sum += (ds * Math.max(-a, -b)) / Math.abs(a - b);
  }
  return sum;
}

/** 路段的暗埋段长度。 */
export function coveredLength(view: NetworkView, seg: ReadonlyRoadSegment): number {
  return lengthBelow(heights(view, seg), -COVER_MIN_DEPTH);
}

/**
 * 一条隧道：从路段 sid 出发，经两条臂、在隧道里的节点向两头走，连起来的路段（按 id 升序）。
 * 到地面上的节点、三条臂以上的节点（分合流）为止。
 */
export function tunnelRun(view: NetworkView, sid: SegmentId): SegmentId[] {
  const out = new Set<SegmentId>([sid]);
  const walk = (from: SegmentId, nid: NodeId) => {
    let cur = from;
    let node = nid;
    for (;;) {
      const n = view.getNode(node)!;
      if (n.segments.length !== 2 || !nodeInTunnel(view, node)) return;
      const next = n.segments[0] === cur ? n.segments[1]! : n.segments[0]!;
      if (out.has(next)) return;
      out.add(next);
      const seg = view.getSegment(next)!;
      cur = next;
      node = seg.start === node ? seg.end : seg.start;
    }
  };
  const seg = view.getSegment(sid)!;
  walk(sid, seg.start);
  walk(sid, seg.end);
  return [...out].sort((a, b) => a - b);
}

/** 横断面有人行道或非机动车道（与机动车同孔）。 */
function sharesTube(view: NetworkView, seg: ReadonlyRoadSegment): boolean {
  return view.getCrossSection(seg.crossSectionId)!.elements.some((e) => e.kind === 'sidewalk' || (e.kind === 'lane' && e.use === 'bike'));
}

/**
 * 接地点到相邻路口的距离不足 3 s 设计速度行程时的提示：从隧道一端的路段（一端在隧道里、一端在地面上）的接地点出发，
 * 沿地面上两条臂的节点往外走，遇到平面路口为止；走出 3 s 行程、遇到分合流节点时没有问题。
 */
function portalJunctionWarning(view: NetworkView, seg: ReadonlyRoadSegment, groundEnd: NodeId): string | null {
  const limit = ((speedOf(view, seg) / 3.6) * PORTAL_JUNCTION_SECONDS);
  const prof = heights(view, seg);
  // 接地点到地面一端节点的距离：路段在接地点外侧（离地 ≥ −GROUND_BAND）的长度
  let dist = view.getCurve(seg.id)!.length - lengthBelow(prof, -GROUND_BAND);
  let cur = seg.id;
  let node = groundEnd;
  for (;;) {
    if (dist >= limit) return null;
    const n = view.getNode(node)!;
    // 三条臂以上：平面路口才警告；分合流（匝道出入口）不是路口，往哪条臂走也说不清，不再往外查
    if (n.segments.length >= 3) {
      if (nodeType(view, node)?.kind === 'junction') break;
      return null;
    }
    if (n.segments.length < 2) return null;
    const next = n.segments[0] === cur ? n.segments[1]! : n.segments[0]!;
    const s = view.getSegment(next)!;
    cur = next;
    node = s.start === node ? s.end : s.start;
    if (nodeInTunnel(view, node)) return null;
    dist += view.getCurve(next)!.length;
  }
  return `隧道接地点离路口只有 ${Math.round(dist)} m，不足 ${PORTAL_JUNCTION_SECONDS} s 行程 ${Math.round(limit)} m（GB 55011 第 7.1.4 条）`;
}

/** 新修路段所在隧道的检查结果。 */
export interface TunnelChecks {
  readonly errors: string[];
  readonly warnings: string[];
  /** 纵坡按 CJJ 221 对照的路段（所在隧道的暗埋段不短于 TUNNEL_GRADE_MIN_LENGTH）。 */
  readonly tunnelGrade: Set<SegmentId>;
}

/** 新修路段所在的每条隧道：纵坡用哪本规范、同孔人行道和非机动车道的长度、接地点离路口的距离。 */
export function checkTunnels(view: NetworkView, newSegmentIds: readonly SegmentId[]): TunnelChecks {
  const result: TunnelChecks = { errors: [], warnings: [], tunnelGrade: new Set() };
  const seen = new Set<SegmentId>();
  for (const sid of newSegmentIds) {
    if (seen.has(sid) || !segmentInTunnel(view, view.getSegment(sid)!)) continue;
    const run = tunnelRun(view, sid);
    for (const id of run) seen.add(id);
    const segs = run.map((id) => view.getSegment(id)!);
    const covered = segs.reduce((sum, s) => sum + coveredLength(view, s), 0);
    if (covered >= TUNNEL_GRADE_MIN_LENGTH) for (const id of run) result.tunnelGrade.add(id);
    if (segs.some((s) => sharesTube(view, s))) {
      if (covered > TUNNEL_SHARED_MAX) {
        result.errors.push(`隧道暗埋段 ${Math.round(covered)} m，超过 ${TUNNEL_SHARED_MAX} m 时不能设人行道和非机动车道（GB 55011 第 3.4.7 条），请换横断面`);
      } else if (covered > TUNNEL_SHARED_WARN) {
        result.warnings.push(`隧道暗埋段 ${Math.round(covered)} m，带人行道或非机动车道的隧道宜不超过 ${TUNNEL_SHARED_WARN} m（CJJ 221 第 4.3.3 条）`);
      }
    }
    for (const s of segs) {
      for (const [a, b] of [[s.start, s.end], [s.end, s.start]] as const) {
        if (!nodeInTunnel(view, a) || Math.abs(nodeHeightAboveGround(view, view.getNode(b)!)) > GROUND_BAND) continue;
        const w = portalJunctionWarning(view, s, b);
        if (w && !result.warnings.includes(w)) result.warnings.push(w);
      }
    }
  }
  return result;
}
