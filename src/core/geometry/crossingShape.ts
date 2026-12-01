import type { Vec2 } from '../math/types';
import { pointInPolygon } from '../math/polygon';
import { cross, dot, leftNormal, length, sub } from '../math/vec';
import { CROSSING_NEAR_TOLERANCE, CROSSWALK_OFFSET } from './constants';

// 一条臂的横道带形状：深度方向的采样、转角分界线截断（docs/modules/junction-markings.md"横道带"）。
// 坐标：depth 是从端口沿臂往路口里的距离，lateral 是面向路口里看向左为正的横向位置。

/** 半平面 dot(x − point, normal) ≥ 0，normal 是单位向量。 */
export interface HalfPlane {
  readonly point: Vec2;
  readonly normal: Vec2;
}

/** 轮廓沿深度方向的采样间距。 */
export const OUTLINE_STEP = 0.5;

export interface Frame {
  readonly index: number;
  readonly origin: Vec2;
  readonly inward: Vec2;
  readonly lat: Vec2;
  readonly polygon: readonly Vec2[];
  /** 多边形每条边两个端点的深度的较小、较大值（edgeDepths），依次排列。 */
  readonly depths: Float64Array;
  /** 多边形第 k 条边（poly[k] → poly[k+1]）是哪条臂的端口；不是端口的边不在里面。 */
  readonly portEdges: ReadonlyMap<number, number>;
  /** 两侧转角的分界线，和分界线另一侧那条臂的序号。 */
  readonly cuts: readonly (HalfPlane & { readonly other: number; readonly ahead: Vec2 })[];
  /** 不相邻的臂（横道带伸进它们的路口才算相交）。 */
  readonly adjacent: ReadonlySet<number>;
  readonly memo: Map<number, Range | null>;
  /** spanInside 用：深度 t 处的横线与多边形各边交点的横向位置（从小到大），和相邻两个交点之间那一段是否在多边形里（按需填）。 */
  readonly crossings: Map<number, Crossings>;
}

export interface Crossings {
  readonly us: readonly number[];
  readonly inside: (boolean | undefined)[];
}

export interface Range {
  readonly lo: number;
  readonly hi: number;
  /** 这一深度的横线碰到的是另一条臂的端口（横道带伸进了那条臂的路口），是那条臂的序号。 */
  readonly spill: number | null;
}

/**
 * 深度 t 的横线与边相交时 t 必在边两端深度之间；超出的不用算交点。余量远大于坐标的舍入误差，
 * 跳过的边原来的交点参数也必然在 [0, 1] 之外，结果与逐边计算逐位相同。
 */
const DEPTH_MARGIN = 1e-6;

/** 多边形每条边两个端点沿 inward 离 origin 的深度的较小、较大值。 */
export function edgeDepths(polygon: readonly Vec2[], origin: Vec2, inward: Vec2): Float64Array {
  const n = polygon.length;
  const out = new Float64Array(2 * n);
  const depth = (v: Vec2) => (v.x - origin.x) * inward.x + (v.y - origin.y) * inward.y;
  for (let k = 0; k < n; k++) {
    const d0 = depth(polygon[k]!);
    const d1 = depth(polygon[(k + 1) % n]!);
    out[2 * k] = Math.min(d0, d1) - DEPTH_MARGIN;
    out[2 * k + 1] = Math.max(d0, d1) + DEPTH_MARGIN;
  }
  return out;
}

export const point = (f: Frame, t: number, u: number): Vec2 => ({
  x: f.origin.x + f.inward.x * t + f.lat.x * u,
  y: f.origin.y + f.inward.y * t + f.lat.y * u,
});

/** 深度 t 处的横线在车行道多边形里的横向范围（包含端口中点所在的那一段）；那一点不在多边形里时为 null。 */
export function rangeAt(f: Frame, t: number): Range | null {
  const hit = f.memo.get(t);
  if (hit !== undefined) return hit;
  const p = point(f, t, 0);
  let r: Range | null = null;
  if (pointInPolygon(p, f.polygon)) {
    const poly = f.polygon;
    const n = poly.length;
    let lo = -Infinity;
    let hi = Infinity;
    let loEdge = -1;
    let hiEdge = -1;
    const dep = f.depths;
    for (let k = 0; k < n; k++) {
      if (t < dep[2 * k]! || t > dep[2 * k + 1]!) continue;
      if (f.portEdges.get(k) === f.index) continue;
      const a = poly[k]!;
      const e = sub(poly[(k + 1) % n]!, a);
      const den = cross(f.lat, e);
      if (Math.abs(den) < 1e-12) continue;
      const w = sub(a, p);
      const s = cross(w, f.lat) / den;
      if (s < 0 || s > 1) continue;
      const u = cross(w, e) / den;
      if (u < 0 && u > lo) {
        lo = u;
        loEdge = k;
      } else if (u >= 0 && u < hi) {
        hi = u;
        hiEdge = k;
      }
    }
    if (Number.isFinite(lo) && Number.isFinite(hi)) {
      const spill = f.portEdges.get(loEdge) ?? f.portEdges.get(hiEdge) ?? null;
      r = { lo, hi, spill };
    }
  }
  f.memo.set(t, r);
  return r;
}

/**
 * 深度 t 处横向 [a, b] 这一段是否整段在多边形里。与 rangeAt 不同，不要求这一段连着端口中点：转角路缘弧往路口里
 * 鼓出时（斜接的臂两侧），鼓包外侧的路面在横线上是另一段区间，人行横道线也要排到那里。
 */
export function spanInside(f: Frame, t: number, a: number, b: number): boolean {
  const c = crossingsAt(f, t);
  const us = c.us;
  for (let k = 0; k + 1 < us.length; k++) {
    const lo = us[k]!;
    const hi = us[k + 1]!;
    if (lo > a || hi < b) continue;
    // 同一深度、同一段区间会被每条人行横道线和二分反复查到，判断结果只取决于区间，缓存起来
    return (c.inside[k] ??= pointInPolygon(point(f, t, (lo + hi) / 2), f.polygon));
  }
  return false;
}

/** 深度 t 处的横线与多边形各边交点的横向位置，从小到大；按深度缓存（排人行横道线时每条线都在同一组深度上查）。 */
function crossingsAt(f: Frame, t: number): Crossings {
  const hit = f.crossings.get(t);
  if (hit) return hit;
  const p = point(f, t, 0);
  const poly = f.polygon;
  const n = poly.length;
  const us: number[] = [];
  const dep = f.depths;
  for (let k = 0; k < n; k++) {
    if (t < dep[2 * k]! || t > dep[2 * k + 1]!) continue;
    const q = poly[k]!;
    const e = sub(poly[(k + 1) % n]!, q);
    const den = cross(f.lat, e);
    if (Math.abs(den) < 1e-12) continue;
    const w = sub(q, p);
    const s = cross(w, f.lat) / den;
    if (s < 0 || s > 1) continue;
    us.push(cross(w, e) / den);
  }
  us.sort((x, y) => x - y);
  const c = { us, inside: [] };
  f.crossings.set(t, c);
  return c;
}

export interface Shape {
  /** 人行横道近边、远边离端口的距离。 */
  readonly near: number;
  readonly far: number;
  readonly outline: Vec2[];
  /** 横道带在某个深度上不在车行道里（形状不合理）。 */
  readonly invalid: boolean;
  /** 横道带伸进了不相邻的臂的路口：那条臂的序号。 */
  readonly spill: number | null;
  /** 转角分界线截断后人行横道近边的一端接不到路缘：截断它的分界线另一侧那条臂的序号。 */
  readonly blocked: number | null;
}

/** 多边形按半平面裁剪（Sutherland–Hodgman，对凹多边形也给出正确的面积）。 */
export function clipPolygon(poly: readonly Vec2[], h: HalfPlane): Vec2[] {
  const out: Vec2[] = [];
  const side = (p: Vec2) => dot(sub(p, h.point), h.normal);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const sa = side(a);
    const sb = side(b);
    if (sa >= 0) out.push(a);
    if (sa >= 0 !== sb >= 0) {
      const t = sa / (sa - sb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return out;
}

/**
 * 线段 a → b（宽 width 的带子）留在全部半平面里的部分，返回参数区间 [s0, s1] ⊂ [0, 1]；带子两侧边缘都要在半平面里。
 * 全部被裁掉时为 null。
 */
export function clipSegment(a: Vec2, b: Vec2, width: number, cuts: readonly HalfPlane[]): [number, number] | null {
  const d = sub(b, a);
  const len = length(d);
  if (len < 1e-12) return null;
  const h = leftNormal({ x: d.x / len, y: d.y / len });
  let s0 = 0;
  let s1 = 1;
  for (const c of cuts) {
    const f0 = dot(sub(a, c.point), c.normal) - Math.abs(dot(h, c.normal)) * (width / 2);
    const k = dot(d, c.normal);
    if (Math.abs(k) < 1e-12) {
      if (f0 < 0) return null;
      continue;
    }
    const root = -f0 / k;
    if (k > 0) s0 = Math.max(s0, root);
    else s1 = Math.min(s1, root);
  }
  return s1 > s0 ? [s0, s1] : null;
}

/** 宽 cw 的人行横道的横道带形状；cw 为 0（不画）时为 null。shift 是玩家把横道往路口里挪的距离（米）。 */
export function shapeOf(f: Frame, cw: number, shift = 0): Shape | null {
  if (cw === 0) return null;
  const near = CROSSWALK_OFFSET + shift;
  const far = near + cw;
  const steps = Math.max(1, Math.ceil((far - near) / OUTLINE_STEP));
  const left: Vec2[] = [];
  const right: Vec2[] = [];
  let invalid = false;
  let spill: number | null = null;
  for (let i = 0; i <= steps; i++) {
    const t = i === steps ? far : near + ((far - near) * i) / steps;
    const r = rangeAt(f, t);
    if (!r) {
      invalid = true;
      break;
    }
    // 伸进相邻臂的路口的部分在转角分界线另一侧，会被截掉
    if (r.spill !== null && !f.adjacent.has(r.spill)) spill ??= r.spill;
    right.push(point(f, t, r.lo));
    left.push(point(f, t, r.hi));
  }
  // 逆时针：lat 是面向路口里的左侧，右侧（lo）从近到远，左侧（hi）从远到近
  let outline = invalid ? [] : [...right, ...left.reverse()];
  for (const c of f.cuts) outline = outline.length >= 3 ? clipPolygon(outline, c) : [];
  // 截断后人行横道近边两端都要接到路缘（误差 CROSSING_NEAR_TOLERANCE），否则不能把两侧人行道连起来
  let blocked: number | null = null;
  const r0 = invalid ? null : rangeAt(f, near);
  if (r0) {
    const a = point(f, near, r0.lo);
    const b = point(f, near, r0.hi);
    const len = r0.hi - r0.lo;
    for (const c of f.cuts) {
      const s = clipSegment(a, b, 0, [c]);
      if (!s || s[0] * len > CROSSING_NEAR_TOLERANCE || (1 - s[1]) * len > CROSSING_NEAR_TOLERANCE) {
        blocked = c.other;
        break;
      }
    }
  }
  return { near, far, outline, invalid, spill, blocked };
}
