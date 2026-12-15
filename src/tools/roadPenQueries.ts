import { type CubicBezier, straightBezier } from '../core/math/bezier';
import { isCombinedSectionId, parseCombinedSectionId, partOffsets } from '../core/network/combinedSection';
import { totalWidth } from '../core/network/crossSections';
import { rampCurveRadius, urbanCurveRadius } from '../core/network/alignment';
import { rampCodeOf, targetSegments } from '../core/network/rampCode';
import { type ParallelRoadSpec, groupRoads, layoutParallel } from '../core/network/parallelRoad';
import { canHugTerrain } from '../core/network/terrainSegment';
import { type WaterSpan, pathWaterSpans } from '../core/network/waterCrossing';
import type { CrossSection } from '../core/network/types';
import type { PlacedPoint, SnapResult, SnapRole } from '../core/snapping/types';
import type { PenState } from './roadPenTypes';

/** 选了主辅路卡片（组合横断面）。 */
export function isMainSide(p: PenState): boolean {
  return isCombinedSectionId(p.settings.crossSectionId);
}

/** 选了主辅路卡片时平行开关不生效：主辅路用单条笔一笔修成。 */
export function parallelOn(p: PenState): boolean {
  return p.settings.parallel && !isMainSide(p);
}

/** 选了匝道类横断面：点的位置触发出口、入口、连接匝道、分岔（RampPen）。 */
export function isRamp(p: PenState): boolean {
  return p.editor.network.getCrossSection(p.settings.crossSectionId)?.roadClass === 'ramp';
}

/** 匝道笔接管点击：选了匝道类横断面且没开平行。开平行时匝道类路按平行路修，端点落在主线侧的那条修成出入口（planParallelRoads）。 */
export function rampPenOn(p: PenState): boolean {
  return isRamp(p) && !p.settings.parallel;
}

/** 选了曲线·自由（不管眼下能不能用）。 */
export function freeChosen(p: PenState): boolean {
  return p.settings.mode === 'curve' && p.settings.curveFree;
}

/** 自由子模式生效：选了曲线·自由，且不是匝道类横断面（平行时笔线是整组中心线，控制点定中心线）。 */
export function freeOn(p: PenState): boolean {
  return freeChosen(p) && !isRamp(p);
}

/** 线形规范按哪个限速查：主辅路按主路（组合横断面的限速取各幅最低，是辅路的）。 */
export function penSpeed(p: PenState, cs: CrossSection): number {
  const parsed = parseCombinedSectionId(cs.id);
  if (!parsed) return cs.speedLimitKmh;
  const net = p.editor.network;
  return Math.max(...parsed.parts.map((part) => net.getCrossSection(part.crossSectionId)!.speedLimitKmh));
}

/** 规范对照用的设计速度：匝道类按选的匝道设计速度，其余是横断面限速。 */
export function designSpeed(p: PenState, cs: CrossSection): number {
  return cs.roadClass === 'ramp' ? (p.settings.rampSpeedKmh ?? cs.speedLimitKmh) : cs.speedLimitKmh;
}

/** 用匝道横断面修路时匝道指标用哪本规范：按起点、终点吸附到的道路判定（rampCode.ts）。 */
export function rampCode(p: PenState, s: PlacedPoint | null, h: SnapResult | null) {
  const net = p.editor.network;
  return rampCodeOf(net, [...(s ? targetSegments(net, s.target) : []), ...(h ? targetSegments(net, h.target) : [])]);
}

/**
 * 贴地：两端在地面带内、不过水时写 terrain（匝道笔不写），平地上 planAddRoad 不写。
 * 抬高、压低（离地超过地面带）或过水时不给，纵断面按两端高程连直线；贴地校验被拒时规划层会按直线重试。
 */
export function profileField(p: PenState, s: PlacedPoint, h: SnapResult): { profile?: 'terrain' } {
  if (isRamp(p)) return {};
  // 笔线过水时自动用直线：贴地会顺着河床下去，路面落在水里
  return canHugTerrain(p.editor.network.ground, [s, h]) && penWaterSpans(p, s, h).length === 0 ? { profile: 'terrain' } : {};
}

/** 这一笔笔线上路面带里的水段（没有水系时为空）；笔下的多条路按最外侧那条的半宽算，外侧的路过水也算。 */
export function penWaterSpans(p: PenState, s: PlacedPoint, h: SnapResult): WaterSpan[] {
  const ground = p.editor.network.ground;
  if (!ground.waterLevelAt) return [];
  const net = p.editor.network;
  let half = 0;
  for (const road of penRoads(p)) {
    const cs = net.getCrossSection(road.crossSectionId);
    if (cs) half = Math.max(half, Math.abs(road.offset) + totalWidth(cs) / 2);
  }
  return pathWaterSpans(ground, penPieces(p, s, h), half);
}

/** 匝道类横断面按选的设计速度修时写进路段的限速。 */
export function rampSpeedField(p: PenState): { speedLimitKmh?: number } {
  return isRamp(p) && p.settings.rampSpeedKmh !== null ? { speedLimitKmh: p.settings.rampSpeedKmh } : {};
}

/** 整组各条路的横断面（从左到右）：null 的用主笔横断面。 */
export function parallelSectionList(p: PenState): CrossSection[] {
  const net = p.editor.network;
  const main = net.getCrossSection(p.settings.crossSectionId)!;
  return p.settings.parallelSections.map((id) => (id ? net.getCrossSection(id)! : main));
}

/** 整组总宽（米）：各条路的宽度加相邻红线间距。 */
export function parallelTotalWidth(p: PenState): number {
  const list = parallelSectionList(p);
  return list.reduce((a, cs) => a + totalWidth(cs), 0) + (list.length - 1) * p.settings.parallelGap;
}

/** 平行路的各条：从路端续画时照已有的，否则按设置布局。 */
export function parallelRoads(p: PenState): ParallelRoadSpec[] {
  if (p.startGroup) return groupRoads(p.startGroup);
  const list = parallelSectionList(p);
  return layoutParallel(list, p.settings.parallelGap).map((l, i) => ({ crossSectionId: list[i]!.id, ...l }));
}

/** 笔下的各条路和中线偏移（向右为正）：平行时是整组，主辅路是各幅，否则只有本路。 */
export function penRoads(p: PenState): { crossSectionId: string; offset: number }[] {
  if (parallelOn(p)) return parallelRoads(p);
  const parsed = parseCombinedSectionId(p.settings.crossSectionId);
  if (!parsed) return [{ crossSectionId: p.settings.crossSectionId, offset: 0 }];
  const net = p.editor.network;
  const offsets = partOffsets((id) => net.getCrossSection(id), parsed.parts, parsed.gaps);
  return parsed.parts.map((part, i) => ({ crossSectionId: part.crossSectionId, offset: offsets[i]! }));
}

/**
 * 转向内侧最苛刻的那条路：平行修路、主辅路时每条路（幅）的半径是笔线半径减去它在转向内侧的偏移（外侧为负），
 * 要求的中心线半径 = 该路一般值 + 内侧偏移，取最大的那条。其余只有本路，偏移为 0。
 * left：笔线向左转。offset 向右为正（ParallelRoadSpec.offset）。
 */
export function innerLimit(p: PenState, left: boolean): { offset: number; limit: ReturnType<typeof urbanCurveRadius> } {
  const net = p.editor.network;
  let best: { offset: number; limit: ReturnType<typeof urbanCurveRadius> } | null = null;
  for (const r of penRoads(p)) {
    const limit = urbanCurveRadius(net.getCrossSection(r.crossSectionId)!.speedLimitKmh);
    const offset = left ? -r.offset : r.offset;
    if (!best || limit.general + offset > best.limit.general + best.offset) best = { offset, limit };
  }
  return best!;
}

/** 曲线求出的贝塞尔分段；没有时为 null。 */
export function curvePieces(p: PenState): CubicBezier[] | null {
  return p.curve?.ok ? [...p.curve.cand.pieces] : null;
}

/** 笔线：沿偏移线时取偏移线的一段，曲线模式取求解的线形，否则两点间的直线。 */
export function penPieces(p: PenState, s: PlacedPoint, h: SnapResult): CubicBezier[] {
  return p.alongPath ?? curvePieces(p) ?? [straightBezier(s.position, h.position)];
}

/** 当前横断面的半径规范档位（极限值、一般值），按 R 在键入框里切换。 */
export function radiusPresets(p: PenState): { name: string; value: number }[] {
  const cs = p.editor.network.getCrossSection(p.settings.crossSectionId);
  if (!cs) return [];
  const l = cs.roadClass === 'ramp' ? rampCurveRadius(designSpeed(p, cs), rampCode(p, p.actualStart, p.hover)) : urbanCurveRadius(penSpeed(p, cs));
  return [
    { name: '极限值', value: l.limit },
    { name: '一般值', value: l.general },
  ];
}

/** 正在放哪个点：自由子模式在起点、终点之间多一个控制点。 */
export function penRole(p: PenState): SnapRole {
  if (!p.start) return 'start';
  return freeOn(p) && !p.control ? 'control' : 'end';
}
