import { BufferAttribute, BufferGeometry } from 'three';
import type { Ground } from '../core/ground';
import { NO_WATER } from '../core/terrain/water';
import { HeightmapGround, TERRAIN_CELL, TERRAIN_CELLS, TERRAIN_ORIGIN, TERRAIN_SIZE } from '../core/terrain/heightmap';

// 起伏地形的网格：按高度图的格子建，每个格子沿"左下—右上"对角线分成两个三角形，与 HeightmapGround.heightAt 的插值一致，
// 最细精度（stride 1）的网格上，拾取点落在画出来的地面上。

/** 分块的边长（格）。 */
export const CHUNK_CELLS = 32;
/** 每边的块数：覆盖整个高度图（最后一排块有一部分在高度图外，取边缘高度）。 */
export const CHUNK_COUNT = Math.ceil(TERRAIN_CELLS / CHUNK_CELLS);
/** 裙边向下延伸的距离（米）：盖住相邻块精度不同造成的缝。 */
export const SKIRT_DEPTH = 30;

const heightsCache = new WeakMap<Ground, Float32Array>();

/** 地面在高度图网格点上的高度。HeightmapGround 直接用它的数据，其他起伏地面按 heightAt 采样一次。 */
export function terrainHeights(ground: Ground): Float32Array {
  if (ground instanceof HeightmapGround) return ground.heights;
  let heights = heightsCache.get(ground);
  if (!heights) {
    heights = new Float32Array(TERRAIN_SIZE * TERRAIN_SIZE);
    for (let j = 0; j < TERRAIN_SIZE; j++) {
      for (let i = 0; i < TERRAIN_SIZE; i++) {
        heights[j * TERRAIN_SIZE + i] = ground.heightAt(TERRAIN_ORIGIN + i * TERRAIN_CELL, TERRAIN_ORIGIN + j * TERRAIN_CELL);
      }
    }
    heightsCache.set(ground, heights);
  }
  return heights;
}

/** 地面的水面高程图（只有带水系的高度图地面有）。 */
export function terrainWater(ground: Ground): Float32Array | null {
  return ground instanceof HeightmapGround ? ground.water : null;
}

/** 水深（米）达到这个值，河床着色按"全湿"处理。 */
const WET_FULL_DEPTH = 1.5;

export interface TerrainGeometryOptions {
  /** 水面高程图；给了就按顶点写 `aWet`（河床着色用），没给全为 0。 */
  readonly water?: Float32Array | null;
  /** 起始格（高度图下标）。 */
  readonly i0: number;
  readonly j0: number;
  /** 覆盖的格数（每边），必须是 stride 的整数倍。 */
  readonly cells: number;
  /** 每个网格格子含几个高度图格子。 */
  readonly stride: number;
  /** 四周加向下的裙边。 */
  readonly skirt: boolean;
  /** 带法线（按高度图中心差分，相邻块、各精度的法线一致）。 */
  readonly normals: boolean;
}

/** 高度图在 (i, j) 处的高度；下标超出范围取边缘。 */
function at(heights: Float32Array, i: number, j: number): number {
  const ci = i < 0 ? 0 : i > TERRAIN_CELLS ? TERRAIN_CELLS : i;
  const cj = j < 0 ? 0 : j > TERRAIN_CELLS ? TERRAIN_CELLS : j;
  return heights[cj * TERRAIN_SIZE + ci]!;
}

/**
 * 粗网格顶点的高度：取以它为中心、边长 stride 格的范围内 3 × 3 个采样点的最小值。
 * 粗三角形不会高出真实地面太多，贴地的路面不会被远处的草地盖住；stride 为 1 时就是高度图的值。
 */
function pooled(heights: Float32Array, i: number, j: number, stride: number): number {
  if (stride === 1) return at(heights, i, j);
  const half = stride / 2;
  let low = Infinity;
  for (let dj = -half; dj <= half; dj += half) {
    for (let di = -half; di <= half; di += half) low = Math.min(low, at(heights, i + di, j + dj));
  }
  return low;
}

/** Three.js 坐标下的地形网格：顶点 x = 东、z = −北（见 coords.ts）。 */
export function terrainGeometry(heights: Float32Array, o: TerrainGeometryOptions): BufferGeometry {
  const n = o.cells / o.stride;
  const side = n + 1;
  const gridCount = side * side;
  const skirtCount = o.skirt ? 4 * side : 0;
  const count = gridCount + skirtCount;
  const position = new Float32Array(count * 3);
  // 裙边顶点标 1，其余 0：地下视图里裙边整体丢掉
  const wet = new Float32Array(count);
  const skirtMark = new Float32Array(count);
  skirtMark.fill(1, gridCount);
  const normal = o.normals ? new Float32Array(count * 3) : null;
  const step = 2 * TERRAIN_CELL;

  const put = (k: number, i: number, j: number, drop: number): void => {
    const h = pooled(heights, i, j, o.stride);
    position[3 * k] = TERRAIN_ORIGIN + i * TERRAIN_CELL;
    position[3 * k + 1] = h - drop;
    position[3 * k + 2] = -(TERRAIN_ORIGIN + j * TERRAIN_CELL);
    if (o.water && drop === 0) {
      const depth = at(o.water, i, j) - at(heights, i, j);
      wet[k] = depth <= 0 ? 0 : Math.min(depth / WET_FULL_DEPTH, 1);
    }
    if (normal) {
      const dx = (at(heights, i + 1, j) - at(heights, i - 1, j)) / step;
      const dy = (at(heights, i, j + 1) - at(heights, i, j - 1)) / step;
      const len = Math.hypot(dx, dy, 1);
      // core 法线 (−dx, −dy, 1) → Three.js (x, z, −y)
      normal[3 * k] = -dx / len;
      normal[3 * k + 1] = 1 / len;
      normal[3 * k + 2] = dy / len;
    }
  };

  for (let b = 0; b < side; b++) {
    for (let a = 0; a < side; a++) put(b * side + a, o.i0 + a * o.stride, o.j0 + b * o.stride, 0);
  }
  const index: number[] = [];
  for (let b = 0; b < n; b++) {
    for (let a = 0; a < n; a++) {
      const k00 = b * side + a;
      const k10 = k00 + 1;
      const k01 = k00 + side;
      const k11 = k01 + 1;
      // 对角线 (0,0)—(1,1)；从上方看逆时针
      index.push(k00, k10, k11, k00, k11, k01);
    }
  }
  if (o.skirt) {
    // 四条边依次：南、北、西、东；每条边 side 个裙边顶点，与边上的网格顶点一一对应
    const edges: { grid: (t: number) => number; i: (t: number) => number; j: (t: number) => number }[] = [
      { grid: (t) => t, i: (t) => o.i0 + t * o.stride, j: () => o.j0 },
      { grid: (t) => n * side + t, i: (t) => o.i0 + t * o.stride, j: () => o.j0 + n * o.stride },
      { grid: (t) => t * side, i: () => o.i0, j: (t) => o.j0 + t * o.stride },
      { grid: (t) => t * side + n, i: () => o.i0 + n * o.stride, j: (t) => o.j0 + t * o.stride },
    ];
    edges.forEach((e, edge) => {
      const base = gridCount + edge * side;
      for (let t = 0; t < side; t++) put(base + t, e.i(t), e.j(t), SKIRT_DEPTH);
      for (let t = 0; t < n; t++) {
        index.push(e.grid(t), base + t, base + t + 1, e.grid(t), base + t + 1, e.grid(t + 1));
      }
    });
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('aSkirt', new BufferAttribute(skirtMark, 1));
  geometry.setAttribute('aWet', new BufferAttribute(wet, 1));
  if (normal) geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}

/** 该块（含右、上边界的顶点）里有没有水：任一顶点水面高于河床。 */
export function chunkHasWater(heights: Float32Array, water: Float32Array, ci: number, cj: number): boolean {
  const i0 = ci * CHUNK_CELLS;
  const j0 = cj * CHUNK_CELLS;
  for (let j = j0; j <= Math.min(j0 + CHUNK_CELLS, TERRAIN_CELLS); j++) {
    for (let i = i0; i <= Math.min(i0 + CHUNK_CELLS, TERRAIN_CELLS); i++) {
      const k = j * TERRAIN_SIZE + i;
      if (water[k]! > heights[k]!) return true;
    }
  }
  return false;
}

/**
 * 水面网格（Three.js 坐标）：与高度图同样的格距和对角线，只含至少一个顶点有水的格子。
 * 顶点高度是水面高程，岸上的顶点水面低于地面，被地形盖住，岸线由深度测试画出；`aDepth` 是顶点处的水深（岸上为 0）。
 * 水面图在水体之外是 NO_WATER，这样的顶点（只会出现在含水格子的边缘之外，不会进入三角形）放到河床下。
 */
export function waterGeometry(heights: Float32Array, water: Float32Array, ci: number, cj: number): BufferGeometry {
  const n = CHUNK_CELLS;
  const side = n + 1;
  const position = new Float32Array(side * side * 3);
  const normal = new Float32Array(side * side * 3);
  const depth = new Float32Array(side * side);
  const i0 = ci * CHUNK_CELLS;
  const j0 = cj * CHUNK_CELLS;
  for (let b = 0; b < side; b++) {
    for (let a = 0; a < side; a++) {
      const k = b * side + a;
      const h = at(heights, i0 + a, j0 + b);
      const w = at(water, i0 + a, j0 + b);
      position[3 * k] = TERRAIN_ORIGIN + (i0 + a) * TERRAIN_CELL;
      position[3 * k + 1] = w > NO_WATER / 2 ? w : h - 1;
      position[3 * k + 2] = -(TERRAIN_ORIGIN + (j0 + b) * TERRAIN_CELL);
      normal[3 * k + 1] = 1;
      depth[k] = Math.max(w - h, 0);
    }
  }
  const index: number[] = [];
  for (let b = 0; b < n; b++) {
    for (let a = 0; a < n; a++) {
      const k00 = b * side + a;
      if (!(depth[k00]! > 0 || depth[k00 + 1]! > 0 || depth[k00 + side]! > 0 || depth[k00 + side + 1]! > 0)) continue;
      index.push(k00, k00 + 1, k00 + side + 1, k00, k00 + side + 1, k00 + side);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  geometry.setAttribute('aDepth', new BufferAttribute(depth, 1));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  return geometry;
}
