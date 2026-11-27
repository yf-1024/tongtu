import type { Vec2, Vec3 } from '../math/types';
import { type CubicBezier, bezierPoint } from '../math/bezier';
import { type CurveFrame, type SampledCurve, frameAt } from '../math/curve';
import { cross, length, signedAngle, sub } from '../math/vec';
import type { Miter, Polyline3, SegmentEnd } from './types';

// 路段与路口共用的几何小工具。
// 路口端口和路段端点必须逐位相同，所以两边都只能通过这里的函数计算端点。

/** 路段一端裁剪后的位置：start 端为弧长 cutback，end 端为 长度 - cutback。 */
export function endStation(curve: SampledCurve, end: SegmentEnd, cutback: number): number {
  return end === 'start' ? cutback : curve.length - cutback;
}

export function endFrame(curve: SampledCurve, end: SegmentEnd, cutback: number): CurveFrame {
  return frameAt(curve, endStation(curve, end, cutback));
}

/** 路段坐标系下的横向点：offset 向右为正。给了 miter 时沿斜接方向偏移。 */
export function lateralPoint(frame: CurveFrame, offset: number, miter: Miter | null): Vec2 {
  const p = frame.point;
  if (miter) {
    const k = offset * miter.scale;
    return { x: p.x + miter.normal.x * k, y: p.y + miter.normal.y * k };
  }
  // 右侧法向 (t.y, -t.x)
  const t = frame.tangent;
  return { x: p.x + t.y * offset, y: p.y - t.x * offset };
}

export function polyline3(points: Vec3[]): Polyline3 {
  const lengths = new Array<number>(points.length);
  let acc = 0;
  if (points.length > 0) lengths[0] = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    acc += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    lengths[i] = acc;
  }
  return { points, lengths };
}

/**
 * 连接点 p0（出发方向 d0）与 p3（到达方向 d3）的三次贝塞尔，近似圆弧。
 * 两条方向线在前方相交时，控制点放在通向交点的线上（得到圆角）；
 * 否则（平行、背向）按弦长和转角取对称的控制点长度。
 */
export function blendCurve(p0: Vec2, d0: Vec2, p3: Vec2, d3: Vec2): CubicBezier {
  const w = sub(p3, p0);
  const chord = length(w);
  if (chord < 1e-9) return { p0, p1: p0, p2: p3, p3 };
  const phi = Math.abs(signedAngle(d0, d3));
  const denom = cross(d0, d3);
  if (Math.abs(denom) > 1e-6) {
    const a = cross(w, d3) / denom;
    const b = cross(d0, w) / denom;
    if (a > 1e-6 && b > 1e-6) {
      // 对称圆弧：控制点到端点距离 = (4/3)·tan(φ/4)·R，端点到交点距离 = tan(φ/2)·R
      const f = phi > 1e-6 ? ((4 / 3) * Math.tan(phi / 4)) / Math.tan(phi / 2) : 2 / 3;
      const h0 = Math.min(f * a, chord);
      const h3 = Math.min(f * b, chord);
      return {
        p0,
        p1: { x: p0.x + d0.x * h0, y: p0.y + d0.y * h0 },
        p2: { x: p3.x - d3.x * h3, y: p3.y - d3.y * h3 },
        p3,
      };
    }
  }
  const h = arcHandleRatio(phi) * chord;
  return {
    p0,
    p1: { x: p0.x + d0.x * h, y: p0.y + d0.y * h },
    p2: { x: p3.x - d3.x * h, y: p3.y - d3.y * h },
    p3,
  };
}

/** 端点对称时，用三次贝塞尔近似转角为 phi 的圆弧，控制点长度与弦长之比。phi→0 时为 1/3。 */
export function arcHandleRatio(phi: number): number {
  if (phi < 1e-6) return 1 / 3;
  return ((2 / 3) * Math.tan(phi / 4)) / Math.sin(phi / 2);
}

/** 控制多边形上的总转角，用来决定采样点数。 */
export function bezierTurn(c: CubicBezier): number {
  const legs = [sub(c.p1, c.p0), sub(c.p2, c.p1), sub(c.p3, c.p2)].filter((v) => length(v) > 1e-9);
  let turn = 0;
  for (let i = 1; i < legs.length; i++) turn += Math.abs(signedAngle(legs[i - 1]!, legs[i]!));
  return turn;
}

/** sampleBezier 的分段数：每 maxTurn 转角一段、每 maxSpacing 长度一段，最多 64 段。 */
export function bezierSampleCount(c: CubicBezier, maxSpacing: number, maxTurn: number): number {
  const len = length(sub(c.p1, c.p0)) + length(sub(c.p2, c.p1)) + length(sub(c.p3, c.p2));
  return Math.min(64, Math.max(1, Math.ceil(len / maxSpacing), Math.ceil(bezierTurn(c) / maxTurn)));
}

/**
 * 均匀 t 采样一条贝塞尔，含两端点（端点逐位等于 p0、p3）。
 * 点数由转角（每 maxTurn 一个）和长度（每 maxSpacing 一个）决定。
 */
export function sampleBezier(c: CubicBezier, maxSpacing: number, maxTurn: number): Vec2[] {
  const n = bezierSampleCount(c, maxSpacing, maxTurn);
  const out: Vec2[] = [c.p0];
  for (let i = 1; i < n; i++) out.push(bezierPoint(c, i / n));
  out.push(c.p3);
  return out;
}
