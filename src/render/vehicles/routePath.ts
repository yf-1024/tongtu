import { offsetPolyline } from '../../core/math/polyline';
import type { Vec3 } from '../../core/math/types';

// 选中车辆的剩余路线折线（docs/modules/vehicle-render.md"选中车辆的路线"）。纯计算，不依赖 three，Node 可测。

/** 路线上的一段有向路段。 */
export interface RouteLeg {
  /** 路段裁剪后的中心线，按 start → end 排列。 */
  readonly centerline: readonly Vec3[];
  /** 0 从 start 到 end，1 反向。 */
  readonly direction: number;
  /** 这个方向全部机动车道横向偏移的平均值（面向 start → end，向右为正）：路线画在行驶的半幅路面上，不压中间的黄线。 */
  readonly offset: number;
}

export interface RoutePath {
  readonly points: readonly Vec3[];
  /** 第二段最后一个点之后的序号（不到两段时等于 points.length）：车辆在第一段或刚进入第二段，在这之前查找投影就够了。 */
  readonly secondLegEnd: number;
}

/** 两点重合的容差（米）。 */
const SAME_POINT = 1e-6;
/** 相邻两段端点距离小于这个值（米）时直接相接，不画连接曲线（延续节点处两段本来就首尾相接）。 */
const JOIN_GAP = 0.05;
/** 连接曲线的控制点沿切线伸出端点距离的这个比例；0.39 时直角转弯接近四分之一圆。 */
const HANDLE_RATIO = 0.39;
/** 连接曲线的分段数。 */
const CURVE_STEPS = 12;

/**
 * 按行驶顺序把各段连起来：每段中心线按 offset 平移，方向为 1 的段平移后反向取点；
 * 相邻两段之间用三次贝塞尔曲线连接，两端分别沿两段的切线方向，重合的点只保留一个。
 */
export function buildRoutePath(legs: readonly RouteLeg[]): RoutePath {
  const points: Vec3[] = [];
  let secondLegEnd = 0;
  const push = (p: Vec3) => {
    const last = points[points.length - 1];
    if (last && Math.abs(last.x - p.x) < SAME_POINT && Math.abs(last.y - p.y) < SAME_POINT && Math.abs(last.z - p.z) < SAME_POINT) return;
    points.push(p);
  };
  let prev: readonly Vec3[] | null = null;
  legs.forEach((leg, i) => {
    const pts = shiftedLeg(leg);
    if (prev && pts.length > 0) {
      for (const p of joinCurve(prev, pts)) push(p);
    }
    for (const p of pts) push(p);
    if (pts.length > 0) prev = pts;
    if (i <= 1) secondLegEnd = points.length;
  });
  return { points, secondLegEnd };
}

/** 平移后的一段，按行驶方向排列。 */
function shiftedLeg(leg: RouteLeg): Vec3[] {
  const c = leg.centerline;
  const flat = offsetPolyline(c, leg.offset);
  const out = flat.map((p, k) => ({ x: p.x, y: p.y, z: c[k]!.z }));
  if (leg.direction === 1) out.reverse();
  return out;
}

/** a 的终点到 b 的起点之间的连接曲线，不含两端点。 */
function joinCurve(a: readonly Vec3[], b: readonly Vec3[]): Vec3[] {
  const p0 = a[a.length - 1]!;
  const p3 = b[0]!;
  const d = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  if (d < JOIN_GAP) return [];
  const t0 = endTangent(a, true);
  const t1 = endTangent(b, false);
  const h = d * HANDLE_RATIO;
  const p1 = { x: p0.x + t0.x * h, y: p0.y + t0.y * h };
  const p2 = { x: p3.x - t1.x * h, y: p3.y - t1.y * h };
  const out: Vec3[] = [];
  for (let k = 1; k < CURVE_STEPS; k++) {
    const t = k / CURVE_STEPS;
    const u = 1 - t;
    const b0 = u * u * u;
    const b1 = 3 * u * u * t;
    const b2 = 3 * u * t * t;
    const b3 = t * t * t;
    out.push({
      x: b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
      y: b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y,
      z: p0.z + (p3.z - p0.z) * t,
    });
  }
  return out;
}

/** 折线终点（atEnd）或起点处沿行驶方向的单位水平切向；取离端点最近的一段非零长度线段。 */
function endTangent(pts: readonly Vec3[], atEnd: boolean): { x: number; y: number } {
  const n = pts.length;
  for (let k = 0; k + 1 < n; k++) {
    const a = atEnd ? pts[n - 2 - k]! : pts[k]!;
    const b = atEnd ? pts[n - 1 - k]! : pts[k + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > SAME_POINT) return { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
  }
  return { x: 0, y: 0 };
}

/**
 * 从车辆位置 (x, y) 开始的剩余折线：在前两段（secondLegEnd 之前的点）上找水平距离最近的投影点，取投影点和它之后的点。
 * 车辆在折线起点后方超过 startGap 米（还在路口里）时，先接上车辆位置（高程取起点的）。
 */
export function trimRoutePath(path: RoutePath, x: number, y: number, startGap = 1): Vec3[] {
  const pts = path.points;
  if (pts.length === 0) return [];
  const end = Math.min(path.secondLegEnd, pts.length);
  let best = Infinity;
  let bestIndex = 0;
  let bestT = 0;
  for (let k = 0; k + 1 < end; k++) {
    const a = pts[k]!;
    const b = pts[k + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((x - a.x) * dx + (y - a.y) * dy) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = a.x + dx * t - x;
    const py = a.y + dy * t - y;
    const d = px * px + py * py;
    if (d < best) {
      best = d;
      bestIndex = k;
      bestT = t;
    }
  }
  const out: Vec3[] = [];
  const a = pts[bestIndex]!;
  if (end < 2) {
    out.push(a);
  } else {
    const b = pts[bestIndex + 1]!;
    if (bestIndex === 0 && bestT === 0) {
      // 沿行驶方向的距离为负：车在起点后方，还在路口里
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const along = len > 0 ? ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / len : 0;
      if (along < -startGap) out.push({ x, y, z: a.z });
    }
    out.push({ x: a.x + (b.x - a.x) * bestT, y: a.y + (b.y - a.y) * bestT, z: a.z + (b.z - a.z) * bestT });
  }
  for (let k = bestIndex + 1; k < pts.length; k++) out.push(pts[k]!);
  if (out.length >= 2) {
    const p = out[0]!;
    const q = out[1]!;
    if (Math.abs(p.x - q.x) < SAME_POINT && Math.abs(p.y - q.y) < SAME_POINT) out.shift();
  }
  return out;
}
