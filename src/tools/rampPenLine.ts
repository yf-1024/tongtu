import type { CubicBezier } from '../core/math/bezier';
import { type TangentAvoid, type TangentCandidate, pickTangentCandidate, tangentCandidates } from '../core/math/tangentPath';
import type { Vec2 } from '../core/math/types';
import { scale } from '../core/math/vec';
import { rampCurveRadius } from '../core/network/alignment';
import { rampCodeOf, targetSegments } from '../core/network/rampCode';
import { bypassObstacles } from '../core/network/bypassObstacles';
import { totalWidth } from '../core/network/crossSections';
import type { RampStroke } from '../core/network/rampPath';
import { forkDrawStart } from '../core/network/rampFork';
import { type RampSite, type RampSiteCheck, checkRampSite, rampDrawStart } from '../core/network/rampSite';
import { type RampKind, SINGLE_LANE_RAMP } from '../core/network/rampTypes';
import { MIN_RADIUS_MARGIN, MIN_SEGMENT_LENGTH } from '../core/network/rules';
import { outgoingTangent } from '../core/snapping/roadWalk';
import type { SnapResult } from '../core/snapping/types';
import { sideOf } from './rampPenShape';
import type { DrawPoint, RampPenState, Solve } from './rampPenState';

/** 匝道第一笔的起点和绘制方向（与规划一致）；draft 模式是 RoadTool 放下的起点。 */
export function drawStart(pen: RampPenState): DrawPoint | null {
  const net = pen.editor.network;
  if (pen.fork) return forkDrawStart(net, pen.fork, pen.forkFirst ? (pen.forkFirst.side === 'left' ? 'right' : 'left') : pen.forkSide);
  const inputs = pen.host.inputs();
  if (pen.site) return rampDrawStart(net, drawSite(pen, pen.site, 'exit'), 'exit', inputs.crossSectionId, inputs.junctionLanes);
  return draftStart(pen);
}

/** RoadTool 放下的起点：路端从节点出发、沿路的方向续画；空地、路口、路身上没有方向。 */
export function draftStart(pen: RampPenState): DrawPoint | null {
  const s = pen.start;
  if (!s) return null;
  const node = s.target.kind === 'node' ? pen.editor.network.getNode(s.target.nodeId) : null;
  const into = endDirectionAt(pen, s.target);
  return { position: node?.position ?? s.position, direction: into ? scale(into, -1) : null, elevation: node?.elevation ?? s.elevation };
}

/**
 * 线形从哪里画：分合流节点实际落在的位置（吸到接缝或附近节点上时与选的点不同，planRamp 也从那里接匝道）。
 * 请求里仍用选的点（segmentId、s），规划按同样的规则吸附。
 */
export function drawSite(pen: RampPenState, site: RampSite, kind: RampKind): RampSite {
  const key = siteKey(pen, site, kind);
  const hit = pen.siteAt.get(key);
  if (hit) return hit;
  return rememberSite(pen, key, site, checkSite(pen, site, kind));
}

export function siteKey(pen: RampPenState, site: RampSite, kind: RampKind): string {
  const inputs = pen.host.inputs();
  return `${pen.editor.revision}|${site.segmentId}|${site.s}|${kind}|${inputs.crossSectionId}|${inputs.junctionLanes}`;
}

export function rememberSite(pen: RampPenState, key: string, site: RampSite, check: RampSiteCheck): RampSite {
  const at = check.at ? { ...site, position: check.at.position, tangent: check.at.tangent, elevation: check.at.elevation } : site;
  if (pen.siteAt.size > 16) pen.siteAt.clear();
  pen.siteAt.set(key, at);
  return at;
}

/** 正在画的这一笔的起点和方向：上一个中间点（还没有时是匝道起点）。 */
export function chainStart(pen: RampPenState): DrawPoint | null {
  const n = pen.strokes.length;
  if (n > 0) {
    const end = pen.strokes[n - 1]!.end!;
    return { position: end.position, direction: pen.viaDirections[n - 1]!, elevation: end.elevation };
  }
  return drawStart(pen);
}

/** 匝道最小半径（规范一般值、极限值）和能修的最小半径，横断面取选的匝道（分岔取单车道分支）。 */
export function radii(pen: RampPenState): { min: number; limit: number; floor: number } {
  const cs = pen.rampSection(pen.fork ? SINGLE_LANE_RAMP : pen.cs())!;
  const spec = rampCurveRadius(pen.designSpeed(cs), rampCode(pen));
  return { min: spec.general, limit: spec.limit, floor: totalWidth(cs) / 2 + MIN_RADIUS_MARGIN };
}

/**
 * 求线形和预览用哪本规范：按分合流处的主线（或分岔的主干）和光标处吸附到的道路判定（rampCode.ts）。
 * 与规划的判定（主线加远端）一致，规划结果的标签用 RampShape.code。
 */
export function rampCode(pen: RampPenState) {
  return rampCodeOf(pen.editor.network, attachedSegments(pen));
}

/** 匝道接的路段：分岔的主干、分合流处的主线、光标处吸附到的道路。 */
export function attachedSegments(pen: RampPenState) {
  const net = pen.editor.network;
  const ids = [pen.fork?.trunkId, pen.site?.segmentId, pen.hoverSite?.segmentId].filter((x) => x !== undefined);
  if (pen.start) ids.push(...targetSegments(net, pen.start.target));
  if (pen.hoverFar) ids.push(...targetSegments(net, pen.hoverFar.target));
  return ids;
}

/** 绕行候选要避开的已有匝道和匝道所接主线链（两端附近除外，见 bypassObstacles），按绕行半径 radius 定查找范围。 */
export function bypassAvoid(pen: RampPenState, from: DrawPoint, end: Vec2, endElevation: number, radius: number): TangentAvoid[] {
  const cs = pen.rampSection(pen.fork ? SINGLE_LANE_RAMP : pen.cs())!;
  return bypassObstacles(pen.editor.network, {
    start: from.position,
    end,
    startElevation: from.elevation,
    endElevation,
    width: totalWidth(cs),
    attached: attachedSegments(pen),
    radius,
  });
}

/** 路端（只连一条路段的节点）进入这条路的方向：线形在这里的终向。 */
export function endDirectionAt(pen: RampPenState, target: SnapResult['target']): Vec2 | undefined {
  if (target.kind !== 'node') return undefined;
  const net = pen.editor.network;
  const node = net.getNode(target.nodeId);
  if (!node || node.segments.length !== 1) return undefined;
  return outgoingTangent(net, node.segments[0]!, node.id);
}

export function candidatesFor(pen: RampPenState, from: DrawPoint, end: Vec2, endDirection: Vec2 | undefined, avoid: TangentAvoid[] | null, radius: number | null): TangentCandidate[] {
  const r = radii(pen);
  return tangentCandidates({
    start: from.position,
    ...(from.direction ? { startDirection: from.direction } : {}),
    end,
    ...(endDirection ? { endDirection } : {}),
    minRadius: r.min,
    floorRadius: r.floor,
    ...(radius !== null ? { radius } : {}),
    minPieceLength: MIN_SEGMENT_LENGTH,
    ...(avoid ? { avoid } : {}),
  });
}

/** endElevation 是终点高程，只用来判断哪些已有匝道挡着绕行候选（能上跨、下穿的不算）。 */
export function solvePath(pen: RampPenState, from: DrawPoint, end: Vec2, endDirection: Vec2 | undefined, endElevation = from.elevation): Solve {
  const inputs = pen.host.inputs();
  const r = radii(pen);
  const avoid = endDirection && from.direction ? bypassAvoid(pen, from, end, endElevation, inputs.lockedRadius ?? r.min) : null;
  const list = candidatesFor(pen, from, end, endDirection, avoid, inputs.lockedRadius);
  const pick = pickTangentCandidate(list);
  if (!pick) {
    const error =
      inputs.lockedRadius !== null
        ? `锁定半径 ${inputs.lockedRadius.toFixed(0)} m 放不下（R 取消锁定）`
        : endDirection
          ? '两端太近或方向相背，接不上'
          : '终点在起点方向的侧后方，圆弧半径太小（换个位置）';
    return { ok: false, error };
  }
  return { ok: true, cand: pick };
}

/** 按坡度建造：远端是空地时，高程 = 起点高程 + 坡度 × 线形长度。 */
export function farElevation(pen: RampPenState, far: SnapResult, from: DrawPoint, length: number): number {
  const g = pen.host.inputs().gradePercent;
  return g !== null && far.target.kind === 'point' ? from.elevation + (g / 100) * length : far.elevation;
}

export function path(pen: RampPenState, beziers: readonly CubicBezier[]): RampStroke {
  return { type: 'path', beziers };
}

export function checkSite(pen: RampPenState, s: RampSite, kind: RampKind): RampSiteCheck {
  const inputs = pen.host.inputs();
  return checkRampSite(pen.editor.network, { kind, segmentId: s.segmentId, s: s.s, crossSectionId: inputs.crossSectionId, junctionLanes: inputs.junctionLanes, side: sideOf(s) });
}
