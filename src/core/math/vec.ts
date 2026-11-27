import type { Vec2, Vec3 } from './types';

// Vec2/Vec3 的纯函数运算。全部返回新对象，不修改参数。

export function vec2(x: number, y: number): Vec2 {
  return { x, y };
}

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function withZ(p: Vec2, z: number): Vec3 {
  return { x: p.x, y: p.y, z };
}

export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scale(a: Vec2, k: number): Vec2 {
  return { x: a.x * k, y: a.y * k };
}

/** a + d * k，常用于"沿方向偏移"。 */
export function addScaled(a: Vec2, d: Vec2, k: number): Vec2 {
  return { x: a.x + d.x * k, y: a.y + d.y * k };
}

export function neg(a: Vec2): Vec2 {
  return { x: -a.x, y: -a.y };
}

export function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

/** 二维叉积（z 分量）。> 0 表示 b 在 a 的逆时针方向。 */
export function cross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

export function length(a: Vec2): number {
  return Math.hypot(a.x, a.y);
}

export function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 零向量返回 (0, 0)，由调用方决定如何处理退化情况。 */
export function normalize(a: Vec2): Vec2 {
  const len = Math.hypot(a.x, a.y);
  if (len === 0) return { x: 0, y: 0 };
  return { x: a.x / len, y: a.y / len };
}

export function lerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

/** 逆时针旋转 angle 弧度。 */
export function rotate(a: Vec2, angle: number): Vec2 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: a.x * c - a.y * s, y: a.x * s + a.y * c };
}

/** 右侧法向（右侧通行的"右"）：(d.y, -d.x)。 */
export function rightNormal(d: Vec2): Vec2 {
  return { x: d.y, y: -d.x };
}

/** 左侧法向：(-d.y, d.x)。 */
export function leftNormal(d: Vec2): Vec2 {
  return { x: -d.y, y: d.x };
}

/** 方位角，从 +x 轴逆时针，范围 (-π, π]。 */
export function angleOf(d: Vec2): number {
  return Math.atan2(d.y, d.x);
}

/** 从 a 转到 b 的有符号夹角，逆时针为正，范围 (-π, π]。 */
export function signedAngle(a: Vec2, b: Vec2): number {
  return Math.atan2(cross(a, b), dot(a, b));
}

/** 把角度规范到 [0, 2π)。 */
export function normalizeAngle(a: number): number {
  const twoPi = Math.PI * 2;
  let r = a % twoPi;
  if (r < 0) r += twoPi;
  // -0 和浮点误差会让 r 恰好等于 2π
  return r >= twoPi ? 0 : r;
}

export function equals(a: Vec2, b: Vec2, eps = 0): boolean {
  return Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 两个方向（不分正反）的夹角不超过 maxAngle（弧度，小于 90°）；有一个是零向量时为 false。 */
export function nearlyParallel(u: Vec2, w: Vec2, maxAngle: number): boolean {
  const lu = Math.hypot(u.x, u.y);
  const lw = Math.hypot(w.x, w.y);
  if (lu < 1e-9 || lw < 1e-9) return false;
  return Math.abs(u.x * w.y - u.y * w.x) / (lu * lw) <= Math.sin(maxAngle);
}
