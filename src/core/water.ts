import { type Ground, waterDepthAt } from './ground';

// 水上修路的取值和地面查询（决策记录"水上修路规则"）。
// 取值已按 GB 50139-2014《内河通航标准》、CJJ 11-2011 核对，对照见 `docs/standards/摘要/桥梁与航道.md`；桥墩水深和离岸线距离规范没有条文，是游戏取值。

/** 河宽不小于此值（米）的是大河（通航），湖也按大河算；小于它的是小河。 */
export const BIG_RIVER_WIDTH = 60;
/** 桥底离水面的最小净空（米）：大河、小河。 */
export const CLEARANCE_BIG = 8;
export const CLEARANCE_SMALL = 2;
/** 大河中心线两侧各这么宽（米）是通航孔，不能立桥墩。 */
export const CHANNEL_HALF_WIDTH = 25;
/** 桥墩立在水里时，水深不能超过此值（米）。 */
export const PIER_MAX_WATER_DEPTH = 8;
/** 水下隧道的路面至少低于河床 / 湖底这么多（米）：暗埋段深度 4.7 m 加顶板覆土 2 m（GB 50139 第 5.3.2 条）。 */
export const TUNNEL_BELOW_BED = 6.7;
/** 地面路、路口、隧道敞开段、路基边坡脚离岸线至少这么远（米）。 */
export const SHORE_MARGIN = 10;

/** (x, y) 处的水面高程，没有水为 -Infinity。 */
export function waterLevelOf(ground: Ground, x: number, y: number): number {
  return ground.waterLevelAt?.(x, y) ?? -Infinity;
}

/** 地面里有没有水（没有时所有水上规则直接跳过）。 */
export function hasWater(ground: Ground): boolean {
  return ground.waterLevelAt !== undefined;
}

/** 水中 (x, y) 处是大河（含湖）还是小河。 */
export function isBigWater(ground: Ground, x: number, y: number): boolean {
  const river = ground.riverAt?.(x, y);
  return !river || river.width >= BIG_RIVER_WIDTH;
}

/** 水中 (x, y) 处桥底离水面的最小净空。 */
export function clearanceAt(ground: Ground, x: number, y: number): number {
  return isBigWater(ground, x, y) ? CLEARANCE_BIG : CLEARANCE_SMALL;
}

/** (x, y) 在大河的通航孔里（水中、离中心线不到 CHANNEL_HALF_WIDTH）。 */
export function inChannel(ground: Ground, x: number, y: number): boolean {
  if (waterLevelOf(ground, x, y) === -Infinity) return false;
  const river = ground.riverAt?.(x, y);
  return !!river && river.width >= BIG_RIVER_WIDTH && river.distance < CHANNEL_HALF_WIDTH;
}

/** 桥墩柱子立在 (x, y) 会不会被水挡住：水深超过 PIER_MAX_WATER_DEPTH，或在通航孔里。 */
export function pierBlockedByWater(ground: Ground, x: number, y: number): boolean {
  if (waterLevelOf(ground, x, y) === -Infinity) return false;
  return waterDepthAt(ground, x, y) > PIER_MAX_WATER_DEPTH || inChannel(ground, x, y);
}

/** 从 (x, y) 沿单位方向 (dx, dy) 走到第一处水的距离（米，步长 1 m，最多 max）；max 内没有水返回 max。 */
export function shoreGap(ground: Ground, x: number, y: number, dx: number, dy: number, max = SHORE_MARGIN): number {
  for (let d = 0; d < max; d++) {
    if (waterLevelOf(ground, x + dx * d, y + dy * d) > -Infinity) return d;
  }
  return max;
}
