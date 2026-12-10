import { type CubicBezier, straightBezier } from '../core/math/bezier';
import { buildSampledCurve } from '../core/math/curve';
import { type CrossingMark, planCrossingRoad, withCrossingHintResult } from '../core/network/crossingRoad';
import { withMainCrossings } from '../core/network/mainCross';
import { type AddRoadRequest, type PlanResult, computeRoadPreview, planAddRoad } from '../core/network/operations';
import { type ParallelPlanResult, parallelLines, planParallelRoads } from '../core/network/parallelRoad';
import { canHugTerrain } from '../core/network/terrainSegment';
import { planAlongRoad } from '../core/snapping/alongRoad';
import type { PlacedPoint, SnapResult } from '../core/snapping/types';
import type { BufferGeometry } from 'three';
import type { CrossSection } from '../core/network/types';
import { segmentOverlayGeometry } from '../render/roads/overlayGeometry';
import { curvePieces, isMainSide, isRamp, parallelOn, parallelRoads, penPieces, profileField, rampSpeedField } from './roadPenQueries';
import type { PenState } from './roadPenTypes';

/** 规划时顺带记下的交叉信息：最近一次规划里按下穿、上跨处理的交点（预览标签用），以及查过交点但没有要处理的。 */
export interface CrossingNotes {
  marks: readonly CrossingMark[];
  none: boolean;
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
  const mode = p.settings.crossing;
  if (isMainSide(p)) {
    // 交叉方式只作用于主路：整条按平交修，新成的主辅路路口做主路下穿或上跨
    const plan = path ? planAlong(p, s, h, path) : planAddRoad(net, request(p, s, h));
    if (!plan.ok || mode === 'level') return plan;
    const crossed = withMainCrossings(net, plan, mode);
    if (crossed.ok && crossed.changeset === plan.changeset) notes.none = true;
    return crossed;
  }
  const water = p.settings.waterCrossing;
  if ((mode !== 'level' || water) && !p.alongPath && !s.align && !h.align && !isRamp(p)) {
    const crossed = planCrossingRoad(net, {
      start: s.target,
      end: h.target,
      path: path ?? [straightBezier(s.position, h.position)],
      crossSectionId: p.settings.crossSectionId,
      startElevation: s.elevation,
      endElevation: h.elevation,
      ...(p.gradePercent !== null ? { grade: Math.abs(p.gradePercent) / 100 } : {}),
      kind: mode === 'level' ? 'over' : mode,
      ...(water ? { water } : {}),
      ...profileField(p, s, h),
      ...rampSpeedField(p),
    });
    if (crossed) {
      notes.marks = crossed.marks;
      return crossed;
    }
    if (mode !== 'level') notes.none = true;
  }
  const hint = mode === 'level' && !p.alongPath && !isRamp(p);
  if (!path) {
    const plain = planAddRoad(net, request(p, s, h));
    return plain.ok || !hint ? plain : withCrossingHintResult(plain);
  }
  const along = planAlong(p, s, h, path);
  return along.ok || !hint ? along : withCrossingHintResult(along);
}

export function planParallel(p: PenState, s: PlacedPoint, h: SnapResult): ParallelPlanResult {
  if (p.curve && !p.curve.ok) return { ok: false, errors: [p.curve.error], warnings: [] };
  const plan = planParallelRoads(p.editor.network, {
    pieces: penPieces(p, s, h),
    roads: parallelRoads(p),
    startElevation: s.elevation,
    endElevation: h.elevation,
    junctionLanes: p.settings.junctionLanes,
    ...(p.settings.rampSpeedKmh !== null ? { rampSpeedKmh: p.settings.rampSpeedKmh } : {}),
    ...profileField(p, s, h),
    // 过水快捷方式：每条平行路按自己的水段求纵断面
    ...(p.settings.waterCrossing ? { water: p.settings.waterCrossing } : {}),
  });
  // 交叉方式只作用于主幅：整组平交，新成的主辅路路口做主路下穿或上跨。过水时纵断面由过水快捷方式定，不再叠加
  const crossing = p.settings.crossing;
  return plan.ok && crossing !== 'level' && !p.settings.waterCrossing ? withMainCrossings(p.editor.network, plan, crossing) : plan;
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
