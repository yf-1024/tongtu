import type { Changeset } from '../commands/Changeset';
import { type CubicBezier, bezierTangent } from '../math/bezier';
import { pickTangentCandidate, tangentCandidates } from '../math/tangentPath';
import type { Vec2 } from '../math/types';
import { dot, scale } from '../math/vec';
import { rampCurveRadius } from './alignment';
import { rampCodeOf } from './rampCode';
import { isCollectorSection, totalWidth } from './crossSections';
import { planCollectorLane } from './collectorLane';
import { COLLECTOR_MAX_LENGTH } from './rampConstants';
import { walkChain } from './rampChain';
import { type PlanBase, extendBase } from './planBase';
import { type ConnectRampResult, planConnectRamp } from './rampConnect';
import { planRamp } from './rampPlan';
import { type RampSite, checkRampSite, findRampSite, rampDrawStart } from './rampSite';
import type { JunctionLanes, RampKind } from './rampTypes';
import { AT_GRADE_MAX_DZ, MIN_RADIUS_MARGIN, MIN_SEGMENT_LENGTH } from './rules';
import type { NodeId, SegmentId } from './types';

// 平行开关下的匝道类路（docs/design/roads.md"平行"）：端点（按行车方向）落在主线右侧的那条改修出口、入口或连接匝道，
// 线形从分合流处两端相切求到另一端，另一端方向取这条平行路在那里的方向。两端都不在主线侧时返回 null，照常按普通单向路修。

export interface ParallelRampInput {
  readonly crossSectionId: string;
  readonly junctionLanes?: JunctionLanes;
  /** 匝道设计速度，含义同 RampRequest.designSpeedKmh。 */
  readonly designSpeedKmh?: number;
  /** 这条路的偏移线，按行车方向。 */
  readonly pieces: readonly CubicBezier[];
  /** 行车方向起点、终点的高程。 */
  readonly startElevation: number;
  readonly endElevation: number;
  /** 行车方向起点、终点接在已有节点上（从一组路端续画）：这一端不判断，修成匝道时远端就是这个节点。 */
  readonly startNodeId?: NodeId;
  readonly endNodeId?: NodeId;
  /** 过水快捷方式，含义同 RampRequest.water；集散车道不支持。 */
  readonly water?: 'bridge' | 'tunnel';
}

export type ParallelRampResult =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 按行车方向。 */
      readonly segmentIds: SegmentId[];
      readonly startNodeId: NodeId;
      readonly endNodeId: NodeId;
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

/**
 * 端点落在主线右侧：在 origin（本组还没修任何路的路网）上找，避免把本组前面几条平行匝道当成主线。
 * 要求点在主线行车方向右侧、高程与主线相差不超过平交的限值；这条路在这里与主线反向时返回 'against'。
 */
function mainSite(origin: PlanBase, point: Vec2, dir: Vec2, elevation: number, half: number): RampSite | 'against' | null {
  const site = findRampSite(origin, point, half);
  if (!site || !site.rightSide || Math.abs(site.elevation - elevation) > AT_GRADE_MAX_DZ) return null;
  return dot(dir, site.tangent) > 0 ? site : 'against';
}

/**
 * 匝道类平行路的行车方向（方案 C，docs/design/roads.md"绘制"）：默认按布局（defaultReversed）；笔线某一端的偏移线端点落在
 * 主线右侧时，这条路改为能在那里与主线构成分合流的方向（笔线方向与主线同向则与笔同向，否则反向）。两端要求相反、或接已有节点的
 * 起点一端已定方向而另一端要求相反时返回错误文字。pieces 是这条路的偏移线，按笔的方向；z0、z1 是笔起点、终点一端的高程。
 */
export function rampDirection(
  origin: PlanBase,
  pieces: readonly CubicBezier[],
  crossSectionId: string,
  z0: number,
  z1: number,
  startFixed: boolean,
  defaultReversed: boolean,
): boolean | string {
  const cs = origin.getCrossSection(crossSectionId)!;
  const half = totalWidth(cs) / 2;
  const first = pieces[0]!;
  const last = pieces[pieces.length - 1]!;
  const need = (point: Vec2, penDir: Vec2, z: number): boolean | null => {
    const site = findRampSite(origin, point, half);
    if (!site || !site.rightSide || Math.abs(site.elevation - z) > AT_GRADE_MAX_DZ) return null;
    return dot(penDir, site.tangent) <= 0;
  };
  const atStart = startFixed ? null : need(first.p0, bezierTangent(first, 0), z0);
  const atEnd = need(last.p3, bezierTangent(last, 1), z1);
  if (atStart !== null && atEnd !== null && atStart !== atEnd) return '两端都落在主线右侧，但两处要求的行车方向相反，接不成连接匝道';
  const want = atStart ?? atEnd;
  if (want === null) return defaultReversed;
  if (startFixed && want !== defaultReversed) return '接着已有路端续画，行车方向已定，落在主线右侧的一端与主线反向';
  return want;
}

/**
 * 规划一条平行匝道。origin 用来判断端点是否落在主线侧，current 是本组前面各条修完后的规划基座（在它上面规划）。
 * 两端都不在主线侧时返回 null。
 */
export function planParallelRamp(origin: PlanBase, current: PlanBase, input: ParallelRampInput): ParallelRampResult | null {
  const cs = current.getCrossSection(input.crossSectionId)!;
  const half = totalWidth(cs) / 2;
  const first = input.pieces[0]!;
  const last = input.pieces[input.pieces.length - 1]!;
  const a = first.p0;
  const b = last.p3;
  const da = bezierTangent(first, 0);
  const db = bezierTangent(last, 1);
  const siteA = input.startNodeId !== undefined ? null : mainSite(origin, a, da, input.startElevation, half);
  const siteB = input.endNodeId !== undefined ? null : mainSite(origin, b, db, input.endElevation, half);
  if (!siteA && !siteB) return null;
  const fail = (errors: string[], warnings: string[] = []): ParallelRampResult => ({ ok: false, errors, warnings });
  if (siteA === 'against' || siteB === 'against') return fail(['端点落在主线右侧，但行车方向与主线相反，接不成出口或入口']);
  const jl = input.junctionLanes;
  // 主线在 current 上可能已被本组前面的匝道切开：按主线上的位置重新找（半径 0.5 m 只会落在主线中心线上）。
  // 点在主线中心线上，按位置分不出左右；平行开关只修右侧出入口
  const relocate = (site: RampSite): RampSite | null => {
    const found = findRampSite(current, site.position, 0.5);
    return found ? { ...found, rightSide: true } : null;
  };
  // 两端在同一主线同侧（M5-P152）：集散车道横断面修集散车道（两端在同一主线链上即可，与修路笔相同）；普通匝道横断面在同一路段上时拒绝
  const collector = isCollectorSection(input.crossSectionId);
  const sameMain =
    siteA && siteB && (siteA.segmentId === siteB.segmentId || (collector && walkChain(origin, siteA.segmentId, COLLECTOR_MAX_LENGTH).pieces.some((p) => p.seg.id === siteB.segmentId)));
  if (sameMain) {
    if (!collector) return fail(['两端落在同一条主线的同一侧：要修集散车道，请选匝道 → 集散车道横断面']);
    // 集散车道按主线偏移线一次修成，没有按水段重求纵断面的入口
    if (input.water) return fail(['集散车道不支持过水快捷方式：改画出口和入口，或用 PageUp/PageDown 逐点定高度']);
    const exit = relocate(siteA);
    const entry = relocate(siteB);
    if (!exit || !entry) return fail(['找不到分合流点所在的主线']);
    const r = planCollectorLane(current, { exit, entry, crossSectionId: input.crossSectionId, ...(jl ? { junctionLanes: jl } : {}) });
    if (!r.ok) return r;
    return connected(current, r);
  }

  type Located = { readonly errors: string[] } | { readonly site: RampSite; readonly draw: { position: Vec2; direction: Vec2; elevation: number } };
  const locate = (site: RampSite, kind: RampKind): Located => {
    const again = relocate(site);
    if (!again) return { errors: ['找不到分合流点所在的主线'] };
    const check = checkRampSite(current, { kind, segmentId: again.segmentId, s: again.s, crossSectionId: input.crossSectionId, ...(jl ? { junctionLanes: jl } : {}) });
    if (check.errors.length > 0 || !check.at) return { errors: check.errors };
    const draw = rampDrawStart(current, { ...again, ...check.at }, kind, input.crossSectionId, jl);
    if (!draw) return { errors: [`横断面 ${input.crossSectionId} 不能接出入口`] };
    return { site: again, draw };
  };
  // 两端连到的道路：落在主线侧的取主线路段，接已有路端的取那个节点上的路段
  const ends = (site: RampSite | null, nodeId: NodeId | undefined): SegmentId[] => (site ? [site.segmentId] : nodeId !== undefined ? [...origin.getNode(nodeId)!.segments] : []);
  const code = rampCodeOf(origin, [...ends(siteA, input.startNodeId), ...ends(siteB, input.endNodeId)]);
  const radius = rampCurveRadius(input.designSpeedKmh ?? cs.speedLimitKmh, code).general;
  const solve = (start: Vec2, startDirection: Vec2, end: Vec2, endDirection: Vec2): CubicBezier[] | null => {
    const pick = pickTangentCandidate(
      tangentCandidates({ start, startDirection, end, endDirection, minRadius: radius, floorRadius: half + MIN_RADIUS_MARGIN, minPieceLength: MIN_SEGMENT_LENGTH }),
    );
    return pick ? [...pick.pieces] : null;
  };
  const noPath = '分合流处与另一端接不上（两端太近或方向相背）';
  const extra = { ...(jl ? { junctionLanes: jl } : {}), ...(input.designSpeedKmh !== undefined ? { designSpeedKmh: input.designSpeedKmh } : {}), ...(input.water ? { water: input.water } : {}) };

  if (siteA && siteB) {
    const ex = locate(siteA, 'exit');
    if ('errors' in ex) return fail(ex.errors.map((e) => `出口一侧：${e}`));
    const en = locate(siteB, 'entry');
    if ('errors' in en) return fail(en.errors.map((e) => `入口一侧：${e}`));
    const pieces = solve(ex.draw.position, ex.draw.direction, en.draw.position, scale(en.draw.direction, -1));
    if (!pieces) return fail([noPath]);
    const r = planConnectRamp(current, {
      exitSegmentId: ex.site.segmentId,
      exitS: ex.site.s,
      entryPosition: en.site.position,
      strokes: [],
      pieces,
      startElevation: ex.draw.elevation,
      endElevation: en.draw.elevation,
      crossSectionId: input.crossSectionId,
      ...extra,
    });
    if (!r.ok) return r;
    return connected(current, r);
  }

  const kind: RampKind = siteA ? 'exit' : 'entry';
  const at = locate((siteA ?? siteB)!, kind);
  if ('errors' in at) return fail(at.errors);
  // 绘制顺序从分合流处画向远端：出口沿行车方向，入口逆行车方向（远端方向也要反过来）
  const far = kind === 'exit' ? b : a;
  const farDir = kind === 'exit' ? db : scale(da, -1);
  const farNode = kind === 'exit' ? input.endNodeId : input.startNodeId;
  const pieces = solve(at.draw.position, at.draw.direction, far, farDir);
  if (!pieces) return fail([noPath]);
  const r = planRamp(current, {
    kind,
    segmentId: at.site.segmentId,
    s: at.site.s,
    far: farNode !== undefined ? { kind: 'node', nodeId: farNode } : { kind: 'point', position: far },
    farElevation: kind === 'exit' ? input.endElevation : input.startElevation,
    strokes: [{ type: 'path', beziers: pieces }],
    crossSectionId: input.crossSectionId,
    ...extra,
  });
  if (!r.ok) return r;
  const after = extendBase(current, r.changeset);
  const ids = r.rampSegmentIds;
  return { ok: true, changeset: r.changeset, warnings: r.warnings, segmentIds: ids, startNodeId: after.getSegment(ids[0]!)!.start, endNodeId: after.getSegment(ids[ids.length - 1]!)!.end };
}

/** 连接匝道（含集散车道）规划成功后，按行车方向给出各路段和两端节点。 */
function connected(current: PlanBase, r: Extract<ConnectRampResult, { ok: true }>): ParallelRampResult {
  const after = extendBase(current, r.changeset);
  const ids = [...r.first.rampSegmentIds, ...r.second.rampSegmentIds];
  return { ok: true, changeset: r.changeset, warnings: r.warnings, segmentIds: ids, startNodeId: after.getSegment(ids[0]!)!.start, endNodeId: after.getSegment(ids[ids.length - 1]!)!.end };
}
