import type { Vec2, Vec3 } from '../math/types';
import { rotate } from '../math/vec';
import { GORE_CHEVRON_ANGLE, GORE_CHEVRON_SPACING, GORE_CHEVRON_WIDTH, GORE_OUTLINE_WIDTH } from '../network/rampConstants';
import type { Marking } from './types';

// 导流线区里的 V 形线（GB 5768.3-2025 图 94）：分合流三角区、加长开口的三角地带、画线分隔的分隔带条带共用。

/**
 * V 形线中线离边缘线中线的最小距离：边缘线半宽 + 两线净距 3 cm（GB 5768.3-2025 图 94）+ V 形线与边缘线斜交时
 * 线端外角伸出的距离（半宽 × cos 45°）。
 */
const CHEVRON_EDGE_CLEARANCE = GORE_OUTLINE_WIDTH / 2 + 0.03 + (GORE_CHEVRON_WIDTH / 2) * Math.cos(GORE_CHEVRON_ANGLE);
/** 短于此值的 V 形线段不画（三角区尖端附近太窄）。 */
const CHEVRON_MIN_LENGTH = 0.3;
/** 条带里能画 V 形线的最小宽度：两侧边缘留量加上两条臂各至少 CHEVRON_MIN_LENGTH 长。 */
const STRIP_CHEVRON_MIN_WIDTH = 2 * CHEVRON_EDGE_CLEARANCE + 2 * CHEVRON_MIN_LENGTH * Math.sin(GORE_CHEVRON_ANGLE);
/** 裁剪 V 形线时沿线前进的步长（米）。 */
const CHEVRON_MARCH_STEP = 0.05;

/** d(u) 的线性插值；u 超出采样范围时取端点值。 */
function widthAt(u: readonly number[], d: readonly number[], x: number): number {
  const last = u.length - 1;
  if (x <= u[0]!) return d[0]!;
  if (x >= u[last]!) return d[last]!;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (u[m]! <= x) lo = m;
    else hi = m;
  }
  const k = (x - u[lo]!) / (u[hi]! - u[lo]!);
  return d[lo]! + (d[hi]! - d[lo]!) * k;
}


/**
 * 画 V 形线的三角区：u 升序（沿车流方向），宽度为 d(u) 处的三角区宽度，toWorld 给出 (u, v) 的路面点。
 * 分流（diverge）的尖端在上游、合流（merge）的尖端在下游，由 kind 定 V 的朝向。
 */
export interface ChevronShape {
  readonly kind: 'merge' | 'diverge';
  readonly u: readonly number[];
  readonly d: readonly number[];
  readonly toWorld: (u: number, v: number) => Vec3;
}

/**
 * V 形线：在 (u, v) 坐标里，三角区是 0 ≤ u ≤ U、0 ≤ v ≤ d(u)。顶点在中线 v = d/2 上，沿 u 每隔一个周期一个；
 * 两条边从顶点向下游（分流 u 增大，合流 u 减小）各与一侧边缘成 45°，裁到离边缘、封口线 CHEVRON_EDGE_CLEARANCE 以内。
 * 从封口线往回排，三角区尖端附近太窄画不下的不画。
 */
export function goreChevrons(g: ChevronShape): Marking[] {
  const U = g.u[g.u.length - 1]!;
  const dMax = Math.max(...g.d);
  const sigma = g.kind === 'diverge' ? 1 : -1;
  const angle = GORE_CHEVRON_ANGLE;
  const period = (GORE_CHEVRON_WIDTH + GORE_CHEVRON_SPACING) / Math.sin(angle);
  const c = CHEVRON_EDGE_CLEARANCE;
  // 可画区域：离两侧边缘、封口线都至少 c
  const inside = (u: number, v: number) => Math.min(v - c, widthAt(g.u, g.d, u) - c - v, U - c - u, u);
  const out: Marking[] = [];
  const kMax = Math.ceil((U + dMax) / period);
  for (let k = -Math.ceil(dMax / period); k <= kMax; k++) {
    const u0 = U - k * period;
    const v0 = widthAt(g.u, g.d, u0) / 2;
    const slope = (widthAt(g.u, g.d, u0 + 0.5) - widthAt(g.u, g.d, u0 - 0.5)) / 1;
    // 主线一侧：边缘方向 (σ, 0) 转向 −v；匝道一侧：边缘方向 (σ, σ·d') 转向 +v
    const toMain = rotate({ x: sigma, y: 0 }, -sigma * angle);
    const e = { x: sigma, y: sigma * slope };
    const el = Math.hypot(e.x, e.y);
    const toRamp = rotate({ x: e.x / el, y: e.y / el }, sigma * angle);
    const armMain = clipArm(u0, v0, toMain, inside, 2 * dMax + period);
    const armRamp = clipArm(u0, v0, toRamp, inside, 2 * dMax + period);
    const at = (tau: number, dir: Vec2) => g.toWorld(u0 + dir.x * tau, v0 + dir.y * tau);
    const pts = (r: [number, number], dir: Vec2) => [at(r[0], dir), at((r[0] + r[1]) / 2, dir), at(r[1], dir)];
    // 两边都从顶点开始时画成一条折线（尖端是一个角），否则各画各的
    if (armMain && armRamp && armMain[0] === 0 && armRamp[0] === 0) {
      out.push(chevron([...pts(armMain, toMain).reverse(), ...pts(armRamp, toRamp).slice(1)]));
      continue;
    }
    if (armMain) out.push(chevron(pts(armMain, toMain)));
    if (armRamp) out.push(chevron(pts(armRamp, toRamp)));
  }
  return out;
}

/**
 * 画线分隔的分隔带条带里的 V 形线：left、right 是条带两侧边缘的采样点（同序号一一对应），s 是各采样点的弧长（升序，沿路段）。
 * forward 为 false 时车流沿弧长减小的方向，V 形线尖端朝上游（与加长开口的三角地带一致）。
 * 条带比两侧边缘线占宽加净距还窄时画不出线，返回空。
 */
export function stripChevrons(left: readonly Vec3[], right: readonly Vec3[], s: readonly number[], forward: boolean): Marking[] {
  const n = s.length;
  if (n < 2) return [];
  // 整条条带按最窄处判断：只有一头一尾能画的 V 形线断断续续，不如整段不画
  if (Math.min(...left.map((p, i) => Math.hypot(right[i]!.x - p.x, right[i]!.y - p.y))) < STRIP_CHEVRON_MIN_WIDTH) return [];
  const s0 = s[0]!;
  // 沿车流方向的坐标 u：forward 时 u = s - s0，否则 u = 末端弧长 - s
  const index = forward ? s.map((x) => x - s0) : s.map((x) => s[n - 1]! - x).reverse();
  const l = forward ? left : [...left].reverse();
  const r = forward ? right : [...right].reverse();
  const d = l.map((p, i) => Math.hypot(r[i]!.x - p.x, r[i]!.y - p.y));
  return goreChevrons({
    kind: 'diverge',
    u: index,
    d,
    toWorld: (u, v) => {
      let i = 0;
      while (i < n - 2 && index[i + 1]! <= u) i++;
      const k = Math.min(1, Math.max(0, (u - index[i]!) / (index[i + 1]! - index[i]! || 1)));
      const w = widthAt(index, d, u) || 1;
      const t = v / w;
      const at = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
      const p0 = at(l[i]!, r[i]!);
      const p1 = at(l[i + 1]!, r[i + 1]!);
      return { x: p0.x + (p1.x - p0.x) * k, y: p0.y + (p1.y - p0.y) * k, z: p0.z + (p1.z - p0.z) * k };
    },
  });
}

function chevron(points: Vec3[]): Marking {
  return { kind: 'gore-chevron', color: 'white', width: GORE_CHEVRON_WIDTH, points };
}

/**
 * 从 (u0, v0) 沿 dir 的射线落在可画区域里的第一段 [τa, τb]（inside ≥ 0 的范围）；短于 CHEVRON_MIN_LENGTH 时为 null。
 * 先按固定步长前进找到进出点，再二分精化。
 */
function clipArm(
  u0: number,
  v0: number,
  dir: Vec2,
  inside: (u: number, v: number) => number,
  maxTau: number,
): [number, number] | null {
  const g = (tau: number) => inside(u0 + dir.x * tau, v0 + dir.y * tau);
  const refine = (a: number, b: number, inA: boolean) => {
    // a、b 两侧一内一外，返回边界
    for (let i = 0; i < 30; i++) {
      const m = (a + b) / 2;
      if ((g(m) >= 0) === inA) a = m;
      else b = m;
    }
    return inA ? a : b;
  };
  let start: number | null = g(0) >= 0 ? 0 : null;
  let tau = 0;
  if (start === null) {
    while (tau < maxTau) {
      const next = tau + CHEVRON_MARCH_STEP;
      if (g(next) >= 0) {
        start = refine(tau, next, false);
        tau = next;
        break;
      }
      tau = next;
    }
    if (start === null) return null;
  }
  let end = maxTau;
  while (tau < maxTau) {
    const next = tau + CHEVRON_MARCH_STEP;
    if (g(next) < 0) {
      end = refine(tau, next, true);
      break;
    }
    tau = next;
  }
  return end - start >= CHEVRON_MIN_LENGTH ? [start, end] : null;
}
