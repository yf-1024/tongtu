import { type CubicBezier, splitBezierMulti, tAtLength } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { polylineIntersections } from '../math/polyline';
import type { Vec2 } from '../math/types';
import { TUNNEL_WALL_THICKNESS } from '../geometry/tunnel';
import { TERRAIN_END_BAND, smoothedTerrainLine, terrainSurface, terrainWindow } from '../geometry/terrainProfile';
import { type AlongRoadRequest, planAlongRoad } from '../snapping/alongRoad';
import { rampMaxGrade, tunnelMaxGrade, urbanMaxGrade, verticalCurveLimit } from './alignment';
import { totalWidth } from './crossSections';
import { DECK_THICKNESS } from '../geometry/constants';
import { TUNNEL_BELOW_BED } from '../water';
import { CROSSING_CLEARANCE, type CrossingConstraint, type CrossingKind, crossingProfile } from './crossingProfile';
import { WATER_SPAN_MARGIN, mergeCurves, waterSpans } from './waterCrossing';
import type { PlanResult } from './operations';
import { type PlanBase, toPlanBase } from './planBase';
import { type PlanBlocker, markBlocker, withElevation } from './planBlocker';
import type { RoadNetwork } from './RoadNetwork';
import { EXPRESSWAY_AT_GRADE_MESSAGE, GRADE_MAX, MIN_ANGLE, MIN_CLEARANCE, NODE_REUSE_DISTANCE } from './rules';
import type { SegmentId } from './types';
import { segmentElevationAt } from './view';

// 修路时的交叉方式（决策记录"隧道建造与地下视图"）：平交是原来的行为；下穿、上跨时，这一笔与已有道路的交点里
// 原本会生成平面路口或报"净空不足"的，改为立体交叉，纵断面由 crossingProfile 求，结果是普通路段和节点。

/** 交叉方式：平交（原来的行为）、下穿、上跨。 */
export type CrossingMode = 'level' | CrossingKind;

export const CROSSING_MODE_NAMES: Record<CrossingMode, string> = { level: '平交', under: '下穿', over: '上跨' };

/** 一个交点的处理结果，预览标签用。 */
export interface CrossingMark {
  readonly position: Vec2;
  readonly kind: CrossingKind;
  /** 本路、被交路在交点的高程（绝对高度）。 */
  readonly newElevation: number;
  readonly otherElevation: number;
}

export type CrossingPlanResult = PlanResult & { readonly marks: readonly CrossingMark[] };

export interface CrossingRoadRequest extends Omit<AlongRoadRequest, 'elevations' | 'startAlign' | 'endAlign'> {
  readonly kind: CrossingKind;
  /**
   * 过水快捷方式（桥 / 隧道按钮）：笔线过水的每一段按最低净空（桥，上跨）或最低覆土（隧道，下穿）定高程，
   * 两岸之间的变坡点由包络求；给了就用它的方向代替 kind。笔线不过水时不起作用。
   */
  readonly water?: 'bridge' | 'tunnel';
  /** 玩家用 G 输入过的坡度（小数，绝对值）；给了就用它代替设计速度下的一般值。 */
  readonly grade?: number;
}

/** 平交模式被拒时在提示后追加的建议；不相关的错误返回原句。 */
export const CROSSING_HINT = '（用 PageUp/PageDown 调两端高度做立体交叉，或按 3 用下穿/上跨）';
export function withCrossingHint(errors: readonly string[]): string[] {
  return errors.map((e) => (e.startsWith('净空不足') || e === EXPRESSWAY_AT_GRADE_MESSAGE || e.includes('与已有道路重叠，净空不足') ? e + CROSSING_HINT : e));
}

/** 水段约束比要求的高程多留（米），避开浮点取整恰好差一点。 */
const WATER_EPS = 0.05;

function positionAt(points: readonly Vec2[], stations: readonly number[], s: number): Vec2 {
  let i = 0;
  while (i + 2 < points.length && stations[i + 1]! <= s) i++;
  const a = points[i]!;
  const b = points[i + 1]!;
  const t = Math.min(1, Math.max(0, (s - stations[i]!) / (stations[i + 1]! - stations[i]! || 1)));
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function directionAt(points: readonly Vec2[], stations: readonly number[], s: number): Vec2 {
  let i = 0;
  while (i + 2 < points.length && stations[i + 1]! <= s) i++;
  const a = points[i]!;
  const b = points[i + 1]!;
  const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
}

/** 纵坡（小数）：下穿按 CJJ 221 表 5.2.2，上跨按 CJJ 37 表 6.3.1，匝道按 CJJ 152；玩家给了 G 坡度时用它（不超过最大坡度）。 */
function gradeFor(kind: CrossingKind, ramp: boolean, speedKmh: number, override: number | undefined): number {
  if (override !== undefined && override > 1e-6) return Math.min(override, GRADE_MAX);
  const percent = ramp ? rampMaxGrade(speedKmh, 'exit', 'city').up : kind === 'under' ? tunnelMaxGrade(speedKmh).general : urbanMaxGrade(speedKmh).general;
  // 略取小一点：规划里坡度对一般值是严格大于才警告，浮点误差会让正好等于一般值的坡度被警告
  return (percent / 100) * (1 - 1e-6);
}

/**
 * 下穿、上跨的纵断面参数：纵坡（gradeFor）、竖曲线切线长（按凹形或凸形竖曲线一般值）。
 * 下穿按规范净空 CROSSING_CLEARANCE 压到被交路下方，不为洞口离坡底 3 s 行程加深：洞口离变坡点不足 3 s 时，
 * 由 portalRules 按条文说明读第 5.2.6 条（一般值竖曲线过渡的坡差不算线形突变）。
 * 下穿另给 V 形坡底的竖曲线切线长 vertexTangent（坡度差 2·grade 的凹形竖曲线一般值，crossingProfile 的 vertexTangent）：
 * 被交路窄时坡底只有一个变坡点，坡底深度只由"竖曲线不把被交路范围内的路面抬进净空"决定（#262、#333）。
 */
export function crossingDesign(
  kind: CrossingKind,
  ramp: boolean,
  speedKmh: number,
  gradeOverride: number | undefined,
): { grade: number; tangent: number; vertexTangent?: number } {
  const grade = gradeFor(kind, ramp, speedKmh, gradeOverride);
  const limit = verticalCurveLimit(ramp ? 'ramp' : 'urban', kind === 'under' ? 'sag' : 'crest', speedKmh);
  const tangent = Math.max(limit.radius.general * grade, limit.length.general) / 2;
  if (kind === 'over') return { grade, tangent };
  const vertexTangent = Math.max(limit.radius.general * 2 * grade, limit.length.general) / 2;
  return { grade, tangent, vertexTangent };
}

/**
 * 按所选交叉方式规划一笔路（直线或曲线）。笔线与已有道路的交点里，按基准线高差不足 MIN_CLEARANCE 的，
 * 路面压到被交路下方（下穿）或抬到上方（上跨）CROSSING_CLEARANCE；两端笔线上包络回不到端点高程时报错，写明差多少米。
 * 没有需要处理的交点时返回 null，调用方按平交规划。
 * 基准线：纵断面方式为贴地且两端在地面带内时是平顺地形（与建成后的贴地路段同一个 terrainSurface），否则按两端高程连直线。
 * 包络跟着基准线的各段写成贴地路段（profiles 给 planAlongRoad），其余按包络的直线剖面。
 * 包络的变坡点处放节点，笔线按它们切成几段，经 planAlongRoad 逐段规划合成一个变更集。
 */
export function planCrossingRoad(network: RoadNetwork | PlanBase, req: CrossingRoadRequest): CrossingPlanResult | null {
  const base = toPlanBase(network);
  const cs = base.getCrossSection(req.crossSectionId);
  if (!cs) return null;
  const curves = req.path.map((bz) => buildSampledCurve(bz));
  const kind: CrossingKind = req.water ? (req.water === 'bridge' ? 'over' : 'under') : req.kind;
  const L = curves.reduce((sum, c) => sum + c.length, 0);
  const { points, stations } = mergeCurves(curves);
  if (L <= 0 || points.length < 2) return null;
  const speed = req.speedLimitKmh ?? cs.speedLimitKmh;
  // 贴地：两端都在地面带内、地面不是平地时，基准线取沿笔线平顺后的地形（与 planAddRoad 判断贴地的条件相同）
  const terrain =
    req.profile === 'terrain' &&
    !base.ground.flat &&
    [req.startElevation, req.endElevation].every((z, k) => {
      const p = k === 0 ? points[0]! : points[points.length - 1]!;
      return Math.abs(z - base.ground.heightAt(p.x, p.y)) <= TERRAIN_END_BAND;
    })
      ? smoothedTerrainLine(points, stations, base.ground, terrainWindow(speed))
      : null;
  const zBase = terrain
    ? (s: number) => terrainSurface(s, 0, L, req.startElevation, req.endElevation, terrain.at)
    : (s: number) => req.startElevation + ((req.endElevation - req.startElevation) * s) / L;
  const hw = totalWidth(cs) / 2;
  const ramp = cs.roadClass === 'ramp';
  const { grade, tangent, vertexTangent } = crossingDesign(kind, ramp, speed, req.grade);

  // 笔线两端接上的路段不算交点
  const own = new Set<number>();
  for (const t of [req.start, req.end]) {
    if (t.kind === 'segment') own.add(t.segmentId);
    if (t.kind === 'node') for (const sid of base.getNode(t.nodeId)?.segments ?? []) own.add(sid);
  }
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of points) {
    box.minX = Math.min(box.minX, p.x);
    box.minY = Math.min(box.minY, p.y);
    box.maxX = Math.max(box.maxX, p.x);
    box.maxY = Math.max(box.maxY, p.y);
  }
  const constraints: (CrossingConstraint & { position: Vec2; segmentId?: SegmentId })[] = [];
  const lateral = hw + (kind === 'under' ? TUNNEL_WALL_THICKNESS + 0.5 : 0);
  for (const sid of base.querySegments({ minX: box.minX - 1, minY: box.minY - 1, maxX: box.maxX + 1, maxY: box.maxY + 1 })) {
    if (own.has(sid)) continue;
    const seg = base.getSegment(sid)!;
    const ec = base.getCurve(sid)!;
    const other = base.getCrossSection(seg.crossSectionId);
    if (!other) continue;
    const res = polylineIntersections(points, stations, ec.points, ec.stations);
    for (const x of res.crossings) {
      if (x.sa < NODE_REUSE_DISTANCE || L - x.sa < NODE_REUSE_DISTANCE) continue;
      const ze = segmentElevationAt(base, seg, x.sb, ec.length);
      if (Math.abs(zBase(x.sa) - ze) >= MIN_CLEARANCE) continue;
      const d1 = directionAt(points, stations, x.sa);
      const d2 = directionAt(ec.points, ec.stations, x.sb);
      const sin = Math.max(Math.abs(d1.x * d2.y - d1.y * d2.x), Math.sin(MIN_ANGLE));
      const cot = Math.abs(d1.x * d2.x + d1.y * d2.y) / sin;
      // 被交路路面带在笔线上的投影，加本路半宽（和挡墙）斜着扫过的部分，再多留 1 m
      const half = totalWidth(other) / 2 / sin + lateral * cot + 1;
      constraints.push({ s: x.sa, half, elevation: ze, position: x.point, segmentId: sid });
    }
  }
  if (req.water) {
    // 水段：桥面（路面）要高于最高水面加净空加桥面厚，隧道路面要低于最深河床 TUNNEL_BELOW_BED；
    // 约束的"被交路高程"按 crossingProfile 的净高 CROSSING_CLEARANCE 反推
    for (const span of waterSpans(base.ground, points, stations, hw)) {
      const required = req.water === 'bridge' ? span.maxLevel + span.clearance + DECK_THICKNESS + WATER_EPS : span.minBed - TUNNEL_BELOW_BED - WATER_EPS;
      const mid = (span.s0 + span.s1) / 2;
      const p = positionAt(points, stations, mid);
      constraints.push({
        s: mid,
        half: (span.s1 - span.s0) / 2 + WATER_SPAN_MARGIN,
        elevation: req.water === 'bridge' ? required - CROSSING_CLEARANCE : required + CROSSING_CLEARANCE,
        position: p,
      });
    }
  }
  if (constraints.length === 0) return null;
  constraints.sort((a, b) => a.s - b.s);

  const marksOf = (at: (s: number) => number): CrossingMark[] =>
    constraints.filter((c) => c.segmentId !== undefined).map((c) => ({ position: c.position, kind, newElevation: at(c.s), otherElevation: c.elevation }));
  // 笔线太短放不下下穿的深度时报错
  const profile = crossingProfile({
    kind,
    length: L,
    startElevation: req.startElevation,
    endElevation: req.endElevation,
    grade,
    tangent,
    constraints,
    ...(vertexTangent !== undefined ? { vertexTangent } : {}),
    ...(terrain ? { base: zBase } : {}),
  });
  if (!profile.ok) {
    const c = constraints[profile.constraint]!;
    const where = profile.end === 'start' ? `起点（交点在笔线 ${c.s.toFixed(0)} m 处）` : `终点（交点距终点 ${(L - c.s).toFixed(0)} m）`;
    const way = c.segmentId === undefined ? (kind === 'under' ? '隧道' : '桥') : kind === 'under' ? '下穿' : '上跨';
    const msg = `${way}放不下：到${where}路面还${kind === 'under' ? '低' : '高'}于端点 ${profile.deficit.toFixed(1)} m，按 ${(grade * 100).toFixed(1)}% 的坡度这一端至少还要延长 ${Math.ceil(profile.extraLength)} m；也可以不用这个快捷方式，改用 PageUp/PageDown 逐点定高度修`;
    if (c.segmentId === undefined) return { ok: false, errors: [msg], warnings: [], marks: marksOf(zBase) };
    const blocker = withElevation(base, markBlocker({ kind: 'segment', id: c.segmentId }, c.position, Math.max(8, c.half + 2), msg));
    return { ok: false, errors: [msg], warnings: [], blocker, marks: marksOf(zBase) };
  }

  // 按包络的变坡点切开笔线：每段曲线内部的变坡点用弧长换成参数 t，各段曲线连接处也是一个节点
  const cuts = profile.points.map((p) => p.s).slice(1, -1);
  const path: CubicBezier[] = [];
  const elevations = [profile.at(0)];
  let acc = 0;
  req.path.forEach((bz, k) => {
    const c = curves[k]!;
    const inside = cuts.filter((s) => s > acc + 1e-6 && s < acc + c.length - 1e-6);
    const parts = splitBezierMulti(bz, inside.map((s) => tAtLength(c.table, s - acc)));
    parts.forEach((part) => path.push(part));
    for (const s of inside) elevations.push(profile.at(s));
    acc += c.length;
    elevations.push(profile.at(acc));
  });
  elevations[0] = req.startElevation;
  elevations[elevations.length - 1] = req.endElevation;
  // 包络跟着地形基准线的段写贴地：两端在基准线上、段中间也在基准线上（没有约束），建成后按同一个 terrainSurface 起伏。
  // 非地形时也给一份全 undefined 的逐段方式，避免把请求里的 profile 传给逐段规划（平地贴地会改成中间节点取地面）
  const profiles = profile.points.slice(0, -1).map((a, i) => {
    if (!terrain) return undefined;
    const b = profile.points[i + 1]!;
    const mid = (a.s + b.s) / 2;
    const onBase = (s: number, z: number) => Math.abs(z - zBase(s)) <= 1e-6;
    return onBase(a.s, a.z) && onBase(b.s, b.z) && onBase(mid, profile.at(mid)) ? ('terrain' as const) : undefined;
  });
  const res = planAlongRoad(base, { ...req, path, elevations, profiles });
  return { ...res, marks: marksOf(profile.at) };
}


/** 平交被拒的结果：错误文字和冲突对象的文字都补上交叉方式建议。 */
export function withCrossingHintResult<T extends { readonly errors: string[]; readonly blocker?: PlanBlocker }>(r: T): T {
  const hinted = withCrossingHint(r.blocker ? [r.blocker.text] : [])[0];
  return { ...r, errors: withCrossingHint(r.errors), ...(r.blocker && hinted !== undefined ? { blocker: { ...r.blocker, text: hinted } } : {}) };
}
