import { type SampledCurve, frameAt } from '../math/curve';
import type { Vec2, Vec3 } from '../math/types';
import { signedArea } from '../math/polygon';
import { projectOnPolyline } from '../math/polyline';
import { dot, rightNormal, sub } from '../math/vec';
import { type ElementSpan, openedMedianRuns } from '../network/crossSections';
import { lateralPoint } from './frames';
import type { SegmentEnd, SegmentEndCap, StripEnd, SurfaceStrip } from './types';

// 分隔带条带的收口（docs/modules/uturn-zone.md"分隔带端面"）：高出路面的分隔带端头一般是半圆（半径 = 宽 / 2），
// 宽于 WIDE_STRIP 的组合路段幅间分隔带也不例外；后者在掉头段上游端沿掉头路径的内侧边（黄色导向线）伸进掉头段。
// 除后一种外尖端都在原来平端面的位置，端头往分隔带里收：开口长度、掉头路径的范围不变。
// 收口位置：
// - 掉头段上游端、掉头开口两端、没有掉头段的路口端口处的中央分隔带；
// - 路口端口、路段人行横道端口处的机非分隔带；
// - 尽头路、不画成弯道的 2 条臂路口的端口（路段的分隔带到这里为止）。

/**
 * 一处收口的计划：元素 e 在路段弧长 tip 处收口，端头一直到 base（离 tip 的弧长 = 端头长度，不超过半宽）。
 * base 不加进路段采样点（加了会让弯道上的路面边缘偏离路口多边形按原采样取的边线），画的时候延到 base 外侧最近的采样点，多出的一段是整宽。
 */
export interface StripEndPlan {
  readonly element: number;
  readonly tip: number;
  readonly base: number;
  /** 宽分隔带在掉头段上游端：端头轮廓沿这条线（掉头路径的内侧边，世界坐标）伸进掉头段，tip、base 都是上游端。 */
  readonly outline?: readonly Vec2[];
  /** 平头：端面垂直于路段，两个转角倒这个半径的圆角（主辅路进出口开口两头的分隔带）。没有时是半圆。 */
  readonly corner?: number;
}

/** 主辅路进出口开口两头分隔带平头端面的转角圆角半径（米）。 */
export const SIDE_OPENING_CORNER = 0.25;

/** 宽于它（米）的分隔带（组合路段的幅间分隔带）：掉头路径画黄色导向线（按驶入、驶出车道之间两个方向的间隙量），在掉头段上游端端头沿这条线伸进掉头段。预设横断面的分隔带都不超过它。 */
export const WIDE_STRIP = 6;

/** 两侧（越过路面齐平的分隔带）都是车道、自己高出路面的分隔带：机非分隔带、中央分隔带。 */
function separators(spans: readonly ElementSpan[]): number[] {
  const laneAt = (from: number, step: number) => {
    for (let k = from; k >= 0 && k < spans.length; k += step) {
      const e = spans[k]!.element;
      if (e.kind === 'lane') return true;
      if (e.kind !== 'median' || e.style !== 'paint') return false;
    }
    return false;
  };
  const out: number[] = [];
  spans.forEach((sp, k) => {
    if (sp.element.kind === 'median' && sp.element.style !== 'paint' && laneAt(k - 1, -1) && laneAt(k + 1, 1)) out.push(k);
  });
  return out;
}

/**
 * 路段两端的收口计划。width(e, s) 是元素 e 在弧长 s 处的宽度；zoneFar 是两端掉头段上游端的弧长（没有掉头段为 null）。
 * 端头长度是半宽；两端的端头会相接（底边越过路段中点）时缩短到放得下的长度，端头成为半椭圆。
 */
export function stripEndPlans(
  spans: readonly ElementSpan[],
  caps: { readonly start: SegmentEndCap; readonly end: SegmentEndCap },
  s0: number,
  s1: number,
  zoneFar: { readonly start: number | null; readonly end: number | null },
  width: (e: number, s: number) => number,
): StripEndPlan[] {
  // 中央分隔带两侧的路缘带与车道齐平，不做端头
  const runs = openedMedianRuns(spans.map((sp) => sp.element));
  const all = separators(spans);
  const central = new Set(all.filter((e) => runs.some((r) => e >= r.first && e <= r.last)));
  const sides = all.filter((e) => !central.has(e));
  const out: StripEndPlan[] = [];
  const mid = (s0 + s1) / 2;
  const add = (end: SegmentEnd, element: number, tip: number) => {
    const room = Math.abs(mid - tip);
    const length = Math.min(width(element, tip) / 2, room);
    if (length < MIN_NOSE_LENGTH) return;
    out.push({ element, tip, base: end === 'start' ? tip + length : tip - length });
  };
  for (const end of ['start', 'end'] as const) {
    const cap = caps[end];
    const port = end === 'start' ? s0 : s1;
    if (cap.sideOpeningStrip !== undefined) {
      const e = cap.sideOpeningStrip;
      const r = Math.min(SIDE_OPENING_CORNER, width(e, port) / 4, Math.abs(mid - port));
      if (r >= MIN_NOSE_LENGTH) out.push({ element: e, tip: port, base: end === 'start' ? port + r : port - r, corner: r });
      continue;
    }
    const far = zoneFar[end];
    if (far !== null) {
      for (const e of central) {
        // 宽分隔带：掉头路径从它前面绕过，端头沿掉头路径的内侧边伸进掉头段
        if (cap.uturnInner && width(e, far) > WIDE_STRIP) out.push({ element: e, tip: far, base: far, outline: cap.uturnInner });
        // 掉头段上游端：尖端朝掉头段，按半宽收口
        else add(end, e, far);
      }
    } else if (cap.openingEnd || endsHere(cap)) {
      for (const e of central) add(end, e, port);
    }
    // 路段人行横道（2 条臂画成弯道）里所有实体分隔带换成路面，机非分隔带也在端口处止住
    if (!endsHere(cap) && cap.crossingEnd === undefined) continue;
    for (const e of sides) add(end, e, port);
  }
  return out;
}

/** 路段的分隔带在这一端到此为止：尽头路，或不接成弯道、也不接着画下去的路口。 */
function endsHere(cap: SegmentEndCap): boolean {
  return cap.kind === 'dead-end' || (cap.kind === 'junction' && !cap.stripsContinue);
}

/** 短于这个长度的端头不做（比一条采样间距还短，画出来没有区别）。 */
const MIN_NOSE_LENGTH = 0.1;

/** 端头圆弧每段最大圆心角（度）：按角度均匀取点，尖端附近半宽变化快，按弧长等距取点会出折角。 */
const NOSE_MAX_ANGLE_DEG = 10;

/** 端头轮廓上离尖端的弧长位置（从 0 到 length）：半圆和缩短后的半椭圆都按这个参数角均匀取点。 */
function noseOffsets(length: number): number[] {
  const n = Math.ceil(90 / NOSE_MAX_ANGLE_DEG);
  return Array.from({ length: n + 1 }, (_, k) => length * (1 - Math.cos(((Math.PI / 2) * k) / n)));
}

/**
 * 按计划生成收口。stations 已含每个计划的 tip（沿 outline 的端头不用 tip）；surfaces 是条带（按 elementIndex 找）；
 * edge(e, side, s) 是元素边缘的横向偏移，zAt(s) 是路面高程。
 */
export function buildStripEnds(
  plans: readonly StripEndPlan[],
  curve: SampledCurve,
  stations: readonly number[],
  surfaces: readonly SurfaceStrip[],
  edge: (e: number, side: 'left' | 'right', s: number) => number,
  zAt: (s: number) => number,
): StripEnd[] {
  const index = (s: number) => {
    let best = 0;
    for (let i = 1; i < stations.length; i++) if (Math.abs(stations[i]! - s) < Math.abs(stations[best]! - s)) best = i;
    return best;
  };
  const out: StripEnd[] = [];
  for (const p of plans) {
    // 画线分隔把一个元素拆成几条条带：靠起点的端头接第一条，靠终点的接最后一条
    const nearStart = Math.abs(p.tip - stations[0]!) <= Math.abs(p.tip - stations[stations.length - 1]!);
    const strip = nearStart ? surfaces.findIndex((sf) => sf.elementIndex === p.element) : surfaces.findLastIndex((sf) => sf.elementIndex === p.element);
    if (strip < 0) continue;
    if (p.outline) {
      out.push(outlineEnd(p.element, p.base, p.outline, strip, curve, stations, edge, zAt, index));
      continue;
    }
    const length = Math.abs(p.base - p.tip);
    if (length <= 1e-6) continue;
    const dir = p.base > p.tip ? 1 : -1;
    const baseIndex = dir > 0 ? stations.findIndex((s) => s >= p.base - 1e-6) : stations.findLastIndex((s) => s <= p.base + 1e-6);
    if (baseIndex < 0) continue;
    const extent = Math.abs(stations[baseIndex]! - p.tip);
    const at = (d: number, side: number): Vec3 => {
      const s = p.tip + dir * d;
      const l = edge(p.element, 'left', s);
      const r = edge(p.element, 'right', s);
      const c = (l + r) / 2;
      const w = r - l;
      const hw = p.corner !== undefined ? cornerHalfWidth(w, p.corner, d) : halfWidth(w, length, d);
      const q: Vec2 = lateralPoint(frameAt(curve, s), c + side * hw, null);
      return { x: q.x, y: q.y, z: zAt(s) };
    };
    const ds = p.corner !== undefined ? cornerOffsets(length) : noseOffsets(length);
    // 端头之外到 base 外侧采样点这一段是整宽，只需一个终点
    if (extent > length + 1e-6) ds.push(extent);
    else ds[ds.length - 1] = extent;
    // 点 0、点 1 是 base 处的底边；右侧边走到尖端，再沿左侧边回来
    const right = [...ds].reverse().map((d) => at(d, 1));
    const left = ds.map((d) => at(d, -1));
    const ring = [left[left.length - 1]!, ...right, ...left.slice(0, -1)];
    // 尖端处左右两点重合时去掉重复点
    const pts = ring.filter((q, k) => k === 0 || Math.hypot(q.x - ring[k - 1]!.x, q.y - ring[k - 1]!.y) > 1e-9);
    const polygon = signedArea(pts) >= 0 ? pts : [pts[1]!, pts[0]!, ...pts.slice(2).reverse()];
    out.push({ strip, base: baseIndex, tip: index(p.tip), polygon });
  }
  return out;
}

/**
 * 沿 outline 伸进掉头段的端头：outline 的点换算到路段坐标（弧长、横向偏移），弧长不越过上游端 base 到分隔带一侧，
 * 横向偏移限制在分隔带两边之间（掉头进外侧驶出车道时内侧边会跨过内侧驶出车道）。outline 两端都在上游端，首尾相连是底边。
 */
function outlineEnd(
  element: number,
  base: number,
  outline: readonly Vec2[],
  strip: number,
  curve: SampledCurve,
  stations: readonly number[],
  edge: (e: number, side: 'left' | 'right', s: number) => number,
  zAt: (s: number) => number,
  index: (s: number) => number,
): StripEnd {
  const centre = stations.map((s) => frameAt(curve, s).point);
  const cum = stations.map((s) => s - stations[0]!);
  const along = outline.map((q) => stations[0]! + projectOnPolyline(centre, cum, q).s);
  // 掉头段在上游端的哪一侧：outline 中间的点都在掉头段里
  const toZone = Math.sign(along.reduce((sum, s) => sum + s - base, 0));
  let tip = base;
  const ring = outline.map((q, k): Vec3 => {
    const s = (along[k]! - base) * toZone < 0 ? base : along[k]!;
    if ((s - tip) * toZone > 0) tip = s;
    const f = frameAt(curve, s);
    const lateral = dot(sub(q, f.point), rightNormal(f.tangent));
    const p = lateralPoint(f, Math.min(edge(element, 'right', s), Math.max(edge(element, 'left', s), lateral)), null);
    return { x: p.x, y: p.y, z: zAt(s) };
  });
  // 点 0、点 1 是底边：outline 的终点、起点
  const pts = [ring[ring.length - 1]!, ...ring.slice(0, -1)].filter((q, k, a) => k === 0 || Math.hypot(q.x - a[k - 1]!.x, q.y - a[k - 1]!.y) > 1e-9);
  const polygon = signedArea(pts) >= 0 ? pts : [pts[1]!, pts[0]!, ...pts.slice(2).reverse()];
  return { strip, base: index(base), tip: index(tip), polygon };
}

/** 平头圆角：离端面 0 到 r 按圆心角均匀取点。 */
function cornerOffsets(r: number): number[] {
  const n = Math.ceil(90 / NOSE_MAX_ANGLE_DEG);
  return Array.from({ length: n + 1 }, (_, k) => r * (1 - Math.cos(((Math.PI / 2) * k) / n)));
}

/** 平头端离端面 d 处的半宽：整宽减去半径 r 的圆角缺口。 */
function cornerHalfWidth(w: number, r: number, d: number): number {
  const x = r - Math.min(d, r);
  return w / 2 - r + Math.sqrt(Math.max(0, r * r - x * x));
}

/** 离尖端 d 处端头的半宽：以尖端为顶点、长 length、宽 w 的半椭圆（length = w / 2 时是半圆）。 */
function halfWidth(w: number, length: number, d: number): number {
  const x = 1 - Math.min(d, length) / length;
  return (w / 2) * Math.sqrt(Math.max(0, 1 - x * x));
}
