import { type Changeset, combineChangesets } from '../commands/Changeset';
import { type CubicBezier, bezierDerivative, moveBezierEnd, moveBezierStart, quadraticToCubic, reverseBezier, straightBezier } from '../math/bezier';
import { buildSampledCurve } from '../math/curve';
import { insideMap } from '../mapBounds';
import type { Vec2 } from '../math/types';
import { distance, dot, normalize, rightNormal, sub } from '../math/vec';
import { buildPathLine, offsetPathLine } from '../snapping/offsetLine';
import { controlResetBy } from './controlLinkage';
import { isSingleCarriageway, laneInfos, totalWidth } from './crossSections';
import { laneLinksResetBy } from './laneLinks';
import { type SnapTarget, planAddRoad } from './operations';
import { type CrossingChoice, type CrossingMark, type CrossingMode, detectCrossingRoad, planCrossingRoad } from './crossingRoad';
import { isCombinedSectionId } from './combinedSection';
import { planParallelCombined } from './parallelCombine';
import { planParallelRamp, rampDirection } from './parallelRamp';
import { OUTSIDE_MAP_MESSAGE, type PlanBase, extendBase, toPlanBase, urbanRunWarnings } from './planBase';
import type { JunctionLanes } from './rampTypes';
import type { RoadNetwork } from './RoadNetwork';
import { AT_GRADE_MAX_DZ } from './rules';
import type { PlanBlocker } from './planBlocker';
import { canHugTerrain } from './terrainSegment';
import type { CrossSection, NodeId, SegmentId } from './types';
import { type NetworkView, OverlayView } from './view';

// 平行修路（docs/design/roads.md"绘制"的平行开关）：笔画出的线是整组中心线，2～4 条平行路各取它的偏移线（M5-P149 的 offsetPathLine），
// 逐条在"路网 + 前面各条的变更集"上规划，合成一个变更集，一次撤销撤回整组。组不记录在存档里，续画靠 findParallelGroup 按几何识别路端。

export { isSingleCarriageway };

/** 一组平行路最少、最多几条。 */
export const PARALLEL_MIN = 2;
export const PARALLEL_MAX = 4;
/** 识别一组路端时，相邻两条路红线之间允许的最大间距（米）和最小间距（负值：红线可以有这么多重叠，容误差）。 */
export const GROUP_MAX_GAP = 20;
const GROUP_MIN_GAP = -0.05;
/** 路端沿路方向的位置差、高程差、方向夹角（单位向量点积）的允许值。 */
const END_ALONG_TOL = 0.2;
const END_Z_TOL = 0.05;
const END_PARALLEL_DOT = 0.9995;
/** 找同组路端时的搜索半径（米）：整组最宽 4 条 × 单条最宽加间距。 */
const GROUP_REACH = 240;
/** 中线在笔线上（偏移的绝对值小于它）的路不算在左侧。 */
const CENTER_TOL = 1e-6;

/** 全部车道同向：单向路。 */
export function isOneWay(cs: CrossSection): boolean {
  const lanes = laneInfos(cs);
  return lanes.length > 0 && lanes.every((l) => l.direction === 'forward');
}

export interface ParallelRoadSpec {
  readonly crossSectionId: string;
  /** 中线到笔线的距离，向右为正。 */
  readonly offset: number;
  /** 行车方向与笔相反（只对单向路有意义）。 */
  readonly reversed: boolean;
  /** 起点（笔的起点那一侧）接到已有节点；不给则是空地。 */
  readonly startNode?: NodeId;
}

/**
 * 整组的布局：横断面从左到右，相邻红线间距 gap，整组关于笔线居中。
 * 单向路中线在笔线左侧的与笔反向，右侧的（含正好在笔线上的）与笔同向；双向路不反向。
 * 匝道类的路端点落在主线侧时，规划时再按主线改方向（rampDirection）。
 */
export function layoutParallel(sections: readonly CrossSection[], gap: number): { offset: number; reversed: boolean }[] {
  const total = sections.reduce((a, cs) => a + totalWidth(cs), 0) + (sections.length - 1) * gap;
  let edge = -total / 2;
  return sections.map((cs) => {
    const w = totalWidth(cs);
    const offset = edge + w / 2;
    edge += w + gap;
    return { offset, reversed: isOneWay(cs) && offset < -CENTER_TOL };
  });
}

export interface ParallelRequest {
  /** 笔线：首尾相接的三次贝塞尔。 */
  readonly pieces: readonly CubicBezier[];
  /** 从左到右。 */
  readonly roads: readonly ParallelRoadSpec[];
  /** 笔线起点、终点的高程；接已有节点的路用节点的高程。 */
  readonly startElevation: number;
  readonly endElevation: number;
  /** 匝道类的路端点落在主线侧、改修出入口时的出入口车道数（RampRequest.junctionLanes）。 */
  readonly junctionLanes?: JunctionLanes;
  /** 匝道类的路的设计速度（RampRequest.designSpeedKmh）：修成出入口时交给匝道规划，修成普通路时写成路段限速。 */
  readonly rampSpeedKmh?: number;
  /** 'terrain'：两端在地面上的普通路贴地（RoadSegment.profile），中间节点落在地面上；不给是直线。平地上不写。 */
  readonly profile?: 'terrain';
  /**
   * 过水快捷方式：每条普通平行路按自己的水段求纵断面（桥 / 隧道），各自满足净空或覆土；
   * 与已有道路的交点也按这个方向做上跨 / 下穿。匝道类的平行路按匝道纵坡求，集散车道不支持。
   */
  readonly water?: 'bridge' | 'tunnel';
  /** 逐交点的交叉方式，按笔线中心线的交点识别；给了就每条普通平行路按对应的交点做平交 / 下穿 / 上跨，没列出的平交。 */
  readonly choices?: readonly CrossingChoice[];
  /** 检测笔线交点用的横断面（笔线标签和 choices 的序号按它算）；缺省用第一条平行路的横断面。 */
  readonly penCrossSectionId?: string;
}

export interface ParallelRoadResult {
  /** 起点、终点按笔的方向：起点在笔线起点那一侧。路段按笔的方向排列（反向的路行车方向相反）。 */
  readonly startNodeId: NodeId;
  readonly endNodeId: NodeId;
  readonly segmentIds: SegmentId[];
  readonly reversed: boolean;
  /** 端点落在主线侧，修成了出口、入口或连接匝道。 */
  readonly ramp: boolean;
}

export type ParallelPlanResult =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 与请求的 roads 一一对应；平交处局部合幅时各条共用合幅段的路段。 */
      readonly roads: ParallelRoadResult[];
      readonly laneLinksReset: NodeId[];
      readonly controlReset: NodeId[];
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[]; readonly blocker?: PlanBlocker };

export interface ParallelLine {
  /** 按这条路规划的方向排列（反向的路已倒序）。 */
  readonly pieces: CubicBezier[];
  readonly reversed: boolean;
}

/** 各条路的偏移线；某条内侧折叠时返回错误文字。 */
export function parallelLines(pieces: readonly CubicBezier[], roads: readonly ParallelRoadSpec[]): ParallelLine[] | string {
  const line = buildPathLine(pieces);
  const out: ParallelLine[] = [];
  for (let i = 0; i < roads.length; i++) {
    const r = roads[i]!;
    const off = offsetPathLine(line, r.offset);
    if (!off) return `第 ${i + 1} 条平行路空间不足或转弯半径不足`;
    out.push({ pieces: r.reversed ? [...off.pieces].reverse().map(reverseBezier) : [...off.pieces], reversed: r.reversed });
  }
  return out;
}

/**
 * 规划一组平行路。读取路网（或规划基座），返回一个变更集（或错误），不修改路网。
 * 每条路各自经过 planAddRoad 的全部校验（半径三档处理、重叠、坡度等）；平行贴合的两条路按规则豁免重叠。
 * 匝道类的路端点落在主线右侧时改修出口、入口或连接匝道（planParallelRamp），经过 planRamp 的校验。
 */
export function planParallelRoads(network: RoadNetwork | PlanBase, req: ParallelRequest): ParallelPlanResult {
  const base = toPlanBase(network);
  const errors: string[] = [];
  const warnings: string[] = [];
  let blocker: PlanBlocker | undefined;
  const fail = (): ParallelPlanResult => ({ ok: false, errors: [...new Set(errors)], warnings: [...new Set(warnings)], ...(blocker ? { blocker } : {}) });
  if (req.roads.length < PARALLEL_MIN || req.roads.length > PARALLEL_MAX) {
    errors.push(`平行路要 ${PARALLEL_MIN}～${PARALLEL_MAX} 条`);
    return fail();
  }
  for (let i = 0; i < req.roads.length; i++) {
    const r = req.roads[i]!;
    if (!base.getCrossSection(r.crossSectionId)) {
      errors.push(`横断面 ${r.crossSectionId} 不存在`);
      return fail();
    }
    if (r.startNode !== undefined && !base.getNode(r.startNode)) {
      errors.push(`第 ${i + 1} 条平行路的起点节点不存在`);
      return fail();
    }
  }
  // 先按笔的方向求各条偏移线，再定方向：匝道类的路端点落在主线侧时方向由主线决定
  const raw = parallelLines(
    req.pieces,
    req.roads.map((r) => ({ ...r, reversed: false })),
  );
  if (typeof raw === 'string') {
    errors.push(raw);
    return fail();
  }
  const lines: ParallelLine[] = [];
  for (let i = 0; i < req.roads.length; i++) {
    const r = req.roads[i]!;
    let reversed = r.reversed;
    if (base.getCrossSection(r.crossSectionId)!.roadClass === 'ramp') {
      const z0 = r.startNode !== undefined ? base.getNode(r.startNode)!.elevation : req.startElevation;
      const dir = rampDirection(base, raw[i]!.pieces, r.crossSectionId, z0, req.endElevation, r.startNode !== undefined, r.reversed);
      if (typeof dir === 'string') {
        errors.push(`第 ${i + 1} 条平行路：${dir}`);
        return fail();
      }
      reversed = dir;
    }
    const pieces = raw[i]!.pieces;
    lines.push({ pieces: reversed ? [...pieces].reverse().map(reverseBezier) : pieces, reversed });
  }
  const lengths = req.pieces.map((p) => buildSampledCurve(p).length);
  const total = lengths.reduce((a, b) => a + b, 0);
  if (total < 1e-6) {
    errors.push('道路长度不足');
    return fail();
  }

  // 与已有道路平交、各条都能合幅时分段规划：交点前后合成组合路段（合并路口决策记录）。
  // 选了立体交叉的已有道路不合幅，其余平交处仍合幅；过水时各条独立求纵断面，不合并
  const penMarks = req.choices ? detectPenMarks(base, req) : [];
  const combined = req.water ? null : planParallelCombined(base, req, lines, penMarks);
  if (combined) return combined;
  const specs = req.roads;
  const planLines = lines;

  let current: PlanBase = base;
  let changeset: Changeset | null = null;
  const results: ParallelRoadResult[] = [];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i]!;
    const line = planLines[i]!;
    const startNode = spec.startNode !== undefined ? base.getNode(spec.startNode)! : null;
    // 两端都在地图外的笔段不修；一端在外的由 planAddRoad 截在边界上
    const curves = line.pieces.filter((c) => insideMap(c.p0) || insideMap(c.p3)).map((c) => ({ ...c }));
    if (curves.length === 0) {
      errors.push(OUTSIDE_MAP_MESSAGE);
      return fail();
    }
    // 接已有节点的一端：偏移线端点换成节点位置（差值只是求解误差）
    if (startNode) {
      if (line.reversed) curves[curves.length - 1] = moveBezierEnd(curves[curves.length - 1]!, startNode.position);
      else curves[0] = moveBezierStart(curves[0]!, startNode.position);
    }
    const z0 = startNode ? startNode.elevation : req.startElevation;
    const z1 = req.endElevation;
    // 规划方向的高程：笔起点 z0 → 笔终点 z1，按这条路自己各段的弧长插值；反向的路倒过来用
    const own = curves.map((c) => buildSampledCurve(c).length);
    const ownTotal = own.reduce((a, b) => a + b, 0);
    const zs = [line.reversed ? z1 : z0];
    let acc = 0;
    for (const l of own) {
      acc += l;
      const f = acc / ownTotal;
      zs.push(line.reversed ? z1 + (z0 - z1) * f : z0 + (z1 - z0) * f);
    }
    zs[zs.length - 1] = line.reversed ? z0 : z1;
    const rampCs = base.getCrossSection(spec.crossSectionId)!.roadClass === 'ramp';
    // 贴地：两端在地面上时，中间节点落在地面上，各段写 profile
    const hug = req.profile === 'terrain' && !rampCs && canHugTerrain(base.ground, [{ position: curves[0]!.p0, elevation: zs[0]! }, { position: curves[curves.length - 1]!.p3, elevation: zs[zs.length - 1]! }]);
    if (hug) for (let k = 1; k < curves.length; k++) zs[k] = base.ground.heightAt(curves[k - 1]!.p3.x, curves[k - 1]!.p3.y);
    const ramp = rampCs
      ? planParallelRamp(base, current, {
          crossSectionId: spec.crossSectionId,
          ...(req.junctionLanes ? { junctionLanes: req.junctionLanes } : {}),
          ...(req.rampSpeedKmh !== undefined ? { designSpeedKmh: req.rampSpeedKmh } : {}),
          pieces: curves,
          startElevation: zs[0]!,
          endElevation: zs[zs.length - 1]!,
          ...(startNode ? (line.reversed ? { endNodeId: startNode.id } : { startNodeId: startNode.id }) : {}),
          ...(req.water ? { water: req.water } : {}),
        })
      : null;
    if (ramp) {
      warnings.push(...ramp.warnings);
      if (!ramp.ok) {
        errors.push(...ramp.errors.map((e) => `第 ${i + 1} 条平行路：${e}`));
        return fail();
      }
      changeset = changeset ? combineChangesets(changeset, ramp.changeset) : ramp.changeset;
      current = extendBase(current, ramp.changeset);
      results.push({
        startNodeId: line.reversed ? ramp.endNodeId : ramp.startNodeId,
        endNodeId: line.reversed ? ramp.startNodeId : ramp.endNodeId,
        segmentIds: line.reversed ? [...ramp.segmentIds].reverse() : ramp.segmentIds,
        reversed: line.reversed,
        ramp: true,
      });
      continue;
    }
    const startTarget: SnapTarget = !line.reversed && startNode ? { kind: 'node', nodeId: startNode.id } : { kind: 'point', position: curves[0]!.p0 };
    const endTarget: SnapTarget = line.reversed && startNode ? { kind: 'node', nodeId: startNode.id } : { kind: 'point', position: curves[curves.length - 1]!.p3 };
    const terrain = hug ? { profile: 'terrain' as const } : {};
    const speed = rampCs && req.rampSpeedKmh !== undefined ? { speedLimitKmh: req.rampSpeedKmh } : {};
    // 笔线交点的选择按位置对应到这条偏移线的交点；偏移线的交点在当前路网上重新识别，前面道路切开了被交路也能对上
    const desired = penMarks.length > 0
      ? desiredRoadModes(base, penMarks, { start: startTarget, end: endTarget, path: curves, crossSectionId: spec.crossSectionId, startElevation: zs[0]!, endElevation: zs[zs.length - 1]!, ...terrain, ...speed })
      : [];
    const lifted = desired.some((d) => d.mode !== 'level');
    // 过水快捷方式或选了立体交叉：这条路的偏移线按纵断面求；全平交且不过水时退回逐段规划（planCrossingRoad 返回 null）
    if (req.water || lifted) {
      let choices: CrossingChoice[] | undefined;
      if (req.choices) {
        const baseReq = { start: startTarget, end: endTarget, path: curves, crossSectionId: spec.crossSectionId, startElevation: zs[0]!, endElevation: zs[zs.length - 1]!, ...terrain, ...speed, choices: [] };
        const currentMarks = detectCrossingRoad(current, baseReq)?.marks ?? [];
        choices = currentMarks.filter((m) => m.water === undefined).map((m) => ({ segmentId: m.segmentId!, index: m.index, mode: modeNear(desired, m.position) }));
      }
      const crossed = planCrossingRoad(current, {
        start: startTarget,
        end: endTarget,
        path: curves,
        crossSectionId: spec.crossSectionId,
        startElevation: zs[0]!,
        endElevation: zs[zs.length - 1]!,
        ...(choices ? { choices } : { kind: req.water === 'bridge' ? 'over' : 'under' }),
        ...(req.water ? { water: req.water } : {}),
        ...terrain,
        ...speed,
      });
      if (crossed) {
        warnings.push(...crossed.warnings);
        if (!crossed.ok) {
          errors.push(...crossed.errors.map((e) => `第 ${i + 1} 条平行路：${e}`));
          blocker = crossed.blocker;
          return fail();
        }
        changeset = changeset ? combineChangesets(changeset, crossed.changeset) : crossed.changeset;
        current = extendBase(current, crossed.changeset);
        results.push({
          startNodeId: line.reversed ? crossed.endNodeId : crossed.startNodeId,
          endNodeId: line.reversed ? crossed.startNodeId : crossed.endNodeId,
          segmentIds: line.reversed ? [...crossed.newSegmentIds].reverse() : crossed.newSegmentIds,
          reversed: line.reversed,
          ramp: false,
        });
        continue;
      }
    }
    let prev: NodeId | null = null;
    let first: NodeId | null = null;
    let ids: SegmentId[] = [];
    for (let k = 0; k < curves.length; k++) {
      const c = curves[k]!;
      const last = k === curves.length - 1;
      // 规划方向的起点：反向的路从笔终点那头开始，起点节点（笔起点侧）是它的终点
      const startTarget = prev !== null ? { kind: 'node' as const, nodeId: prev } : k === 0 && !line.reversed && startNode ? { kind: 'node' as const, nodeId: startNode.id } : { kind: 'point' as const, position: c.p0 };
      const endTarget = last && line.reversed && startNode ? { kind: 'node' as const, nodeId: startNode.id } : { kind: 'point' as const, position: c.p3 };
      const res = planAddRoad(current, {
        start: startTarget,
        end: endTarget,
        cubic: [c.p1, c.p2],
        crossSectionId: spec.crossSectionId,
        startElevation: zs[k]!,
        endElevation: zs[k + 1]!,
        mergeSeams: false,
        lineWarnings: false,
        ...(rampCs && req.rampSpeedKmh !== undefined ? { speedLimitKmh: req.rampSpeedKmh } : {}),
        ...(hug ? { profile: 'terrain' as const } : {}),
      });
      warnings.push(...res.warnings);
      if (!res.ok) {
        errors.push(...res.errors.map((e) => `第 ${i + 1} 条平行路：${e}`));
        blocker = res.blocker;
        return fail();
      }
      changeset = changeset ? combineChangesets(changeset, res.changeset) : res.changeset;
      current = extendBase(current, res.changeset);
      first ??= res.startNodeId;
      prev = res.endNodeId;
      // 高速公路接快速路时这一段的规划会切开前面几段（逐级限速过渡段），切出的各段接替原来的
    ids = ids.flatMap((id) => (current.getSegment(id) ? [id] : (res.changeset.splits?.find((x) => x.whole === id)?.pieces ?? [])));
    ids = ids.filter((id) => current.getSegment(id) && !res.newSegmentIds.includes(id));
      ids.push(...res.newSegmentIds);
    }
    results.push({
      startNodeId: line.reversed ? prev! : first!,
      endNodeId: line.reversed ? first! : prev!,
      segmentIds: line.reversed ? ids.reverse() : ids,
      reversed: line.reversed,
      ramp: false,
    });
  }
  const cs = changeset!;
  const view = new OverlayView(base, cs);
  // 线形对照按整条路给：弯道由多段曲线拼成，逐段判会把够长的弯道报成平曲线太短
  // 修成匝道的路由 planRamp 对照匝道规范，不再按城市道路对照
  for (const r of results) if (!r.ramp) warnings.push(...urbanRunWarnings(view, r.segmentIds));
  return {
    ok: true,
    changeset: cs,
    warnings: [...new Set(warnings)],
    roads: results,
    laneLinksReset: laneLinksResetBy(cs),
    controlReset: controlResetBy(cs),
  };
}

/** 笔线中心线与已有道路的交点（按 choices 取方式），序号与 RoadTool 的标签一致。 */
function detectPenMarks(base: PlanBase, req: ParallelRequest): readonly CrossingMark[] {
  const first = req.pieces[0]!;
  const last = req.pieces[req.pieces.length - 1]!;
  const crossSectionId = req.penCrossSectionId ?? req.roads[0]!.crossSectionId;
  return detectCrossingRoad(base, {
    start: { kind: 'point', position: first.p0 },
    end: { kind: 'point', position: last.p3 },
    path: req.pieces,
    crossSectionId,
    startElevation: req.startElevation,
    endElevation: req.endElevation,
    ...(req.profile ? { profile: req.profile } : {}),
    choices: req.choices ?? [],
  })?.marks ?? [];
}

interface DesiredMode {
  readonly position: Vec2;
  readonly mode: CrossingMode;
}

/** 一条偏移线在原始路网上的交点各自取哪个交叉方式：先按同一被交路段找笔线上最近的交点。 */
function desiredRoadModes(base: PlanBase, penMarks: readonly CrossingMark[], req: Parameters<typeof detectCrossingRoad>[1]): DesiredMode[] {
  const roadMarks = detectCrossingRoad(base, req)?.marks ?? [];
  return roadMarks.map((rm) => {
    let best: CrossingMode = 'level';
    let bestD = Infinity;
    for (const pm of penMarks) {
      if (pm.water !== undefined || pm.segmentId !== rm.segmentId) continue;
      const d = Math.hypot(pm.position.x - rm.position.x, pm.position.y - rm.position.y);
      if (d < bestD) {
        bestD = d;
        best = pm.mode;
      }
    }
    return { position: rm.position, mode: best };
  });
}

/** 当前路网上的交点按位置找回原始交点的选择（被交路被前面的平行路切开后仍对得上）。 */
function modeNear(desired: readonly DesiredMode[], position: Vec2): CrossingMode {
  let best: CrossingMode = 'level';
  let bestD = 3;
  for (const d of desired) {
    const dist = Math.hypot(d.position.x - position.x, d.position.y - position.y);
    if (dist < bestD) {
      bestD = dist;
      best = d.mode;
    }
  }
  return best;
}

// ---------- 识别一组平行路的路端 ----------

export interface ParallelGroupEnd {
  readonly nodeId: NodeId;
  readonly crossSectionId: string;
  /** 路端相对整组中心（笔线）的横向位置，沿 direction 看向右为正。 */
  readonly offset: number;
  /** 行车方向与续画的方向相反（路端处是这条路的起点）。 */
  readonly reversed: boolean;
}

export interface ParallelGroup {
  /** 从左到右。 */
  readonly ends: readonly ParallelGroupEnd[];
  /** 整组中心：续画时笔线从这里出发。 */
  readonly position: Vec2;
  readonly elevation: number;
  /** 续画的方向（离开已有路的方向，单位向量）。 */
  readonly direction: Vec2;
  /** 相邻红线的间距（取最小的一个）。 */
  readonly gap: number;
}

interface DeadEnd {
  readonly nodeId: NodeId;
  readonly cs: CrossSection;
  readonly position: Vec2;
  readonly elevation: number;
  /** 离开路端的方向。 */
  readonly outward: Vec2;
  /** 这一端是驶入路端（路段终点在这里）。 */
  readonly arriving: boolean;
}

function deadEnd(view: NetworkView, nid: NodeId): DeadEnd | null {
  const node = view.getNode(nid);
  if (!node || node.segments.length !== 1) return null;
  const seg = view.getSegment(node.segments[0]!)!;
  if (seg.start === seg.end) return null;
  const cs = view.getCrossSection(seg.crossSectionId)!;
  const c = view.getCurve(seg.id)!.bezier;
  const atStart = seg.start === nid;
  const d = bezierDerivative(c, atStart ? 0 : 1);
  if (Math.hypot(d.x, d.y) < 1e-9) return null;
  const inward = normalize(atStart ? d : { x: -d.x, y: -d.y });
  return { nodeId: nid, cs, position: node.position, elevation: node.elevation, outward: { x: -inward.x, y: -inward.y }, arriving: !atStart };
}

/**
 * 以断头节点 nodeId 为起点，找同一组平行路的路端：高程相同、方向一致、沿路方向位置相同、
 * 沿横向排成一串，相邻红线间距在 [0, GROUP_MAX_GAP]。识别出 2～4 条返回，否则返回 null。
 * 横向的排列和间距按实际位置算，横断面可以不同。
 */
export function findParallelGroup(network: RoadNetwork | PlanBase, nodeId: NodeId): ParallelGroup | null {
  const base = toPlanBase(network);
  const me = deadEnd(base, nodeId);
  if (!me) return null;
  // 组合路段（主辅路）的断头用单条修路笔续画
  if (isCombinedSectionId(me.cs.id)) return null;
  const right = rightNormal(me.outward);
  const box = { minX: me.position.x - GROUP_REACH, minY: me.position.y - GROUP_REACH, maxX: me.position.x + GROUP_REACH, maxY: me.position.y + GROUP_REACH };
  const seen = new Set<NodeId>();
  const found: { end: DeadEnd; lateral: number }[] = [];
  for (const sid of base.querySegments(box)) {
    const seg = base.getSegment(sid)!;
    for (const nid of [seg.start, seg.end]) {
      if (seen.has(nid)) continue;
      seen.add(nid);
      const e = nid === nodeId ? me : deadEnd(base, nid);
      if (!e) continue;
      if (Math.abs(e.elevation - me.elevation) > END_Z_TOL) continue;
      if (dot(e.outward, me.outward) < END_PARALLEL_DOT) continue;
      const rel = sub(e.position, me.position);
      if (Math.abs(dot(rel, me.outward)) > END_ALONG_TOL) continue;
      found.push({ end: e, lateral: dot(rel, right) });
    }
  }
  found.sort((a, b) => a.lateral - b.lateral || a.end.nodeId - b.end.nodeId);
  const at = found.findIndex((f) => f.end.nodeId === nodeId);
  // 从 nodeId 向两侧按间距连成一串
  const gapOf = (a: (typeof found)[number], b: (typeof found)[number]) => b.lateral - a.lateral - (totalWidth(a.end.cs) + totalWidth(b.end.cs)) / 2;
  let lo = at;
  let hi = at;
  while (lo > 0) {
    const g = gapOf(found[lo - 1]!, found[lo]!);
    if (g < GROUP_MIN_GAP || g > GROUP_MAX_GAP) break;
    lo--;
  }
  while (hi < found.length - 1) {
    const g = gapOf(found[hi]!, found[hi + 1]!);
    if (g < GROUP_MIN_GAP || g > GROUP_MAX_GAP) break;
    hi++;
  }
  const run = found.slice(lo, hi + 1);
  if (run.length < PARALLEL_MIN || run.length > PARALLEL_MAX) return null;
  let gap = Infinity;
  for (let i = 0; i + 1 < run.length; i++) gap = Math.min(gap, Math.max(0, gapOf(run[i]!, run[i + 1]!)));
  // 整组中心：最左红线与最右红线的中点
  const leftEdge = run[0]!.lateral - totalWidth(run[0]!.end.cs) / 2;
  const rightEdge = run[run.length - 1]!.lateral + totalWidth(run[run.length - 1]!.end.cs) / 2;
  const mid = (leftEdge + rightEdge) / 2;
  return {
    ends: run.map((f) => ({
      nodeId: f.end.nodeId,
      crossSectionId: f.end.cs.id,
      offset: f.lateral - mid,
      reversed: isOneWay(f.end.cs) && !f.end.arriving,
    })),
    position: { x: me.position.x + right.x * mid, y: me.position.y + right.y * mid },
    elevation: me.elevation,
    direction: me.outward,
    gap,
  };
}

/**
 * point 附近 radius 内（按整组中心算）最近的一组平行路的路端，续画用；给了 elevation 时只找高差 ≤ AT_GRADE_MAX_DZ 的。
 * 点在整组宽度内也算（路端的路面上点一下就能续画）。
 */
export function findParallelGroupNear(network: RoadNetwork | PlanBase, point: Vec2, radius: number, elevation?: number): ParallelGroup | null {
  const base = toPlanBase(network);
  const reach = radius + GROUP_REACH / 4;
  const box = { minX: point.x - reach, minY: point.y - reach, maxX: point.x + reach, maxY: point.y + reach };
  const seen = new Set<NodeId>();
  let best: ParallelGroup | null = null;
  let bestD = Infinity;
  for (const sid of base.querySegments(box)) {
    const seg = base.getSegment(sid)!;
    for (const nid of [seg.start, seg.end]) {
      if (seen.has(nid)) continue;
      seen.add(nid);
      const n = base.getNode(nid)!;
      if (n.segments.length !== 1 || (elevation !== undefined && Math.abs(n.elevation - elevation) > AT_GRADE_MAX_DZ)) continue;
      const g = findParallelGroup(base, nid);
      if (!g) continue;
      const half = Math.max(...g.ends.map((e) => Math.abs(e.offset) + totalWidth(base.getCrossSection(e.crossSectionId)!) / 2));
      const d = distance(g.position, point);
      if (d <= radius + half && d < bestD) {
        best = g;
        bestD = d;
      }
    }
  }
  return best;
}

/** 组的整组起点转成规划请求里的各条路（起点接各自的路端）。 */
export function groupRoads(group: ParallelGroup): ParallelRoadSpec[] {
  return group.ends.map((e) => ({ crossSectionId: e.crossSectionId, offset: e.offset, reversed: e.reversed, startNode: e.nodeId }));
}

// ---------- 双幅（单幅横断面两条、间距 0）的便捷调用：场景、示例城市、测试用 ----------

export interface DualCarriagewayRequest {
  readonly start: Vec2;
  readonly end: Vec2;
  /** 笔线的二次曲线控制点；不给则为直线。 */
  readonly control?: Vec2 | null;
  readonly crossSectionId: string;
  readonly startElevation: number;
  readonly endElevation: number;
  /** 从已有一组路端续画（其中任意两个断头节点）；笔线从整组中心出发，start 不用。 */
  readonly from?: readonly [NodeId, NodeId];
}

export interface CarriagewayResult {
  /** 按这一幅的行车方向。 */
  readonly startNodeId: NodeId;
  readonly endNodeId: NodeId;
  readonly segmentIds: SegmentId[];
}

export type DualCarriagewayResult =
  | (Extract<ParallelPlanResult, { ok: true }> & {
      /** 右幅与笔同向，左幅反向。 */
      readonly right: CarriagewayResult;
      readonly left: CarriagewayResult;
      /** 笔终点处新的一对端头（右幅终点、左幅起点）。 */
      readonly endPair: readonly [NodeId, NodeId];
    })
  | Extract<ParallelPlanResult, { ok: false }>;

/** 单幅快速路开平行、两条、间距 0。 */
export function planDualCarriageway(network: RoadNetwork | PlanBase, req: DualCarriagewayRequest): DualCarriagewayResult {
  const base = toPlanBase(network);
  let roads: ParallelRoadSpec[];
  let a = req.start;
  if (req.from) {
    const group = findParallelGroup(base, req.from[0]);
    if (!group || !group.ends.some((e) => e.nodeId === req.from![1])) return { ok: false, errors: ['这里不是一组平行路的路端'], warnings: [] };
    roads = groupRoads(group);
    a = group.position;
  } else {
    const cs = base.getCrossSection(req.crossSectionId);
    if (!cs) return { ok: false, errors: [`横断面 ${req.crossSectionId} 不存在`], warnings: [] };
    roads = layoutParallel([cs, cs], 0).map((l) => ({ crossSectionId: cs.id, ...l }));
  }
  const pieces = [req.control ? quadraticToCubic(a, req.control, req.end) : straightBezier(a, req.end)];
  const res = planParallelRoads(base, { pieces, roads, startElevation: req.startElevation, endElevation: req.endElevation });
  if (!res.ok) return res;
  const [l, r] = res.roads as [ParallelRoadResult, ParallelRoadResult];
  return {
    ...res,
    right: { startNodeId: r.startNodeId, endNodeId: r.endNodeId, segmentIds: r.segmentIds },
    left: { startNodeId: l.endNodeId, endNodeId: l.startNodeId, segmentIds: l.segmentIds },
    endPair: [r.endNodeId, l.endNodeId],
  };
}
