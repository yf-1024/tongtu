import { bezierDerivative, tAtLength } from '../math/bezier';
import { cumulativeLengths, pointAtLength, polylineIntersections, projectOnPolyline, segmentIntersection } from '../math/polyline';
import type { Vec2 } from '../math/types';
import { addScaled, dot, leftNormal, normalize, rightNormal, scale, sub } from '../math/vec';
import { type Changeset, cloneNode, cloneSegment, emptyChangeset } from '../commands/Changeset';
import { pointInPolygon } from '../math/polygon';
import { planPierWorld } from '../geometry/GeometryCache';
import { newMissingPiers } from '../geometry/piers';
import { buildJunctionGeometry } from '../geometry/junction';
import { totalWidth, isSingleCarriageway } from './crossSections';
import { type Interchange, interchangeOf } from './interchangeFootprint';
import { BuildStepError, InterchangeBuilder, via } from './interchangeBuild';
import { pairedCarriageway } from './moveNode';
import { isOneWay } from './parallelRoad';
import { findSnap } from './operations';
import { type PlanBase, extendBase } from './planBase';
import { findRampSite } from './rampSite';
import { type RampCode, rampCurveRadius } from './alignment';
import { rampCodeOf } from './rampCode';
import { GRADE_WARN, MIN_CLEARANCE } from './rules';
import type { Movement, NodeId, RoadNode, RoadSegment, SegmentId, SignalPlan } from './types';
import { segmentElevationAt } from './view';
import { outgoingTangent } from '../snapping/roadWalk';
import { COVER_MIN_DEPTH, GROUND_BAND } from '../geometry/tunnel';

// 立交模板（M5-P192）：在两条已有道路的立体交叉处一次放下整座立交。每种形式按局部坐标写出修路笔的各步（出口、入口、
// 连接匝道、集散车道、单行路、路口控制），由 InterchangeBuilder 在"路网 + 前面各步"上规划，合成一个变更集。
// 设计和取值理由见 .agents/notes/implemented/feature/2026-11-19-立交模板.md。

export type InterchangeForm = 'diamond' | 'spui' | 'parclo' | 'cloverleaf';

/** 规格档：标准用半径一般值，紧凑用极限值（修路笔的极限值候选）。菱形、单点菱形只有一档（TIERED_FORMS）。 */
export type InterchangeTier = 'standard' | 'compact';

export const INTERCHANGE_FORM_NAMES: Readonly<Record<InterchangeForm, string>> = {
  diamond: '菱形',
  spui: '单点菱形',
  parclo: '部分苜蓿叶',
  cloverleaf: '紧凑苜蓿叶',
};

export const INTERCHANGE_TIER_NAMES: Readonly<Record<InterchangeTier, string>> = {
  standard: '标准',
  compact: '紧凑',
};

/** 分两档的形式：环形匝道和绕行的外侧匝道由半径控制，紧凑档才能缩小。 */
export const TIERED_FORMS: ReadonlySet<InterchangeForm> = new Set(['parclo', 'cloverleaf']);

/** 光标离交点多远以内吸附到交点（米）。 */
export const CROSSING_SNAP_RADIUS = 60;

/** 交角离 90° 超过它（度）不放模板：模板的线形按正交写，交角小于 70° 时路口交角偏小（不提示）。 */
const MAX_SKEW_DEG = 20;

/** 交叉处的一条道路。 */
export interface CrossingRoad {
  /** 这条路在交点附近的路段：双幅时两幅各一条。 */
  readonly segments: readonly SegmentId[];
  readonly crossSectionId: string;
  /** 双幅路（两幅成对的单幅快速路、高速公路）。 */
  readonly dual: boolean;
  /** 单幅宽度（双幅时）或整条路宽度（米）。 */
  readonly width: number;
  /** 交点处的路面高程。 */
  readonly elevation: number;
}

/**
 * 两条道路的立体交叉：上层是主线（main），下层是被交路（cross）。局部坐标：u 是主线方向（右侧一幅的行车方向），
 * w 是被交路方向，w 指向 u 的左侧。
 */
export interface Crossing {
  readonly center: Vec2;
  readonly u: Vec2;
  readonly w: Vec2;
  readonly main: CrossingRoad;
  readonly cross: CrossingRoad;
  /** 匝道指标用哪本规范：按两条路判定（rampCodeOf），与匝道实际连到的道路相同。 */
  readonly code: RampCode;
  /** 单幅被交路在交点附近弯曲时的中线；直线或双幅被交路时 null，模板按交点处的切线取点。 */
  readonly crossPath: CrossPath | null;
  /**
   * 主线在被交路下面（下穿式：双幅快速路下穿地面上的单幅被交路）。此时 main 仍是双幅主线、cross 仍是被交路，
   * 只是 main.elevation 低于 cross.elevation。
   */
  readonly mainBelow: boolean;
}

/** 被交路的中线：点列沿 w 方向排列，s0 是交点在其上的弧长。 */
export interface CrossPath {
  readonly points: readonly Vec2[];
  readonly cum: readonly number[];
  readonly s0: number;
}

/** 被交路中线向交点两侧各取这么长（米）：比各形式用到的被交路上最远的点远。 */
const CROSS_PATH_REACH = 600;

/** 中线偏离交点处切线都不超过它（米）时按直线处理，结果与切线取点逐位相同。 */
const STRAIGHT_TOLERANCE = 0.01;

const RAMP_CLASS = 'ramp';

/** 路段在弧长 s 处的切向。 */
function tangentAt(base: PlanBase, sid: SegmentId, s: number): Vec2 {
  const c = base.getCurve(sid)!;
  return normalize(bezierDerivative(c.bezier, tAtLength(c.table, s)));
}

/** 两段是否在一个只连这两段的节点上相接（同一条路被切开）。 */
function continues(base: PlanBase, a: SegmentId, b: SegmentId): boolean {
  const sa = base.getSegment(a)!;
  const sb = base.getSegment(b)!;
  return [sa.start, sa.end].some((nid) => (nid === sb.start || nid === sb.end) && base.getNode(nid)!.segments.length === 2);
}

/**
 * 从路段 sid 起，经只连两段的节点向两头接出去的同一条路的中线点列（每头接到 CROSS_PATH_REACH 以外或到路口为止），
 * 方向与 sid 相同。
 */
function roadPath(base: PlanBase, sid: SegmentId): Vec2[] {
  const seg = base.getSegment(sid)!;
  const points = [...base.getCurve(sid)!.points];
  const seen = new Set<SegmentId>([sid]);
  // forward：从 seg.end 往后接；否则从 seg.start 往前接
  for (const forward of [true, false]) {
    let nid = forward ? seg.end : seg.start;
    let length = 0;
    while (length < CROSS_PATH_REACH) {
      const node = base.getNode(nid)!;
      if (node.segments.length !== 2) break;
      const next = node.segments.find((x) => !seen.has(x));
      if (next === undefined) break;
      seen.add(next);
      const ns = base.getSegment(next)!;
      const curve = base.getCurve(next)!;
      // 接上的这段从节点 nid 出发的点列
      const run = ns.start === nid ? curve.points : [...curve.points].reverse();
      if (forward) points.push(...run.slice(1));
      else points.unshift(...run.slice(1).reverse());
      length += curve.length;
      nid = ns.start === nid ? ns.end : ns.start;
    }
  }
  return points;
}

/** 单幅被交路在交点附近的中线（沿 w）；在 CROSS_PATH_REACH 内是直线时 null。 */
function crossPathOf(base: PlanBase, sid: SegmentId, center: Vec2, w: Vec2): CrossPath | null {
  let points = roadPath(base, sid);
  let cum = cumulativeLengths(points);
  let s0 = projectOnPolyline(points, cum, center).s;
  // 按交点处的切向定方向：路回弯或是环路时，首尾连线的方向与交点处不一致
  if (dot(pointAtLength(points, cum, s0).tangent, w) < 0) {
    points = points.reverse();
    cum = cumulativeLengths(points);
    s0 = projectOnPolyline(points, cum, center).s;
  }
  const n = leftNormal(w);
  const straight = points.every((q, i) => Math.abs(cum[i]! - s0) > CROSS_PATH_REACH || Math.abs(dot(sub(q, center), n)) <= STRAIGHT_TOLERANCE);
  return straight ? null : { points, cum, s0 };
}

/** 被交路中线上离交点弧长 t（沿 w 为正）处的点和沿 w 的切向；超出点列两端时沿端点切向延长。 */
function crossPathAt(path: CrossPath, t: number): { point: Vec2; tangent: Vec2 } {
  const s = path.s0 + t;
  const end = path.cum[path.cum.length - 1]!;
  const at = pointAtLength(path.points, path.cum, s);
  const over = s < 0 ? s : s > end ? s - end : 0;
  return { point: addScaled(at.point, at.tangent, over), tangent: at.tangent };
}

/**
 * 点 p 附近（CROSSING_SNAP_RADIUS 内）最近的两条道路的交点：两条路在平面上相交、没有共享节点。双幅路按一条道路算，
 * 交点取两幅中线交点的平均。匝道不算。没有交点时 null；有交点但不是立体交叉时返回原因。
 */
export function findCrossing(base: PlanBase, p: Vec2): Crossing | string | null {
  const r = CROSSING_SNAP_RADIUS * 2;
  const ids = base.querySegments({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
  // 按道路分组：双幅两幅是一条道路
  const roadOf = new Map<SegmentId, number>();
  const roads: SegmentId[][] = [];
  for (const sid of ids) {
    if (roadOf.has(sid)) continue;
    const cs = base.getCrossSection(base.getSegment(sid)!.crossSectionId)!;
    if (cs.roadClass === RAMP_CLASS) continue;
    const pair = isSingleCarriageway(cs) ? pairedCarriageway(base, sid) : null;
    const k = roads.length;
    roads.push(pair !== null ? [sid, pair] : [sid]);
    roadOf.set(sid, k);
    if (pair !== null) roadOf.set(pair, k);
  }
  type Hit = { point: Vec2; a: SegmentId; b: SegmentId; za: number; zb: number; sa: number; sb: number };
  const hits = new Map<string, Hit[]>();
  for (let i = 0; i < ids.length; i++) {
    const a = ids[i]!;
    const ka = roadOf.get(a);
    if (ka === undefined) continue;
    const ca = base.getCurve(a)!;
    for (let j = i + 1; j < ids.length; j++) {
      const b = ids[j]!;
      const kb = roadOf.get(b);
      if (kb === undefined || kb === ka) continue;
      // 同一条路被节点切开的两段在端点相接，不是交叉；平面路口（节点连三段以上）照样算交点，报不是立体交叉
      if (continues(base, a, b)) continue;
      const cb = base.getCurve(b)!;
      for (const x of polylineIntersections(ca.points, ca.stations, cb.points, cb.stations, 0.01).crossings) {
        const key = ka < kb ? `${ka},${kb}` : `${kb},${ka}`;
        const hit: Hit = {
          point: x.point,
          a: ka < kb ? a : b,
          b: ka < kb ? b : a,
          za: segmentElevationAt(base, base.getSegment(a)!, x.sa, ca.length),
          zb: segmentElevationAt(base, base.getSegment(b)!, x.sb, cb.length),
          sa: x.sa,
          sb: x.sb,
        };
        if (ka > kb) [hit.za, hit.zb, hit.sa, hit.sb] = [hit.zb, hit.za, hit.sb, hit.sa];
        const list = hits.get(key);
        if (list) list.push(hit);
        else hits.set(key, [hit]);
      }
    }
  }
  let best: { key: string; center: Vec2; d: number } | null = null;
  for (const [key, list] of hits) {
    const center = scale(
      list.reduce((acc, h) => ({ x: acc.x + h.point.x, y: acc.y + h.point.y }), { x: 0, y: 0 }),
      1 / list.length,
    );
    const d = Math.hypot(center.x - p.x, center.y - p.y);
    if (d <= CROSSING_SNAP_RADIUS && (!best || d < best.d)) best = { key, center, d };
  }
  if (!best) return null;
  const list = hits.get(best.key)!;
  const h = list[0]!;
  const dz = Math.min(...list.map((x) => Math.abs(x.za - x.zb)));
  if (dz < MIN_CLEARANCE - 0.01) return `两条路在这里高差 ${dz.toFixed(1)} m，不是立体交叉（至少 ${MIN_CLEARANCE} m）：立交模板只放在已经修好的跨线处`;
  const aUpper = h.za > h.zb;
  const upper = aUpper ? h.a : h.b;
  const lower = aUpper ? h.b : h.a;
  // 上层是单幅路、下层是双幅路：下穿式，双幅路是主线（cross 仍是单幅被交路）
  const mainBelow = roads[roadOf.get(upper)!]!.length === 1 && roads[roadOf.get(lower)!]!.length === 2;
  const mainSeg = mainBelow ? lower : upper;
  const crossSeg = mainBelow ? upper : lower;
  const sOf = (sid: SegmentId) => (sid === h.a ? h.sa : h.sb);
  const zOf = (sid: SegmentId) => (sid === h.a ? h.za : h.zb);
  const describe = (sid: SegmentId, z: number): CrossingRoad => {
    const segments = roads[roadOf.get(sid)!]!;
    const cs = base.getCrossSection(base.getSegment(sid)!.crossSectionId)!;
    return { segments, crossSectionId: cs.id, dual: segments.length === 2, width: totalWidth(cs), elevation: z };
  };
  // u：上层一条路段在交点处的行车方向，翻到使这条路段在中线右侧（右侧通行，双幅的右侧一幅沿 u 行驶）
  const tu = tangentAt(base, mainSeg, sOf(mainSeg));
  const upperPoint = list.find((x) => x.a === mainSeg || x.b === mainSeg)!.point;
  const u = dot(sub(upperPoint, best.center), rightNormal(tu)) >= 0 ? tu : scale(tu, -1);
  const tw = tangentAt(base, crossSeg, sOf(crossSeg));
  const w = dot(tw, leftNormal(u)) >= 0 ? tw : scale(tw, -1);
  const main = describe(mainSeg, zOf(mainSeg));
  const cross = describe(crossSeg, zOf(crossSeg));
  return {
    center: best.center,
    u,
    w,
    main,
    cross,
    code: rampCodeOf(base, [...main.segments, ...cross.segments]),
    crossPath: cross.dual ? null : crossPathOf(base, crossSeg, best.center, w),
    mainBelow,
  };
}

/**
 * 交点这么远以内（米）有匝道就算已有立交。单点菱形的匝道接在单行路两端，离交点 120 m 以外，要量到这么远；
 * 相邻立交相距 1 km 以上，它们的匝道不会进这个范围。
 */
const EXISTING_REACH = 250;

/** 这种形式能不能放在这个交点上；能放时 null。 */
export function crossingProblem(base: PlanBase, c: Crossing, form: InterchangeForm): string | null {
  const name = INTERCHANGE_FORM_NAMES[form];
  const skew = skewDeg(c, c.w);
  if (skew > MAX_SKEW_DEG) return `交角 ${(90 - skew).toFixed(0)}°，立交模板要求两条路交角在 ${90 - MAX_SKEW_DEG}° 以上`;
  if (!c.main.dual) return `${name}要求上层是双幅快速路或高速公路`;
  if (c.mainBelow) {
    if (form === 'cloverleaf') return `${name}还不支持主线下穿；下穿时用菱形、单点菱形或部分苜蓿叶`;
    if (Math.abs(c.cross.elevation - base.ground.heightAt(c.center.x, c.center.y)) > GROUND_BAND) return `${name}下穿时被交路要在地面上（匝道在地面落地接被交路）`;
  }
  if (form === 'cloverleaf') {
    if (!c.cross.dual) return `${name}要求两条路都是双幅快速路或高速公路`;
  } else {
    const cs = base.getCrossSection(c.cross.crossSectionId)!;
    if (c.cross.dual || cs.roadClass === 'expressway' || cs.roadClass === 'highway') return `${name}的下层要是快速路、高速公路以外的道路（端部路口与它平交）；两条快速路相交用紧凑苜蓿叶`;
    if (isOneWay(cs)) return `${name}的下层要是双向道路`;
  }
  if (form === 'spui' && c.mainBelow && !spuiCovered(base, c)) {
    return `${name}下穿时主线在交点两侧 ${SPUI.pairEnd} m 内要是暗埋段（离地深度至少 ${COVER_MIN_DEPTH.toFixed(1)} m）：主线下方的单行路在隧道顶上`;
  }
  if (form === 'spui' && !c.mainBelow && c.main.elevation - c.cross.elevation < SPUI_MIN_RISE - 0.01) {
    return `${name}要求主线比被交路高 ${SPUI_MIN_RISE} m 以上（匝道在主线下方的单行路旁落地，太低时与单行路净空不足）`;
  }
  // 已有立交：交点附近已有匝道
  const reach = EXISTING_REACH;
  for (const sid of base.querySegments({ minX: c.center.x - reach, minY: c.center.y - reach, maxX: c.center.x + reach, maxY: c.center.y + reach })) {
    const cs = base.getCrossSection(base.getSegment(sid)!.crossSectionId)!;
    if (cs.roadClass !== RAMP_CLASS) continue;
    if (base.getCurve(sid)!.points.some((q) => Math.hypot(q.x - c.center.x, q.y - c.center.y) <= reach)) return `这里已有立交（交点 ${EXISTING_REACH} m 内有匝道）`;
  }
  return null;
}

/** 单点菱形下穿式：交点两侧单行路的两端处，主线都是暗埋段（单行路在顶板上，不压在敞开段的槽口上）。 */
function spuiCovered(base: PlanBase, c: Crossing): boolean {
  const f = frameOf(c, false);
  return [-1, -0.5, 0, 0.5, 1].every((k) => {
    const site = findRampSite(base, f.m(k * SPUI.pairEnd, 0.75 * c.main.width), 2);
    return site !== null && base.ground.heightAt(site.position.x, site.position.y) - site.elevation >= COVER_MIN_DEPTH;
  });
}

/** 交点处与主线的偏角（度）：方向 d 与主线法向的夹角，0 表示正交。 */
function skewDeg(c: Crossing, d: Vec2): number {
  return Math.abs(90 - (Math.acos(Math.min(1, Math.abs(dot(c.u, d)))) * 180) / Math.PI);
}

/**
 * 被交路弯曲时，端部路口处被交路与主线的交角也要满足 MAX_SKEW_DEG（与交点处相同）：端部路口的单行路、匝道按主线方向布置，
 * 交角再小时路口交角低于 70°，弯得更急时单行路接不到被交路上。能放时 null。
 * 单点菱形只在交点处与被交路相交，紧凑苜蓿叶的被交路是双幅路（按切线取点），都不检查。
 */
export function bendProblem(c: Crossing, form: InterchangeForm, tier: InterchangeTier): string | null {
  if (c.crossPath === null || (form !== 'diamond' && form !== 'parclo')) return null;
  const t = c.main.width + (form === 'diamond' ? DIAMOND.terminal : PARCLO[tier].terminal);
  const skew = Math.max(skewDeg(c, crossPathAt(c.crossPath, t).tangent), skewDeg(c, crossPathAt(c.crossPath, -t).tangent));
  if (skew <= MAX_SKEW_DEG) return null;
  return `被交路弯得太急：端部路口处（离交点 ${t.toFixed(0)} m）被交路与主线的交角只有 ${Math.floor(90 - skew)}°，${INTERCHANGE_FORM_NAMES[form]}要求 ${90 - MAX_SKEW_DEG}° 以上；换一处被交路较直的跨线，或用单点菱形（只在交点处与被交路相交）`;
}

/**
 * 被交路弯曲时附在规划失败原因后面的说明（交点处的半径按交点前后各 BEND_SPAN 的切向变化量），让玩家知道失败与弯道有关；
 * 被交路是直线时 null。
 */
function bendNote(c: Crossing): string | null {
  if (c.crossPath === null) return null;
  const a = crossPathAt(c.crossPath, -BEND_SPAN).tangent;
  const b = crossPathAt(c.crossPath, BEND_SPAN).tangent;
  const turn = Math.acos(Math.min(1, dot(a, b)));
  const radius = turn > 0 ? `半径约 ${Math.round((2 * BEND_SPAN) / turn)} m` : '有弯';
  return `被交路在交点附近是弯的（${radius}），匝道和端部路口按弯道布置后放不下；换一处被交路较直的跨线，或用单点菱形`;
}

/** bendNote 量半径时交点前后各取的弧长（米）。 */
const BEND_SPAN = 50;

/** 局部坐标到世界坐标。 */
interface Frame {
  /** 主线上的点：沿 u 距交点 x，向主线左侧偏 lat（负值在右侧）。 */
  m(x: number, lat: number): Vec2;
  /** 被交路上的点：沿被交路距交点 t（正值在 w 一侧），向被交路右侧偏 lat。被交路弯曲时沿它的中线量。 */
  c(t: number, lat: number): Vec2;
  /** 象限里的点：x 沿 u、y 沿 w。 */
  f(x: number, y: number): Vec2;
  /** 主线方向 ×sign。 */
  dir(sign: 1 | -1): Vec2;
}

/** 绕交点转 180°（四种形式都中心对称）：flip 为真时局部坐标全取反。 */
function frameOf(c: Crossing, flip: boolean): Frame {
  const k = flip ? -1 : 1;
  const nu = leftNormal(c.u);
  const nw = rightNormal(c.w);
  const path = c.crossPath;
  return {
    m: (x, lat) => addScaled(addScaled(c.center, c.u, k * x), nu, k * lat),
    c: (t, lat) => {
      if (path === null) return addScaled(addScaled(c.center, c.w, k * t), nw, k * lat);
      const at = crossPathAt(path, k * t);
      return addScaled(at.point, rightNormal(at.tangent), k * lat);
    },
    f: (x, y) => addScaled(addScaled(c.center, c.u, k * x), c.w, k * y),
    dir: (sign) => scale(c.u, k * sign),
  };
}

/** 主线上这个位置的路面高程（与 InterchangeBuilder.siteAt 同一个查找）；找不到时用回退值。 */
function mainElevation(base: PlanBase, p: Vec2, fallback: number): number {
  return findRampSite(base, p, 2)?.elevation ?? fallback;
}

/** 已有道路上这个位置的路面高程（端部路口、单行路端点在被交路上）；不在路上时用回退值。 */
function roadElevation(base: PlanBase, p: Vec2, fallback: number): number {
  return findSnap(base, p, 2)?.elevation ?? fallback;
}

/**
 * 匝道中间点的高程：两端实际高程之间按比例 k（从地面一侧量向主线一侧）。平地时与原来按交点高差取值相同，
 * 坡地上两端的高程变了，中间点跟着两端走，不会凭空高出一截。
 */
function viaElevation(groundZ: number, mainZ: number, k: number): number {
  return groundZ + k * (mainZ - groundZ);
}

/** 模板的一步：label 是这一步修的是什么。 */
export interface TemplateStep {
  readonly label: string;
  run(b: InterchangeBuilder): void;
}

// ---------- 各形式的取值 ----------
// 距离都从交点量；横向位置按主线单幅宽 Wm（双幅中线两侧各一幅）给：出入口点在本幅右半边 0.75 Wm 处，集散车道外侧 Wm + 1，
// 集散车道上的点 Wm + 11。取值是平地、主线高 9 m、expressway-1way-3 上不出警告的最小值（紧凑档另有说明），
// 由 interchangeTemplate.test.ts 在各种快速路、高速公路横断面和 5～12 m 高差上验证。

interface DiamondParams {
  /** 出入口离交点的下限；高差大时按纵坡加长（diamondRampX）。 */
  readonly rampX: number;
  /** 端部路口在被交路上离交点（从主线外侧边缘量）。 */
  readonly terminal: number;
  readonly speed: number;
}

/** 菱形只有一档：匝道是大半径的反向曲线，半径不起控制作用，长度由纵坡控制。 */
const DIAMOND: DiamondParams = { rampX: 160, terminal: 40, speed: 50 };

/**
 * 主线设计速度高于 80 km/h（高速公路）时加长：菱形出口匝道要放得下主线 120 → 80 → 50 km/h 的逐级限速
 * （GB 5768.5-2017 第 6.13 条），部分苜蓿叶出口到下游环形匝道入口的间距要满足主线 120 km/h 的一般值 200 m。
 */
const DIAMOND_FAST: Partial<DiamondParams> = { rampX: 220 };

/** 主线设计速度高于 80 km/h。 */
function fastMain(base: PlanBase, c: Crossing): boolean {
  return base.getCrossSection(c.main.crossSectionId)!.speedLimitKmh > 80;
}

/**
 * 菱形出入口离交点：匝道长度约等于这个距离，纵坡不超过匝道坡度警告线 GRADE_WARN（6%，比 CJJ 152 表 5.3.3-1 的 50 km/h
 * 一般地区 7% 严），再留 15 m 给两端竖曲线；取 10 m 的整数倍，不小于表里的下限。
 */
function diamondRampX(c: Crossing, p: DiamondParams): number {
  const need = (c.main.elevation - c.cross.elevation) / GRADE_WARN + 15;
  return Math.max(p.rampX, Math.ceil(need / 10) * 10);
}

/**
 * 菱形（JTG/T D21 第 6.4.7 条）：每幅在被交路上游出口、下游入口，四条匝道两两落在被交路上主线两侧各一个十字路口
 * （出口匝道和入口匝道对穿），端部路口按道路等级自动控制。匝道最后一笔与主线平行，与被交路正交。
 */
function diamondSteps(base: PlanBase, c: Crossing, fast: boolean): TemplateStep[] {
  const p = { ...DIAMOND, ...(fast ? DIAMOND_FAST : {}) };
  const wm = c.main.width;
  // 下穿式：出入口要在主线的敞开段里，位置按主线实际的离地深度找（underpassRampX）；上跨式按高差取
  const x = c.mainBelow ? p.rampX : diamondRampX(c, p);
  const o = { speed: p.speed };
  const steps: TemplateStep[] = [];
  for (const flip of [false, true]) {
    const f = frameOf(c, flip);
    const t = -(wm + p.terminal);
    const lat = -0.75 * wm;
    const opts = { ...o, endDirection: f.dir(1), shape: 'reverse' as const };
    // 下穿式：匝道在出入口朝交点 UNDERPASS_VIA_X 处离开主线 UNDERPASS_VIA_OUT，落到被交路高程；
    // 不加中间点时反向曲线贴着主线走很远，三角区跨过主线纵坡变化处的接缝。中间点高程取该处地面（坡地上跟着地面）
    const viaOf = (px: number, sign: 1 | -1) => {
      if (!c.mainBelow) return opts;
      const q = f.m(sign * (px - UNDERPASS_VIA_X), -(wm + UNDERPASS_VIA_OUT));
      return { ...opts, via: [via(q, base.ground.heightAt(q.x, q.y))] };
    };
    const exit = (b: InterchangeBuilder, px: number) => b.exit('出口', f.m(-px, lat), f.c(t, 0), viaOf(px, -1));
    const entry = (b: InterchangeBuilder, px: number) => b.entry('入口', f.c(t, 0), f.m(px, lat), viaOf(px, 1));
    steps.push({ label: '出口', run: (b) => (c.mainBelow ? placeAlongMain(b, f, x, -1, lat, (px) => exit(b, px)) : exit(b, x)) });
    steps.push({ label: '入口', run: (b) => (c.mainBelow ? placeAlongMain(b, f, x, 1, lat, (px) => entry(b, px)) : entry(b, x)) });
  }
  return steps;
}

/** 下穿式出入口所在处主线的离地深度上限（米）：比敞开段的上限（COVER_MIN_DEPTH）浅，匝道才在敞开段里分合流、爬到地面。 */
const UNDERPASS_RAMP_DEPTH = 3;
/** 下穿式出入口的中间点：从出入口沿主线朝交点 UNDERPASS_VIA_X（要小于 DIAMOND.rampX）、离主线外侧边缘 UNDERPASS_VIA_OUT（米），高程取被交路的高程（地面）。 */
const UNDERPASS_VIA_X = 140;
const UNDERPASS_VIA_OUT = 10;
/** 下穿式出入口离交点的搜索上限和步长（米）。 */
const UNDERPASS_RAMP_REACH = 900;
const UNDERPASS_RAMP_STEP = 10;

/**
 * 下穿式出入口：从离交点 from 起沿主线（sign 为 -1 往上游，1 往下游）每 UNDERPASS_RAMP_STEP 试一处，
 * 主线路面离地深度不超过 UNDERPASS_RAMP_DEPTH 的位置才试，place(x) 规划成功且没有警告就停。三角区、变速车道不能跨主线上的接缝
 * （纵坡变化处），靠近洞口的位置常放不下，或把接缝处的竖曲线挤得过短（报警告），要往外找到纵坡一致的一段。
 * 都带警告时用警告最少的位置（并列取离交点近的）；都放不下时报最后一次的原因。
 */
function placeAlongMain(b: InterchangeBuilder, f: Frame, from: number, sign: 1 | -1, lat: number, place: (x: number) => void): void {
  let last: BuildStepError | null = null;
  let best: { x: number; count: number } | null = null;
  const start = b.snapshot();
  for (let x = from; x <= UNDERPASS_RAMP_REACH; x += UNDERPASS_RAMP_STEP) {
    const site = findRampSite(b.base, f.m(sign * x, lat), 2);
    if (!site || b.base.ground.heightAt(site.position.x, site.position.y) - site.elevation > UNDERPASS_RAMP_DEPTH) continue;
    try {
      place(x);
    } catch (e) {
      if (!(e instanceof BuildStepError)) throw e;
      last = e;
      continue;
    }
    // 缺墩警告由 TemplateRun.result 统一重数，这里不计
    const count = b.warnings.slice(start.warnings).filter((w) => !PIER_WARNING.test(w)).length;
    if (count === 0) return;
    if (best === null || count < best.count) best = { x, count };
    b.restore(start);
  }
  if (best !== null) return place(best.x);
  throw last ?? new BuildStepError('出入口', [`主线在交点 ${UNDERPASS_RAMP_REACH} m 内没有离地深度不超过 ${UNDERPASS_RAMP_DEPTH} m 的位置，匝道爬不到地面`]);
}

interface SpuiParams {
  /** 主线下方一对单行路的两端离交点、红线间距。 */
  readonly pairEnd: number;
  readonly pairGap: number;
  /** 出入口离交点。 */
  readonly rampX: number;
  /**
   * 中间点：沿主线离交点、离交点中线的横向距离、高度占主线高差的比例。横向距离不随主线宽度变：主线更宽时中间点
   * 外移会让出口第一笔的圆弧变急（20 m 宽主线上低于一般值）。
   */
  readonly viaX: number;
  readonly viaLat: number;
  readonly viaZ: number;
  readonly speed: number;
}

/**
 * 单点菱形只有一档：出口第一笔（分流点到中间点）是一段自由圆弧，出入口再往交点收，这段圆弧就低于 40 km/h 的极限值；
 * 高速公路主线上逐级限速段的竖曲线也放不下。
 */
const SPUI: SpuiParams = { pairEnd: 120, pairGap: 10, rampX: 390, viaX: 220, viaLat: 40, viaZ: 1 / 3, speed: 40 };

const PAIR_SECTION = 'local-oneway-2';

/** 单点菱形主线与被交路的最小高差：再低时入口匝道与单行路的净空不足 5 m（20 m 宽的主线在 6 m 高差时就不够）。 */
const SPUI_MIN_RISE = 6.5;

/** 单点菱形三相位的绿灯（秒，感应控制时是最长绿灯）：被交路直行、被交路左转上匝道、下匝道左转。 */
export const SPUI_GREEN = [35, 20, 25] as const;

/**
 * 单点菱形（JTG/T D21 第 6.4.7 条）：四条匝道落地后接主线正下方的一对单行路（左侧一条与 u 反向、右侧一条沿 u），
 * 被交路与这对单行路相交时自动合幅，交点是一个 4 臂信号路口，三相位（spuiPlan）。匝道不能直接合幅，所以中间是一段普通单行路。
 */
function spuiSteps(base: PlanBase, c: Crossing): TemplateStep[] {
  const p = SPUI;
  const wm = c.main.width;
  const o = { speed: p.speed };
  const f0 = frameOf(c, false);
  let y = 0;
  const steps: TemplateStep[] = [
    {
      label: '单行路',
      run: (b) => {
        const ends = b.onewayPair('单行路', f0.m(-p.pairEnd, 0), f0.m(p.pairEnd, 0), PAIR_SECTION, p.pairGap, false);
        y = Math.hypot(ends[0]!.x - f0.m(-p.pairEnd, 0).x, ends[0]!.y - f0.m(-p.pairEnd, 0).y);
      },
    },
  ];
  for (const flip of [false, true]) {
    const f = frameOf(c, flip);
    // 右侧一幅（沿 u 行驶）在交点下游入口；左侧一幅（逆 u）在交点上游（正 x 一侧）出口
    // 下穿式：出入口按主线离地深度找（placeAlongMain），中间点随出入口外移同样的量，高程取地面；
    // 上跨式：中间点按主线出入口和被交路上单行路的实际高程插值，坡地上跟着两端走
    const dx = p.rampX - p.viaX;
    const viaOf = (mainPoint: Vec2, far: Vec2, px: number, lat: number) => {
      const q = f.m(px - dx, lat);
      if (c.mainBelow) return via(q, base.ground.heightAt(q.x, q.y));
      return via(q, viaElevation(roadElevation(base, far, c.cross.elevation), mainElevation(base, mainPoint, c.main.elevation), p.viaZ));
    };
    const exit = (b: InterchangeBuilder, px: number) => {
      const mainPoint = f.m(px, 0.75 * wm);
      const far = f.m(p.pairEnd, y);
      return b.exit('出口', mainPoint, far, { ...o, via: [viaOf(mainPoint, far, px, p.viaLat)] });
    };
    const entry = (b: InterchangeBuilder, px: number) => {
      const mainPoint = f.m(px, -0.75 * wm);
      const far = f.m(p.pairEnd, -y);
      return b.entry('入口', far, mainPoint, { ...o, via: [viaOf(mainPoint, far, px, -p.viaLat)] });
    };
    steps.push({ label: '出口', run: (b) => (c.mainBelow ? placeAlongMain(b, f, p.rampX, 1, 0.75 * wm, (px) => exit(b, px)) : exit(b, p.rampX)) });
    steps.push({ label: '入口', run: (b) => (c.mainBelow ? placeAlongMain(b, f, p.rampX, 1, -0.75 * wm, (px) => entry(b, px)) : entry(b, p.rampX)) });
  }
  steps.push({
    label: '信号',
    run: (b) => {
      const id = b.nodeAt('信号', c.center);
      b.control('信号', id, { kind: 'signal', plan: spuiPlan(b.base, id, c.w) });
    },
  });
  return steps;
}

/**
 * 单点菱形三相位（感应控制）：被交路双向直行；被交路双向左转（上匝道）；匝道一侧双向左转（下匝道），匝道一侧的直行
 * （下匝道直接上对面的匝道）也放在这一相位，对向左转让直行。右转不受灯控。被交路的臂：另一端在被交路方向 w 上。
 */
export function spuiPlan(base: PlanBase, nodeId: NodeId, w: Vec2): SignalPlan {
  const j = buildJunctionGeometry(base, nodeId)!;
  // 按臂在路口处的切向判断：被交路弯曲时，臂另一端的节点可能偏出 w 方向 45° 以上
  const cross = (sid: SegmentId) => Math.abs(dot(outgoingTangent(base, sid, nodeId), w)) > Math.SQRT1_2;
  const pick = (fromCross: boolean, turns: readonly string[]): Movement[] =>
    j.movements.filter((m) => cross(m.from) === fromCross && turns.includes(m.turn)).map((m) => ({ from: m.from, to: m.to }));
  const groups = [pick(true, ['straight']), pick(true, ['left']), pick(false, ['left', 'straight'])];
  return { phases: groups.map((movements, i) => ({ movements, green: SPUI_GREEN[i]!, minGreen: 10 })), offset: 0, actuated: true };
}

/** 环形匝道的设计速度（CJJ 37 第 3.2.3 条：主线 80 km/h 的 0.4～0.7 倍取下限附近）。 */
const LOOP_SPEED = 40;

/** 环形匝道的锁定半径：40 km/h 的一般值，紧凑档取极限值；城市快速路按 CJJ 152，公路按 JTG/T D21（rampCodeOf）。 */
function loopRadius(c: Crossing, tier: InterchangeTier): number {
  const r = rampCurveRadius(LOOP_SPEED, c.code);
  return tier === 'compact' ? r.limit : r.general;
}

interface ParcloParams {
  /** 端部路口离交点（从主线外侧边缘量）。 */
  readonly terminal: number;
  /** 端部路口外一对单行路的长度、红线间距。 */
  readonly pairLength: number;
  readonly pairGap: number;
  /** 环形匝道（入口）合流点离交点。 */
  readonly loopX: number;
  /** 斜匝道（出口）分流点离交点；中间点沿主线离交点、离主线外侧边缘、高度比例；设计速度。 */
  readonly exitX: number;
  readonly viaX: number;
  readonly viaOut: number;
  readonly viaZ: number;
  readonly exitSpeed: number;
}

const PARCLO: Readonly<Record<InterchangeTier, ParcloParams>> = {
  standard: { terminal: 128, pairLength: 120, pairGap: 3, loopX: 160, exitX: 330, viaX: 260, viaOut: 68, viaZ: 2 / 3, exitSpeed: 40 },
  compact: { terminal: 120, pairLength: 120, pairGap: 3, loopX: 150, exitX: 320, viaX: 250, viaOut: 64, viaZ: 2 / 3, exitSpeed: 40 },
};

/** 被交路弯曲时部分苜蓿叶的单行路笔线越过被交路中线的长度（米）。 */
const PAIR_OVERSHOOT = 1;

/** 主线高于 80 km/h 时出口外移（见 DIAMOND_FAST 的说明）。 */
const PARCLO_FAST: Partial<ParcloParams> = { exitX: 370, viaX: 290 };

/**
 * 部分苜蓿叶 A 型（JTG/T D21 第 6.4.5 条第 1 款）：匝道在每幅驶向被交路之前的那个象限（右侧通行时唯一确定一组对角象限）。
 * 出口是斜匝道，入口是环形匝道，两条匝道各接一条普通单行路，这一对单行路在被交路上合幅成端部丁字路口的一条臂；端部路口设信号灯，
 * 自动配时。
 */
function parcloSteps(base: PlanBase, c: Crossing, tier: InterchangeTier, fast: boolean): TemplateStep[] {
  const p = { ...PARCLO[tier], ...(fast ? PARCLO_FAST : {}) };
  const wm = c.main.width;
  const steps: TemplateStep[] = [];
  for (const flip of [false, true]) {
    const f = frameOf(c, flip);
    const tt = -(wm + p.terminal);
    const term = f.c(tt, 0);
    let loopEnd: Vec2 = term;
    let exitEnd: Vec2 = term;
    steps.push({
      label: '单行路',
      run: (b) => {
        // 笔线沿 u 修到被交路上：左侧（靠主线）是环形匝道那条（驶离路口），右侧是出口那条（驶向路口）
        // 被交路弯曲时 term 在中线的采样折线上，与路段曲线差几厘米；笔线差一点没到被交路时修路笔不接成路口，
        // 报与被交路靠得太近。笔线越过中线 PAIR_OVERSHOOT，修路笔在交点处接成路口并去掉越过的一小截
        const end = c.crossPath === null ? term : addScaled(term, f.dir(1), PAIR_OVERSHOOT);
        [loopEnd, exitEnd] = b.onewayPair('单行路', addScaled(term, f.dir(1), -p.pairLength), end, PAIR_SECTION, p.pairGap, true) as [Vec2, Vec2];
      },
    });
    if (c.mainBelow) {
      // 下穿式：环形匝道入口、斜匝道出口都要在主线的敞开段里，位置按离地深度找；出口在入口上游，间距同上跨式
      let loopPx = p.loopX;
      const lat = -0.75 * wm;
      const loopOpts = { radius: loopRadius(c, tier), limit: tier === 'compact' };
      steps.push({
        label: '环形匝道',
        run: (b) =>
          placeAlongMain(b, f, p.loopX, -1, lat, (px) => {
            b.entry('环形匝道', loopEnd, f.m(-px, lat), loopOpts);
            loopPx = px;
          }),
      });
      steps.push({
        label: '出口',
        run: (b) =>
          placeAlongMain(b, f, loopPx + p.exitX - p.loopX, -1, lat, (px) => {
            const q = f.m(-(px - (p.exitX - p.viaX)), -(wm + p.viaOut));
            b.exit('出口', f.m(-px, lat), exitEnd, { speed: p.exitSpeed, limit: tier === 'compact', via: [via(q, base.ground.heightAt(q.x, q.y))] });
          }),
      });
    } else {
      steps.push({
        label: '出口',
        run: (b) => {
          const mainPoint = f.m(-p.exitX, -0.75 * wm);
          const q = f.m(-p.viaX, -(wm + p.viaOut));
          const elev = viaElevation(roadElevation(base, exitEnd, c.cross.elevation), mainElevation(base, mainPoint, c.main.elevation), p.viaZ);
          b.exit('出口', mainPoint, exitEnd, { speed: p.exitSpeed, limit: tier === 'compact', via: [via(q, elev)] });
        },
      });
      steps.push({ label: '环形匝道', run: (b) => b.entry('环形匝道', loopEnd, f.m(-p.loopX, -0.75 * wm), { radius: loopRadius(c, tier), limit: tier === 'compact' }) });
    }
    steps.push({ label: '信号', run: (b) => b.control('信号', b.nodeAt('信号', term), { kind: 'signal' }) });
  }
  return steps;
}

interface CloverParams {
  readonly loopExitX: number;
  readonly loopEntryY: number;
  readonly outerX: number;
  readonly cdX: number;
}

/** 外侧匝道的设计速度：城市立交匝道按主线 80 km/h 的 0.4～0.7 倍取（CJJ 37 第 3.2.3 条），取 50，绕行候选能贴着环形匝道绕过去。 */
const OUTER_SPEED = 50;

const CLOVER: Readonly<Record<InterchangeTier, CloverParams>> = {
  standard: { loopExitX: 100, loopEntryY: 100, outerX: 270, cdX: 520 },
  compact: { loopExitX: 95, loopEntryY: 95, outerX: 250, cdX: 500 },
};

/**
 * 紧凑苜蓿叶（带集散车道的完全苜蓿叶，CJJ 152 第 5.3.5 条第 6 款：相邻环形匝道之间设集散车道）：四幅各一条集散车道，
 * 环形匝道和外侧匝道都从集散车道分出、汇入；外侧匝道单笔选绕行候选，贴着环形匝道绕过去。
 */
function cloverSteps(c: Crossing, tier: InterchangeTier): TemplateStep[] {
  const wm = c.main.width;
  const wc = c.cross.width;
  // 表里的外侧匝道、集散车道位置按单幅宽 16 m 取；更宽的路外移同样的量，绕行候选才贴得过环形匝道
  const grow = Math.max(wm, wc) - 16;
  const p = { ...CLOVER[tier], outerX: CLOVER[tier].outerX + grow, cdX: CLOVER[tier].cdX + grow };
  const limit = tier === 'compact';
  const steps: TemplateStep[] = [];
  for (const flip of [false, true]) {
    const f = frameOf(c, flip);
    steps.push({ label: '集散车道', run: (b) => b.collector('集散车道', f.m(-p.cdX, -(wm + 1)), f.m(p.cdX, -(wm + 1))) });
    steps.push({ label: '集散车道', run: (b) => b.collector('集散车道', f.c(-p.cdX, wc + 1), f.c(p.cdX, wc + 1)) });
  }
  for (const flip of [false, true]) {
    const f = frameOf(c, flip);
    const md = -(wm + 11);
    const cd = wc + 11;
    // 右下象限：主线右幅 → 被交路右幅（环形）；被交路右幅 → 主线右幅（外侧）
    steps.push({ label: '环形匝道', run: (b) => b.connect('环形匝道', f.m(p.loopExitX, md), f.c(-p.loopEntryY, cd), { radius: loopRadius(c, tier), limit }) });
    steps.push({ label: '外侧匝道', run: (b) => b.connect('外侧匝道', f.c(-p.outerX, cd), f.m(p.outerX, md), { speed: OUTER_SPEED, shape: 'bypass', limit }) });
    // 左下象限：被交路左幅 → 主线右幅（环形）；主线右幅 → 被交路左幅（外侧）
    steps.push({ label: '环形匝道', run: (b) => b.connect('环形匝道', f.c(-p.loopEntryY, -cd), f.m(-p.loopExitX, md), { radius: loopRadius(c, tier), limit }) });
    steps.push({ label: '外侧匝道', run: (b) => b.connect('外侧匝道', f.m(-p.outerX, md), f.c(-p.outerX, -cd), { speed: OUTER_SPEED, shape: 'bypass', limit }) });
  }
  return steps;
}

/** 这种形式、规格档在交点上的全部步骤。 */
export function templateSteps(base: PlanBase, c: Crossing, form: InterchangeForm, tier: InterchangeTier): TemplateStep[] {
  switch (form) {
    case 'diamond':
      return diamondSteps(base, c, fastMain(base, c));
    case 'spui':
      return spuiSteps(base, c);
    case 'parclo':
      return parcloSteps(base, c, tier, fastMain(base, c));
    case 'cloverleaf':
      return cloverSteps(c, tier);
  }
}

export type TemplatePlan =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 模板新修的匝道、集散车道作为一座立交的占地。 */
      readonly footprint: Interchange | null;
    }
  | {
      readonly ok: false;
      readonly errors: string[];
      readonly warnings: string[];
      /** 挡在占地范围内的已有路段（界面标红）；不是因为挡路失败时为空。 */
      readonly blocked: readonly SegmentId[];
      /** 去掉挡路的道路后模板的占地（界面照样画出轮廓）；挡路以外的原因失败时 null。 */
      readonly footprint: Interchange | null;
    };

const PIER_WARNING = /桥墩无处落地（\d+ 处）$/;

/** 先在去掉周边道路的路网上规划，量出占地：交点这么远以内（米）的其他道路都去掉。比最大的模板（紧凑苜蓿叶）的占地大。 */
const CLEAR_RADIUS = 900;

/**
 * 路段 sid 是否是交叉的这条道路（road，方向 dir）本身：横断面相同，交点 CLEAR_RADIUS 内的部分都在这条路的中线带上。
 * 中线带宽按交点处的路段量（双幅时含两幅之间的间距）。
 */
function onRoad(base: PlanBase, sid: SegmentId, c: Crossing, road: CrossingRoad, dir: Vec2): boolean {
  if (base.getSegment(sid)!.crossSectionId !== road.crossSectionId) return false;
  const n = leftNormal(dir);
  const near = (q: Vec2) => Math.hypot(q.x - c.center.x, q.y - c.center.y) <= CLEAR_RADIUS;
  const off = (q: Vec2) => Math.abs(dot(sub(q, c.center), n));
  const band = Math.max(...road.segments.flatMap((id) => base.getCurve(id)!.points.filter((q) => Math.hypot(q.x - c.center.x, q.y - c.center.y) <= 100).map(off))) + 1;
  return base.getCurve(sid)!.points.filter(near).every((q) => off(q) <= band);
}

/** 去掉交点 CLEAR_RADIUS 内两条交叉道路以外的路段；返回去掉的路段和对应的变更集（只用来建规划视图，不执行）。 */
function clearAround(base: PlanBase, c: Crossing): { removed: SegmentId[]; changeset: Changeset } {
  const r = CLEAR_RADIUS;
  // 两条交叉道路在交点处的路段，以及从它们经过只连两段的节点接出去的路段，都是这两条路本身（可能弯、可能换横断面）
  const keep = new Set<SegmentId>([...c.main.segments, ...c.cross.segments]);
  const queue = [...keep];
  while (queue.length > 0) {
    const seg = base.getSegment(queue.pop()!)!;
    for (const nid of [seg.start, seg.end]) {
      const node = base.getNode(nid)!;
      if (node.segments.length !== 2) continue;
      for (const next of node.segments) {
        if (keep.has(next)) continue;
        const q = base.getCurve(next)!.points[0]!;
        if (Math.hypot(q.x - c.center.x, q.y - c.center.y) > r) continue;
        keep.add(next);
        queue.push(next);
      }
    }
  }
  const removed = base
    .querySegments({ minX: c.center.x - r, minY: c.center.y - r, maxX: c.center.x + r, maxY: c.center.y + r })
    .filter((sid) => !keep.has(sid) && !onRoad(base, sid, c, c.main, c.u) && !onRoad(base, sid, c, c.cross, c.w));
  const gone = new Set(removed);
  const touched = new Set(removed.flatMap((sid) => {
    const seg = base.getSegment(sid)!;
    return [seg.start, seg.end];
  }));
  const cs = emptyChangeset();
  const nodesRemoved: RoadNode[] = [];
  const nodesModified: { before: RoadNode; after: RoadNode }[] = [];
  for (const nid of touched) {
    const node = cloneNode(base.getNode(nid)! as RoadNode);
    const left = node.segments.filter((sid) => !gone.has(sid));
    if (left.length === 0) nodesRemoved.push(node);
    // 车道连接可能引用去掉的路段：这个视图只用来量占地，去掉玩家编辑的车道连接
    else {
      const { laneLinks: _, ...rest } = node;
      nodesModified.push({ before: node, after: { ...rest, segments: left } });
    }
  }
  return {
    removed,
    changeset: {
      ...cs,
      nodes: { added: [], removed: nodesRemoved, modified: nodesModified },
      segments: { added: [], removed: removed.map((sid) => cloneSegment(base.getSegment(sid)! as RoadSegment)), modified: [] },
    },
  };
}

/** 折线是否进入多边形 poly（有点在里面，或有边与多边形的边相交）。 */
function entersPolygon(points: readonly Vec2[], poly: readonly Vec2[]): boolean {
  if (points.some((q) => pointInPolygon(q, poly))) return true;
  for (let i = 0; i + 1 < points.length; i++) {
    for (let j = 0; j < poly.length; j++) {
      if (segmentIntersection(points[i]!, points[i + 1]!, poly[j]!, poly[(j + 1) % poly.length]!)) return true;
    }
  }
  return false;
}

/** 新建匝道在地形高点下钻的允许深度（米）：正常填挖不超过它，超过就是路堑，模板接不上地面。 */
const RAMP_CUT_MAX = 1;

/** 地形起伏超过它（米）时在失败原因后说明模板按平地布置（交点周围模板范围内的最高最低地面之差）。 */
const TERRAIN_RELIEF_NOTE = 4;

/**
 * 模板能占到的范围（米，从交点量）：估地形起伏用。取各形式最远的匝道位置加主线半宽，
 * 与模板本身用的取值同源，不另抄一组数。
 */
function templateReach(c: Crossing, form: InterchangeForm, tier: InterchangeTier): number {
  switch (form) {
    case 'diamond':
      return diamondRampX(c, DIAMOND) + c.main.width;
    case 'spui':
      return SPUI.rampX + c.main.width;
    case 'parclo':
      return Math.max(PARCLO[tier].exitX, PARCLO[tier].loopX) + c.main.width;
    case 'cloverleaf':
      return CLOVER[tier].cdX + c.main.width;
  }
}

/** 交点周围模板范围内的地形起伏（米）：9 × 9 个采样点的最高最低地面之差。 */
function terrainRelief(base: PlanBase, c: Crossing, reach: number): number {
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      const h = base.ground.heightAt(c.center.x + (reach * (2 * i - 8)) / 8, c.center.y + (reach * (2 * j - 8)) / 8);
      if (h < low) low = h;
      if (h > high) high = h;
    }
  }
  return high - low;
}

/** 这一批新路段里匝道中心线低于地面超过 RAMP_CUT_MAX 的，返回说明；没有时 null。 */
function undergroundRamp(base: PlanBase, added: readonly RoadSegment[]): string | null {
  let worst = Infinity;
  for (const seg of added) {
    const cs = base.getCrossSection(seg.crossSectionId);
    if (!cs || cs.roadClass !== RAMP_CLASS || seg.profile === 'terrain') continue;
    const curve = base.getCurve(seg.id);
    if (!curve) continue;
    const n = Math.max(2, Math.ceil(curve.length / 10));
    for (let k = 0; k <= n; k++) {
      const s = (curve.length * k) / n;
      const p = pointAtLength(curve.points, curve.stations, s).point;
      const above = segmentElevationAt(base, seg, s, curve.length) - base.ground.heightAt(p.x, p.y);
      if (above < worst) worst = above;
    }
  }
  if (worst >= -RAMP_CUT_MAX) return null;
  return `匝道在地形高点处钻进地下（最低离地 ${worst.toFixed(1)} m）；立交模板按平地布置，坡太陡时匝道接不上地面：换到坡缓处，或逐条修匝道`;
}

/**
 * 逐步规划（预览每帧走一步）：step 返回后看 finished，结果在 result()。
 * 交点附近有其他道路时分两遍：先在去掉它们的路网上规划，量出占地；占地内有已有道路就失败并列出这些路段（项目负责人
 * 2026-11-19 决定：不拆路），没有再在真实路网上规划一遍。
 * 起伏地形：每一步规划完检查新匝道有没有钻进地形；失败原因后附这一带的地形起伏，说明模板按平地布置。
 */
export class TemplateRun {
  private builder: InterchangeBuilder;
  private readonly root: PlanBase;
  /** 这一遍规划的起点：第一遍是去掉周边道路的视图，第二遍是真实路网。 */
  private start: PlanBase;
  private readonly steps: readonly TemplateStep[];
  /** 第一遍去掉的路段；为空时只规划一遍。 */
  private readonly cleared: readonly SegmentId[];
  private pass: 1 | 2 = 1;
  private next = 0;
  private failed: { label: string; errors: readonly string[]; blocked: readonly SegmentId[]; footprint: Interchange | null; note: string | null } | null = null;
  /** 被交路弯曲时附在某一步失败原因后面的说明（bendNote）。 */
  private readonly note: string | null;
  /** 这一步之后要检查新匝道有没有钻进地形（起伏地形上的上跨式模板）。 */
  private readonly checkTerrain: boolean;
  /** 地形起伏大时附在失败原因后的说明；平地和缓坡为 null。 */
  private readonly terrainNote: string | null;

  constructor(base: PlanBase, c: Crossing, form: InterchangeForm, tier: InterchangeTier) {
    this.root = base;
    this.start = base;
    this.note = bendNote(c);
    this.checkTerrain = !base.ground.flat && !c.mainBelow;
    const relief = base.ground.flat ? 0 : terrainRelief(base, c, templateReach(c, form, tier));
    this.terrainNote =
      relief > TERRAIN_RELIEF_NOTE
        ? `（这一带地形起伏 ${relief.toFixed(0)} m，立交模板按平地布置，坡地上匝道接不上地面；换到坡缓处，或逐条修匝道）`
        : null;
    const problem = crossingProblem(base, c, form) ?? bendProblem(c, form, tier);
    if (problem) {
      this.failed = { label: '', errors: [problem], blocked: [], footprint: null, note: null };
      this.steps = [];
      this.cleared = [];
      this.builder = new InterchangeBuilder(base);
      return;
    }
    this.steps = templateSteps(base, c, form, tier);
    const clear = clearAround(base, c);
    this.cleared = clear.removed;
    if (clear.removed.length > 0) this.start = extendBase(base, clear.changeset);
    this.builder = new InterchangeBuilder(this.start);
    if (clear.removed.length === 0) this.pass = 2;
  }

  /** 总步数（两遍时是两倍）。 */
  get total(): number {
    return this.cleared.length > 0 ? 2 * this.steps.length : this.steps.length;
  }

  get done(): number {
    return this.cleared.length > 0 && this.pass === 2 ? this.steps.length + this.next : this.next;
  }

  get finished(): boolean {
    return this.failed !== null || (this.pass === 2 && this.next >= this.steps.length);
  }

  /** 走一步；已经走完或失败时什么也不做。 */
  step(): void {
    if (this.finished) return;
    const s = this.steps[this.next]!;
    try {
      const before = this.builder.changeset?.segments.added.length ?? 0;
      s.run(this.builder);
      if (this.checkTerrain) {
        const bad = undergroundRamp(this.builder.base, this.builder.changeset?.segments.added.slice(before) ?? []);
        if (bad !== null) throw new BuildStepError(s.label, [bad]);
      }
      this.next++;
    } catch (e) {
      if (!(e instanceof BuildStepError)) throw e;
      // 被交路弯曲时把 note 附在最后（不带步骤名）
      this.failed = { label: e.label, errors: e.errors, blocked: [], footprint: null, note: this.note };
      return;
    }
    if (this.pass === 1 && this.next >= this.steps.length) this.checkBlocked();
  }

  /** 第一遍走完：占地内有去掉的路段就失败，没有就从真实路网重新规划。 */
  private checkBlocked(): void {
    const footprint = this.footprintOf(this.builder);
    const blocked = footprint
      ? this.cleared.filter((sid) => entersPolygon(this.root.getCurve(sid)!.points, footprint.outline))
      : [];
    if (blocked.length > 0) {
      this.failed = { label: '', errors: [`占地范围内有 ${blocked.length} 条已有道路（立交模板不拆路）`], blocked, footprint, note: null };
      return;
    }
    this.pass = 2;
    this.next = 0;
    this.start = this.root;
    this.builder = new InterchangeBuilder(this.root);
  }

  private footprintOf(b: InterchangeBuilder): Interchange | null {
    const ramps = b.changeset!.segments.added.filter((s) => b.base.getCrossSection(s.crossSectionId)!.roadClass === RAMP_CLASS).map((s) => s.id);
    return interchangeOf(b.base, ramps);
  }

  result(): TemplatePlan {
    // 后修的匝道改变已有路口形状时每一步都会再报同一处缺墩：去掉各步的缺墩警告，按整座立交的变更集数一次
    // 两半对称，同一条警告会报两次
    const warnings = [...new Set(this.builder.warnings.filter((w) => !PIER_WARNING.test(w)))];
    if (this.failed) {
      const f = this.failed;
      const errors = f.errors.map((x) => (f.label ? `${f.label}：${x}` : x));
      // 只给规划到一半失败的步骤加地形说明：不能放、挡路这些原因已经说清楚了，再加会误导
      const terrain = this.terrainNote !== null && f.label !== '' && f.blocked.length === 0 && !f.errors.some((e) => e.includes('钻进地下')) ? [this.terrainNote] : [];
      return { ok: false, errors: [...errors, ...(f.note === null ? [] : [f.note]), ...terrain], warnings, blocked: f.blocked, footprint: f.footprint };
    }
    const cs = this.builder.changeset!;
    const lost = newMissingPiers(planPierWorld(this.root), planPierWorld(extendBase(this.root, cs)), cs);
    if (lost > 0) warnings.push(`桥墩无处落地（${lost} 处）`);
    return { ok: true, changeset: cs, warnings, footprint: this.footprintOf(this.builder) };
  }

  /** 已逐步叠加各步变更集的规划基座（预览用 plannedPreviewGeometry 画；第一遍时底下是去掉周边道路的视图）。 */
  get view(): PlanBase {
    return this.builder.base;
  }

  /** 已规划各步合成的变更集，相对这一遍的起点（第一遍是去掉周边道路的视图，第二遍是真实路网）。 */
  get changeset(): Changeset | null {
    return this.builder.changeset;
  }
}

/** 一次规划整座立交。 */
export function planInterchange(base: PlanBase, c: Crossing, form: InterchangeForm, tier: InterchangeTier): TemplatePlan {
  const run = new TemplateRun(base, c, form, tier);
  while (!run.finished) run.step();
  return run.result();
}
