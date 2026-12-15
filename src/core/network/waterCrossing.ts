import type { CubicBezier } from '../math/bezier';
import { type SampledCurve, buildSampledCurve } from '../math/curve';
import type { Ground } from '../ground';
import type { Vec2 } from '../math/types';
import { DECK_THICKNESS } from '../geometry/constants';
import { SHORE_MARGIN, TUNNEL_BELOW_BED, clearanceAt, waterLevelOf } from '../water';
import { CROSSING_CLEARANCE } from './crossingProfile';

// 笔线过水的判断：沿笔线取点，路面带（中线和两侧路缘）里有水的连续一段是一个水段。
// 桥 / 隧道快捷按钮（crossingRoad.ts）按水段求纵断面；预览标签按水段显示水深和桥底净空。

/** 沿笔线取点的间距（米）。 */
const STEP = 2;
/** 桥 / 隧道的平段两头比水段各多出这么远（米）：离岸线 SHORE_MARGIN 之外再留一点，路面抬高或压低之后才不算地面路。 */
export const WATER_SPAN_MARGIN = SHORE_MARGIN + 3;

/** 笔线上的一段水：弧长 [s0, s1]，段内路面带上的最高水面、最低河床、最大水深，和按桥算的最大净空要求。 */
export interface WaterSpan {
  readonly s0: number;
  readonly s1: number;
  readonly maxLevel: number;
  readonly minBed: number;
  readonly maxDepth: number;
  readonly clearance: number;
}

/** 折线 points（弧长 stations）上弧长 s 处的点和单位方向。 */
function frameOn(points: readonly Vec2[], stations: readonly number[], s: number): { p: Vec2; d: Vec2 } {
  let i = 0;
  while (i + 2 < points.length && stations[i + 1]! <= s) i++;
  const a = points[i]!;
  const b = points[i + 1]!;
  const len = stations[i + 1]! - stations[i]! || 1;
  const t = Math.min(1, Math.max(0, (s - stations[i]!) / len));
  const dl = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { p: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, d: { x: (b.x - a.x) / dl, y: (b.y - a.y) / dl } };
}

/**
 * 笔线（折线 + 弧长）上路面带 ±halfWidth 内有水的各段。没有水系的地面返回空。
 * 取点间距 STEP，段的两端精度也是这个值。
 */
export function waterSpans(ground: Ground, points: readonly Vec2[], stations: readonly number[], halfWidth: number): WaterSpan[] {
  if (!ground.waterLevelAt || points.length < 2) return [];
  const L = stations[stations.length - 1]!;
  const n = Math.max(1, Math.ceil(L / STEP));
  const spans: WaterSpan[] = [];
  let cur: { s0: number; s1: number; maxLevel: number; minBed: number; maxDepth: number; clearance: number } | null = null;
  for (let k = 0; k <= n; k++) {
    const s = (L * k) / n;
    const { p, d } = frameOn(points, stations, s);
    let wet = false;
    let level = -Infinity;
    let bed = Infinity;
    let need = 0;
    for (const u of [0, -halfWidth, halfWidth]) {
      const x = p.x + d.y * u;
      const y = p.y - d.x * u;
      const w = waterLevelOf(ground, x, y);
      if (w === -Infinity) continue;
      wet = true;
      level = Math.max(level, w);
      const b = ground.heightAt(x, y);
      bed = Math.min(bed, b);
      need = Math.max(need, clearanceAt(ground, x, y));
    }
    if (!wet) {
      if (cur) spans.push(cur);
      cur = null;
      continue;
    }
    if (!cur) cur = { s0: s, s1: s, maxLevel: level, minBed: bed, maxDepth: level - bed, clearance: need };
    else {
      cur.s1 = s;
      cur.maxLevel = Math.max(cur.maxLevel, level);
      cur.minBed = Math.min(cur.minBed, bed);
      cur.maxDepth = Math.max(cur.maxDepth, level - bed);
      cur.clearance = Math.max(cur.clearance, need);
    }
  }
  if (cur) spans.push(cur);
  return spans;
}

/** 水段约束比要求的高程多留（米），避开浮点取整恰好差一点。 */
const WATER_EPS = 0.05;

/** 水段过水方式：桥（上跨）或隧道（下穿）。 */
export type WaterMode = 'bridge' | 'tunnel';

/** 一个水段的过水方式：按沿笔线从起点数的序号识别。 */
export interface WaterChoice {
  readonly index: number;
  readonly mode: WaterMode;
}

/** 逐水段选择：整笔旧方式 water、默认方式 waterDefault、逐段 waterChoices，优先级从低到高。 */
export interface WaterSelection {
  readonly water?: WaterMode;
  readonly waterDefault?: WaterMode;
  readonly waterChoices?: readonly WaterChoice[];
}

/** 请求里是否启用了过水处理（桥 / 隧道快捷方式）。 */
export function waterRequested(sel: WaterSelection): boolean {
  return sel.water !== undefined || sel.waterDefault !== undefined || sel.waterChoices !== undefined;
}

/** 沿笔线序号为 index 的水段用桥还是隧道。 */
export function waterModeAt(sel: WaterSelection, index: number): WaterMode {
  return sel.waterChoices?.find((x) => x.index === index)?.mode ?? sel.waterDefault ?? sel.water ?? 'bridge';
}

/** 一个水段按桥或隧道折成的纵断面约束（弧长、半长、被交路高程），与 crossingProfile 的约束含义相同。 */
export interface WaterCrossingConstraint {
  readonly s: number;
  readonly half: number;
  readonly elevation: number;
}

/** 一个水段的约束连同它的过水方式和沿笔线的序号（逐段切换桥 / 隧道用）。 */
export interface WaterCrossingItem extends WaterCrossingConstraint {
  readonly water: WaterMode;
  readonly index: number;
  readonly span: WaterSpan;
}

/**
 * 逐水段按 modeFor 选桥或隧道折成约束：桥取最高水面 + 净空 + 桥面厚，隧道取最深河床 − TUNNEL_BELOW_BED；
 * elevation 按 CROSSING_CLEARANCE 反推，使 crossingProfile 求出的路面正好落在要求的高程上。
 * 区间两头各多出 WATER_SPAN_MARGIN，起坡在离岸线 10 m 之内就完成；index 是水段沿笔线从起点数的序号。
 */
export function waterCrossingConstraintList(
  ground: Ground,
  points: readonly Vec2[],
  stations: readonly number[],
  halfWidth: number,
  modeFor: (index: number, span: WaterSpan) => WaterMode,
): WaterCrossingItem[] {
  return waterSpans(ground, points, stations, halfWidth).map((span, index) => {
    const water = modeFor(index, span);
    const required = water === 'bridge' ? span.maxLevel + span.clearance + DECK_THICKNESS + WATER_EPS : span.minBed - TUNNEL_BELOW_BED - WATER_EPS;
    return {
      s: (span.s0 + span.s1) / 2,
      half: (span.s1 - span.s0) / 2 + WATER_SPAN_MARGIN,
      elevation: water === 'bridge' ? required - CROSSING_CLEARANCE : required + CROSSING_CLEARANCE,
      water,
      index,
      span,
    };
  });
}

/** 各段曲线的采样拼成一条折线，弧长接成整条笔线的坐标。 */
export function mergeCurves(curves: readonly SampledCurve[]): { points: Vec2[]; stations: number[] } {
  const points: Vec2[] = [];
  const stations: number[] = [];
  let acc = 0;
  for (const c of curves) {
    for (let i = 0; i < c.points.length; i++) {
      if (i === 0 && points.length > 0) continue;
      points.push(c.points[i]!);
      stations.push(acc + c.stations[i]!);
    }
    acc += c.length;
  }
  return { points, stations };
}

/** 笔线（贝塞尔分段）上路面带 ±halfWidth 内的水段。 */
export function pathWaterSpans(ground: Ground, path: readonly CubicBezier[], halfWidth: number): WaterSpan[] {
  if (!ground.waterLevelAt) return [];
  const { points, stations } = mergeCurves(path.map((bz) => buildSampledCurve(bz)));
  return waterSpans(ground, points, stations, halfWidth);
}

/**
 * 把整条线（prior + part）的逐水段选择换算成 part 自己的水段序号。
 * 水段跨过 prior 和 part 的接缝时，两边的局部水段都对应整条线的同一个水段，按整条线上的位置取同一个选择。
 */
export function partWaterChoices(
  ground: Ground,
  prior: readonly CubicBezier[],
  part: readonly CubicBezier[],
  halfWidth: number,
  choices: readonly WaterChoice[],
): WaterChoice[] {
  if (choices.length === 0 || part.length === 0) return [];
  const priorArc = prior.reduce((sum, bz) => sum + buildSampledCurve(bz).length, 0);
  const all = pathWaterSpans(ground, [...prior, ...part], halfWidth);
  const local = pathWaterSpans(ground, part, halfWidth);
  const out: WaterChoice[] = [];
  local.forEach((span, index) => {
    const s = priorArc + (span.s0 + span.s1) / 2;
    let best = -1;
    let bestD = Infinity;
    all.forEach((g, i) => {
      const d = s < g.s0 ? g.s0 - s : s > g.s1 ? s - g.s1 : 0;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    const choice = best >= 0 ? choices.find((c) => c.index === best) : undefined;
    if (choice) out.push({ index, mode: choice.mode });
  });
  return out;
}
