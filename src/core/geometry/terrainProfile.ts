import type { Ground } from '../ground';
import { type SampledCurve, frameAt } from '../math/curve';
import { pointAtLength } from '../math/polyline';
import type { Vec2 } from '../math/types';

// 贴地路段的路面剖面（docs/design/terrain.md"在地形上修路"、docs/modules/terrain.md）。
// 路面沿中心线取原始地形、按限速平顺后的曲线 P(s)，再整体修正到两端正好等于节点高程。

/** 平顺曲线的采样间距（米）。 */
export const TERRAIN_STEP = 4;
/** 取原始地形的采样间距（米）：地形格距 16 m，取一半。 */
const RAW_STEP = 2;
/** 路面与原始地形的高差上限（米）：再高要挡土墙，游戏里不做，改用直线（桥）、高架或隧道。 */
export const EMBANKMENT_MAX = 6;
/** 贴地路段两端节点离地高度的绝对值上限（米），与路基高度上限同值：在贴地路段中间切出的节点取路面高程，离原始地形可达数米。 */
export const TERRAIN_END_BAND = EMBANKMENT_MAX;

/** 平顺窗口长度（米）：限速（km/h）× 1.5，夹在 40 ～ 120 m。60 km/h 约 90 m。 */
export function terrainWindow(speedKmh: number): number {
  return Math.min(120, Math.max(40, speedKmh * 1.5));
}

export interface SmoothedTerrain {
  /** 弧长 s（夹在 [0, 长度]）处平顺后的地形高程，在采样点之间线性插值。 */
  readonly at: (s: number) => number;
  /** 采样点高程，间距 TERRAIN_STEP，最后一个采样点在路段末端。 */
  readonly samples: readonly number[];
  readonly step: number;
}

const cache = new WeakMap<SampledCurve, { ground: Ground; window: number; value: SmoothedTerrain }>();

/**
 * 沿曲线中心线的平顺地形：每个采样点取以它为中心、长 window 的窗口内原始地形的平均值，窗口超出路段两端的部分取端点处的地形。
 * 按曲线对象缓存（曲线在路段不变时不变）。
 */
export function smoothedTerrain(curve: SampledCurve, ground: Ground, window: number): SmoothedTerrain {
  const hit = cache.get(curve);
  if (hit && hit.ground === ground && hit.window === window) return hit.value;
  const value = smoothAlong(curve.length, (s) => frameAt(curve, s).point, ground, window);
  cache.set(curve, { ground, window, value });
  return value;
}

/**
 * 沿折线（点列和累计弧长）的平顺地形：下穿、上跨的贴地基线用，笔线是一条或几段曲线拼成的折线，没有 SampledCurve 对象可缓存。
 */
export function smoothedTerrainLine(points: readonly Vec2[], stations: readonly number[], ground: Ground, window: number): SmoothedTerrain {
  const length = stations[stations.length - 1] ?? 0;
  return smoothAlong(length, (s) => pointAtLength(points, stations, s).point, ground, window);
}

/** 弧长 s 处中心线位置；平顺地形只按弧长取点。 */
type PointAtLength = (s: number) => Vec2;

function smoothAlong(length: number, pointAt: PointAtLength, ground: Ground, window: number): SmoothedTerrain {
  const L = length;
  const half = window / 2;
  // 原始地形：从 −half 到 L + half，间距 RAW_STEP，窗口外取端点值
  const rawN = Math.ceil((L + window) / RAW_STEP);
  const prefix = new Float64Array(rawN + 2);
  for (let i = 0; i <= rawN; i++) {
    const s = Math.min(L, Math.max(0, -half + i * RAW_STEP));
    const p = pointAt(s);
    prefix[i + 1] = prefix[i]! + ground.heightAt(p.x, p.y);
  }
  const count = Math.ceil(L / TERRAIN_STEP);
  const step = L / count;
  const samples: number[] = [];
  for (let k = 0; k <= count; k++) {
    const c = k * step;
    // 窗口 [c − half, c + half] 对应的原始采样序号范围
    const i0 = Math.max(0, Math.round(c / RAW_STEP));
    const i1 = Math.min(rawN, Math.round((c + window) / RAW_STEP));
    samples.push((prefix[i1 + 1]! - prefix[i0]!) / (i1 - i0 + 1));
  }
  const at = (s: number): number => {
    const x = Math.min(count, Math.max(0, s / step));
    const i = Math.min(count - 1, Math.floor(x));
    return samples[i]! + (samples[i + 1]! - samples[i]!) * (x - i);
  };
  return { at, samples, step };
}

/**
 * 贴地路面高程：在 [s0, s1] 内 = 节点高程的线性插值 + P(s) − P 在 s0、s1 的线性插值，区间外取端点值。
 * s0 = 0、s1 = 路段长度时就是整条路段；几何层用路口裁剪后的区间，路口范围内保持节点高程，两者在路口处衔接。
 */
export function terrainSurface(s: number, s0: number, s1: number, z0: number, z1: number, P: (s: number) => number): number {
  if (s1 <= s0) return z0;
  const c = Math.min(s1, Math.max(s0, s));
  const u = (c - s0) / (s1 - s0);
  const p0 = P(s0);
  return z0 + (z1 - z0) * u + P(c) - (p0 + (P(s1) - p0) * u);
}
