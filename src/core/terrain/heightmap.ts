import type { Ground, RiverInfo } from '../ground';
import type { RiverLine } from './water';

// 高度图地面：规则网格，格距 16 m，覆盖以原点为中心的方形区域。
// 每个格子沿"左下—右上"对角线分成两个三角形，在三角形上线性插值；渲染网格用同样的划分，拾取的点才落在画出来的地面上。

/** 格距（米）。 */
export const TERRAIN_CELL = 16;
/** 每边的格子数：625 × 16 = 10 km。 */
export const TERRAIN_CELLS = 625;
/** 每边的高度值个数。 */
export const TERRAIN_SIZE = TERRAIN_CELLS + 1;
/** 网格西南角的坐标（米）：网格以原点为中心。 */
export const TERRAIN_ORIGIN = -(TERRAIN_CELLS * TERRAIN_CELL) / 2;

export class HeightmapGround implements Ground {
  readonly flat = false;

  /**
   * heights[j * TERRAIN_SIZE + i] 是 x = ORIGIN + i·CELL、y = ORIGIN + j·CELL 处的高度（河床 / 湖底）。
   * water 是同尺寸的水面高程图，没有水的格子是 NO_WATER（-1000）；没有水系的地形为 null。
   * 水面图在水体周围一圈（岸坡范围）也写水面高程，岸上的地面高于它，所以插值后取"水面高于地面"的部分就是水。
   */
  constructor(
    readonly heights: Float32Array,
    readonly water: Float32Array | null = null,
    readonly rivers: readonly RiverLine[] = [],
  ) {
    if (water) this.waterLevelAt = (x, y) => this.waterLevel(water, x, y);
    if (rivers.length > 0) this.riverAt = (x, y) => nearestRiver(rivers, x, y);
  }

  readonly waterLevelAt?: (x: number, y: number) => number;
  readonly riverAt?: (x: number, y: number) => RiverInfo | null;

  private waterLevel(water: Float32Array, x: number, y: number): number {
    const level = this.interpolate(water, x, y);
    return level > this.heightAt(x, y) ? level : -Infinity;
  }

  /** 网格之外取最近边缘的高度。 */
  heightAt(x: number, y: number): number {
    return this.interpolate(this.heights, x, y);
  }

  private interpolate(h: Float32Array, x: number, y: number): number {
    const gx = clamp((x - TERRAIN_ORIGIN) / TERRAIN_CELL, 0, TERRAIN_CELLS);
    const gy = clamp((y - TERRAIN_ORIGIN) / TERRAIN_CELL, 0, TERRAIN_CELLS);
    const i = Math.min(Math.floor(gx), TERRAIN_CELLS - 1);
    const j = Math.min(Math.floor(gy), TERRAIN_CELLS - 1);
    const fx = gx - i;
    const fy = gy - j;
    const k = j * TERRAIN_SIZE + i;
    const h00 = h[k]!;
    const h10 = h[k + 1]!;
    const h01 = h[k + TERRAIN_SIZE]!;
    const h11 = h[k + TERRAIN_SIZE + 1]!;
    // 对角线 (0,0)—(1,1)：fx ≥ fy 在右下三角形，否则在左上三角形
    return fx >= fy ? h00 + fx * (h10 - h00) + fy * (h11 - h10) : h00 + fx * (h11 - h01) + fy * (h01 - h00);
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 点到各条河中心线折线的最近距离（只在点已经在水里、要判断通航孔和大河小河时才查）；离最近的河超过一个河宽时为 null。 */
function nearestRiver(rivers: readonly RiverLine[], x: number, y: number): RiverInfo | null {
  let best: RiverInfo | null = null;
  for (const r of rivers) {
    const pts = r.points;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? clamp(((x - a.x) * dx + (y - a.y) * dy) / len2, 0, 1) : 0;
      const d = Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t));
      if (!best || d < best.distance) best = { distance: d, width: r.width };
    }
  }
  // 离中心线超过一整个河宽的水不是这条河的（如湖），按湖处理
  return best && best.distance <= best.width ? best : null;
}
