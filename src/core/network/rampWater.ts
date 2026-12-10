import { type CubicBezier, splitBezierMulti, tAtLength } from '../math/bezier';
import { type SampledCurve, buildSampledCurve } from '../math/curve';
import type { Ground } from '../ground';
import { type RampCode, rampMaxGrade } from './alignment';
import { type ProfilePoint, crossingProfile } from './crossingProfile';
import { crossingDesign } from './crossingRoad';
import type { RampPathPiece } from './rampPath';
import type { RampKind } from './rampTypes';
import { mergeCurves, waterCrossingConstraints } from './waterCrossing';
import { MIN_SEGMENT_LENGTH } from './rules';

// 匝道过水快捷方式：沿匝道中心线求水段，按水段求纵断面（坡度、竖曲线都按匝道规范），
// 在变坡点把线形切开，各段高程取纵断面。与普通路的桥 / 隧道按钮（crossingRoad.ts）同一个包络算法。

export type RampWaterResult =
  | {
      readonly ok: true;
      /** 不过水时原样返回，applied 为 false。 */
      readonly pieces: readonly RampPathPiece[];
      readonly applied: boolean;
    }
  | { readonly ok: false; readonly error: string };

interface SolvedWater {
  readonly L: number;
  readonly curves: readonly SampledCurve[];
  readonly profile: { readonly points: readonly ProfilePoint[]; readonly at: (s: number) => number };
}

/** 匝道按水段求纵断面：桥（上跨）或隧道（下穿），坡度取匝道最大纵坡。 */
export function waterAdjustedPath(
  ground: Ground,
  pieces: readonly RampPathPiece[],
  halfWidth: number,
  water: 'bridge' | 'tunnel',
  startElevation: number,
  endElevation: number,
  speedKmh: number,
  rampKind: RampKind,
  code: RampCode,
): RampWaterResult {
  const solved = solveWater(ground, pieces, halfWidth, water, startElevation, endElevation, speedKmh, rampKind, code);
  if (!solved.ok) return solved;
  if (solved.water === null) return { ok: true, pieces, applied: false };
  const { curves, profile } = solved.water;
  const cuts = keepCuts(curves.map((c) => c.length), profile.points.map((p) => p.s).slice(1, -1));
  const out: RampPathPiece[] = [];
  let acc = 0;
  for (let k = 0; k < pieces.length; k++) {
    const piece = pieces[k]!;
    const curve = curves[k]!;
    const inside = cuts.filter((s) => s > acc + 1e-6 && s < acc + curve.length - 1e-6);
    const parts = splitBezierMulti(piece.bezier, inside.map((s) => tAtLength(curve.table, s - acc)));
    let from = acc;
    parts.forEach((bezier: CubicBezier, i: number) => {
      const to = i === parts.length - 1 ? acc + curve.length : inside[i]!;
      out.push({ bezier, z0: profile.at(from), z1: profile.at(to), stroke: piece.stroke });
      from = to;
    });
    acc += curve.length;
  }
  if (out.length > 0) {
    out[0] = { ...out[0]!, z0: startElevation };
    out[out.length - 1] = { ...out[out.length - 1]!, z1: endElevation };
  }
  return { ok: true, pieces: out, applied: true };
}

/** 整条线的过水纵断面在弧长 s 处的高程；不过水时返回 null。连接匝道用它取中点高程。 */
export function waterProfileAt(
  ground: Ground,
  pieces: readonly RampPathPiece[],
  halfWidth: number,
  water: 'bridge' | 'tunnel',
  startElevation: number,
  endElevation: number,
  speedKmh: number,
  rampKind: RampKind,
  code: RampCode,
  s: number,
): { readonly ok: true; readonly elevation: number | null } | { readonly ok: false; readonly error: string } {
  const solved = solveWater(ground, pieces, halfWidth, water, startElevation, endElevation, speedKmh, rampKind, code);
  if (!solved.ok) return solved;
  return { ok: true, elevation: solved.water ? solved.water.profile.at(s) : null };
}

/** 求水段和纵断面；water 为 null 表示不过水。 */
function solveWater(
  ground: Ground,
  pieces: readonly RampPathPiece[],
  halfWidth: number,
  water: 'bridge' | 'tunnel',
  startElevation: number,
  endElevation: number,
  speedKmh: number,
  rampKind: RampKind,
  code: RampCode,
): { readonly ok: true; readonly water: SolvedWater | null } | { readonly ok: false; readonly error: string } {
  if (pieces.length === 0) return { ok: true, water: null };
  const curves = pieces.map((p) => buildSampledCurve(p.bezier));
  const { points, stations } = mergeCurves(curves);
  const L = stations[stations.length - 1] ?? 0;
  const constraints = waterCrossingConstraints(ground, points, stations, halfWidth, water);
  if (constraints.length === 0 || L <= 0) return { ok: true, water: null };
  const kind = water === 'bridge' ? 'over' : 'under';
  const limit = rampMaxGrade(speedKmh, rampKind, code);
  // 包络两侧一上一下，取上坡、下坡限值里小的那个，两侧都不超限
  const { grade, tangent, vertexTangent } = crossingDesign(kind, true, speedKmh, undefined, Math.min(limit.up, limit.down));
  const profile = crossingProfile({
    kind,
    length: L,
    startElevation,
    endElevation,
    grade,
    tangent,
    ...(vertexTangent !== undefined ? { vertexTangent } : {}),
    constraints,
  });
  if (!profile.ok) {
    const c = constraints[profile.constraint]!;
    const where = profile.end === 'start' ? `起点（水段在 ${c.s.toFixed(0)} m 处）` : `终点（水段距终点 ${(L - c.s).toFixed(0)} m）`;
    const way = water === 'bridge' ? '桥' : '隧道';
    const dir = kind === 'under' ? '低' : '高';
    return {
      ok: false,
      error: `${way}放不下：到${where}路面还${dir}于端点 ${profile.deficit.toFixed(1)} m，按 ${(grade * 100).toFixed(1)}% 的坡度这一端至少还要延长 ${Math.ceil(profile.extraLength)} m；也可以不用这个快捷方式，改用 PageUp/PageDown 逐点定高度修`,
    };
  }
  return { ok: true, water: { L, curves, profile } };
}

/**
 * 丢掉离相邻变坡点或笔的分界太近、会切出短于最短路段的变坡点。包络是直线的取大（桥）或取小（隧道），
 * 相邻两点间按直线连仍在约束的安全一侧，坡度也在两端坡度之间。
 */
function keepCuts(lengths: readonly number[], cuts: readonly number[]): number[] {
  const bounds: number[] = [];
  let acc = 0;
  for (const len of lengths) {
    acc += len;
    bounds.push(acc);
  }
  const out: number[] = [];
  for (const s of cuts) {
    const prev = Math.max(out[out.length - 1] ?? 0, ...bounds.filter((b) => b < s - 1e-6));
    const next = bounds.find((b) => b > s + 1e-6) ?? acc;
    if (s - prev < MIN_SEGMENT_LENGTH - 1e-3 || next - s < MIN_SEGMENT_LENGTH - 1e-3) continue;
    out.push(s);
  }
  return out;
}
