import type { Vec2 } from '../math/types';
import { distanceToPolygonBoundary, pointInPolygon } from '../math/polygon';
import { dot, leftNormal, sub } from '../math/vec';
import { UTURN_LEADS, UTURN_RADII } from './constants';

// 路口里的掉头路径：从驶入车道终点沿行驶方向进入路口，向左转 180° 回到同一条臂的驶出车道起点。
// 路径由直线和圆弧组成，切线连续，每段圆弧的半径都是同一个 r。

/** 圆弧采样：每段弧长不超过 1 m，转角不超过 5°。 */
const ARC_SPACING = 1;
const ARC_TURN = (5 * Math.PI) / 180;
/** 直线段的采样间距：放得下的检查逐点判断，直线也要加密。 */
const LINE_SPACING = 1;
/** 两条车道的横向距离小于此值时不生成掉头（数据异常，例如驶出车道在右侧）。 */
const MIN_WIDTH = 0.1;
/** 记进连接的半径上限：半圆的半径可以大于候选，但哪些车型能掉头仍按候选最大值（6 m）判断，宽中央分隔带不让货车、大客车掉头（车型范围不变）。 */
const MAX_RECORDED_RADIUS = UTURN_RADII[0]!;
/** 最小半径候选。 */
const MIN_RADIUS = UTURN_RADII[UTURN_RADII.length - 1]!;

/** 局部坐标系：x 沿驶入方向，y 指向左侧。 */
interface Local {
  readonly x: number;
  readonly y: number;
}

function line(out: Local[], a: Local, b: Local): void {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(1, Math.ceil(len / LINE_SPACING));
  for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
}

/** 圆心 c、半径 r，角度从 a0 走到 a1（a1 > a0 逆时针，a1 < a0 顺时针），不含起点。 */
function arc(out: Local[], c: Local, r: number, a0: number, a1: number): void {
  const step = Math.min(ARC_TURN, ARC_SPACING / r);
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / step));
  for (let k = 1; k <= n; k++) {
    const a = a0 + ((a1 - a0) * k) / n;
    out.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
}

/**
 * 局部坐标下的掉头路径，起点 (0, 0) 朝 +x，终点 (0, w) 朝 −x。
 * w ≥ 2r：直行 lead，左转 90°，横移 w − 2r，再左转 90°，直行回来。
 * w < 2r：先向右转 α、再向左转 180° + 2α、再向右转 α（灯泡形），cos α = (w/2 + r) / 2r，
 * 这样半径不小于 r 也能掉进比 2r 窄的横向距离。
 */
function localPath(w: number, r: number, lead: number): Local[] {
  const out: Local[] = [{ x: 0, y: 0 }];
  if (lead > 0) line(out, { x: 0, y: 0 }, { x: lead, y: 0 });
  if (w >= 2 * r) {
    arc(out, { x: lead, y: r }, r, -Math.PI / 2, 0);
    if (w > 2 * r) line(out, { x: lead + r, y: r }, { x: lead + r, y: w - r });
    arc(out, { x: lead, y: w - r }, r, 0, Math.PI / 2);
  } else {
    const alpha = Math.acos((w / 2 + r) / (2 * r));
    const s = Math.sin(alpha);
    arc(out, { x: lead, y: -r }, r, Math.PI / 2, Math.PI / 2 - alpha);
    arc(out, { x: lead + 2 * r * s, y: w / 2 }, r, -Math.PI / 2 - alpha, Math.PI / 2 + alpha);
    arc(out, { x: lead, y: w + r }, r, -Math.PI / 2 + alpha, -Math.PI / 2);
  }
  if (lead > 0) line(out, { x: lead, y: w }, { x: 0, y: w });
  return out;
}

function toWorld(pts: readonly Local[], start: Vec2, dir: Vec2, end: Vec2): Vec2[] {
  const left = leftNormal(dir);
  const out = pts.map((p) => ({ x: start.x + dir.x * p.x + left.x * p.y, y: start.y + dir.y * p.x + left.y * p.y }));
  // 起点、终点用车道端点原值，保证与车道路径逐位重合
  out[0] = start;
  out[out.length - 1] = end;
  return out;
}

/** 除首尾两点（在端口线上）外都在多边形内部或边界上。 */
function inside(pts: readonly Vec2[], polygon: readonly Vec2[]): boolean {
  for (let i = 1; i + 1 < pts.length; i++) {
    const p = pts[i]!;
    if (!pointInPolygon(p, polygon) && distanceToPolygonBoundary(p, polygon) > 1e-6) return false;
  }
  return true;
}

/** start 到 end 在 dir 左侧的横向距离；不在左侧时为 null。 */
function lateralWidth(start: Vec2, dir: Vec2, end: Vec2): number | null {
  const w = dot(sub(end, start), leftNormal(dir));
  return w >= MIN_WIDTH ? w : null;
}

/** 掉头路径和它用的转弯半径（米，不超过 6 m，见 MAX_RECORDED_RADIUS）。 */
export interface UturnRoute {
  readonly points: Vec2[];
  readonly radius: number;
}

/**
 * 掉头路径：按半径从大到小、直行距离从短到长依次尝试，取第一条整条落在路口多边形内的。
 * 放不下时返回 null。start 是驶入车道终点，dir 是驶入方向（单位向量），end 是同一条臂驶出车道的起点。
 */
export function uturnRoute(start: Vec2, dir: Vec2, end: Vec2, polygon: readonly Vec2[]): UturnRoute | null {
  const w = lateralWidth(start, dir, end);
  if (w === null || polygon.length < 3) return null;
  // 横向距离够宽时先试半圆（r = w/2）：比灯泡形、也比"弧 + 长直线 + 弧"的方盒形自然
  const half = w / 2;
  const radii = half >= MIN_RADIUS ? [half, ...UTURN_RADII.filter((r) => r < half)] : UTURN_RADII;
  for (const r of radii) {
    for (const lead of UTURN_LEADS) {
      const pts = toWorld(localPath(w, r, lead), start, dir, end);
      if (inside(pts, polygon)) return { points: pts, radius: Math.min(r, MAX_RECORDED_RADIUS) };
    }
  }
  return null;
}

/** 同 uturnRoute，只要路径。 */
export function uturnPath(start: Vec2, dir: Vec2, end: Vec2, polygon: readonly Vec2[]): Vec2[] | null {
  return uturnRoute(start, dir, end, polygon)?.points ?? null;
}

/**
 * 不检查是否放得下的掉头路径（不直行；半圆，横向距离窄于 2 × 最小半径时用最小半径的灯泡形；不检查是否伸出路口多边形，宽中央分隔带的半圆可能比多边形深，仍比方盒形好）。玩家编辑过的连接里的掉头在路口形状变了以后
 * 可能放不下，仍要有一条路径给模拟用，否则这条车道可能没有去向。
 */
export function uturnRouteUnchecked(start: Vec2, dir: Vec2, end: Vec2): UturnRoute {
  const w = lateralWidth(start, dir, end) ?? MIN_WIDTH;
  // 横向距离够宽时半圆（不带直线）；窄时最小半径的灯泡形
  const r = Math.max(w / 2, MIN_RADIUS);
  return { points: toWorld(localPath(w, r, 0), start, dir, end), radius: Math.min(r, MAX_RECORDED_RADIUS) };
}
