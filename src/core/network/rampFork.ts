import { rampHugsTerrain } from './rampTerrain';
import type { Vec2 } from '../math/types';
import { bezierTangent } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { addScaled, dot, rightNormal, scale, sub } from '../math/vec';
import type { Changeset } from '../commands/Changeset';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { rampLineWarnings } from './alignment';
import { rampCodeOf, targetSegments } from './rampCode';
import { isMotorUse, laneInfos, totalWidth } from './crossSections';
import { controlResetBy } from './controlLinkage';
import { laneLinksResetBy } from './laneLinks';
import type { SnapTarget } from './operations';
import { type PlanBase, checkPlannedChange, toPlanBase } from './planBase';
import { rampBranchTaper } from './rampConstants';
import { speedOf } from './segmentSpeed';
import { Draft, PlanError } from './rampDraft';
import { type RampStroke, drivingPieces, rampPath } from './rampPath';
import { farAlignDirection, rampShapeOf, resolveFar } from './rampPlan';
import { waterAdjustedPath } from './rampWater';
import { type WaterChoice, type WaterMode, waterRequested } from './waterCrossing';
import { rampProblems } from './rampRules';
import { type RampKind, type RampShape, SINGLE_LANE_RAMP } from './rampTypes';
import type { RoadNetwork } from './RoadNetwork';
import { MIN_RADIUS_MARGIN, MIN_SEGMENT_LENGTH } from './rules';
import type { NodeId, SegmentId } from './types';
import { type NetworkView, OverlayView, type ReadonlyRoadSegment, tangentControlPoint } from './view';

// 匝道分岔（M5-P133，docs/modules/ramp-data.md"匝道操作"）：在双车道匝道的断头上修两条单车道分支，
// 出口方向（主干终点是断头）是分岔，入口方向（主干起点是断头）是汇合。纯规划函数，返回变更集。

/** 分支在主干行车方向的哪一侧：左分支接主干左边的车道。 */
export type ForkSide = 'left' | 'right';

/** 能修分岔的位置：双车道匝道的断头。 */
export interface RampForkSite {
  readonly kind: RampKind;
  readonly nodeId: NodeId;
  /** 主干路段。 */
  readonly trunkId: SegmentId;
  readonly position: Vec2;
  /** 主干在断头处的行车方向（单位向量）。 */
  readonly tangent: Vec2;
  readonly elevation: number;
}

/**
 * 节点能不能做分岔点：只连着一条路段，这条路段是匝道等级、恰好 2 条同向机动车道、没有附加车道，
 * 出口要求它的终点在这里，入口要求起点在这里。
 */
export function rampForkSiteAt(network: RoadNetwork | PlanBase | NetworkView, nodeId: NodeId, kind: RampKind): RampForkSite | null {
  const node = network.getNode(nodeId);
  if (!node || node.segments.length !== 1) return null;
  const seg = network.getSegment(node.segments[0]!)!;
  if (seg.start === seg.end || seg.auxLanes) return null;
  if (kind === 'exit' ? seg.end !== nodeId : seg.start !== nodeId) return null;
  if (!isDoubleRamp(network, seg)) return null;
  const bez = network.getCurve(seg.id)!.bezier;
  return { kind, nodeId, trunkId: seg.id, position: node.position, tangent: bezierTangent(bez, kind === 'exit' ? 1 : 0), elevation: node.elevation };
}

function isDoubleRamp(view: NetworkView, seg: ReadonlyRoadSegment): boolean {
  const cs = view.getCrossSection(seg.crossSectionId);
  if (!cs || cs.roadClass !== 'ramp') return false;
  const lanes = laneInfos(cs);
  return lanes.length === 2 && lanes.every((l) => l.direction === 'forward' && isMotorUse(l.use));
}

/** 离 point 最近（radius 以内）的分岔点。 */
export function findRampForkSite(network: RoadNetwork | PlanBase, point: Vec2, radius: number, kind: RampKind): RampForkSite | null {
  const base = toPlanBase(network);
  let best: RampForkSite | null = null;
  let bestD = radius;
  const seen = new Set<NodeId>();
  for (const sid of base.querySegments({ minX: point.x - radius, minY: point.y - radius, maxX: point.x + radius, maxY: point.y + radius })) {
    const seg = base.getSegment(sid)!;
    for (const nid of [seg.start, seg.end]) {
      if (seen.has(nid)) continue;
      seen.add(nid);
      const site = rampForkSiteAt(base, nid, kind);
      if (!site) continue;
      const d = Math.hypot(site.position.x - point.x, site.position.y - point.y);
      if (d <= bestD) {
        best = site;
        bestD = d;
      }
    }
  }
  return best;
}

/** point 在主干行车方向的哪一侧。 */
export function forkSideOf(site: RampForkSite, point: Vec2): ForkSide {
  return dot(sub(point, site.position), rightNormal(site.tangent)) > 0 ? 'right' : 'left';
}

/** 分支在分岔节点上的偏移：分支车道中线对齐主干对应车道的中线（左分支接主干左边的车道）。 */
function forkShift(view: NetworkView, site: RampForkSite, side: ForkSide): number {
  const trunk = laneInfos(view.getCrossSection(view.getSegment(site.trunkId)!.crossSectionId)!);
  const branch = laneInfos(view.getCrossSection(SINGLE_LANE_RAMP)!).find((l) => isMotorUse(l.use))!;
  return trunk[side === 'left' ? 0 : trunk.length - 1]!.offset - branch.offset;
}

/** 分支第一笔的起点和绘制方向（出口沿主干行车方向，入口逆着），匝道工具画中间点、圆弧取整时从这里接着算。 */
export function forkDrawStart(network: RoadNetwork | PlanBase, site: RampForkSite, side: ForkSide): { position: Vec2; direction: Vec2; elevation: number } {
  const shift = forkShift(toPlanBase(network), site, side);
  return {
    position: addScaled(site.position, rightNormal(site.tangent), shift),
    direction: site.kind === 'exit' ? site.tangent : scale(site.tangent, -1),
    elevation: site.elevation,
  };
}

export interface RampForkBranch {
  readonly side: ForkSide;
  /** 分支远端（出口是终点、入口是起点）：已有节点、已有路段上的点或空地。 */
  readonly far: SnapTarget;
  /** 远端是空地时的高程。 */
  readonly farElevation: number;
  /** 按绘制顺序（从分岔节点往远端）的笔，与 RampRequest.strokes 相同。 */
  readonly strokes: readonly RampStroke[];
  /** 逐水段选择，含义同 RampRequest；不给时用整个请求的 waterChoices。 */
  readonly waterChoices?: readonly WaterChoice[];
}

export interface RampForkRequest {
  readonly kind: RampKind;
  /** 分岔节点：双车道匝道的断头。 */
  readonly nodeId: NodeId;
  /** 两条分支，在主干两侧。只给一条时只算形状（匝道工具画第一条时的预览），不检查分岔节点。 */
  readonly branches: readonly RampForkBranch[];
  /** 分支的设计速度（km/h，M5-P144）：不给时按单车道匝道的预设限速，给了且不同于预设时分支各段限速写成它。 */
  readonly designSpeedKmh?: number;
  /** 过水快捷方式：分支过水时按最低净空（桥）或最低覆土（隧道）定纵断面，坡度取匝道最大纵坡。 */
  readonly water?: WaterMode;
  /** 逐水段默认方式，含义同 RampRequest.waterDefault。 */
  readonly waterDefault?: WaterMode;
  readonly waterChoices?: readonly WaterChoice[];
}

export type RampForkResult =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      readonly warnings: string[];
      readonly nodeId: NodeId;
      /** 每条分支的路段（行车顺序），与 branches 同序。 */
      readonly branchSegmentIds: SegmentId[][];
      readonly farNodeIds: NodeId[];
      readonly shapes: RampShape[];
      readonly laneLinksReset: NodeId[];
      readonly controlReset: NodeId[];
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

/**
 * 规划匝道分岔：两条单车道分支（SINGLE_LANE_RAMP）从分岔节点出发（出口）或驶入分岔节点（入口），在节点上与主干相切，
 * 带端点偏移使分支车道对齐主干车道。两条一起放进一个变更集。连接部（分岔节点到鼻端）短于 JTG/T D21 表 10.4.3 时警告。
 */
export function planRampFork(network: RoadNetwork | PlanBase, req: RampForkRequest): RampForkResult {
  const base = toPlanBase(network);
  const warnings: string[] = [];
  try {
    const site = rampForkSiteAt(base, req.nodeId, req.kind);
    if (!site) throw new PlanError(`分岔点要接在双车道匝道的断头处`);
    if (req.branches.length === 2 && req.branches[0]!.side === req.branches[1]!.side) throw new PlanError('两条分支要分在主干左右两侧');
    const exit = req.kind === 'exit';
    const branchCs = base.getCrossSection(SINGLE_LANE_RAMP)!;
    const speedKmh = req.designSpeedKmh ?? branchCs.speedLimitKmh;
    const speedKey = speedKmh !== branchCs.speedLimitKmh ? { speedLimitKmh: speedKmh } : {};
    const draft = new Draft(base);
    const P = site.position;
    const T = site.tangent;
    const zN = site.elevation;
    const branchSegmentIds: SegmentId[][] = [];
    const farNodeIds: NodeId[] = [];
    const shapes: RampShape[] = [];
    for (const b of req.branches) {
      const shift = forkShift(base, site, b.side);
      const far = resolveFar(base, draft, b.far, b.farElevation, new Set([site.trunkId]));
      const code = rampCodeOf(base, [site.trunkId, ...targetSegments(base, b.far)]);
      const path = rampPath({
        start: addScaled(P, rightNormal(T), shift),
        direction: exit ? T : scale(T, -1),
        elevation: zN,
        strokes: b.strokes,
        far: { position: far.position, elevation: far.elevation },
        farDirection: farAlignDirection(base, far.nodeId, exit),
        firstHandle: (handle) => tangentControlPoint(P, T, shift, handle, exit ? 'start' : 'end'),
        exit,
      });
      if (!path.ok) throw new PlanError(path.error);
      const hw = totalWidth(branchCs) / 2;
      const selection = {
        ...(req.water !== undefined ? { water: req.water } : {}),
        ...(req.waterDefault !== undefined ? { waterDefault: req.waterDefault } : {}),
        ...((b.waterChoices ?? req.waterChoices) ? { waterChoices: b.waterChoices ?? req.waterChoices } : {}),
      };
      const water = waterRequested(selection) ? waterAdjustedPath(base.ground, path.pieces, hw, selection, zN, far.elevation, speedKmh, req.kind, code) : null;
      if (water && !water.ok) throw new PlanError(water.error);
      const pathPieces = water ? water.pieces : path.pieces;
      const waterApplied = water?.applied ?? false;
      const pieces = drivingPieces(pathPieces, exit);
      const curves = pieces.map((p) => buildSampledCurve(p.bez));
      for (const c of curves) {
        if (c.maxCurvature > 0 && 1 / c.maxCurvature < hw + MIN_RADIUS_MARGIN) {
          throw new PlanError(`分支转弯半径不足`);
        }
      }
      const shape = rampShapeOf(curves, pieces, speedKmh, req.kind, 'single', code);
      shapes.push(shape);
      warnings.push(...rampLineWarnings({ radius: shape.minRadius, grade: shape.grade, grades: shape.grades, speedKmh: shape.speedKmh, kind: req.kind, code }));
      const hug = !waterApplied && rampHugsTerrain(base, site.trunkId, { position: P, elevation: zN }, { target: b.far, position: far.position, elevation: far.elevation }, b.strokes.flatMap((st) => (st.end ? [st.end] : [])));
      const joints = pieces.slice(1).map((p) => draft.newNode(p.bez.p0, hug ? base.ground.heightAt(p.bez.p0.x, p.bez.p0.y) : p.za));
      const nodes = exit ? [req.nodeId, ...joints, far.nodeId] : [far.nodeId, ...joints, req.nodeId];
      const ids: SegmentId[] = [];
      pieces.forEach((p, i) => {
        const id = draft.nextSeg++;
        const sh = i === 0 && exit ? { startShift: shift } : i === pieces.length - 1 && !exit ? { endShift: shift } : {};
        draft.addSegment({ id, start: nodes[i]!, end: nodes[i + 1]!, c1: p.bez.p1, c2: p.bez.p2, crossSectionId: SINGLE_LANE_RAMP, ...sh, ...speedKey, ...(hug ? { profile: 'terrain' as const } : {}) });
        ids.push(id);
      });
      branchSegmentIds.push(ids);
      farNodeIds.push(far.nodeId);
    }
    const changeset = draft.changeset();
    const errors: string[] = [];
    checkPlannedChange(base, changeset, branchSegmentIds.flat(), errors, warnings);
    if (errors.length) throw new PlanError(errors[0]!);
    if (req.branches.length === 2) checkFork(base, changeset, site, branchSegmentIds, warnings);
    return {
      ok: true,
      changeset,
      warnings: [...new Set(warnings)],
      nodeId: req.nodeId,
      branchSegmentIds,
      farNodeIds,
      shapes,
      laneLinksReset: laneLinksResetBy(changeset),
      controlReset: controlResetBy(changeset),
    };
  } catch (e) {
    if (e instanceof PlanError) return { ok: false, errors: [e.message], warnings: [...new Set(warnings)] };
    throw e;
  }
}

/** 两条分支都画好后的检查：匝道数据规则、分岔节点的形状和三角区、分支近端放得下三角区；连接部长度的警告。 */
function checkFork(base: PlanBase, changeset: Changeset, site: RampForkSite, branchSegmentIds: readonly SegmentId[][], warnings: string[]): void {
  const exit = site.kind === 'exit';
  const view = new OverlayView(base, changeset);
  const touchedSegs = [...changeset.segments.added, ...changeset.segments.modified.map((m) => m.after)].map((s) => s.id);
  const touchedNodes = [...changeset.nodes.added, ...changeset.nodes.modified.map((m) => m.after)].map((n) => n.id);
  const problems = rampProblems(view, touchedSegs, touchedNodes);
  if (problems.length) throw new PlanError(`分支接不上主干：${problems[0]}`);
  const layout = computeJunctionLayout(view, site.nodeId);
  if (!layout || layout.kind !== 'ramp-fork' || !layout.gore || layout.problem) throw new PlanError(layout?.problem ?? '分支和主干的形状做不出分岔');
  const gore = layout.gore;
  // 分支近端一段要放得下三角区，远端路口的退让不能伸进三角区
  for (const ids of branchSegmentIds) {
    const near = exit ? ids[0]! : ids[ids.length - 1]!;
    const left = layout.arms[gore.mainArm]!.segmentId === near;
    const clip = left ? gore.mainClip : gore.rampClip;
    const farOfNear = exit ? view.getSegment(near)!.end : view.getSegment(near)!.start;
    const farLayout = computeJunctionLayout(view, farOfNear);
    const farArm = farLayout ? farLayout.arms.findIndex((a) => a.segmentId === near && a.end === (exit ? 'end' : 'start')) : -1;
    const farCut = farArm >= 0 ? farLayout!.cuts[farArm]!.cutback : 0;
    if (clip + farCut + MIN_SEGMENT_LENGTH > view.getCurve(near)!.length) throw new PlanError('分支长度不足，远端路口与三角区空间不足');
  }
  // 连接部：分岔节点到鼻端（两条分支上取较短的一侧），按主干限速查表 10.4.3
  const speed = speedOf(view, view.getSegment(site.trunkId)!);
  const need = rampBranchTaper(exit ? 'diverge' : 'merge', speed);
  const len = Math.min(gore.mainClip, gore.rampClip);
  if (len < need) {
    warnings.push(
      `连接部渐变段偏短，两条分支分开得缓一些`,
    );
  }
}
