import type { CubicBezier } from '../math/bezier';
import { type SampledCurve, buildSampledCurve } from '../math/curve';
import type { Ground } from '../ground';
import type { Vec2 } from '../math/types';
import { SHORE_MARGIN, clearanceAt, waterLevelOf } from '../water';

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
