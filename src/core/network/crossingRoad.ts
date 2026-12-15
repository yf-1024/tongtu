import { type CubicBezier, splitBezierMulti, tAtLength } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { polylineIntersections } from '../math/polyline';
import type { Vec2 } from '../math/types';
import { TUNNEL_WALL_THICKNESS } from '../geometry/tunnel';
import { TERRAIN_END_BAND, smoothedTerrainLine, terrainSurface, terrainWindow } from '../geometry/terrainProfile';
import { type AlongRoadRequest, planAlongRoad } from '../snapping/alongRoad';
import { rampMaxGrade, tunnelMaxGrade, urbanMaxGrade, verticalCurveLimit } from './alignment';
import { totalWidth } from './crossSections';
import { type CrossingConstraint, type CrossingKind, crossingProfile } from './crossingProfile';
import { mergeCurves, waterCrossingConstraintList } from './waterCrossing';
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

/** 一个道路交点的交叉方式：按被交路段和沿笔线的序号识别，笔线移动后仍能对应上。 */
export interface CrossingChoice {
  readonly segmentId: SegmentId;
  /** 同一条被交路上沿笔线从起点数的第几个交点（0 起）。 */
  readonly index: number;
  readonly mode: CrossingMode;
}

/** 一个水段的过水方式：按沿笔线从起点数的序号识别。 */
export interface WaterChoice {
  readonly index: number;
  readonly mode: 'bridge' | 'tunnel';
}

/** 一个交点的处理结果，预览标签用；道路交点（含平交）和每个水段各一条。 */
export interface CrossingMark {
  readonly position: Vec2;
  /** 道路交点的交叉方式；水段桥记上跨、隧道记下穿。 */
  readonly mode: CrossingMode;
  /** 道路交点的被交路段；水段没有。 */
  readonly segmentId?: SegmentId;
  /** 道路交点在同一条被交路上的序号；水段是沿笔线的序号。 */
  readonly index: number;
  /** 水段的过水方式；道路交点没有。 */
  readonly water?: 'bridge' | 'tunnel';
  /** 本路、被交路（水段是水面）在交点的高程（绝对高度）。 */
  readonly newElevation: number;
  readonly otherElevation: number;
}

export type CrossingPlanResult = PlanResult & { readonly marks: readonly CrossingMark[] };

/** 交点检测和规划的结果：marks 给标签，planned 只在有立体交叉或水段时给出。 */
export interface CrossingDetection {
  readonly marks: readonly CrossingMark[];
  readonly planned: CrossingPlanResult | null;
}

export interface CrossingRoadRequest extends Omit<AlongRoadRequest, 'elevations' | 'startAlign' | 'endAlign'> {
  /** 没给 choices 时所有道路交点按它处理（旧整笔方式）；给了 choices 时按 choices，没列出的平交。 */
  readonly kind?: CrossingKind;
  /**
   * 旧整笔过水方式：没给 waterDefault / waterChoices 时笔线每个水段都按它；都不给时不过水处理。
   */
  readonly water?: 'bridge' | 'tunnel';
  /** 玩家用 G 输入过的坡度（小数，绝对值）；给了就用它代替设计速度下的一般值。 */
  readonly grade?: number;
  /** 逐交点的交叉方式；给了就处理全部能切换的交点（没列出的平交）。 */
  readonly choices?: readonly CrossingChoice[];
  /** 逐水段：给了就处理笔线上全部水段，没被 waterChoices 列出的按它（默认桥）。 */
  readonly waterDefault?: 'bridge' | 'tunnel';
  readonly waterChoices?: readonly WaterChoice[];
}

/** 平交模式被拒时在提示后追加的建议；不相关的错误返回原句。 */
export const CROSSING_HINT = '（点交点标签或按 3 改为下穿、上跨）';
export function withCrossingHint(errors: readonly string[]): string[] {
  return errors.map((e) => (e.startsWith('净空不足') || e === EXPRESSWAY_AT_GRADE_MESSAGE || e.includes('与已有道路重叠，净空不足') ? e + CROSSING_HINT : e));
}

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
function gradeFor(kind: CrossingKind, ramp: boolean, speedKmh: number, override: number | undefined, rampPercent: number | undefined): number {
  if (override !== undefined && override > 1e-6) return Math.min(override, GRADE_MAX);
  const percent = rampPercent ?? (ramp ? rampMaxGrade(speedKmh, 'exit', 'city').up : kind === 'under' ? tunnelMaxGrade(speedKmh).general : urbanMaxGrade(speedKmh).general);
  // 略取小一点：规划里坡度对一般值是严格大于才警告，浮点误差会让正好等于一般值的坡度被警告
  return (percent / 100) * (1 - 1e-6);
}

/**
 * 下穿、上跨的纵断面参数：纵坡（gradeFor）、竖曲线切线长（按凹形或凸形竖曲线一般值）。
 * 下穿按规范净空 CROSSING_CLEARANCE 压到被交路下方，不为洞口离坡底 3 s 行程加深：洞口离变坡点不足 3 s 时，
 * 由 portalRules 按条文说明读第 5.2.6 条（一般值竖曲线过渡的坡差不算线形突变）。
 * 下穿另给 V 形坡底的竖曲线切线长 vertexTangent（坡度差 2·grade 的凹形竖曲线一般值，crossingProfile 的 vertexTangent）：
 * 被交路窄时坡底只有一个变坡点，坡底深度只由"竖曲线不把被交路范围内的路面抬进净空"决定（#262、#333）。
 * rampPercent 是调用方自己按匝道规范查到的最大纵坡（百分数），不给时按出口匝道、城市道路查。
 */
export function crossingDesign(
  kind: CrossingKind,
  ramp: boolean,
  speedKmh: number,
  gradeOverride: number | undefined,
  rampPercent?: number,
): { grade: number; tangent: number; vertexTangent?: number } {
  const grade = gradeFor(kind, ramp, speedKmh, gradeOverride, rampPercent);
  const limit = verticalCurveLimit(ramp ? 'ramp' : 'urban', kind === 'under' ? 'sag' : 'crest', speedKmh);
  const tangent = Math.max(limit.radius.general * grade, limit.length.general) / 2;
  if (kind === 'over') return { grade, tangent };
  const vertexTangent = Math.max(limit.radius.general * 2 * grade, limit.length.general) / 2;
  return { grade, tangent, vertexTangent };
}

/**
 * 检测一笔路（直线或曲线）与已有道路的交点、笔线上的水段，按逐交点 / 逐水段的交叉方式规划纵断面。
 * 道路交点：与已有道路中心线相交（两端接上的路段、离端点 NODE_REUSE_DISTANCE 以内的不算），选了下穿或上跨的压力到被交路下方 / 上方 CROSSING_CLEARANCE；
 * 选了平交且按基准线高差不足 MIN_CLEARANCE 的只标出来、不改纵断面。
 * 水段：默认桥，按最高水面加净空加桥面厚抬高；隧道按最深河床 TUNNEL_BELOW_BED 压低。
 * 有约束时由 crossingProfile 求包络（同一笔里可以既有下穿又有上跨），包络的变坡点处放节点，经 planAlongRoad 逐段规划；
 * 没有约束（全部平交且不过水）时 planned 为 null，调用方按普通方式规划。
 * 基准线：贴地且两端在地面带内时是平顺地形（与建成后的贴地路段同一个 terrainSurface），否则按两端高程连直线。
 */
export function detectCrossingRoad(network: RoadNetwork | PlanBase, req: CrossingRoadRequest): CrossingDetection | null {
  const base = toPlanBase(network);
  const cs = base.getCrossSection(req.crossSectionId);
  if (!cs) return null;
  const curves = req.path.map((bz) => buildSampledCurve(bz));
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
  interface Raw {
    s: number;
    /** 被交路路面带在笔线上的投影半长加 1 m 余量（不含本路半宽斜扫部分）。 */
    baseHalf: number;
    cot: number;
    elevation: number;
    position: Vec2;
    segmentId: SegmentId;
  }
  const raw: Raw[] = [];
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
      const d1 = directionAt(points, stations, x.sa);
      const d2 = directionAt(ec.points, ec.stations, x.sb);
      const sin = Math.max(Math.abs(d1.x * d2.y - d1.y * d2.x), Math.sin(MIN_ANGLE));
      const cot = Math.abs(d1.x * d2.x + d1.y * d2.y) / sin;
      // 被交路路面带在笔线上的投影（多留 1 m），本路半宽（和挡墙）斜着扫过的部分按交叉角另加
      const baseHalf = totalWidth(other) / 2 / sin + 1;
      raw.push({ s: x.sa, baseHalf, cot, elevation: ze, position: x.point, segmentId: sid });
    }
  }
  raw.sort((a, b) => a.s - b.s);
  const seen = new Map<SegmentId, number>();
  interface RoadCandidate extends Omit<Raw, 'baseHalf'> {
    half: number;
    index: number;
    mode: CrossingMode;
  }
  const roads: RoadCandidate[] = [];
  for (const c of raw) {
    const index = seen.get(c.segmentId) ?? 0;
    seen.set(c.segmentId, index + 1);
    const mode: CrossingMode = req.choices
      ? (req.choices.find((x) => x.segmentId === c.segmentId && x.index === index)?.mode ?? 'level')
      : (req.kind ?? 'level');
    // 已经是立体交叉（高差不小于平交上限）且没选下穿、上跨的交点不标也不改
    if (mode === 'level' && Math.abs(zBase(c.s) - c.elevation) >= MIN_CLEARANCE) continue;
    // 下穿要再让出隧道侧墙和余量
    const lateral = hw + (mode === 'under' ? TUNNEL_WALL_THICKNESS + 0.5 : 0);
    const half = c.baseHalf + lateral * c.cot;
    roads.push({ ...c, half, index, mode });
  }
  const waterOn = req.waterDefault !== undefined || req.water !== undefined || req.waterChoices !== undefined;
  const waters = waterOn
    ? waterCrossingConstraintList(base.ground, points, stations, hw, (index) => {
        const chosen = req.waterChoices?.find((x) => x.index === index)?.mode;
        return chosen ?? req.waterDefault ?? req.water ?? 'bridge';
      })
    : [];
  if (roads.length === 0 && waters.length === 0) return null;

  type Constraint = CrossingConstraint & { position: Vec2; segmentId?: SegmentId; water?: 'bridge' | 'tunnel'; kind: CrossingKind };
  const constraints: Constraint[] = [];
  for (const c of roads) {
    if (c.mode === 'level') continue;
    constraints.push({ s: c.s, half: c.half, elevation: c.elevation, position: c.position, segmentId: c.segmentId, kind: c.mode });
  }
  for (const w of waters) {
    constraints.push({
      s: w.s,
      half: w.half,
      elevation: w.elevation,
      position: positionAt(points, stations, w.s),
      water: w.water,
      kind: w.water === 'bridge' ? 'over' : 'under',
    });
  }

  const marksOf = (at: (s: number) => number): CrossingMark[] => [
    ...roads.map((c) => ({ position: c.position, mode: c.mode, segmentId: c.segmentId, index: c.index, newElevation: at(c.s), otherElevation: c.elevation })),
    ...waters.map((w) => ({
      position: positionAt(points, stations, w.s),
      mode: (w.water === 'bridge' ? 'over' : 'under') as CrossingMode,
      index: w.index,
      water: w.water,
      newElevation: at(w.s),
      otherElevation: w.span.maxLevel,
    })),
  ];
  if (constraints.length === 0) return { marks: marksOf(zBase), planned: null };

  constraints.sort((a, b) => a.s - b.s);
  const hasUnder = constraints.some((c) => c.kind === 'under');
  const hasOver = constraints.some((c) => c.kind === 'over');
  const under = crossingDesign('under', ramp, speed, req.grade);
  const over = crossingDesign('over', ramp, speed, req.grade);
  const grade = hasUnder && hasOver ? Math.min(under.grade, over.grade) : hasUnder ? under.grade : over.grade;
  const tangent = hasUnder && hasOver ? Math.max(under.tangent, over.tangent) : hasUnder ? under.tangent : over.tangent;
  const vertexTangent = hasUnder ? under.vertexTangent : undefined;
  const uniform: CrossingKind = hasUnder && !hasOver ? 'under' : 'over';
  const profile = crossingProfile({
    kind: uniform,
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
    if (profile.conflict) {
      const msg = '上跨和下穿相距太近，坡度放不下';
      const blocker =
        c.segmentId !== undefined
          ? withElevation(base, markBlocker({ kind: 'segment', id: c.segmentId }, c.position, Math.max(8, c.half + 2), msg))
          : undefined;
      return { marks: marksOf(zBase), planned: { ok: false, errors: [msg], warnings: [], marks: marksOf(zBase), ...(blocker ? { blocker } : {}) } };
    }
    const where = profile.end === 'start' ? `起点（交点 ${c.s.toFixed(0)} m 处）` : `终点（距终点 ${(L - c.s).toFixed(0)} m）`;
    const way = c.water ? (c.water === 'bridge' ? '桥' : '隧道') : c.kind === 'under' ? '下穿' : '上跨';
    const msg = `${way}放不下：到${where}路面还${c.kind === 'under' ? '低' : '高'}于端点 ${profile.deficit.toFixed(1)} m，按 ${(grade * 100).toFixed(1)}% 坡度需延长 ${Math.ceil(profile.extraLength)} m`;
    if (c.segmentId === undefined) return { marks: marksOf(zBase), planned: { ok: false, errors: [msg], warnings: [], marks: marksOf(zBase) } };
    const blocker = withElevation(base, markBlocker({ kind: 'segment', id: c.segmentId }, c.position, Math.max(8, c.half + 2), msg));
    return { marks: marksOf(zBase), planned: { ok: false, errors: [msg], warnings: [], marks: marksOf(zBase), blocker } };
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
  return { marks: marksOf(profile.at), planned: { ...res, marks: marksOf(profile.at) } };
}

/** 按交叉方式规划一笔路；没有要处理的交点或水段（全平交且不过水）时返回 null，调用方按普通路规划。 */
export function planCrossingRoad(network: RoadNetwork | PlanBase, req: CrossingRoadRequest): CrossingPlanResult | null {
  return detectCrossingRoad(network, req)?.planned ?? null;
}

/** 平交被拒的结果：错误文字和冲突对象的文字都补上交叉方式建议。 */
export function withCrossingHintResult<T extends { readonly errors: string[]; readonly blocker?: PlanBlocker }>(r: T): T {
  const hinted = withCrossingHint(r.blocker ? [r.blocker.text] : [])[0];
  return { ...r, errors: withCrossingHint(r.errors), ...(r.blocker && hinted !== undefined ? { blocker: { ...r.blocker, text: hinted } } : {}) };
}
