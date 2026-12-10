import type { Vec2 } from '../math/types';
import { type CubicBezier, bezierDerivative, bezierTangent, lengthAtT, splitBezierMulti, tAtLength } from '../math/bezier';
import { type SampledCurve, buildSampledCurve, turningAngle } from '../math/curve';
import { addScaled, normalize, rightNormal, scale, signedAngle } from '../math/vec';
import { type Changeset, cloneSegment, combineChangesets, isEmptyChangeset } from '../commands/Changeset';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { GORE_MAIN_TOO_SHORT, GORE_RAMP_TOO_CLOSE } from '../geometry/gore';
import { type RampCode, rampCurveRadius, rampLineWarnings, rampMaxGrade } from './alignment';
import { rampCodeOf, targetSegments } from './rampCode';
import { rampHugsTerrain } from './rampTerrain';
import { drivingPieces, rampPath, rampRadiusSpans } from './rampPath';
import { isMotorUse, laneInfos, totalWidth } from './crossSections';
import { laneLinksResetBy } from './laneLinks';
import { controlResetBy } from './controlLinkage';
import { type PlanBase, checkPlannedChange, extendBase, toPlanBase } from './planBase';
import { RAMP_WIDENING_TAPER, narrowingTaperLength } from '../geometry/transition';
import { CUTBACK_FREE_END_MARGIN, GORE_END_MARGIN } from '../geometry/constants';
import { rampJunction, rampProblems } from './rampRules';
import { waterAdjustedPath } from './rampWater';
import type { RoadNetwork } from './RoadNetwork';
import { GROUND_TOLERANCE, MIN_HEIGHT_ABOVE_GROUND, MIN_RADIUS_MARGIN, MIN_SEGMENT_LENGTH, NODE_REUSE_DISTANCE, tooDeepMessage } from './rules';
import { mergeSeams } from './seamCleanup';
import { segmentProfile } from './segmentProfile';
import type { CrossSection, NodeId, RoadSegment, SegmentId } from './types';
import { heightAboveGround } from '../ground';
import { OverlayView, tangentControlPoint } from './view';
import { ENTRY_TRANSITION_BEFORE_NOSE, EXIT_TRANSITION_AFTER_NOSE, type JunctionLanes, type RampKind, type RampPlanResult, type RampRequest, type RampShape, U_EPS, fmt } from './rampTypes';
import { Draft, PlanError } from './rampDraft';
import { goreIntervals, goreReach, isRampClass, orderOnChain, speedStepGroup, walkChain } from './rampChain';
import { speedOf } from './segmentSpeed';
import type { SnapTarget } from './operations';
import { type OncePlan, type SiteStage, effectiveJunctionLanes, laneSeams, mainDraft, nearRampSection, siteStage } from './rampStage';
import { laneBalanceProblem, laneReductionWarnings, mainRadiusWarnings, rampSpacingWarnings, speedStepWarnings } from './rampChecks';
import { SPEED_STEP_REST, speedStepLength, speedSteps } from './rampConstants';

// 匝道规划（docs/modules/ramp-data.md"匝道操作"）：修出口（直接式）、修入口（平行式）、入口到下游出口太近时自动贯通成辅助车道。纯规划函数，返回变更集。

/** 放不下三角区时合掉分合流点下游（分流）或上游（合流）这么远以内的接缝再试。三角区沿主线一般 40–100 m。 */
const GORE_SEAM_WINDOW = 200;

/** 按原限速切开父匝道时切点离三角区两端的最小距离：三角区按 0.5 m 采样求鼻端，主线臂要比鼻端多出 GORE_END_MARGIN。 */
const GORE_CUT_MARGIN = GORE_END_MARGIN + 2;

/** 合过接缝再切开后父匝道的弧长与原各段长度之和有微小差异：比较原接缝、范围端点时的余量。 */
const LENGTH_SLACK = 0.5;

/**
 * 规划修一个出口或入口。读取路网（或规划基座），返回变更集或错误，不修改路网。
 * 出口（直接式）：在分流点 D 和 D − L2 切开主线，这一段加附加车道（起点渐变）；匝道从 D 出发、与主线相切。
 * 入口（平行式）：在合流点 M 和 M + L 切开主线，这一段加附加车道（终点渐变 L2）；匝道驶入 M、与主线相切。
 * 新减速车道与上游已有的加速车道重叠（或新加速车道与下游已有的减速车道重叠）时贯通成辅助车道。
 */
export function planRamp(network: RoadNetwork | PlanBase, req: RampRequest): RampPlanResult {
  const base = toPlanBase(network);
  const plan = planRampOnce(base, req);
  return plan.ok ? plan : (planAcrossSpeedSteps(base, req) ?? plan);
}

function planRampOnce(base: PlanBase, req: RampRequest): RampPlanResult {
  const warnings: string[] = [];
  try {
    const rampCs = base.getCrossSection(req.crossSectionId);
    if (!rampCs) throw new PlanError(`横断面 ${req.crossSectionId} 不存在`);
    req = { ...req, junctionLanes: effectiveJunctionLanes(base, req.segmentId, req.junctionLanes) };
    // 选的就是横断面预设时当作没选：路段不写限速，结果与没有设计速度选项时逐位相同
    if (req.designSpeedKmh === rampCs.speedLimitKmh) {
      const { designSpeedKmh: _speed, ...rest } = req;
      req = rest;
    }
    const near = nearRampSection(base, rampCs, req.junctionLanes);
    let plan = planWithGoreSeams(base, req, near, null, null, warnings);
    let transition: Transition | null = null;
    if (near !== rampCs) {
      // 双车道匝道：先按单车道算出鼻端位置，再在离分合流点 d 处放车道数过渡节点
      const view = new OverlayView(base, plan.changeset);
      const gore = computeJunctionLayout(view, plan.nodeId)?.gore;
      if (!gore) throw new PlanError('三角区无法生成');
      const nose = gore.rampClip;
      const d = req.kind === 'exit' ? nose + EXIT_TRANSITION_AFTER_NOSE : Math.max(nose + ENTRY_TRANSITION_BEFORE_NOSE, 2 * nose + MIN_SEGMENT_LENGTH);
      warnings.length = 0;
      transition = { at: d, far: rampCs };
      plan = planWithGoreSeams(base, req, near, transition, null, warnings);
    }
    const steps = speedStepPlan(base, req, plan, transition && { ...transition, near }, req.designSpeedKmh ?? near.speedLimitKmh);
    if (steps) {
      warnings.length = 0;
      plan = planWithGoreSeams(base, req, near, transition, steps, warnings);
      if (steps.dropped) warnings.push(steps.dropped);
    }
    return { ...plan, ok: true, warnings: [...new Set(warnings)], laneLinksReset: laneLinksResetBy(plan.changeset), controlReset: controlResetBy(plan.changeset) };
  } catch (e) {
    if (e instanceof PlanError) return { ok: false, errors: [e.message], warnings: [...new Set(warnings)] };
    throw e;
  }
}

/**
 * 父匝道上修分出、汇入的匝道（M5-P183）：渐变段或三角区跨过父匝道逐级限速段的接缝时，接缝两侧限速不同合不掉、规划被拒。
 * 这时把离分合流点最近的几个这种接缝（由近到远逐个多加一个）下游一侧的限速临时改成上游一侧的再规划；成功后父匝道这一带
 * 按原来的限速重新赋值（restoreStepLimits）。都不行时返回 null。
 */
function planAcrossSpeedSteps(base: PlanBase, req: RampRequest): RampPlanResult | null {
  const group = speedStepGroup(base, req.segmentId);
  if (!group) return null;
  const chain = walkChain(base, req.segmentId);
  const pieceOf = new Map(chain.pieces.map((p) => [p.seg.id, p]));
  const seams = group
    .slice(0, -1)
    .map((sid, k) => ({ up: pieceOf.get(sid)!, down: pieceOf.get(group[k + 1]!)! }))
    .filter((x) => Math.abs(x.down.u0 - req.s) <= GORE_SEAM_WINDOW)
    .sort((a, b) => Math.abs(a.down.u0 - req.s) - Math.abs(b.down.u0 - req.s));
  // 父匝道从接主线的分流节点起各段原来的限速（路段单独设的值，没有时 undefined），按离分流节点的距离排
  const origin = pieceOf.get(group[0]!)!;
  const original = chain.pieces.filter((p) => p.u0 >= origin.u0).map((p) => ({ u0: p.u0 - origin.u0, u1: p.u0 + p.length - origin.u0, limit: p.seg.speedLimitKmh }));
  for (let k = 1; k <= seams.length; k++) {
    const chosen = seams.slice(0, k).sort((a, b) => a.down.u0 - b.down.u0);
    const limits = new Map<SegmentId, number>();
    for (const { up, down } of chosen) limits.set(down.seg.id, limits.get(up.seg.id) ?? speedOf(base, up.seg));
    const unify: Changeset = {
      nodes: { added: [], removed: [], modified: [] },
      segments: {
        added: [],
        removed: [],
        modified: [...limits].map(([sid, limit]) => {
          const seg = cloneSegment(base.getSegment(sid)! as RoadSegment);
          return { before: seg, after: { ...seg, speedLimitKmh: limit } };
        }),
      },
    };
    const unified = extendBase(base, unify);
    const r = planRampOnce(unified, req);
    if (!r.ok) continue;
    const end = Math.max(...chosen.map((x) => x.down.u0 + x.down.length)) - origin.u0;
    const restore = restoreStepLimits(extendBase(unified, r.changeset), origin.seg.start, original, end);
    const changeset = combineChangesets(combineChangesets(unify, r.changeset), restore);
    return { ...r, changeset, laneLinksReset: laneLinksResetBy(changeset), controlReset: controlResetBy(changeset) };
  }
  return null;
}

/**
 * 父匝道从分流节点 startNode 起 end 米以内的各段按原来的限速 original 重新赋值。跨过原接缝的段：没有附加车道时在接缝处
 * 切开，接缝离三角区不到 GORE_CUT_MARGIN 就挪到三角区下游端外 GORE_CUT_MARGIN；切不开（有附加车道、或切出的段短于
 * MIN_SEGMENT_LENGTH）时整段取上游端的限速。所以逐级限速段只会变长，最多长出渐变段加三角区。
 */
function restoreStepLimits(
  base: PlanBase,
  startNode: NodeId,
  original: readonly { u0: number; u1: number; limit: number | undefined }[],
  end: number,
): Changeset {
  const limitAt = (u: number) => (original.find((p) => u < p.u1) ?? original[original.length - 1]!).limit;
  const chain = walkChain(base, rampJunction(base, startNode)!.ramp);
  const gores = goreIntervals(base, chain);
  const outOfGore = (u: number) => {
    for (let moved = true; moved; ) {
      moved = false;
      for (const g of gores) {
        if (u > g.u0 - GORE_CUT_MARGIN + U_EPS && u < g.u1 + GORE_CUT_MARGIN - U_EPS) {
          u = g.u1 + GORE_CUT_MARGIN;
          moved = true;
        }
      }
    }
    return u;
  };
  const draft = new Draft(base);
  const setLimit = (sid: SegmentId, limit: number | undefined) => {
    if (draft.segment(sid)!.speedLimitKmh === limit) return;
    const e = draft.edit(sid);
    if (limit === undefined) delete e.speedLimitKmh;
    else e.speedLimitKmh = limit;
  };
  for (const p of chain.pieces) {
    if (p.u0 < -U_EPS) continue;
    if (p.u0 > end - LENGTH_SLACK) break;
    const a = p.u0;
    const b = p.u0 + p.length;
    const cuts: number[] = [];
    if (!p.seg.auxLanes) {
      for (const o of original) {
        if (o.u0 <= a + LENGTH_SLACK || o.u0 >= b - LENGTH_SLACK) continue;
        const u = Math.max(outOfGore(o.u0), (cuts[cuts.length - 1] ?? a) + MIN_SEGMENT_LENGTH);
        if (b - u >= MIN_SEGMENT_LENGTH) cuts.push(u);
      }
    }
    if (!cuts.length) {
      setLimit(p.seg.id, limitAt(a + U_EPS));
      continue;
    }
    const { pieces } = draft.split(p.seg.id, cuts.map((u) => u - a));
    pieces.forEach((sid, i) => setLimit(sid, limitAt((i === 0 ? a : cuts[i - 1]!) + U_EPS)));
  }
  return draft.changeset();
}

/**
 * 三角区所在的主线臂离接缝太近、放不下三角区时，把分合流点附近（GORE_SEAM_WINDOW 以内）的接缝合掉再试一次。
 * 匝道离主线不够远时合接缝没有用，提示改匝道线形。
 */
function planWithGoreSeams(
  base: PlanBase,
  req: RampRequest,
  nearCs: CrossSection,
  transition: Transition | null,
  steps: SpeedStepPlan | null,
  warnings: string[],
): OncePlan {
  const mark = warnings.length;
  try {
    return planOnce(base, req, nearCs, transition, steps, warnings);
  } catch (e) {
    if (e instanceof PlanError && e.message === GORE_RAMP_TOO_CLOSE) {
      throw new PlanError(`${GORE_RAMP_TOO_CLOSE}（匝道在${req.kind === 'exit' ? '分流点下游' : '合流点上游'}贴着主线走了一段；加一个中间点让匝道早点离开主线）`);
    }
    if (!(e instanceof PlanError) || e.message !== GORE_MAIN_TOO_SHORT) throw e;
    const chain = walkChain(base, req.segmentId);
    const u = req.s;
    const exit = req.kind === 'exit';
    const near = chain.nodes
      .filter((n) => n.kind === 'continuation' && (exit ? n.u > u && n.u <= u + GORE_SEAM_WINDOW : n.u < u && n.u >= u - GORE_SEAM_WINDOW))
      .sort((a, b) => Math.abs(a.u - u) - Math.abs(b.u - u))
      .map((n) => n.id);
    // 由近到远逐个多合一个接缝；合成的曲线与原来有偏差（双幅路两幅贴合时会被重叠检查挡下），都不行时报原来的问题
    for (let k = 1; k <= near.length; k++) {
      warnings.length = mark;
      try {
        return planOnce(base, req, nearCs, transition, steps, warnings, near.slice(0, k));
      } catch (e2) {
        if (!(e2 instanceof PlanError)) throw e2;
      }
    }
    warnings.length = mark;
    // 匝道贴着主线一直走到接缝时也走到这里（先用完的是主线臂），两种改法都写上
    if (near.length) {
      throw new PlanError(
        `${GORE_MAIN_TOO_SHORT}（三角区跨过了主线上的接缝：匝道在${exit ? '分流点下游' : '合流点上游'}贴着主线走时，加一个中间点让匝道早点离开主线；否则把${exit ? '分流点往上游' : '合流点往下游'}挪一点）`,
      );
    }
    // 三角区在分流点下游、合流点上游的主线臂上：写明那一侧到主线下一个节点有多长
    const side = chain.nodes.filter((n) => (exit ? n.u > u + U_EPS : n.u < u - U_EPS)).map((n) => Math.abs(n.u - u));
    const room = side.length ? Math.min(...side) : 0;
    const point = exit ? '分流点下游' : '合流点上游';
    throw new PlanError(`${GORE_MAIN_TOO_SHORT}（${point}到主线下一个节点只有 ${fmt(room, 0)} m；匝道越短、离开主线越缓，三角区越长）`);
  }
}

function planOnce(
  base: PlanBase,
  req: RampRequest,
  nearCs: CrossSection,
  transition: Transition | null,
  steps: SpeedStepPlan | null,
  warnings: string[],
  /** 另外要合掉的主线接缝（三角区所在的主线臂太短、跨过了接缝时重试用）。 */
  extraSeams: readonly NodeId[] = [],
): OncePlan {
  const st = siteStage(base, req, nearCs, extraSeams);
  const { exit, chain, lengths, through } = st;
  warnings.push(...st.warnings);
  const rampLanes = laneInfos(nearCs).filter((l) => isMotorUse(l.use));
  const { draft, nodeId, auxSegmentIds } = mainDraft(base, st);

  // ---- 匝道 ----
  const auxSide = exit ? auxSegmentIds[auxSegmentIds.length - 1]! : auxSegmentIds[0]!;
  const sideBez = draft.bezier(auxSide);
  const T = normalize(bezierDerivative(sideBez, exit ? 1 : 0));
  const profile = segmentProfile(base, draft.segment(auxSide)!);
  // 匝道最左车道对齐附加车道里最左的一条：右侧是第一条附加车道，左侧附加车道从内到外向左排，是最后一条
  const auxLeftmost = Math.min(...profile.lanes.slice(profile.firstAuxLane).map((l) => l.offset));
  const shift = auxLeftmost - rampLanes[0]!.offset;
  const P = draft.position(nodeId);
  const zN = draft.node(nodeId).elevation;
  const endP = addScaled(P, rightNormal(T), shift);

  // 远端
  const far = resolveFar(base, draft, req.far, req.farElevation, new Set(chain.pieces.map((p) => p.seg.id)));
  const F = far.position;
  const hw = Math.max(totalWidth(nearCs), transition ? totalWidth(transition.far) : 0) / 2;
  const designCs = transition ? transition.far : nearCs;
  const code = rampCodeOf(base, [req.segmentId, ...targetSegments(base, req.far), ...(req.codeRoads ?? [])]);
  // 匝道中心线按绘制顺序（从分合流点往远端）一笔一笔生成（rampPath.ts），再换成行车顺序：入口整串反过来
  const path = rampPath({
    start: endP,
    direction: exit ? T : scale(T, -1),
    elevation: zN,
    strokes: req.strokes ?? [{ type: 'curve', control: req.control ?? null }],
    far: { position: F, elevation: far.elevation },
    farDirection: farAlignDirection(base, far.nodeId, exit),
    firstHandle: (handle) => tangentControlPoint(P, T, shift, handle, exit ? 'start' : 'end'),
    exit,
  });
  if (!path.ok) throw new PlanError(path.error);
  const waterSpeed = req.designSpeedKmh ?? designCs.speedLimitKmh;
  const water = req.water ? waterAdjustedPath(base.ground, path.pieces, hw, req.water, zN, far.elevation, waterSpeed, req.kind, code) : null;
  if (water && !water.ok) throw new PlanError(water.error);
  const pathPieces = water ? water.pieces : path.pieces;
  const waterApplied = water?.applied ?? false;
  const pieces = drivingPieces(pathPieces, exit);
  const curves = pieces.map((p) => buildSampledCurve(p.bez));
  for (const curve of curves) {
    if (curve.maxCurvature > 0 && 1 / curve.maxCurvature < hw + MIN_RADIUS_MARGIN) {
      throw new PlanError(`匝道弯道半径太小（${fmt(1 / curve.maxCurvature)} m，至少 ${fmt(hw + MIN_RADIUS_MARGIN)} m）`);
    }
  }
  // 线形数据与规范对照（M5-P65）：只警告、不拦，原有"半径 < 半路宽 + 2 m"是错误，范围比这只严不宽。多段时按整条匝道算
  const shape = rampShapeOf(curves, pieces, req.designSpeedKmh ?? designCs.speedLimitKmh, req.kind, req.junctionLanes === 'double' && rampLanes.length >= 2 ? 'double' : 'single', code);
  warnings.push(...rampLineWarnings({ radius: shape.minRadius, grade: shape.grade, grades: shape.grades, speedKmh: shape.speedKmh, kind: req.kind, code }));

  // 双车道匝道近主线一端换单车道：过渡节点按绘制顺序（离分合流点的弧长）找位置，再换到行车顺序
  if (transition && transition.at > shape.length - MIN_SEGMENT_LENGTH) {
    throw new PlanError(`匝道太短，放不下双车道与单车道的过渡（离${exit ? '分流' : '合流'}点至少 ${fmt(transition.at + (exit ? RAMP_WIDENING_TAPER : 0) + MIN_SEGMENT_LENGTH)} m）`);
  }
  const n = pieces.length;
  const drawLengths = pathPieces.map((_, k) => curves[exit ? k : n - 1 - k]!.length);
  const need = transition ? transitionNeed(nearCs, transition.far) : 0;
  const spot = transition ? transitionSpot(drawLengths, transition.at, need) : null;
  if (spot && 'fallback' in spot && n > 1) {
    // 一段的匝道放不下时由规划检查报出（与旧版相同）；多段时直接说明要多长、不分段的一笔
    throw new PlanError(
      `双车道匝道近主线一端换单车道，要在离${exit ? '分流' : '合流'}点 ${fmt(transition!.at, 0)} m 以外有一段至少 ${fmt(need, 0)} m 不分段的匝道放车道数过渡；把那一笔画长一些（圆弧每 45° 分一段），或出入口改用双车道`,
    );
  }
  // 行车顺序：splitAt 是要切开的段和段内弧长，jointAt 是过渡节点所在的段间节点（parts 里它之前的段数）
  let splitAt: { piece: number; local: number } | null = null;
  let jointAt = -1;
  if (spot && 'joint' in spot) jointAt = exit ? spot.joint : n - spot.joint;
  else if (spot) {
    const piece = exit ? spot.piece : n - 1 - spot.piece;
    splitAt = { piece, local: exit ? spot.local : curves[piece]!.length - spot.local };
  }
  let parts: RampPart[] = [];
  /** 过渡节点在 parts 里的位置（它之前的段数）。 */
  let transitionAt = -1;
  pieces.forEach((p, i) => {
    if (i === jointAt) transitionAt = parts.length;
    if (!transition || !splitAt || splitAt.piece !== i) {
      parts.push({ bez: p.bez, cs: nearCs, za: p.za, zb: p.zb });
      return;
    }
    const len = curves[i]!.length;
    const local = splitAt.local;
    const [a, b] = splitBezierMulti(p.bez, [tAtLength(curves[i]!.table, local)]) as [CubicBezier, CubicBezier];
    const z = n === 1 ? zN + ((far.elevation - zN) * transition.at) / shape.length : p.za + ((p.zb - p.za) * local) / len;
    transitionAt = parts.length + 1;
    parts.push({ bez: a, cs: nearCs, za: p.za, zb: z }, { bez: b, cs: nearCs, za: z, zb: p.zb });
  });
  if (transition) {
    // 出口：过渡节点之后（远端一侧）换双车道；入口：过渡节点之前换双车道
    parts.forEach((p, i) => {
      if (exit ? i >= transitionAt : i < transitionAt) parts[i] = { ...p, cs: transition.far };
    });
  }
  if (steps) parts = splitForSpeedSteps(parts, steps, exit);
  // 贴地：主线贴地或在地面上，远端和中间点在地面上时，中间节点落在地面上，各段写 profile
  const hug = !waterApplied && rampHugsTerrain(base, req.segmentId, { position: P, elevation: zN }, { target: req.far, position: F, elevation: far.elevation }, (req.strokes ?? []).flatMap((st) => (st.end ? [st.end] : [])));
  const joints = parts.slice(1).map((p) => draft.newNode(p.bez.p0, hug ? base.ground.heightAt(p.bez.p0.x, p.bez.p0.y) : p.za));
  const rampSegmentIds: SegmentId[] = [];
  const nodes = [exit ? nodeId : far.nodeId, ...joints, exit ? far.nodeId : nodeId];
  parts.forEach((p, i) => {
    const id = draft.nextSeg++;
    const sh = i === 0 && exit ? { startShift: shift } : i === parts.length - 1 && !exit ? { endShift: shift } : {};
    const kmh = p.speed ?? req.designSpeedKmh;
    const speed = kmh !== undefined && kmh !== p.cs.speedLimitKmh ? { speedLimitKmh: kmh } : {};
    draft.addSegment({ id, start: nodes[i]!, end: nodes[i + 1]!, c1: p.bez.p1, c2: p.bez.p2, crossSectionId: p.cs.id, ...sh, ...speed, ...(hug ? { profile: 'terrain' as const } : {}) });
    rampSegmentIds.push(id);
  });
  const drafted = draft.changeset();

  // ---- 贯通：合掉范围内的接缝，以及另一个匝道的变速车道伸出范围、去掉附加车道的那部分的接缝 ----
  // 合掉后两种修的顺序得到同样的路段划分。合成的曲线与原来有偏差（最多 MERGE_TOLERANCE），双幅路上可能被重叠检查挡下：
  // 这时不合接缝（满宽的附加车道照样跨过延续节点贯通）
  const candidates: { changeset: Changeset; auxSegmentIds: SegmentId[] }[] = [];
  if (through) {
    const seams = laneSeams(st);
    if (seams.length) {
      const m = mergeSeams(new OverlayView(base, drafted), seams, draft.nextSeg);
      if (!isEmptyChangeset(m)) {
        const changeset = combineChangesets(drafted, m);
        const gone = new Set(m.segments.removed.map((x) => x.id));
        const view = new OverlayView(base, changeset);
        const merged = m.segments.added.map((x) => x.id).filter((id) => view.getSegment(id)?.auxLanes);
        const ids = [...auxSegmentIds.filter((id) => !gone.has(id)), ...merged].sort((x, y) => orderOnChain(view, x, y));
        candidates.push({ changeset, auxSegmentIds: ids });
      }
    }
  }
  candidates.push({ changeset: drafted, auxSegmentIds });
  let firstError: unknown = null;
  for (const c of candidates) {
    const mark = warnings.length;
    try {
      checkRamp(base, c.changeset, st, nodeId, rampSegmentIds, warnings);
      const laneChange = st.basic?.kind ?? null;
      return { changeset: c.changeset, nodeId, rampSegmentIds, farNodeId: far.nodeId, auxSegmentIds: c.auxSegmentIds, through: !!through, laneChange, length: lengths.span, shape };
    } catch (e) {
      if (!(e instanceof PlanError)) throw e;
      warnings.length = mark;
      firstError ??= e;
    }
  }
  throw firstError;
}

/** 匝道的线形数据（M5-P65）：curves、pieces 按行车顺序，多段时按整条匝道算，纵坡逐段对照。 */
export function rampShapeOf(
  curves: readonly SampledCurve[],
  pieces: readonly { bez: CubicBezier; za: number; zb: number }[],
  speedKmh: number,
  kind: RampKind,
  junctionLanes: JunctionLanes,
  code: RampCode,
): RampShape {
  let totalLength = 0;
  let turn = 0;
  let maxK = 0;
  curves.forEach((c, i) => {
    totalLength += c.length;
    turn += turningAngle(c);
    maxK = Math.max(maxK, c.maxCurvature);
    if (i > 0) turn += Math.abs(signedAngle(bezierTangent(curves[i - 1]!.bezier, 1), bezierTangent(c.bezier, 0)));
  });
  const grades = pieces.map((p, i) => ((p.zb - p.za) / Math.max(curves[i]!.length, 1e-9)) * 100);
  const limit = rampMaxGrade(speedKmh, kind, code);
  const ratio = (g: number) => Math.abs(g) / (g >= 0 ? limit.up : limit.down);
  const worst = grades.reduce((a, g) => (ratio(g) > ratio(a) ? g : a), grades[0] ?? 0);
  return {
    length: totalLength,
    turnDeg: (turn * 180) / Math.PI,
    minRadius: maxK > 1e-9 ? 1 / maxK : null,
    grades,
    grade: worst,
    speedKmh,
    code,
    junctionLanes,
    radiusSpans: rampRadiusSpans(
      pieces.map((p) => ({ bezier: p.bez, z0: p.za, z1: p.zb })),
      rampCurveRadius(speedKmh, code),
    ),
  };
}

/**
 * 车道数过渡节点要的较宽一侧长度：匝道加宽渐变段（出口）或车道缩减渐变段（入口）取大，加上可用长度的余量
 * （docs/modules/ramp-geometry.md"可用长度和放不下时的提示"）。
 */
function transitionNeed(near: CrossSection, wide: CrossSection): number {
  const taper = Math.max(RAMP_WIDENING_TAPER, narrowingTaperLength(wide.speedLimitKmh, totalWidth(wide) - totalWidth(near)));
  return taper + CUTBACK_FREE_END_MARGIN + 0.5;
}

/**
 * 车道数过渡节点的位置（绘制顺序，lengths 是各段长度）：离分合流点不近于 at，离段的起点不近于最短路段长，
 * 较宽一侧（远端一侧）到下一个节点不短于 need；切在段内时是 { piece, local }，落在段间节点上时是 { joint }
 * （joint 段之前的节点）。都不满足时退回 at 所在的段（离段的起点不近于最短路段长），标 fallback。
 */
function transitionSpot(lengths: readonly number[], at: number, need: number): { piece: number; local: number; fallback?: true } | { joint: number } {
  let start = 0;
  let fallback: { piece: number; local: number; fallback: true } | null = null;
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i]!;
    const end = start + len;
    if (end > at) {
      if (at <= start && i > 0) {
        if (len >= need) return { joint: i };
      } else {
        const local = Math.max(at - start, MIN_SEGMENT_LENGTH);
        fallback ??= { piece: i, local, fallback: true };
        if (len - local >= need) return { piece: i, local };
      }
    }
    start = end;
  }
  return fallback ?? { piece: lengths.length - 1, local: Math.max(0, lengths[lengths.length - 1]! - MIN_SEGMENT_LENGTH), fallback: true };
}

/** 规划结果的校验：规划基座的通用检查、匝道数据规则、分合流节点形状、三角区与远端路口和已有匝道的关系；加上间距警告。 */
function checkRamp(base: PlanBase, changeset: Changeset, st: SiteStage, nodeId: NodeId, rampSegmentIds: readonly SegmentId[], warnings: string[]): void {
  const { exit, uN, runs, gores, through, first, last } = st;
  const errors: string[] = [];
  checkPlannedChange(base, changeset, [...rampSegmentIds], errors, warnings);
  if (errors.length) throw new PlanError(errors[0]!);
  const view = new OverlayView(base, changeset);
  const touchedSegs = [...changeset.segments.added, ...changeset.segments.modified.map((m) => m.after)].map((s) => s.id);
  const touchedNodes = [...changeset.nodes.added, ...changeset.nodes.modified.map((m) => m.after)].map((n) => n.id);
  const problems = rampProblems(view, touchedSegs, touchedNodes);
  if (problems.length) throw new PlanError(`匝道接不上主线：${problems[0]}`);
  const layout = computeJunctionLayout(view, nodeId);
  if (!layout || layout.kind !== (exit ? 'diverge' : 'merge') || !layout.gore) throw new PlanError(layout?.problem ?? '匝道与主线的形状做不出分合流点');
  // 切开父匝道接主线的一段后，那里的三角区仍要放得下（选点阶段已按 rampClip 挡住，这里兜底）
  for (const nid of touchedNodes) {
    if (nid !== nodeId && rampJunction(view, nid) && !computeJunctionLayout(view, nid)?.gore) throw new PlanError('离已有匝道的三角区太近，切开后那里放不下三角区');
  }
  // 匝道远端路口的退让不能伸进三角区（匝道很短时）
  const nearRamp = exit ? rampSegmentIds[0]! : rampSegmentIds[rampSegmentIds.length - 1]!;
  const farOfNear = exit ? view.getSegment(nearRamp)!.end : view.getSegment(nearRamp)!.start;
  const farLayout = computeJunctionLayout(view, farOfNear);
  const farArm = farLayout ? farLayout.arms.findIndex((a) => a.segmentId === nearRamp && a.end === (exit ? 'end' : 'start')) : -1;
  const farCut = farArm >= 0 ? farLayout!.cuts[farArm]!.cutback : 0;
  const nearLen = view.getCurve(nearRamp)!.length;
  if (layout.gore.rampClip + farCut + MIN_SEGMENT_LENGTH > nearLen) throw new PlanError('匝道太短：远端路口与三角区挤在一起');
  // 新三角区不能盖住别的匝道和附加车道（贯通的那条变速车道伸出范围的部分已经去掉）
  const g = exit ? { u0: uN, u1: uN + layout.gore.mainClip } : { u0: uN - layout.gore.mainClip, u1: uN };
  // 三角区之间还要算上各自鼻端后的路肩过渡段（goreReach）
  const side = st.left ? 'left' : 'right';
  const reach = goreReach(layout, layout.gore.mainArm, layout.gore.mainClip, side);
  const gr = exit ? { u0: uN, u1: uN + reach } : { u0: uN - reach, u1: uN };
  const overlaps = (a: { u0: number; u1: number }, b: { u0: number; u1: number }) => a.u1 > b.u0 + U_EPS && a.u0 < b.u1 - U_EPS;
  const pure = gores.filter((o) => overlaps(o, gr));
  const wide = goreIntervals(base, st.chain, side).filter((o) => overlaps(o, g));
  if (pure.length || wide.length) {
    // 往离开已有三角区的方向挪：已有三角区在上游就往下游挪
    const all = [...pure.map((o) => ({ o, me: gr })), ...wide.map((o) => ({ o, me: g }))];
    const down = all.every(({ o, me }) => o.u0 + o.u1 < me.u0 + me.u1);
    const up = all.every(({ o, me }) => o.u0 + o.u1 > me.u0 + me.u1);
    const move = down ? Math.max(...all.map(({ o, me }) => o.u1 - me.u0)) : up ? Math.max(...all.map(({ o, me }) => me.u1 - o.u0)) : null;
    const hint = move === null ? '' : `，${exit ? '分流点' : '合流点'}往${down ? '下游' : '上游'}挪 ${fmt(Math.ceil(move), 0)} m 以上`;
    throw new PlanError(`三角区与已有匝道的三角区（含鼻端后的路肩过渡段）重叠${hint}`);
  }
  for (const r of runs) {
    if (through && r === through) continue;
    if (r.u1 > g.u0 + U_EPS && r.u0 < g.u1 - U_EPS) throw new PlanError('三角区盖住了已有的附加车道');
  }
  if (g.u1 > last.u0 + last.length || g.u0 < first.u0) {
    const room = exit ? last.u0 + last.length - uN : uN - first.u0;
    throw new PlanError(`三角区沿主线要 ${fmt(layout.gore.mainClip, 0)} m，${exit ? '分流点下游到主线尽头' : '合流点上游到主线起点'}只有 ${fmt(room, 0)} m`);
  }

  const balance = laneBalanceProblem(view, nodeId);
  if (balance) warnings.push(balance);
  warnings.push(...rampSpacingWarnings(view, nodeId));
  warnings.push(...laneReductionWarnings(view, nodeId));
  warnings.push(...speedStepWarnings(view, nodeId));
  warnings.push(...mainRadiusWarnings(view, nodeId));
}

/** 双车道匝道近主线一端换单车道：过渡节点离分合流点的距离和较宽一侧的横断面。 */
interface Transition {
  readonly at: number;
  readonly far: CrossSection;
}

/** 匝道的一段（行车顺序），za、zb 是两端高程；speed 是逐级限速段的限速。 */
interface RampPart {
  readonly bez: CubicBezier;
  readonly cs: CrossSection;
  readonly za: number;
  readonly zb: number;
  readonly speed?: number;
}

/** 逐级限速（M5-P160）：cuts[k] 是第 k 档终点离分合流节点的匝道弧长（升序），levels[k] 是这一档的限速。 */
interface SpeedStepPlan {
  readonly cuts: readonly number[];
  readonly levels: readonly number[];
  /** 放不下全部档位时的警告。 */
  readonly dropped: string | null;
}

/**
 * 出口主线与匝道限速差超过 30 km/h 时的逐级限速段（GB 5768.5-2017 第 6.13 条）：第一档从分流节点起、到鼻端之后一档长度处，
 * 之后各档首尾相接。匝道放不下时从低档往上去掉（档位终点之后至少留 SPEED_STEP_REST 按设计速度行驶）；双车道匝道的
 * 车道数过渡节点和较宽一侧的渐变段里不切，落在那里的档位终点挪到过渡节点上。不需要或一档都放不下时返回 null。
 */
function speedStepPlan(
  base: PlanBase,
  req: RampRequest,
  plan: OncePlan,
  transition: (Transition & { readonly near: CrossSection }) | null,
  rampKmh: number,
): SpeedStepPlan | null {
  // 入口不设：车在加速车道上本来就要加速到主线速度，逐级限速只用来引导出口减速。入口匝道合流点一侧设高一档时，
  // 左侧入口让主线后车急刹的次数明显增加（入口场景 8 个种子从 0 次变成 5 次）
  if (req.kind !== 'exit') return null;
  const view = new OverlayView(base, plan.changeset);
  const j = rampJunction(view, plan.nodeId)!;
  const main = view.getSegment(j.upstream)!;
  // 匝道之间的分合流不是主线和匝道，不设
  if (isRampClass(view, main)) return null;
  const mainKmh = speedOf(view, main);
  const all = speedSteps(mainKmh, rampKmh);
  if (!all.length) return null;
  const nose = computeJunctionLayout(view, plan.nodeId)!.gore!.rampClip;
  const ends: number[] = [];
  let c = nose;
  all.forEach((v, k) => {
    c += speedStepLength(v, all[k + 1] ?? rampKmh);
    ends.push(c);
  });
  const room = plan.shape.length - SPEED_STEP_REST;
  let kept = ends.findIndex((e) => e > room);
  if (kept < 0) kept = ends.length;
  let cuts = ends.slice(0, kept);
  if (transition) {
    // 过渡节点前 MIN_SEGMENT_LENGTH 到较宽一侧渐变段末端之间的档位终点挪到过渡节点上，同一处只留高的一档
    const hi = transition.at + transitionNeed(transition.near, transition.far);
    cuts = cuts.map((x) => (x > transition.at - MIN_SEGMENT_LENGTH && x < hi ? transition.at : x));
    while (cuts.length > 1 && cuts[cuts.length - 1] === cuts[cuts.length - 2]) cuts.pop();
    kept = cuts.length;
  }
  // 一档都放不下时由 speedStepWarnings 提示（匝道近主线一段与主线限速差超过 30 km/h）
  if (!kept) return null;
  const levels = all.slice(0, kept);
  const dropped =
    kept === all.length ? null : `匝道太短，逐级限速只设了 ${levels.join('、')} km/h（主线 ${mainKmh} km/h、匝道 ${rampKmh} km/h，GB 5768.5-2017 第 6.13 条）`;
  return { cuts, levels, dropped };
}

/**
 * 按逐级限速切开匝道各段：档位终点离分合流节点的弧长换成行车顺序的位置（出口从头量，入口从尾量），离已有段端点不到
 * MIN_SEGMENT_LENGTH 的就落在那个端点上；高程沿段内弧长线性插值。各段按中点所在的档位取限速。
 */
function splitForSpeedSteps(parts: readonly RampPart[], steps: SpeedStepPlan, exit: boolean): RampPart[] {
  const curves = parts.map((p) => buildSampledCurve(p.bez));
  const total = curves.reduce((a, c) => a + c.length, 0);
  const pos = steps.cuts.map((d) => (exit ? d : total - d));
  const out: RampPart[] = [];
  let u0 = 0;
  parts.forEach((p, i) => {
    const len = curves[i]!.length;
    const inner = pos.filter((x) => x > u0 + MIN_SEGMENT_LENGTH && x < u0 + len - MIN_SEGMENT_LENGTH).map((x) => x - u0).sort((a, b) => a - b);
    const pcs = inner.length ? splitBezierMulti(p.bez, inner.map((s) => tAtLength(curves[i]!.table, s))) : [p.bez];
    const at = [0, ...inner, len];
    pcs.forEach((bez, k) => {
      const z = (s: number) => p.za + ((p.zb - p.za) * s) / len;
      out.push({ bez, cs: p.cs, za: z(at[k]!), zb: z(at[k + 1]!), ...levelAt(u0 + (at[k]! + at[k + 1]!) / 2) });
    });
    u0 += len;
  });
  function levelAt(u: number): { speed?: number } {
    const d = exit ? u : total - u;
    const k = steps.cuts.findIndex((c) => d < c);
    return k >= 0 ? { speed: steps.levels[k]! } : {};
  }
  return out;
}

/** 解析匝道远端：已有节点、在已有路段上切出的节点或空地新节点。exclude 是远端不能接的路段（同一条主线）。 */
export function resolveFar(
  base: PlanBase,
  draft: Draft,
  t: SnapTarget,
  farElevation: number,
  exclude: ReadonlySet<SegmentId>,
): { nodeId: NodeId; position: Vec2; elevation: number } {
  const onChain = exclude;
  if (t.kind === 'node') {
    const n = base.getNode(t.nodeId);
    if (!n) throw new PlanError('匝道远端吸附的节点不存在');
    if (n.segments.some((s) => onChain.has(s))) throw new PlanError('匝道远端不能接在同一条主线上');
    return { nodeId: n.id, position: n.position, elevation: n.elevation };
  }
  if (t.kind === 'segment') {
    const seg = base.getSegment(t.segmentId);
    const c = base.getCurve(t.segmentId);
    if (!seg || !c) throw new PlanError('匝道远端吸附的路段不存在');
    if (onChain.has(seg.id)) throw new PlanError('匝道远端不能接在同一条主线上');
    const s = lengthAtT(c.table, Math.min(1, Math.max(0, t.t)));
    const dEnd = Math.min(s, c.length - s);
    if (dEnd <= NODE_REUSE_DISTANCE) {
      const n = base.getNode(s <= c.length - s ? seg.start : seg.end)!;
      return { nodeId: n.id, position: n.position, elevation: n.elevation };
    }
    if (dEnd < MIN_SEGMENT_LENGTH) throw new PlanError(`匝道远端离已有节点太近（${fmt(dEnd)} m，至少 ${MIN_SEGMENT_LENGTH} m）`);
    const res = draft.split(seg.id, [s]);
    const nid = res.nodes[0]!;
    return { nodeId: nid, position: draft.position(nid), elevation: draft.node(nid).elevation };
  }
  if (!Number.isFinite(t.position.x) || !Number.isFinite(t.position.y)) throw new PlanError('匝道远端坐标无效');
  if (!Number.isFinite(farElevation) || heightAboveGround(base, t.position, farElevation) < MIN_HEIGHT_ABOVE_GROUND - GROUND_TOLERANCE) {
    throw new PlanError(tooDeepMessage('匝道远端'));
  }
  const nid = draft.newNode(t.position, farElevation);
  return { nodeId: nid, position: t.position, elevation: farElevation };
}

/**
 * 远端接已有匝道的端头（只连着这一条匝道路段，车流接得上：出口接从这里驶出的匝道，入口接驶入这里的匝道）时，
 * 到达远端后接着走的方向（绘制方向）：最后一笔曲线的终点切向与它一致，两条匝道在端头处不折。其余情况 null。
 * 只对匝道端头这样做：接普通路的端头保持旧的形状，已有场景和示例城市的结果不变。
 */
export function farAlignDirection(base: PlanBase, farId: NodeId, exit: boolean): Vec2 | null {
  const n = base.getNode(farId);
  if (!n || n.segments.length !== 1) return null;
  const seg = base.getSegment(n.segments[0]!);
  const curve = seg ? base.getCurve(seg.id) : undefined;
  if (!seg || !curve || base.getCrossSection(seg.crossSectionId)?.roadClass !== 'ramp' || seg.start === seg.end) return null;
  if (exit && seg.start === farId) return bezierTangent(curve.bezier, 0);
  if (!exit && seg.end === farId) return scale(bezierTangent(curve.bezier, 1), -1);
  return null;
}
