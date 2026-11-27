import { Vector2 } from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { Vec2 } from '../core/math/types';
import type { GuideLine } from '../core/snapping/types';

// 修路引导线的画法（决策记录"吸附与对齐"）：浅色细虚线 + 很淡的柔边暗晕，只画光标附近一段，两端渐隐。

/** 引导线从吸附点往前、往后各画多长（屏幕 CSS 像素）。 */
export const GUIDE_HALF_PX = 150;
/** 每一侧末端渐隐的部分占这一侧长度的比例：离光标 60 px 以内不透明，再往外 90 px 渐隐到 0。 */
export const GUIDE_FADE_FRACTION = 0.6;
/** 说明文字放在离吸附点多远处（屏幕像素），在画出的一段以内。 */
export const GUIDE_LABEL_PX = 100;
/** 一侧在世界里最长画多少米：视线几乎顺着引导线时，150 px 对应的距离可以无穷远。 */
const MAX_SIDE_METERS = 5000;

export interface ScreenXY {
  readonly x: number;
  readonly y: number;
}

/** 引导线在光标附近画出的一段，沿线坐标从 guide.from 量起（米）。 */
export interface GuideWindow {
  readonly from: Vec2;
  readonly to: Vec2;
  /** 起点、终点两端的渐隐长度（米）；射线在起点被截住时起点不渐隐，看得出线从哪里出发。 */
  readonly fadeStart: number;
  readonly fadeEnd: number;
  /** 吸附点处一个屏幕像素沿线对应的米数，用来按像素定虚线的长短。 */
  readonly metersPerPixel: number;
  /** 这一段起点在整条线上的位置（米，沿方向的绝对投影），给虚线定相位：光标移动时虚线不跟着爬。 */
  readonly phase: number;
  /** 说明文字的首选位置和可以挪动的范围（在画出的这一段上）。 */
  readonly labelAt: Vec2;
  readonly labelLine: { readonly from: Vec2; readonly to: Vec2 };
}

/** 从基准点出发、只向一侧延伸的引导线（延长线、角度射线）：窗口不越过基准点。 */
export function isRayGuide(kind: GuideLine['kind']): boolean {
  return kind === 'extension' || kind === 'angle';
}

/**
 * 光标附近的一段：从吸附点 p 沿线往两侧各取屏幕上约 GUIDE_HALF_PX 像素。
 * project 把同一高程上的 core 点投影到屏幕像素（任意原点），在相机背后时返回 null。
 * 吸附点本身投影不到屏幕上、或线退化时返回 null（不画）。
 */
export function guideWindow(
  line: { readonly from: Vec2; readonly to: Vec2 },
  ray: boolean,
  p: Vec2,
  project: (q: Vec2) => ScreenXY | null,
): GuideWindow | null {
  const dx = line.to.x - line.from.x;
  const dy = line.to.y - line.from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  const d = { x: dx / len, y: dy / len };
  const u = (p.x - line.from.x) * d.x + (p.y - line.from.y) * d.y;
  const at = (s: number): Vec2 => ({ x: line.from.x + d.x * s, y: line.from.y + d.y * s });
  const c = project(at(u));
  if (!c) return null;
  const pixelsTo = (s: number): number | null => {
    const q = project(at(s));
    return q ? Math.hypot(q.x - c.x, q.y - c.y) : null;
  };
  // 先用 1 m 的局部比例估一个长度，再按实际投影修正几次（透视下远侧的米数更多）
  const side = (sign: number): number => {
    const px1 = pixelsTo(u + sign);
    let l = px1 && px1 > 1e-9 ? GUIDE_HALF_PX / px1 : MAX_SIDE_METERS;
    for (let i = 0; i < 4; i++) {
      l = Math.min(MAX_SIDE_METERS, Math.max(1e-3, l));
      const px = pixelsTo(u + sign * l);
      if (px === null) l /= 2;
      else if (px > 1e-9) l *= GUIDE_HALF_PX / px;
    }
    return Math.min(MAX_SIDE_METERS, Math.max(1e-3, l));
  };
  const back = side(-1);
  const fwd = side(1);
  let lo = u - back;
  const clipped = ray && lo < 0;
  if (clipped) lo = 0;
  const hi = Math.max(u + fwd, lo + 1e-3);
  const metersPerPixel = (back + fwd) / (2 * GUIDE_HALF_PX);
  // 说明放在可见部分较长的一侧；两侧一样长时朝整条线较长的一端（平行线就是朝着参照道路）
  const backVisible = u - lo;
  const toward =
    Math.abs(backVisible - fwd) > 1e-6 ? (backVisible > fwd ? -1 : 1) : u >= len - u ? -1 : 1;
  const labelDist = (toward < 0 ? backVisible : fwd) * (GUIDE_LABEL_PX / GUIDE_HALF_PX);
  return {
    from: at(lo),
    to: at(hi),
    fadeStart: clipped ? 0 : back * GUIDE_FADE_FRACTION,
    fadeEnd: fwd * GUIDE_FADE_FRACTION,
    metersPerPixel,
    phase: lo + line.from.x * d.x + line.from.y * d.y,
    labelAt: at(u + toward * labelDist),
    labelLine: { from: at(lo), to: at(hi) },
  };
}

/** 弯曲引导线在光标附近画出的一段：points 是沿线的折线，沿线距离从 points[0] 量起。 */
export interface CurvedGuideWindow extends Omit<GuideWindow, 'from' | 'to'> {
  readonly points: readonly Vec2[];
  /** points 的总弧长（米）。 */
  readonly length: number;
}

/**
 * 弯曲引导线（GuideLine.path）光标附近的一段：在吸附点处按局部切线用 guideWindow 求两侧画多长、渐隐和虚线比例，
 * 再沿折线截取同样的弧长。吸附点投影不到屏幕上时返回 null。
 */
export function curvedGuideWindow(path: readonly Vec2[], p: Vec2, project: (q: Vec2) => ScreenXY | null): CurvedGuideWindow | null {
  if (path.length < 2) return null;
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1]! + Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y));
  const total = cum[cum.length - 1]!;
  if (total < 1e-6) return null;
  // 吸附点在折线上的弧长位置和局部方向
  let best = { d: Infinity, s: 0, i: 0 };
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i]!;
    const b = path[i + 1]!;
    const l = cum[i + 1]! - cum[i]!;
    if (l < 1e-9) continue;
    const u = Math.min(1, Math.max(0, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (l * l)));
    const d = Math.hypot(a.x + (b.x - a.x) * u - p.x, a.y + (b.y - a.y) * u - p.y);
    if (d < best.d) best = { d, s: cum[i]! + l * u, i };
  }
  const a = path[best.i]!;
  const b = path[best.i + 1]!;
  const local = guideWindow({ from: a, to: b }, false, p, project);
  if (!local) return null;
  const tl = Math.hypot(b.x - a.x, b.y - a.y);
  const back = ((p.x - local.from.x) * (b.x - a.x) + (p.y - local.from.y) * (b.y - a.y)) / tl;
  const fwd = ((local.to.x - p.x) * (b.x - a.x) + (local.to.y - p.y) * (b.y - a.y)) / tl;
  const lo = Math.max(0, best.s - back);
  const hi = Math.min(total, best.s + fwd);
  const at = (s: number): Vec2 => {
    let i = 0;
    while (i + 2 < path.length && cum[i + 1]! < s) i++;
    const l = cum[i + 1]! - cum[i]!;
    const u = l > 1e-9 ? (s - cum[i]!) / l : 0;
    return { x: path[i]!.x + (path[i + 1]!.x - path[i]!.x) * u, y: path[i]!.y + (path[i + 1]!.y - path[i]!.y) * u };
  };
  const points = [at(lo), ...path.filter((_, i) => cum[i]! > lo && cum[i]! < hi), at(hi)];
  const labelS = best.s - lo >= hi - best.s ? best.s - (best.s - lo) * (GUIDE_LABEL_PX / GUIDE_HALF_PX) : best.s + (hi - best.s) * (GUIDE_LABEL_PX / GUIDE_HALF_PX);
  const labelAt = at(labelS);
  return {
    points,
    length: hi - lo,
    fadeStart: (best.s - lo) * GUIDE_FADE_FRACTION,
    fadeEnd: (hi - best.s) * GUIDE_FADE_FRACTION,
    metersPerPixel: local.metersPerPixel,
    phase: lo,
    labelAt,
    labelLine: { from: labelAt, to: labelAt },
  };
}

/**
 * 引导线用的 LineMaterial：沿线两端按 guideLength、guideFade 渐隐；soft 时横向从中间到两边淡出（柔边晕）。
 * 沿线距离借用 three 虚线的 vLineDistance，所以总是开着 dashed（晕的 gapSize 为 0，看起来是实线）。
 */
export class GuideLineMaterial extends LineMaterial {
  constructor(params: { color: number; linewidth: number; opacity: number; soft: boolean }) {
    super({
      color: params.color,
      linewidth: params.linewidth,
      opacity: params.opacity,
      dashed: true,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    this.uniforms.guideLength = { value: 1 };
    this.uniforms.guideFade = { value: new Vector2(0, 0) };
    if (params.soft) this.defines.GUIDE_SOFT = '';
    this.fragmentShader = patch(
      patch(this.fragmentShader, 'uniform float linewidth;', 'uniform float linewidth;\nuniform float guideLength;\nuniform vec2 guideFade;'),
      'gl_FragColor = vec4( diffuseColor.rgb, alpha );',
      `alpha *= smoothstep( 0.0, max( guideFade.x, 1e-4 ), vLineDistance )
        * ( 1.0 - smoothstep( guideLength - max( guideFade.y, 1e-4 ), guideLength, vLineDistance ) );
      #ifdef GUIDE_SOFT
        float guideEdge = 1.0 - min( abs( vUv.x ), 1.0 );
        alpha *= guideEdge * guideEdge;
      #endif
      gl_FragColor = vec4( diffuseColor.rgb, alpha );`,
    );
  }

  /** 这一段的长度和两端渐隐长度（米），与 dashScale 同一单位。 */
  setRun(length: number, fadeStart: number, fadeEnd: number): void {
    this.uniforms.guideLength!.value = length;
    (this.uniforms.guideFade!.value as Vector2).set(fadeStart, fadeEnd);
  }
}

function patch(src: string, find: string, replace: string): string {
  // three 升级改了着色器文本时立刻报错，而不是悄悄画出不渐隐的线
  if (!src.includes(find)) throw new Error(`引导线着色器找不到要替换的片段：${find}`);
  return src.replace(find, replace);
}
