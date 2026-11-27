import type { Polyline3 } from './types';

// 路段上的舒适车速（docs/modules/sim-graph.md"舒适车速"）：沿一条行驶路径每约 COMFORT_STEP 取一个采样点，
// 弯道按侧向加速度、上坡按超过最大纵坡的比例算出该点的舒适车速。车道图编译（每条车道边）和交通工具的选中信息（路段中心线）共用，
// 数值只有一份。车辆不会被它封顶：引擎按位置取它、提前减速（sim/engine/movement.ts）。

/** 弯道的舒适侧向加速度（m/s²），与路口连接边的转弯限速同一个值。 */
export const COMFORT_LATERAL_ACCEL = 2.5;
/** 采样间距上限（米）；边长不是整数倍时均分。 */
export const COMFORT_STEP = 10;
/** 舒适车速下限（m/s）：几何极端时不让车停死。 */
export const COMFORT_MIN_SPEED = 2.5;

/** 半径为 r（米）的弯道上的舒适车速（m/s），不低于下限。 */
export function curveComfortSpeed(radius: number): number {
  return Math.max(COMFORT_MIN_SPEED, Math.sqrt(COMFORT_LATERAL_ACCEL * radius));
}

/** 上坡坡度 grade（%）超过最大纵坡 maxGrade（%）时的舒适车速（m/s）：限速 × 最大纵坡 ÷ 实际坡度，不低于下限；不超过、下坡时返回 Infinity。 */
export function gradeComfortSpeed(limit: number, grade: number, maxGrade: number): number {
  if (grade <= maxGrade) return Infinity;
  return Math.max(COMFORT_MIN_SPEED, (limit * maxGrade) / grade);
}

/** 沿路径的采样结果：第 k 个点的弧长是 length × k ÷ (count − 1)；速度为 Infinity 表示没有限制。 */
export interface ComfortSamples {
  readonly count: number;
  readonly length: number;
  readonly curve: Float64Array;
  readonly grade: Float64Array;
}

/**
 * 沿路径算每个采样点的弯道、陡坡舒适车速。limit 是路段限速（m/s），maxGrade 是上坡最大纵坡（%）。
 * 路径沿行驶方向排列，坡度上坡为正。弯道半径取该点与前后相邻采样点三点的外接圆半径，端点沿用相邻点的值；
 * 坡度取前后相邻采样点的高差除以水平距离。长度不足两个采样点（不到 3 个点）时没有限制。
 */
export function comfortSamples(path: Polyline3, limit: number, maxGrade: number): ComfortSamples {
  const length = path.lengths[path.lengths.length - 1] ?? 0;
  const count = length > 0 ? Math.max(2, Math.ceil(length / COMFORT_STEP) + 1) : 0;
  const curve = new Float64Array(count).fill(Infinity);
  const grade = new Float64Array(count).fill(Infinity);
  if (count < 3) return { count, length, curve, grade };
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  const zs = new Float64Array(count);
  let seg = 0;
  const last = path.points.length - 1;
  for (let k = 0; k < count; k++) {
    const s = (length * k) / (count - 1);
    while (seg < last - 1 && path.lengths[seg + 1]! < s) seg++;
    const a = path.points[seg]!;
    const b = path.points[seg + 1]!;
    const span = path.lengths[seg + 1]! - path.lengths[seg]!;
    const t = span > 0 ? Math.min(1, Math.max(0, (s - path.lengths[seg]!) / span)) : 0;
    xs[k] = a.x + (b.x - a.x) * t;
    ys[k] = a.y + (b.y - a.y) * t;
    zs[k] = a.z + (b.z - a.z) * t;
  }
  for (let k = 1; k < count - 1; k++) {
    const abx = xs[k]! - xs[k - 1]!;
    const aby = ys[k]! - ys[k - 1]!;
    const bcx = xs[k + 1]! - xs[k]!;
    const bcy = ys[k + 1]! - ys[k]!;
    const cax = xs[k + 1]! - xs[k - 1]!;
    const cay = ys[k + 1]! - ys[k - 1]!;
    const cross = Math.abs(abx * bcy - aby * bcx);
    // 共线（或点重合）时没有外接圆，按直线处理
    if (cross > 1e-9) {
      const radius = (Math.hypot(abx, aby) * Math.hypot(bcx, bcy) * Math.hypot(cax, cay)) / (2 * cross);
      curve[k] = curveComfortSpeed(radius);
    }
  }
  curve[0] = curve[1]!;
  curve[count - 1] = curve[count - 2]!;
  for (let k = 0; k < count; k++) {
    const a = Math.max(0, k - 1);
    const b = Math.min(count - 1, k + 1);
    const run = Math.hypot(xs[b]! - xs[a]!, ys[b]! - ys[a]!);
    if (run > 1e-9) grade[k] = gradeComfortSpeed(limit, (100 * (zs[b]! - zs[a]!)) / run, maxGrade);
  }
  return { count, length, curve, grade };
}

/** 各采样点取弯道、陡坡中较小的舒适车速（m/s）。 */
export function combinedSpeeds(samples: ComfortSamples): Float64Array {
  const out = new Float64Array(samples.count);
  for (let k = 0; k < samples.count; k++) out[k] = Math.min(samples.curve[k]!, samples.grade[k]!);
  return out;
}

/** 路径上弯道、陡坡舒适车速的最小值（m/s）；没有限制为 Infinity。 */
export function minComfortSpeeds(samples: ComfortSamples): { readonly curve: number; readonly grade: number } {
  let curve = Infinity;
  let grade = Infinity;
  for (let k = 0; k < samples.count; k++) {
    if (samples.curve[k]! < curve) curve = samples.curve[k]!;
    if (samples.grade[k]! < grade) grade = samples.grade[k]!;
  }
  return { curve, grade };
}

/** 一段路（中心线）上低于限速的弯道、陡坡舒适车速（km/h，取整）；不低于限速为 null。车辆走的方向（directions）各算一遍，取较低的。 */
export interface ComfortSummary {
  readonly curveKmh: number | null;
  readonly gradeKmh: number | null;
}

export function summarizeComfort(path: Polyline3, limit: number, maxGrade: number, directions: { readonly forward: boolean; readonly backward: boolean }): ComfortSummary {
  const total = path.lengths[path.lengths.length - 1] ?? 0;
  const back: Polyline3 = {
    points: [...path.points].reverse(),
    lengths: [...path.lengths].reverse().map((s) => total - s),
  };
  const none = { curve: Infinity, grade: Infinity };
  const forward = directions.forward ? minComfortSpeeds(comfortSamples(path, limit, maxGrade)) : none;
  const reverse = directions.backward ? minComfortSpeeds(comfortSamples(back, limit, maxGrade)) : none;
  const kmh = (v: number): number | null => (v < limit ? Math.round(v * 3.6) : null);
  return { curveKmh: kmh(Math.min(forward.curve, reverse.curve)), gradeKmh: kmh(Math.min(forward.grade, reverse.grade)) };
}
