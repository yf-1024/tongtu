import type { Vec2, Vec3 } from '../math/types';
import { bezierDerivative, bezierPoint, lengthAtT, tAtLength } from '../math/bezier';
import { addScaled, dot, normalize, rightNormal, scale, sub } from '../math/vec';
import { type Changeset } from '../commands/Changeset';
import { computeSegmentGeometry, planPierWorld } from '../geometry/GeometryCache';
import { buildJunctionGeometry } from '../geometry/junction';
import type { JunctionGeometry, SegmentGeometry } from '../geometry/types';
import { isMotorUse, isSingleCarriageway, laneInfos, totalWidth } from './crossSections';
import { type PlanBase, toPlanBase } from './planBase';
import { onlyTransitionShifts, rampJunction } from './rampRules';
import type { RoadNetwork } from './RoadNetwork';
import { nearestOnCurve } from './seamMerge';
import { segmentProfile } from './segmentProfile';
import type { CrossSection, NodeId, SegmentId } from './types';
import { OverlayView, segmentElevationAt } from './view';
import { type JunctionLanes, type LaneChange, type RampKind, type RampSide, U_EPS } from './rampTypes';
import { PlanError } from './rampDraft';
import { type ChainPiece, type MainChain, auxRuns, chainPoint, goreIntervals, isRampMain, walkChain } from './rampChain';
import { type SiteStage, effectiveJunctionLanes, laneLengthsOn, mainDraft, nearRampSection, siteStage } from './rampStage';

// 匝道工具用的选址和预览：找分合流点、与对向匝道对齐、选点校验、预览几何。

/** 匝道规划结果的预览几何：变更集涉及的路段和节点（在"路网 + 变更集"上算，不修改路网）。 */
export function rampPreviewGeometry(network: RoadNetwork | PlanBase, changeset: Changeset): { segments: SegmentGeometry[]; junctions: JunctionGeometry[] } {
  const view = new OverlayView(toPlanBase(network), changeset);
  const segIds = [...changeset.segments.added, ...changeset.segments.modified.map((m) => m.after)].map((s) => s.id).filter((id) => view.getSegment(id));
  const nodeIds = new Set<NodeId>();
  for (const id of segIds) {
    const s = view.getSegment(id)!;
    nodeIds.add(s.start);
    nodeIds.add(s.end);
  }
  const segments = segIds.map((id) => computeSegmentGeometry(view, id)).filter((g): g is SegmentGeometry => g !== null);
  const junctions = [...nodeIds]
    .sort((a, b) => a - b)
    .map((id) => buildJunctionGeometry(view, id))
    .filter((g): g is JunctionGeometry => g !== null);
  return { segments, junctions };
}

/**
 * 与 rampPreviewGeometry 同样的路段和节点，view 是已叠加 changeset 的规划基座。几何取自规划时的缓存（planPierWorld）：
 * 路口布局按读到的内容复用，路段几何在路段对象和两端布局都没变时复用，路口不含标线。逐步规划的预览（立交模板）用，
 * 每步只重算新改动附近的路段和路口。附加车道的角色不在路段缓存的比较之内，只适合画路面。
 */
export function plannedPreviewGeometry(view: PlanBase, changeset: Changeset): { segments: SegmentGeometry[]; junctions: JunctionGeometry[] } {
  const world = planPierWorld(view);
  const segIds = [...changeset.segments.added, ...changeset.segments.modified.map((m) => m.after)].map((s) => s.id).filter((id) => view.getSegment(id));
  const nodeIds = new Set<NodeId>();
  for (const id of segIds) {
    const s = view.getSegment(id)!;
    nodeIds.add(s.start);
    nodeIds.add(s.end);
  }
  const segments = segIds.map((id) => world.segment(id)).filter((g): g is SegmentGeometry => g !== undefined);
  const junctions = [...nodeIds]
    .sort((a, b) => a - b)
    .map((id) => world.junction(id))
    .filter((g): g is JunctionGeometry => g !== undefined);
  return { segments, junctions };
}

/** 能接匝道的主线位置：离 point 最近的单幅快速路路段上的投影点（radius 以内）。 */
export interface RampSite {
  readonly segmentId: SegmentId;
  /** 投影点离路段起点的弧长。 */
  readonly s: number;
  readonly position: Vec2;
  /** 主线在这里的行车方向（单位向量）。 */
  readonly tangent: Vec2;
  readonly elevation: number;
  /** point 在主线行车方向的右侧；在左侧时修的是左侧出入口。 */
  readonly rightSide: boolean;
}

/**
 * 匝道第一笔的起点（匝道车道中线在分合流点处的位置）和绘制方向（出口沿主线方向，入口逆主线方向），与 planRamp 里的
 * 起点一致：匝道工具画中间点、圆弧取整时从这里接着算。横断面不存在或不是单向匝道时 null。
 */
export function rampDrawStart(
  network: RoadNetwork | PlanBase,
  site: RampSite,
  kind: RampKind,
  crossSectionId: string,
  junctionLanes?: JunctionLanes,
): { position: Vec2; direction: Vec2; elevation: number } | null {
  const base = toPlanBase(network);
  const seg = base.getSegment(site.segmentId);
  const rampCs = base.getCrossSection(crossSectionId);
  if (!seg || !rampCs) return null;
  const near = nearRampSection(base, rampCs, effectiveJunctionLanes(base, site.segmentId, junctionLanes));
  const lanes = laneInfos(near).filter((l) => isMotorUse(l.use));
  if (lanes.length < 1 || lanes.length > 2) return null;
  const aux = lanes.map(() => (site.rightSide ? { width: lanes[0]!.width } : { width: lanes[0]!.width, left: true as const }));
  const profile = segmentProfile(base, { ...seg, auxLanes: aux });
  // 匝道最左车道对齐附加车道里最左的一条（左侧附加车道向左排，是最后一条）
  const shift = Math.min(...profile.lanes.slice(profile.firstAuxLane).map((l) => l.offset)) - lanes[0]!.offset;
  return {
    position: addScaled(site.position, rightNormal(site.tangent), shift),
    direction: kind === 'exit' ? site.tangent : scale(site.tangent, -1),
    elevation: site.elevation,
  };
}

/**
 * 离 point 最近的能接匝道的位置：单幅快速路，或单向匝道（匝道之间的分合流）。按 point 到路面边缘的距离比（在路面上为 0），
 * 再按到中心线的距离比：出口三角区附近点在主线路面上时选主线、点在匝道路面上时选匝道。
 */
export function findRampSite(network: RoadNetwork | PlanBase, point: Vec2, radius: number): RampSite | null {
  const base = toPlanBase(network);
  let best: (RampSite & { d: number; edge: number }) | null = null;
  for (const sid of base.querySegments({ minX: point.x - radius, minY: point.y - radius, maxX: point.x + radius, maxY: point.y + radius })) {
    const seg = base.getSegment(sid)!;
    const cs = base.getCrossSection(seg.crossSectionId);
    if (!cs || !isRampMain(cs) || (cs.roadClass !== 'ramp' && !onlyTransitionShifts(base, seg))) continue;
    const c = base.getCurve(sid)!;
    // 粗找最近的采样点，再在曲线上精化
    let bi = 0;
    let bd = Infinity;
    c.points.forEach((p, i) => {
      const d = Math.hypot(p.x - point.x, p.y - point.y);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    });
    let t = tAtLength(c.table, c.stations[bi]!);
    for (let k = 0; k < 8; k++) {
      const q = bezierPoint(c.bezier, t);
      const d1 = bezierDerivative(c.bezier, t);
      const l2 = d1.x * d1.x + d1.y * d1.y;
      if (l2 < 1e-12) break;
      t = Math.min(1, Math.max(0, t - ((q.x - point.x) * d1.x + (q.y - point.y) * d1.y) / l2));
    }
    const pos = bezierPoint(c.bezier, t);
    const d = Math.hypot(pos.x - point.x, pos.y - point.y);
    const half = totalWidth(cs) / 2;
    const edge = Math.max(0, d - half);
    if (d > radius + half || (best && (edge > best.edge || (edge === best.edge && d >= best.d)))) continue;
    const tangent = normalize(bezierDerivative(c.bezier, t));
    const s = lengthAtT(c.table, t);
    best = {
      segmentId: sid,
      s,
      position: pos,
      tangent,
      elevation: segmentElevationAt(base, seg, s, c.length),
      rightSide: dot(sub(point, pos), rightNormal(tangent)) > 0,
      d,
      edge,
    };
  }
  if (!best) return null;
  const { d: _d, edge: _e, ...site } = best;
  void _d;
  void _e;
  return site;
}

/** 对面一幅：与本幅行驶方向相反，夹角偏差上限。 */
const OPPOSITE_MAX_ANGLE = (10 * Math.PI) / 180;

/** 对面一幅：两条中心线的距离与"两幅半宽之和"（护栏贴合）之差的上限（米）。双幅路两幅间距误差 ≤ 0.02 m，留足余量。 */
const OPPOSITE_GAP_TOLERANCE = 1;

/** 对齐对面一幅匝道口的吸附结果。 */
export interface AlignedRampSite {
  /** 对面分合流点在本幅主线上的垂直投影处的主线位置。 */
  readonly site: RampSite;
  /** 对面一幅上的分合流节点。 */
  readonly node: NodeId;
}

/**
 * 选分合流点时对齐对面一幅的匝道口（M5-T15，菱形立交两侧对称）。对面一幅按几何找，不存配对关系：行驶方向相反、
 * 在本幅左侧、中心线相距两幅半宽之和（护栏贴合）的单幅快速路；它上面已有的分合流节点在本幅主线上的垂直投影
 * 离 site 沿主线不到 radius 时，返回投影处的主线位置（最近的一个）。
 */
export function alignRampSiteToOpposite(network: RoadNetwork | PlanBase, site: RampSite, radius: number): AlignedRampSite | null {
  const base = toPlanBase(network);
  const seg = base.getSegment(site.segmentId);
  const cs = seg && base.getCrossSection(seg.crossSectionId);
  if (!seg || !cs || !isSingleCarriageway(cs)) return null;
  const half = totalWidth(cs) / 2;
  const chain = walkChain(base, site.segmentId, radius + 1);
  const onChain = new Set(chain.pieces.map((p) => p.seg.id));
  const r = radius + 4 * half + 10;
  const p0 = site.position;
  const seen = new Set<NodeId>();
  let best: (AlignedRampSite & { du: number }) | null = null;
  for (const oid of base.querySegments({ minX: p0.x - r, minY: p0.y - r, maxX: p0.x + r, maxY: p0.y + r })) {
    if (onChain.has(oid)) continue;
    const o = base.getSegment(oid)!;
    const ocs = base.getCrossSection(o.crossSectionId);
    if (!ocs || !isSingleCarriageway(ocs)) continue;
    for (const nid of [o.start, o.end]) {
      if (seen.has(nid)) continue;
      seen.add(nid);
      const j = rampJunction(base, nid);
      if (!j || (j.upstream !== oid && j.downstream !== oid)) continue;
      const N = base.getNode(nid)!.position;
      // 投影到本幅主线链上
      let hit: { piece: ChainPiece; s: number; d: number } | null = null;
      for (const piece of chain.pieces) {
        const q = nearestOnCurve(base.getCurve(piece.seg.id)!, N);
        if (!hit || q.distance < hit.d) hit = { piece, s: q.s, d: q.distance };
      }
      if (!hit) continue;
      const c = base.getCurve(hit.piece.seg.id)!;
      const t = tAtLength(c.table, hit.s);
      const P = bezierPoint(c.bezier, t);
      const T = normalize(bezierDerivative(c.bezier, t));
      const oc = base.getCurve(oid)!.bezier;
      const To = normalize(bezierDerivative(oc, o.start === nid ? 0 : 1));
      if (dot(To, T) > -Math.cos(OPPOSITE_MAX_ANGLE)) continue;
      const lateral = -dot(sub(N, P), rightNormal(T));
      if (Math.abs(lateral - half - totalWidth(ocs) / 2) > OPPOSITE_GAP_TOLERANCE) continue;
      const du = Math.abs(hit.piece.u0 + hit.s - site.s);
      if (du > radius || (best && du >= best.du)) continue;
      best = {
        node: nid,
        du,
        site: {
          segmentId: hit.piece.seg.id,
          s: hit.s,
          position: P,
          tangent: T,
          elevation: segmentElevationAt(base, hit.piece.seg, hit.s, c.length),
          rightSide: site.rightSide,
        },
      };
    }
  }
  if (!best) return null;
  return { site: best.site, node: best.node };
}

/** 选分合流点阶段的请求：还没有远端。 */
export interface RampSiteRequest {
  readonly kind: RampKind;
  readonly segmentId: SegmentId;
  readonly s: number;
  /** 匝道横断面（出入口为单车道时按近主线一段的单车道算，与 planRamp 相同）。 */
  readonly crossSectionId: string;
  readonly junctionLanes?: JunctionLanes;
  /** 接在主线的哪一侧；缺省右侧。 */
  readonly side?: RampSide;
}

/** 附加车道（加速、减速车道连渐变段）在主线右侧（左侧出入口在左侧）的一段条带：inner 贴主线路面外缘，outer 是附加车道外缘。 */
/** 分合流点的结果档位：够长、偏短、放不下（三档处理，提案"规范与灵活度"）。 */
export type SiteLevel = 'ok' | 'short' | 'blocked';

export interface RampLaneStrip {
  /**
   * ok：够规范长度（绿）；short：偏短但能修，已缩短（琥珀）；blocked：放不下的部分，伸出主线、碰到别的匝道或三角区（红）。
   */
  readonly level: SiteLevel;
  readonly inner: readonly Vec3[];
  readonly outer: readonly Vec3[];
}

export interface RampSiteCheck {
  /** 选点阶段就能判断的错误（与 planRamp 报的相同），没有时为空。 */
  readonly errors: string[];
  /** 选点阶段自动处理后的警告（变速车道缩短、吸附到接缝），没有时为空。 */
  readonly warnings: string[];
  /** 附加车道的范围，按行车方向排列；分合流点不在单幅快速路上时为空。 */
  readonly strips: RampLaneStrip[];
  /** 需要的变速车道长度（出口是渐变段 L2，入口是全长 L，含纵坡修正）；算不出时为 null。 */
  readonly length: number | null;
  /** 主线车道数增减（laneChangeSite）；不增减或选点有错误时为 null。 */
  readonly laneChange: LaneChange | null;
  /** 分合流节点实际的位置、行车方向和高程：吸到接缝或附近节点上时与选的点不同。选点有错误时为 null。 */
  readonly at: { readonly position: Vec2; readonly tangent: Vec2; readonly elevation: number } | null;
}

/** 预览条带沿主线的采样间距（米）。 */
const STRIP_STEP = 2;

/**
 * 只校验分合流点（M5-T12b）：不需要远端，就能判断离节点、已有匝道、附加车道太近，变速车道放不放得下，并给出附加车道
 * 在主线上的范围供预览。与 planRamp 的前半段是同一份代码（siteStage、mainDraft），所以这里没有错误时，planRamp 的错误
 * 只会来自远端、匝道形状和三角区。
 */
export function checkRampSite(network: RoadNetwork | PlanBase, req: RampSiteRequest): RampSiteCheck {
  const base = toPlanBase(network);
  const rampCs = base.getCrossSection(req.crossSectionId);
  if (!rampCs) return { errors: [`横断面 ${req.crossSectionId} 不存在`], warnings: [], strips: [], length: null, laneChange: null, at: null };
  const nearCs = nearRampSection(base, rampCs, effectiveJunctionLanes(base, req.segmentId, req.junctionLanes));
  let stage: SiteStage | null = null;
  const errors: string[] = [];
  try {
    stage = siteStage(base, req, nearCs);
    mainDraft(base, stage);
  } catch (e) {
    if (!(e instanceof PlanError)) throw e;
    errors.push(e.message);
  }
  const ok = errors.length ? null : stage;
  const lane = siteStrips(base, req, nearCs, ok);
  return {
    errors,
    warnings: ok?.warnings ?? [],
    strips: lane.strips,
    length: lane.length,
    laneChange: ok?.basic?.kind ?? null,
    at: ok ? chainPoint(base, ok.chain, ok.uN) : null,
  };
}

/** 附加车道范围的预览条带；stage 为 null 表示选点阶段有错误，放不下的部分按主线上的障碍算。 */
function siteStrips(base: PlanBase, req: RampSiteRequest, nearCs: CrossSection, stage: SiteStage | null): { strips: RampLaneStrip[]; length: number | null } {
  const none = { strips: [], length: null };
  const seg = base.getSegment(req.segmentId);
  const mainCs = seg && base.getCrossSection(seg.crossSectionId);
  if (!seg || !mainCs || !isRampMain(mainCs) || !(req.s > 0)) return none;
  const motorLanes = laneInfos(nearCs).filter((l) => isMotorUse(l.use));
  const lane = motorLanes[0];
  if (!lane || motorLanes.length > 2) return none;
  const count = motorLanes.length as 1 | 2;
  const exit = req.kind === 'exit';
  const chain = stage?.chain ?? walkChain(base, req.segmentId);
  const uN = stage?.uN ?? req.s;
  const c = base.getCurve(seg.id)!;
  const grade = (base.getNode(seg.end)!.elevation - base.getNode(seg.start)!.elevation) / c.length;
  const lengths = stage?.lengths ?? laneLengthsOn(base, seg, req.kind, grade, count);
  const r0 = stage ? stage.r0 : exit ? uN - lengths.span : uN;
  const r1 = stage ? stage.r1 : exit ? uN : uN + lengths.span;
  const length = stage?.shortened?.need ?? lengths.span;
  if (!(r1 > r0)) return { strips: [], length };
  const through = !!stage?.through;
  const basic = !!stage?.basic;
  const width = (u: number): number => {
    const full = lane.width * count;
    if (through) return full;
    if (basic) {
      // 主线车道数增减：内侧满宽，双车道的外侧在变宽点一端渐变
      if (count === 1) return full;
      const fromNode = exit ? u - r0 : r1 - u;
      return lane.width * (1 + Math.min(1, Math.max(0, fromNode) / Math.max(1e-9, lengths.taper)));
    }
    if (exit) return count === 1 ? (full * (u - r0)) / (r1 - r0) : (full * Math.min(1, (u - r0) / Math.max(1e-9, lengths.taper)));
    const t0 = r1 - lengths.taper;
    return u <= t0 ? full : (full * Math.max(0, r1 - u)) / Math.max(1e-9, lengths.taper);
  };
  // 放得下的范围：选点阶段没错误时整段；否则到主线上第一个障碍为止，障碍不在范围里（错误出在分合流点本身）时整段放不下
  let fit0 = r0;
  let fit1 = r1;
  let allBad = false;
  if (!stage) {
    const lim = laneLimit(base, chain, exit, uN, lane.width, count, req.side === 'left');
    if (exit && lim > r0) fit0 = Math.min(lim, r1);
    else if (!exit && lim < r1) fit1 = Math.max(lim, r0);
    else allBad = true;
  }
  const half = totalWidth(mainCs) / 2;
  const strip = (a: number, b: number, level: SiteLevel, full = false): RampLaneStrip | null => {
    if (!(b - a > 1e-6)) return null;
    const n = Math.max(1, Math.ceil((b - a) / STRIP_STEP));
    const us: number[] = [];
    for (let i = 0; i <= n; i++) us.push(a + ((b - a) * i) / n);
    // 入口渐变段起点是折点，加进采样
    const t0 = exit ? r0 + lengths.taper : r1 - lengths.taper;
    if (!through && (!exit || count === 2) && t0 > a && t0 < b) us.push(t0);
    us.sort((x, y) => x - y);
    const { inner, outer } = ribbonOnChain(base, chain, us, half, (u) => (full ? lane.width * count : width(u)), req.side === 'left');
    return { level, inner, outer };
  };
  const shortened = stage?.shortened ?? null;
  const base0 = allBad ? 'blocked' : shortened ? 'short' : 'ok';
  // 缩短时规范长度里放不下的那一截标红：出口在缩短后的起点上游，入口在缩短后的终点下游
  const lost: (RampLaneStrip | null)[] = shortened ? (exit ? [strip(uN - shortened.need, r0, 'blocked', true)] : [strip(r1, uN + shortened.need, 'blocked', true)]) : [];
  const out = allBad
    ? [strip(r0, r1, 'blocked')]
    : exit
      ? [...lost, strip(r0, fit0, 'blocked'), strip(fit0, r1, base0)]
      : [strip(r0, fit1, base0), strip(fit1, r1, 'blocked'), ...lost];
  return { strips: out.filter((x): x is RampLaneStrip => x !== null), length };
}

/** 沿主线链在 us 处取点，生成主线右侧（left 时左侧）的条带：inner 贴路面外缘（半宽 half），outer 再往外 width(u)。 */
function ribbonOnChain(
  base: PlanBase,
  chain: MainChain,
  us: readonly number[],
  half: number,
  width: (u: number) => number,
  left: boolean,
): { inner: Vec3[]; outer: Vec3[] } {
  const inner: Vec3[] = [];
  const outer: Vec3[] = [];
  for (const u of us) {
    const p = chainPoint(base, chain, u);
    const rn = scale(rightNormal(p.tangent), left ? -1 : 1);
    const a1 = addScaled(p.position, rn, half);
    const b1 = addScaled(p.position, rn, half + width(u));
    inner.push({ x: a1.x, y: a1.y, z: p.elevation });
    outer.push({ x: b1.x, y: b1.y, z: p.elevation });
  }
  return { inner, outer };
}

/** 主线上标出分合流点够长、偏短、放不下的范围的条带宽度（米），画在路面右缘内侧。 */
const RANGE_STRIP_WIDTH = 1.2;

/**
 * 选分合流点时，光标附近主线上各处作为分合流点的档位：以 s 为中心前后 reach 米，每 step 米试一次，
 * 相邻同档的合成一段，按档位给出主线右侧的细条带。每个采样点都做一次选点校验，step 不要取太小。
 */
export function rampSiteRanges(network: RoadNetwork | PlanBase, req: RampSiteRequest, reach: number, step: number): RampLaneStrip[] {
  const base = toPlanBase(network);
  const seg = base.getSegment(req.segmentId);
  const mainCs = seg && base.getCrossSection(seg.crossSectionId);
  const rampCs = base.getCrossSection(req.crossSectionId);
  if (!seg || !mainCs || !rampCs || !isRampMain(mainCs)) return [];
  const nearCs = nearRampSection(base, rampCs, effectiveJunctionLanes(base, req.segmentId, req.junctionLanes));
  const length = base.getCurve(seg.id)!.length;
  const chain = walkChain(base, req.segmentId);
  const levelAt = (s: number): SiteLevel => {
    try {
      const st = siteStage(base, { kind: req.kind, segmentId: req.segmentId, s, side: req.side }, nearCs);
      mainDraft(base, st);
      return st.shortened ? 'short' : 'ok';
    } catch (e) {
      if (!(e instanceof PlanError)) throw e;
      return 'blocked';
    }
  };
  const lo = Math.max(step, req.s - reach);
  const hi = Math.min(length - step, req.s + reach);
  const out: RampLaneStrip[] = [];
  const half = totalWidth(mainCs) / 2;
  let from = lo;
  let cur: SiteLevel | null = null;
  const flush = (to: number) => {
    if (cur === null || !(to > from)) return;
    const n = Math.max(1, Math.ceil((to - from) / STRIP_STEP));
    const us = Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
    out.push({ level: cur, ...ribbonOnChain(base, chain, us, half, () => -RANGE_STRIP_WIDTH, req.side === 'left') });
  };
  for (let s = lo; s <= hi + 1e-9; s += step) {
    const lv = levelAt(s);
    if (lv !== cur) {
      flush(s - step / 2);
      from = s - step / 2;
      cur = lv;
    }
  }
  flush(hi + step / 2);
  return out;
}

/**
 * 附加车道沿行车方向（出口往上游、入口往下游）从分合流点能伸到哪里：主线链的尽头（链被截断时不限）、别的分合流节点、
 * 已有三角区、不能贯通的已有附加车道，取最近的一个。
 */
function laneLimit(base: PlanBase, chain: MainChain, exit: boolean, uN: number, width: number, count: number, left: boolean): number {
  const first = chain.pieces[0]!;
  const last = chain.pieces[chain.pieces.length - 1]!;
  let lim = exit ? (chain.truncatedStart ? -Infinity : first.u0) : chain.truncatedEnd ? Infinity : last.u0 + last.length;
  const take = (u: number) => {
    lim = exit ? Math.max(lim, u) : Math.min(lim, u);
  };
  for (const n of chain.nodes) {
    if (n.kind !== 'merge' && n.kind !== 'diverge') continue;
    if (exit ? n.u < uN - U_EPS : n.u > uN + U_EPS) take(n.u);
  }
  for (const g of goreIntervals(base, chain)) {
    if (exit ? g.u1 <= uN + U_EPS : g.u0 >= uN - U_EPS) take(exit ? g.u1 : g.u0);
  }
  for (const r of auxRuns(base, chain)) {
    const throughable = r.width === width && r.count === count && r.left === left && (exit ? r.startKind === 'ramp' && r.endKind === 'taper' : r.startKind === 'taper' && r.endKind === 'ramp');
    if (throughable) continue;
    if (exit ? r.u1 <= uN + U_EPS : r.u0 >= uN - U_EPS) take(exit ? r.u1 : r.u0);
  }
  return lim;
}
