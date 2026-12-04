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
import { planAddRoad } from './operations';
import { canCombineAll, combinedSectionId, isCombinedSectionId, mainOnlyParts, parseCombinedSectionId, partOffsets } from './combinedSection';
import { COMBINE_MAX_GAP } from './autoCombine';
import { planParallelCombined } from './parallelCombine';
import { planParallelRamp, rampDirection } from './parallelRamp';
import { OUTSIDE_MAP_MESSAGE, type PlanBase, extendBase, toPlanBase, urbanRunWarnings } from './planBase';
import type { JunctionLanes } from './rampTypes';
import type { RoadNetwork } from './RoadNetwork';
import { AT_GRADE_MAX_DZ } from './rules';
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
   * true：整组各自修成独立的路（平交处才局部合幅）。不给时整组能合（canCombineAll、间距 0～COMBINE_MAX_GAP、无匝道）就修成一条组合路段，
   * 从组合路段断头续画时续上整组。旧场景和旧测试的搭法传 true。
   */
  readonly separate?: boolean;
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
      /** 与请求的 roads 一一对应；整组修成一条组合路段时各项的起终点节点和路段相同，只有 reversed 按各自的行车方向。 */
      readonly roads: ParallelRoadResult[];
      readonly laneLinksReset: NodeId[];
      readonly controlReset: NodeId[];
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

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
    if (!off) return `第 ${i + 1} 条平行路（偏移 ${r.offset.toFixed(1)} m）内侧半径太小或折角太大，偏移线折叠`;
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
  const fail = (): ParallelPlanResult => ({ ok: false, errors: [...new Set(errors)], warnings: [...new Set(warnings)] });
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
    errors.push('道路太短');
    return fail();
  }

  // 整组能合：修成一条组合路段，按一条路规划
  const whole = req.separate ? null : wholeRoadSpec(base, req);
  // 与已有道路平交、各条都能合幅时分段规划：交点前后合成组合路段（合并路口决策记录）
  if (!whole) {
    const combined = planParallelCombined(base, req, lines);
    if (combined) return combined;
  }
  const specs: readonly ParallelRoadSpec[] = whole ? [whole] : req.roads;
  const planLines: readonly ParallelLine[] = whole ? [{ pieces: whole.reversed ? [...req.pieces].reverse().map(reverseBezier) : [...req.pieces], reversed: whole.reversed }] : lines;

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
        })
      : null;
    if (ramp) {
      warnings.push(...ramp.warnings);
      if (!ramp.ok) {
        errors.push(...ramp.errors.map((e) => `${whole ? '主辅路' : `第 ${i + 1} 条平行路`}：${e}`));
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
        // 一条组合路段续画时，接在断头上的那一段与原路段合成一段
        mergeSeams: !!whole && startNode !== null && (line.reversed ? last : k === 0),
        lineWarnings: false,
        ...(rampCs && req.rampSpeedKmh !== undefined ? { speedLimitKmh: req.rampSpeedKmh } : {}),
        ...(hug ? { profile: 'terrain' as const } : {}),
      });
      warnings.push(...res.warnings);
      if (!res.ok) {
        errors.push(...res.errors.map((e) => `${whole ? '主辅路' : `第 ${i + 1} 条平行路`}：${e}`));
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
    // 一条组合路段时各条路共用它，行车方向仍按各自的偏移线
    roads: whole ? lines.map((l) => ({ ...results[0]!, reversed: l.reversed })) : results,
    laneLinksReset: laneLinksResetBy(cs),
    controlReset: controlResetBy(cs),
  };
}

/**
 * 整组修成一条组合路段时这条路的规格；整组不能合、或起点接的是各自独立的路端（旧的平行路组）时返回 null，按各自独立的路修。
 * 起点接组合路段断头时沿用它的横断面，路段方向与续画方向相反时（断头是路段起点）规划方向倒过来，才能与它合成一段。
 */
function wholeRoadSpec(base: PlanBase, req: ParallelRequest): ParallelRoadSpec | null {
  const sections = req.roads.map((r) => base.getCrossSection(r.crossSectionId)!);
  if (!canCombineAll(sections)) return null;
  if (!req.pieces.every((p) => insideMap(p.p0) && insideMap(p.p3))) return null;
  const startNodes = req.roads.flatMap((r) => (r.startNode !== undefined ? [r.startNode] : []));
  if (startNodes.length > 0) {
    const nodeId = startNodes[0]!;
    if (startNodes.length !== req.roads.length || startNodes.some((id) => id !== nodeId)) return null;
    const node = base.getNode(nodeId)!;
    const seg = node.segments.length === 1 ? base.getSegment(node.segments[0]!)! : null;
    if (!seg || !isCombinedSectionId(seg.crossSectionId)) return null;
    return { crossSectionId: seg.crossSectionId, offset: 0, reversed: seg.start === nodeId, startNode: nodeId };
  }
  const widths = sections.map(totalWidth);
  const gaps: number[] = [];
  for (let i = 0; i + 1 < req.roads.length; i++) {
    const g = req.roads[i + 1]!.offset - req.roads[i]!.offset - (widths[i]! + widths[i + 1]!) / 2;
    if (g < -0.05 || g > COMBINE_MAX_GAP) return null;
    gaps.push(Math.max(0, Math.round(g * 100) / 100));
  }
  // 间距按玩家画的各路红线量；主路换成主路横断面后红线变窄，间距不变
  const parts = mainOnlyParts((id) => base.getCrossSection(id), req.roads.map((r) => ({ crossSectionId: r.crossSectionId, reversed: r.reversed })));
  return { crossSectionId: combinedSectionId(parts, gaps), offset: 0, reversed: false };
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
  if (isCombinedSectionId(me.cs.id)) return combinedEndGroup(base, me);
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

/** 组合路段断头处的整组：各幅（从左到右，面向续画方向）都接在这个断头节点上。 */
function combinedEndGroup(base: PlanBase, me: DeadEnd): ParallelGroup | null {
  const parsed = parseCombinedSectionId(me.cs.id)!;
  // 断头是路段终点时续画方向与组合路段方向相同；是起点时相反，各幅从左到右倒过来、行车方向也相反
  const forward = me.arriving;
  const parts = forward ? parsed.parts : [...parsed.parts].reverse();
  const gaps = forward ? parsed.gaps : [...parsed.gaps].reverse();
  const offsets = partOffsets((id) => base.getCrossSection(id), parsed.parts, parsed.gaps);
  const outOffsets = forward ? offsets : [...offsets].reverse().map((o) => -o);
  return {
    ends: parts.map((p, i) => ({
      nodeId: me.nodeId,
      crossSectionId: p.crossSectionId,
      offset: outOffsets[i]!,
      reversed: isOneWay(base.getCrossSection(p.crossSectionId)!) && (forward ? p.reversed : !p.reversed),
    })),
    position: me.position,
    elevation: me.elevation,
    direction: me.outward,
    gap: Math.min(...gaps),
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
    if (!group || !group.ends.some((e) => e.nodeId === req.from![1])) return { ok: false, errors: ['起点不是一组平行路的路端'], warnings: [] };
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
