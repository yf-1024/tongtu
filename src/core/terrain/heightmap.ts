import type { Ground } from '../ground';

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

  /** heights[j * TERRAIN_SIZE + i] 是 x = ORIGIN + i·CELL、y = ORIGIN + j·CELL 处的高度。 */
  constructor(readonly heights: Float32Array) {}

  /** 网格之外取最近边缘的高度。 */
  heightAt(x: number, y: number): number {
    const gx = clamp((x - TERRAIN_ORIGIN) / TERRAIN_CELL, 0, TERRAIN_CELLS);
    const gy = clamp((y - TERRAIN_ORIGIN) / TERRAIN_CELL, 0, TERRAIN_CELLS);
    const i = Math.min(Math.floor(gx), TERRAIN_CELLS - 1);
    const j = Math.min(Math.floor(gy), TERRAIN_CELLS - 1);
    const fx = gx - i;
    const fy = gy - j;
    const h = this.heights;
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
