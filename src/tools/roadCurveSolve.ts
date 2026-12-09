import type { CubicBezier } from '../core/math/bezier';
import { type TangentCandidate, pickTangentCandidate, tangentCandidates, vertexArc } from '../core/math/tangentPath';
import type { Vec2 } from '../core/math/types';
import { add, distance, normalize, scale, signedAngle, sub } from '../core/math/vec';
import { rampCurveRadius, urbanCurveRadius } from '../core/network/alignment';
import { totalWidth } from '../core/network/crossSections';
import { alignedEndPoint } from '../core/network/operations';
import { MIN_RADIUS_MARGIN, MIN_SEGMENT_LENGTH } from '../core/network/rules';
import { OFFSET_SNAP_REACH, type PathLine, locateOnLine, mergeShortPieces, parallelRefLine, pointAtLength, sliceLine } from '../core/snapping/offsetLine';
import { outgoingTangent } from '../core/snapping/roadWalk';
import type { PlacedPoint, SnapResult } from '../core/snapping/types';
import type { EditorContext } from './EditorContext';
import { designSpeed, innerLimit, isMainSide, parallelOn, penSpeed, rampCode } from './roadPenQueries';
import type { CurveSolve, PenState } from './roadPenTypes';

/** 终点在不在起点那条偏移线上的判断误差（米）。 */
const ON_OFFSET_LINE = 0.05;

/** 路端（只连一条路段的节点）向外的方向；不是路端时为 null。 */
export function roadEndOutward(net: EditorContext['network'], p: Pick<PlacedPoint, 'target'>): Vec2 | null {
  if (p.target.kind !== 'node') return null;
  const n = net.getNode(p.target.nodeId);
  if (!n || n.segments.length !== 1) return null;
  return scale(outgoingTangent(net, n.segments[0]!, n.id), -1);
}

/** 起点的行进方向：续画时是上一笔的终点切向，起点在路端时是路端向外的方向，否则没有。 */
export function startDirection(p: PenState, s: PlacedPoint): Vec2 | null {
  return p.prevDir ?? roadEndOutward(p.editor.network, s);
}

/** 终点吸在路端（只连一条路段、不是起点）上时为那个节点，否则 null。 */
export function endRoadEnd(p: PenState, h: SnapResult) {
  if (h.target.kind !== 'node') return null;
  const s = p.actualStart;
  const n = p.editor.network.getNode(h.target.nodeId);
  if (!n || n.segments.length !== 1) return null;
  return s?.target.kind === 'node' && s.target.nodeId === n.id ? null : n;
}

/**
 * 曲线模式（单幅）的线形，按 tangentCandidates 求。起向：续画时是上一笔的终点切向，否则是起点路端向外的方向；
 * 终向：终点吸在路端上时是顺着那条路往里走的方向，否则是拖出的方向。两个方向都没有（第一笔）、按住 Shift（本笔折角）时
 * 返回 null，按直线修。起点或终点按宽度对齐（变宽点）时线形端点是对齐后的中心线端点，方向仍取那条路的方向。最小半径取横断面限速的规范一般值（普通路 CJJ 37 表 6.2.2，
 * 匝道按 rampCode.ts 取 CJJ 152 表 5.3.2-1 或 JTG/T D21 表 8.2.1），放不下时取能放下的最大半径，由规划按档位警告；比"半路宽 + 2 m"还小就求不出。
 * Tab 在候选间循环（默认候选排第一）。
 */
export function solveCurve(p: PenState, s: PlacedPoint, h: SnapResult, shift: boolean, direction?: Vec2): CurveSolve | null {
  if (shift) return null;
  const net = p.editor.network;
  const startNode = s.target.kind === 'node' ? net.getNode(s.target.nodeId) : null;
  const startDir = direction ?? startDirection(p, s);
  const endNode = parallelOn(p) ? null : endRoadEnd(p, h);
  const nodeDir = endNode ? outgoingTangent(net, endNode.segments[0]!, endNode.id) : null;
  const endDir = nodeDir ?? p.dragEnd?.dir ?? null;
  if (!startDir && !endDir) return null;
  const cs = net.getCrossSection(p.settings.crossSectionId)!;
  const limit = cs.roadClass === 'ramp' ? rampCurveRadius(designSpeed(p, cs), rampCode(p, s, h)) : urbanCurveRadius(penSpeed(p, cs));
  // 主辅路不知道向哪边转，两侧都按最内的一幅要求
  const minRadius = isMainSide(p) ? Math.max(...[true, false].map((left) => innerLimit(p, left)).map((l) => l.limit.general + l.offset)) : limit.general;
  const list = tangentCandidates({
    start: startNode ? (s.align ? alignedEndPoint(net, startNode.id, cs.id, s.align, 'start') ?? startNode.position : startNode.position) : s.position,
    ...(startDir ? { startDirection: startDir } : {}),
    end: nodeDir && endNode ? (h.align ? alignedEndPoint(net, endNode.id, cs.id, h.align, 'end') ?? endNode.position : endNode.position) : h.position,
    ...(endDir ? { endDirection: endDir } : {}),
    minRadius,
    floorRadius: totalWidth(cs) / 2 + MIN_RADIUS_MARGIN,
    ...(p.lockedRadius !== null ? { radius: p.lockedRadius } : {}),
    minPieceLength: MIN_SEGMENT_LENGTH,
  });
  const pick = pickTangentCandidate(list);
  if (!pick) {
    const error =
      p.lockedRadius !== null
        ? `锁定半径 ${p.lockedRadius.toFixed(0)} m 放不下（R 取消锁定）`
        : endDir
          ? '两端太近或方向相背，接不上（Tab 换线形，Shift 本笔折角）'
          : '终点在起点方向的侧后方，圆弧半径太小（Shift 本笔折角，或换个位置）';
    return { ok: false, error };
  }
  const ordered = [pick, ...list.filter((c: TangentCandidate) => c !== pick)];
  const index = p.candidateIndex % ordered.length;
  return { ok: true, cand: ordered[index]!, index, count: ordered.length };
}

/**
 * 自由子模式的线形：交点法圆弧（vertexArc），起点沿"起点 → 控制点"出发、终点沿"控制点 → 终点"到达，
 * 不锁半径时取能放下的最大半径，R 锁定时按锁定值（切线不够长时求不出）。半径低于"半路宽 + 2 m"时由规划拒绝。
 * 终点吸在路端上时两端方向都定了、控制点没有自由度：按自动求（fallback），起向取"起点 → 控制点"，Tab 候选照常。
 */
export function solveFree(p: PenState, s: PlacedPoint, h: SnapResult, fallback: boolean): CurveSolve | null {
  const control = p.control!;
  if (fallback) return solveCurve(p, s, h, false, normalize(sub(control, s.position)));
  const net = p.editor.network;
  const cs = net.getCrossSection(p.settings.crossSectionId)!;
  const startNode = s.target.kind === 'node' ? net.getNode(s.target.nodeId) : null;
  const start = startNode ? (s.align ? alignedEndPoint(net, startNode.id, cs.id, s.align, 'start') ?? startNode.position : startNode.position) : s.position;
  // 转向一侧最内的那条路决定要求的中心线半径（非平行时就是本路自己）
  const left = signedAngle(normalize(sub(control, s.position)), normalize(sub(h.position, control))) > 0;
  const inner = innerLimit(p, left);
  const cand = vertexArc({
    start,
    // 变宽路端的对齐点相对路端横移，切线射线随之平移，控制点跟着移才仍在真实切线上
    vertex: add(control, sub(start, s.position)),
    end: h.position,
    minRadius: inner.limit.general + inner.offset,
    ...(p.lockedRadius !== null ? { radius: p.lockedRadius } : {}),
    minPieceLength: MIN_SEGMENT_LENGTH,
  });
  if (!cand) {
    const error = p.lockedRadius !== null ? `锁定半径 ${p.lockedRadius.toFixed(0)} m 放不下（R 取消锁定）` : '终点折回到控制点后面，接不上（换个位置，或撤回控制点）';
    return { ok: false, error };
  }
  return { ok: true, cand, index: 0, count: 1 };
}

/** 起点所在偏移线的缓存：键是路网版本、路段和偏移量。 */
export interface RefLineCache {
  current: { key: string; line: PathLine | null } | null;
}

/**
 * 起点、终点吸在同一条平行线或偏移线上（终点落在起点那条线上）：沿线截取的一段，短于最短路段的分段并进相邻一段；否则 null。
 */
export function offsetPathTo(p: PenState, cache: RefLineCache, h: SnapResult): CubicBezier[] | null {
  const s = p.start;
  const ref = s?.parallelTo;
  if (!s || !ref || !h.parallelTo) return null;
  const key = `${p.editor.revision}:${ref.segmentId}:${ref.offset}`;
  if (cache.current?.key !== key) {
    const net = p.editor.network;
    cache.current = { key, line: parallelRefLine(net, ref) ?? parallelRefLine(net, ref, OFFSET_SNAP_REACH) };
  }
  const line = cache.current.line;
  if (!line) return null;
  const a = locateOnLine(line, s.position);
  const b = locateOnLine(line, h.position);
  if (a.distance > ON_OFFSET_LINE || b.distance > ON_OFFSET_LINE) return null;
  // 环路的偏移线首尾相接、从参考路段起点断开：两点隔着断开处时截出的是绕远的一段，不沿线修
  const closed = distance(pointAtLength(line, 0).point, pointAtLength(line, line.length).point) < ON_OFFSET_LINE;
  if (closed && Math.abs(b.s - a.s) > line.length / 2) return null;
  const slice = sliceLine(line, a.s, b.s);
  if (!slice) return null;
  // 沿直路平行线的一段就是两点间的直线，照常按直线、曲线模式修
  const o = slice.start.point;
  const d = normalize(sub(slice.end.point, o));
  const off = (q: Vec2) => Math.abs(d.x * (q.y - o.y) - d.y * (q.x - o.x));
  if (slice.pieces.every((bz) => [bz.p1, bz.p2, bz.p3].every((q) => off(q) <= ON_OFFSET_LINE))) return null;
  return mergeShortPieces(slice.pieces, MIN_SEGMENT_LENGTH);
}
