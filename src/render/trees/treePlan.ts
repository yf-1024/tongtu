import type { Vec2, Vec3 } from '../../core/math/types';
import type { Ground } from '../../core/ground';
import type { JunctionGeometry, SegmentGeometry } from '../../core/geometry/types';

// 树木的散布和避让（纯函数，不依赖 three）。
// 散布：整张地图按 CELL 米的格子，每格由整数哈希决定有没有树、偏移、大小；疏密由两层低频噪声决定（树林、零星）。
// 避让：道路和路口占地（含路基边坡）登记成一组带半径的圆点，树落在任一圆内就不种。

export const TREE_CELL = 10;
const SEED = 0x7ee5;
/** 零星树的概率（每格）。 */
const SCATTER = 0.012;
/** 林区里每格有树的概率。 */
const FOREST = 0.65;
/** 远处精度只画这个比例的树。 */
export const FAR_KEEP = 0.4;

export interface Tree {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 整体缩放，约 0.75～1.35。 */
  readonly scale: number;
  /** 冠幅的横向缩放，约 0.9～1.1；和 scale 一起用，树的高矮胖瘦不同，不是整体放大。 */
  readonly stretch: number;
  /** 绕竖直轴的转角（弧度）。 */
  readonly yaw: number;
  /** 树冠亮度系数，约 0.85～1.12。 */
  readonly tint: number;
  /** 色相偏移 −1～1：负数偏黄绿，正数偏蓝绿。 */
  readonly hue: number;
  /** 远处精度也保留这棵树。 */
  readonly keepFar: boolean;
}

export function hash01(ix: number, iy: number, seed: number): number {
  let z = (Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1)) >>> 0;
  z = Math.imul(z ^ (z >>> 15), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  z = (z ^ (z >>> 16)) >>> 0;
  return z / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** 值噪声，[0, 1)。 */
function noise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash01(ix, iy, seed);
  const b = hash01(ix + 1, iy, seed);
  const c = hash01(ix, iy + 1, seed);
  const d = hash01(ix + 1, iy + 1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** (x, y) 处的树木密度系数 0～1：1 是林区中心。 */
export function forestness(x: number, y: number): number {
  const n = noise(x / 600, y / 600, SEED) * 0.65 + noise(x / 200, y / 200, SEED + 1) * 0.35;
  const t = Math.min(1, Math.max(0, (n - 0.5) / 0.12));
  return smooth(t);
}

/** 道路占地：圆点集合，按 owner 登记和移除。半径不超过 MAX_RADIUS。 */
export class RoadClearance {
  private static readonly GRID = 32;
  private readonly cells = new Map<number, number[]>();
  private readonly ownerCells = new Map<number, number[]>();

  private key(ix: number, iy: number): number {
    return (ix + 4096) * 8192 + (iy + 4096);
  }

  add(owner: number, x: number, y: number, r: number): void {
    const ix = Math.floor(x / RoadClearance.GRID);
    const iy = Math.floor(y / RoadClearance.GRID);
    const k = this.key(ix, iy);
    let cell = this.cells.get(k);
    if (!cell) this.cells.set(k, (cell = []));
    cell.push(x, y, r, owner);
    let keys = this.ownerCells.get(owner);
    if (!keys) this.ownerCells.set(owner, (keys = []));
    if (!keys.includes(k)) keys.push(k);
  }

  remove(owner: number): void {
    const keys = this.ownerCells.get(owner);
    if (!keys) return;
    for (const k of keys) {
      const cell = this.cells.get(k)!;
      const kept: number[] = [];
      for (let i = 0; i < cell.length; i += 4) if (cell[i + 3] !== owner) kept.push(cell[i]!, cell[i + 1]!, cell[i + 2]!, cell[i + 3]!);
      if (kept.length === 0) this.cells.delete(k);
      else this.cells.set(k, kept);
    }
    this.ownerCells.delete(owner);
  }

  clear(): void {
    this.cells.clear();
    this.ownerCells.clear();
  }

  blocked(x: number, y: number): boolean {
    const g = RoadClearance.GRID;
    const ix = Math.floor(x / g);
    const iy = Math.floor(y / g);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const cell = this.cells.get(this.key(ix + dx, iy + dy));
        if (!cell) continue;
        for (let i = 0; i < cell.length; i += 4) {
          const ex = cell[i]! - x;
          const ey = cell[i + 1]! - y;
          const r = cell[i + 2]!;
          if (ex * ex + ey * ey <= r * r) return true;
        }
      }
    }
    return false;
  }
}

/** 路面外缘以外留的净距（米）。 */
export const ROAD_MARGIN = 3;
/** 路基边坡 1 : 1.5：离地高度差每 1 m 多留 1.5 m。 */
const SLOPE_RATIO = 1.5;
/** 离地低于这个值（米）的路面在地下（隧道暗埋段），上面可以种树。 */
const BURIED = -6;
export const MAX_RADIUS = 31;
const STEP = 3;

type Add = (x: number, y: number, r: number) => void;

function radiusAt(ground: Ground, x: number, y: number, z: number, extra: number): number | null {
  const dz = z - ground.heightAt(x, y);
  if (dz < BURIED) return null;
  const slope = Math.abs(dz) <= 6 ? Math.abs(dz) * SLOPE_RATIO : 0;
  return Math.min(MAX_RADIUS, ROAD_MARGIN + extra + slope);
}

/** 沿 a→b 每 STEP 米加一个圆。 */
function addSpan(a: Vec3, b: Vec3, extra: number, ground: Ground, add: Add): void {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(1, Math.ceil(dist / STEP));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    const r = radiusAt(ground, x, y, a.z + (b.z - a.z) * t, extra);
    if (r !== null) add(x, y, r);
  }
}

/** 路段占地：每个横断面采样处，以路面最外两侧连线的中点为圆心、半宽加净距为半径。 */
export function addSegmentFootprint(g: SegmentGeometry, ground: Ground, add: Add): void {
  const strips = g.surfaces;
  if (strips.length === 0) return;
  const left = strips[0]!.left;
  const right = strips[strips.length - 1]!.right;
  if (left.length !== right.length) {
    for (const s of strips) addStrip(s.left, s.right, ground, add);
    return;
  }
  addStrip(left, right, ground, add);
}

/** 一条圆覆盖的最大半宽（米）：再加路外净距和边坡也不超过 MAX_RADIUS。 */
const STRIP_MAX_HALF = 18;

function addStrip(left: readonly Vec3[], right: readonly Vec3[], ground: Ground, add: Add): void {
  // 半宽加净距超过 MAX_RADIUS 时圆被截短、盖不到外侧（主辅路组合路段宽约 70 m）：横向切成几条分别登记
  let widest = 0;
  for (let i = 0; i < left.length; i++) widest = Math.max(widest, Math.hypot(left[i]!.x - right[i]!.x, left[i]!.y - right[i]!.y));
  const parts = Math.ceil(widest / 2 / STRIP_MAX_HALF);
  if (parts > 1) {
    const lerp = (f: number) => left.map((a, i) => {
      const b = right[i]!;
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f };
    });
    for (let k = 0; k < parts; k++) addStrip(lerp(k / parts), lerp((k + 1) / parts), ground, add);
    return;
  }
  const mid = (i: number): Vec3 => {
    const a = left[i]!;
    const b = right[i]!;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
  };
  const half = (i: number): number => Math.hypot(left[i]!.x - right[i]!.x, left[i]!.y - right[i]!.y) / 2;
  if (left.length === 1) {
    addSpan(mid(0), mid(0), half(0), ground, add);
    return;
  }
  for (let i = 0; i + 1 < left.length; i++) {
    // 半宽取两端较大者，沿段不随位置变，宁可多清一点
    addSpan(mid(i), mid(i + 1), Math.max(half(i), half(i + 1)), ground, add);
  }
}

function inside(poly: readonly Vec2[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** 路口占地：车行道多边形和人行道转角的轮廓，加上多边形内部的格点。 */
export function addJunctionFootprint(j: JunctionGeometry, ground: Ground, add: Add): void {
  const outline = (poly: readonly Vec3[]): void => {
    for (let i = 0; i < poly.length; i++) addSpan(poly[i]!, poly[(i + 1) % poly.length]!, 0, ground, add);
  };
  if (j.polygon.length < 3) return;
  outline(j.polygon);
  for (const c of j.sidewalkCorners) outline(c);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of j.polygon) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  for (let x = minX; x <= maxX; x += STEP * 2) {
    for (let y = minY; y <= maxY; y += STEP * 2) {
      if (!inside(j.polygon, x, y)) continue;
      const r = radiusAt(ground, x, y, j.position.z, STEP);
      if (r !== null) add(x, y, r);
    }
  }
}

/** 矩形 [x0, x1) × [y0, y1) 内的树（格子的偏移后位置落在矩形内才算）。 */
export function treesIn(x0: number, y0: number, x1: number, y1: number, ground: Ground, clearance: RoadClearance): Tree[] {
  const near: Tree[] = [];
  const far: Tree[] = [];
  const i0 = Math.floor(x0 / TREE_CELL);
  const i1 = Math.ceil(x1 / TREE_CELL);
  const j0 = Math.floor(y0 / TREE_CELL);
  const j1 = Math.ceil(y1 / TREE_CELL);
  for (let j = j0; j < j1; j++) {
    for (let i = i0; i < i1; i++) {
      const p = SCATTER + (FOREST - SCATTER) * forestness((i + 0.5) * TREE_CELL, (j + 0.5) * TREE_CELL);
      if (hash01(i, j, SEED + 2) >= p) continue;
      const x = (i + 0.1 + 0.8 * hash01(i, j, SEED + 3)) * TREE_CELL;
      const y = (j + 0.1 + 0.8 * hash01(i, j, SEED + 4)) * TREE_CELL;
      if (x < x0 || x >= x1 || y < y0 || y >= y1) continue;
      if (clearance.blocked(x, y)) continue;
      // 树不长在水里
      if ((ground.waterLevelAt?.(x, y) ?? -Infinity) > -Infinity) continue;
      const keepFar = hash01(i, j, SEED + 5) < FAR_KEEP;
      const tree: Tree = {
        x,
        y,
        z: ground.heightAt(x, y) - 0.1,
        scale: 0.75 + 0.6 * hash01(i, j, SEED + 6),
        stretch: 0.9 + 0.2 * hash01(i, j, SEED + 9),
        yaw: hash01(i, j, SEED + 7) * Math.PI * 2,
        tint: 0.85 + 0.27 * hash01(i, j, SEED + 8),
        hue: 2 * hash01(i, j, SEED + 10) - 1,
        keepFar,
      };
      (keepFar ? far : near).push(tree);
    }
  }
  // 保留的树排在前面：远处精度只画前 keepCount 棵
  return far.concat(near);
}
