import type { ConnectionCrossing } from '../../core/geometry/crossingBands';
import { blendCurve, polyline3, sampleBezier } from '../../core/geometry/frames';
import type { Polyline3 } from '../../core/geometry/types';
import { cumulativeLengths, pointAtLength, polylineIntersections } from '../../core/math/polyline';
import type { Vec2, Vec3 } from '../../core/math/types';
import { normalize, sub } from '../../core/math/vec';
import { minTurnRadius } from './pathMath';

// 信号路口里自行车左转的二次过街路线（docs/modules/bikes.md"路口规则"；CJJ 152 第 4.5.8 条及条文说明）。
// 进口 A 左转去出口 X：横向进口 B 是直行驶向 X 的进口。路线先沿 A 的方向骑过路口，向右偏到 B 的非机动车道停止线前方、
// 人行横道之外的待行区，左转到 B 的行驶方向；之后沿 B → X 的直行自行车路线骑到 X。待行区在 B 的直行路线上：
// 从 B 的人行横道远边加余量起，到离 A 的直行自行车路线 TWO_STAGE_CLEARANCE 处止，A 的直行自行车从待行区前方通过。

/** 待行区前端（车头停车处）离 A 的直行自行车路线的距离（米）：车宽 0.6 m 的一半加约 1 m 的侧向余量。 */
export const TWO_STAGE_CLEARANCE = 1.5;
/** 驶入待行区的转弯半径（米）。 */
const TURN_RADIUS = 1.5;
/** 待行区起点离 B 的人行横道远边的余量（米）。 */
const CROSSWALK_MARGIN = 0.5;
/** 待行区至少能停一辆自行车：车长 1.9 m 加最小间距 0.5 m，再加停车点离待行区前端的余量 0.5 m。 */
const MIN_ZONE_LENGTH = 2.9;
/** 从进口停止线到开始转弯，沿 A 的方向至少要有这么长（米），否则向右偏的一段太急。 */
const MIN_RUN = 4;
const SAMPLE_SPACING = 0.5;
const SAMPLE_TURN = 0.15;

export interface TwoStageLeft {
  readonly path: Polyline3;
  /** 待行区前端（沿 path 的弧长）：车头停在它之前。 */
  readonly waitStop: number;
  /** 待行区起点（沿 path 的弧长）：车头停车位置不在它之前才驶入待行区。 */
  readonly zoneStart: number;
  /** 不含驶入待行区那一小段转弯的最小转弯半径（米）：车在待行区前停下，限速不按这个急弯算。 */
  readonly turnRadius: number;
}

/**
 * aStraight：A 的同一列驶向对面的直行自行车连接路径；aColumns：A 这条非机动车道各列的直行路径（含 aStraight），待行区离它们都留出余量；
 * bStraight：B 驶向 X 同一列的直行自行车连接路径；bCrossings：bStraight 穿过的人行横道。放不下待行区时为 null（仍一次左转）。
 */
export function twoStageLeft(
  aStraight: Polyline3,
  aColumns: readonly Polyline3[],
  bStraight: Polyline3,
  bCrossings: readonly ConnectionCrossing[],
): TwoStageLeft | null {
  const a2 = aStraight.points.map(flat);
  const q = bStraight.points;
  const q2 = q.map(flat);
  const cumQ = cumulativeLengths(q2);
  if (a2.length < 2 || q2.length < 2) return null;
  // B 的直行路线最先碰到的一列
  let hitS = Infinity;
  for (const col of aColumns) {
    const c2 = col.points.map(flat);
    const hit = polylineIntersections(q2, cumQ, c2, cumulativeLengths(c2)).crossings[0];
    if (hit !== undefined) hitS = Math.min(hitS, hit.sa);
  }
  if (hitS === Infinity) return null;
  // B 的人行横道：B 的直行路线最先穿过的一条
  let cross = 0;
  let firstIn = Infinity;
  for (const c of bCrossings) {
    if (c.sIn < firstIn) {
      firstIn = c.sIn;
      cross = c.sOut;
    }
  }
  const sE = cross + CROSSWALK_MARGIN + TURN_RADIUS;
  const sW = hitS - TWO_STAGE_CLEARANCE;
  if (sW - sE < MIN_ZONE_LENGTH) return null;
  const p0 = a2[0]!;
  const dA = normalize(sub(a2[1]!, a2[0]!));
  const e = pointAtLength(q2, cumQ, sE);
  const dB = normalize(e.tangent);
  // 转弯起点：E 往回（沿 B 的反方向、A 的反方向）各退一个转弯半径
  const s = { x: e.point.x - (dA.x + dB.x) * TURN_RADIUS, y: e.point.y - (dA.y + dB.y) * TURN_RADIUS };
  const run = (s.x - p0.x) * dA.x + (s.y - p0.y) * dA.y;
  if (run < MIN_RUN) return null;
  const shift = sampleBezier(blendCurve(p0, dA, s, dA), SAMPLE_SPACING, SAMPLE_TURN);
  const turn = sampleBezier(blendCurve(s, dA, e.point, dB), SAMPLE_SPACING, SAMPLE_TURN);
  const zE = zAt(q, cumQ, sE);
  const head = [...shift, ...turn.slice(1)];
  const headCum = cumulativeLengths(head);
  const headLen = headCum[headCum.length - 1]!;
  const z0 = aStraight.points[0]!.z;
  const points: Vec3[] = head.map((p, i) => ({ x: p.x, y: p.y, z: z0 + ((zE - z0) * headCum[i]!) / headLen }));
  const headCount = points.length;
  // B 的直行路线从 E 之后接上，待行区前端 W 单独放一个点
  const w = pointAtLength(q2, cumQ, sW);
  let wIndex = -1;
  for (let i = 0; i < q.length; i++) {
    if (cumQ[i]! <= sE + 1e-6) continue;
    if (wIndex < 0 && cumQ[i]! >= sW - 1e-6) {
      wIndex = points.length;
      if (cumQ[i]! > sW + 1e-6) points.push({ x: w.point.x, y: w.point.y, z: zAt(q, cumQ, sW) });
    }
    points.push(q[i]!);
  }
  const path = polyline3(points);
  return {
    path,
    waitStop: path.lengths[wIndex]!,
    zoneStart: path.lengths[headCount - 1]!,
    turnRadius: Math.min(minTurnRadius(points.slice(0, shift.length)), minTurnRadius(points.slice(headCount - 1))),
  };
}

function flat(p: Vec3): Vec2 {
  return { x: p.x, y: p.y };
}

/** 折线 p（水平弧长 cum）上水平弧长 s 处的高程。 */
function zAt(p: readonly Vec3[], cum: readonly number[], s: number): number {
  let i = 0;
  while (i < p.length - 2 && cum[i + 1]! < s) i++;
  const t = cum[i + 1]! > cum[i]! ? Math.min(1, Math.max(0, (s - cum[i]!) / (cum[i + 1]! - cum[i]!))) : 0;
  return p[i]!.z + (p[i + 1]!.z - p[i]!.z) * t;
}
