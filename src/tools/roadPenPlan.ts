import { type CubicBezier, straightBezier } from '../core/math/bezier';
import { buildSampledCurve } from '../core/math/curve';
import { type CrossingMark, detectCrossingRoad, withCrossingHintResult } from '../core/network/crossingRoad';
import { withMainCrossChoices } from '../core/network/mainCross';
import { type AddRoadRequest, type PlanResult, computeRoadPreview, planAddRoad } from '../core/network/operations';
import { type ParallelPlanResult, parallelLines, planParallelRoads } from '../core/network/parallelRoad';
import { canHugTerrain } from '../core/network/terrainSegment';
import { planAlongRoad } from '../core/snapping/alongRoad';
import type { PlacedPoint, SnapResult } from '../core/snapping/types';
import type { BufferGeometry } from 'three';
import type { CrossSection } from '../core/network/types';
import { segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import { curvePieces, isMainSide, isRamp, parallelOn, parallelRoads, penPieces, penWaterSpans, profileField, rampSpeedField } from './roadPenQueries';
import type { PenState } from './roadPenTypes';

/** 规划时顺带记下的交叉信息：这一笔和已有道路的每个交点（含平交）和每个水段，预览标签用。 */
export interface CrossingNotes {
  marks: readonly CrossingMark[];
}

export function request(p: PenState, s: PlacedPoint, h: SnapResult): AddRoadRequest {
  return {
    start: s.target,
    end: h.target,
    control: null,
    crossSectionId: p.settings.crossSectionId,
    startElevation: s.elevation,
    endElevation: h.elevation,
    // 吸附到宽度不同的路端时按吸到的点对齐（变宽点，M5-T12b）
    ...(s.align ? { startAlign: s.align } : {}),
    ...(h.align ? { endAlign: h.align } : {}),
    ...rampSpeedField(p),
    ...profileField(p, s, h),
  };
}

export function planAlong(p: PenState, s: PlacedPoint, h: SnapResult, path: readonly CubicBezier[]): PlanResult {
  return planAlongRoad(p.editor.network, {
    start: s.target,
    end: h.target,
    path,
    crossSectionId: p.settings.crossSectionId,
    startElevation: s.elevation,
    endElevation: h.elevation,
    ...(s.align ? { startAlign: s.align } : {}),
    ...(h.align ? { endAlign: h.align } : {}),
    ...rampSpeedField(p),
    ...profileField(p, s, h),
  });
}

/** 单幅修路的规划：沿已有道路正上方时按 alongPath 逐段规划。 */
export function planSingle(p: PenState, notes: CrossingNotes, s: PlacedPoint, h: SnapResult): PlanResult {
  if (p.curve && !p.curve.ok) return { ok: false, errors: [p.curve.error], warnings: [] };
  const net = p.editor.network;
  const path = p.alongPath ?? curvePieces(p);
  // 交叉方式检测：普通路用于求整笔纵断面，主辅路用于交点标签和主幅逐个下穿 / 上跨；都在两端没对齐、不沿已有路时做
  const crossingReq = !p.alongPath && !s.align && !h.align && !isRamp(p)
    ? {
        start: s.target,
        end: h.target,
        path: path ?? [straightBezier(s.position, h.position)],
        crossSectionId: p.settings.crossSectionId,
        startElevation: s.elevation,
        endElevation: h.elevation,
        ...(p.gradePercent !== null ? { grade: Math.abs(p.gradePercent) / 100 } : {}),
        choices: p.crossingChoices,
        ...profileField(p, s, h),
        ...rampSpeedField(p),
      }
    : null;
  if (isMainSide(p)) {
    // 整笔先按平交修（主辅路与横路成普通路口、辅路平交），选了主幅下穿 / 上跨的交点再逐个换
    const crossed = crossingReq ? detectCrossingRoad(net, crossingReq) : null;
    const marks = crossed?.marks ?? [];
    if (crossed) notes.marks = marks;
    const plan = path ? planAlong(p, s, h, path) : planAddRoad(net, request(p, s, h));
    if (!plan.ok) return crossed ? withCrossingHintResult(plan) : plan;
    if (!marks.some((m) => m.mode !== 'level')) return plan;
    return withMainCrossChoices(net, plan, marks);
  }
  // 单幅普通道路：逐个交点按选择的交叉方式、逐水段按桥 / 隧道（默认桥）求纵断面；全平交且不过水时检测结果没有规划
  if (crossingReq) {
    const crossed = detectCrossingRoad(net, {
      ...crossingReq,
      waterDefault: 'bridge',
      waterChoices: p.waterChoices,
    });
    if (crossed) {
      notes.marks = crossed.marks;
      if (crossed.planned) return crossed.planned;
    }
  }
  const hint = !p.alongPath && !isRamp(p);
  if (!path) {
    const plain = planAddRoad(net, request(p, s, h));
    return plain.ok || !hint ? plain : withCrossingHintResult(plain);
  }
  const along = planAlong(p, s, h, path);
  return along.ok || !hint ? along : withCrossingHintResult(along);
}

export function planParallel(p: PenState, notes: CrossingNotes, s: PlacedPoint, h: SnapResult): ParallelPlanResult {
  if (p.curve && !p.curve.ok) return { ok: false, errors: [p.curve.error], warnings: [] };
  const pieces = penPieces(p, s, h);
  const roads = parallelRoads(p);
  const hasRamp = roads.some((r) => p.editor.network.getCrossSection(r.crossSectionId)?.roadClass === 'ramp');
  // 交点标签按笔线中心线算；平行路里含匝道类时不标（匝道按自己的纵坡规划，不用这个选择）
  if (!hasRamp) {
    const crossed = detectCrossingRoad(p.editor.network, {
      start: s.target,
      end: h.target,
      path: pieces,
      crossSectionId: p.settings.crossSectionId,
      startElevation: s.elevation,
      endElevation: h.elevation,
      choices: p.crossingChoices,
      ...profileField(p, s, h),
    });
    if (crossed) notes.marks = crossed.marks;
  }
  return planParallelRoads(p.editor.network, {
    pieces,
    roads,
    startElevation: s.elevation,
    endElevation: h.elevation,
    junctionLanes: p.settings.junctionLanes,
    ...(p.settings.rampSpeedKmh !== null ? { rampSpeedKmh: p.settings.rampSpeedKmh } : {}),
    ...profileField(p, s, h),
    // 过水：每条平行路按自己的水段架桥（只有整组确实过水时才给，否则不挡合幅）
    ...(penWaterSpans(p, s, h).length > 0 ? { water: 'bridge' as const } : {}),
    ...(hasRamp ? {} : { choices: p.crossingChoices, penCrossSectionId: p.settings.crossSectionId }),
  });
}

/** 沿已有道路正上方的新路虚影：每段一个，高程与 planAlongRoad 相同（贴地时中间节点落在地面上）。 */
export function alongPreview(path: readonly CubicBezier[], req: Parameters<typeof computeRoadPreview>[0]) {
  const lengths = path.map((bz) => buildSampledCurve(bz).length);
  const total = lengths.reduce((a, b) => a + b, 0);
  const zs = [req.startElevation];
  let acc = 0;
  for (const l of lengths) {
    acc += l;
    zs.push(req.startElevation + ((req.endElevation - req.startElevation) * acc) / total);
  }
  zs[zs.length - 1] = req.endElevation;
  if (req.profile === 'terrain') for (let k = 1; k < path.length; k++) zs[k] = req.ground.heightAt(path[k - 1]!.p3.x, path[k - 1]!.p3.y);
  return path.map((bz, k) => computeRoadPreview({ ...req, start: bz.p0, end: bz.p3, cubic: [bz.p1, bz.p2], control: null, startElevation: zs[k]!, endElevation: zs[k + 1]! }));
}

/** 各条路的虚影：先算偏移线，折叠时没有虚影（规划会报原因）。 */
export function parallelPreview(p: PenState, s: PlacedPoint, h: SnapResult) {
  const roads = parallelRoads(p);
  const lines = parallelLines(penPieces(p, s, h), roads);
  if (typeof lines === 'string') return [];
  const net = p.editor.network;
  return lines.flatMap((line, i) => {
    const cs = net.getCrossSection(roads[i]!.crossSectionId)!;
    const [z0, z1] = line.reversed ? [h.elevation, s.elevation] : [s.elevation, h.elevation];
    // 与 planParallelRoads 相同：两端都在地面带内的普通路才写贴地，虚影照建成后的剖面画
    const first = line.pieces[0]!;
    const last = line.pieces[line.pieces.length - 1]!;
    const hug = cs.roadClass !== 'ramp' && canHugTerrain(net.ground, [{ position: first.p0, elevation: z0 }, { position: last.p3, elevation: z1 }]);
    return alongPreview(line.pieces, { start: s.position, end: h.position, control: null, crossSection: cs, startElevation: z0, endElevation: z1, ground: net.ground, speedLimitKmh: cs.speedLimitKmh, ...(hug ? { profile: 'terrain' as const } : {}) });
  });
}

/** 光标处这一笔的路面虚影；曲线求不出或退化（如控制点与端点重合）时为 null，规划会给出错误原因。 */
export function roadPreview(p: PenState, s: PlacedPoint, h: SnapResult, cs: CrossSection): { geoms: BufferGeometry[]; underground: boolean } | null {
  if (p.curve && !p.curve.ok) return null;
  const ground = p.editor.network.ground;
  const req = {
    start: s.position,
    end: h.position,
    control: null,
    crossSection: cs,
    startElevation: s.elevation,
    endElevation: h.elevation,
    ground,
    speedLimitKmh: cs.speedLimitKmh,
    ...profileField(p, s, h),
  };
  try {
    const path = p.alongPath ?? curvePieces(p);
    const geoms = parallelOn(p) ? parallelPreview(p, s, h) : path ? alongPreview(path, req) : [computeRoadPreview(req)];
    return { geoms: geoms.map((g) => segmentOverlayGeometry(g, ground)), underground: geoms.some((g) => g.tunnel) };
  } catch {
    return null;
  }
}
