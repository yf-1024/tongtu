import { TERRAIN_CELL, TERRAIN_CELLS, TERRAIN_ORIGIN, TERRAIN_SIZE } from './heightmap';
import { hash01, valueNoise } from './noise';

// 水系生成（生成器版本 4）：在已有的高度图上画 1 条主河、0～1 条支流、1～2 个湖。
// 河床和岸坡直接改写高度图；水面另存一张同尺寸的水面高程图，没有水的地方是 NO_WATER。
// 只用整数哈希、加减乘除、Math.floor 和 Math.sqrt（IEEE 要求精确舍入），不用三角函数、exp、pow，各浏览器逐位相同。

/** 水面高程图里"这里没有水"的值：远低于任何地面，插值也不会高出地面。 */
export const NO_WATER = -1000;

/** 路径采样间距（米）。 */
const PATH_STEP = 40;
/** 路径最多采样点数：地图边长 10 km，弯曲后仍远小于此。 */
const PATH_MAX_POINTS = 700;
/** 河岸坡度：水面往外每走 1 m 抬高多少米（岸边缓坡，之后过渡到原地形）。 */
const BANK_SLOPE = 0.04;
/** 河岸过渡带宽度（米）：从岸边缓坡渐变到原地形。 */
const RIVER_BANK_WIDTH = 300;
const LAKE_BANK_WIDTH = 200;
/** 主河水面往下游每米至少降低多少米（0.2 m/km）。 */
const MIN_DROP_PER_METER = 0.0002;
/** 支流水面往上游每米升高多少米。 */
const TRIBUTARY_RISE_PER_METER = 0.0008;

const HALF_MAP = (TERRAIN_CELLS * TERRAIN_CELL) / 2;

interface Point {
  readonly x: number;
  readonly y: number;
}

/** 一条河：中心线采样点、各点的半宽和水面高程，深度整条河相同。 */
interface River {
  readonly points: Point[];
  readonly halfWidth: number[];
  readonly level: number[];
  readonly depth: number;
}

interface Lake {
  readonly cx: number;
  readonly cy: number;
  /** 长轴方向（单位向量）。 */
  readonly ux: number;
  readonly uy: number;
  readonly a: number;
  readonly b: number;
  readonly level: number;
  readonly depth: number;
}

/** 一条河的中心线（供规则判断通航孔和大河、小河）：width 是整条河的宽度（最大半宽的两倍）。 */
export interface RiverLine {
  readonly points: readonly Point[];
  readonly width: number;
}

export interface WaterResult {
  readonly heights: Float32Array;
  readonly water: Float32Array;
  readonly rivers: readonly RiverLine[];
}

/** 双线性采样高度图，只用来给路径定向，与 HeightmapGround 的三角形插值不必一致。 */
function sample(h: Float32Array, x: number, y: number): number {
  const gx = Math.min(Math.max((x - TERRAIN_ORIGIN) / TERRAIN_CELL, 0), TERRAIN_CELLS - 1e-6);
  const gy = Math.min(Math.max((y - TERRAIN_ORIGIN) / TERRAIN_CELL, 0), TERRAIN_CELLS - 1e-6);
  const i = Math.floor(gx);
  const j = Math.floor(gy);
  const fx = gx - i;
  const fy = gy - j;
  const k = j * TERRAIN_SIZE + i;
  const top = h[k]! + fx * (h[k + 1]! - h[k]!);
  const bottom = h[k + TERRAIN_SIZE]! + fx * (h[k + TERRAIN_SIZE + 1]! - h[k + TERRAIN_SIZE]!);
  return top + fy * (bottom - top);
}

function smoothStep(t: number): number {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}

function normalize(x: number, y: number): Point {
  const len = Math.sqrt(x * x + y * y);
  return len > 1e-9 ? { x: x / len, y: y / len } : { x: 1, y: 0 };
}

/** 地图边上的点：edge 0 西、1 东、2 南、3 北；offset 是沿边的位置（米，离边中点）。 */
function edgePoint(edge: number, offset: number): Point {
  switch (edge) {
    case 0:
      return { x: -HALF_MAP, y: offset };
    case 1:
      return { x: HALF_MAP, y: offset };
    case 2:
      return { x: offset, y: -HALF_MAP };
    default:
      return { x: offset, y: HALF_MAP };
  }
}

/**
 * 从 start 出发朝 waypoints 依次前进，步长 PATH_STEP：方向 = 朝下一个路点 + 低频摆动 + 朝较低一侧的牵引，
 * 再与上一步的方向平滑混合。走出地图边界、到达最后一个路点附近（stopNear > 0 时）或步数用完就停。
 */
function marchPath(base: Float32Array, start: Point, waypoints: Point[], noiseSeed: number, stopNear: number): Point[] {
  const points: Point[] = [start];
  let pos = start;
  let dir = normalize(waypoints[0]!.x - start.x, waypoints[0]!.y - start.y);
  let target = 0;
  for (let step = 1; step < PATH_MAX_POINTS; step++) {
    const goal = waypoints[target]!;
    const toX = goal.x - pos.x;
    const toY = goal.y - pos.y;
    const dist = Math.sqrt(toX * toX + toY * toY);
    if (target < waypoints.length - 1 && dist < 150) {
      target++;
      continue;
    }
    if (stopNear > 0 && target === waypoints.length - 1 && dist < stopNear) break;
    const toGoal = normalize(toX, toY);
    // dir 的左侧法向
    const lx = -dir.y;
    const ly = dir.x;
    const sway = (valueNoise(step / 20 + 50, 0.5, noiseSeed) - 0.5) * 2;
    const hLeft = sample(base, pos.x + lx * 200, pos.y + ly * 200);
    const hRight = sample(base, pos.x - lx * 200, pos.y - ly * 200);
    const pull = Math.min(Math.max((hRight - hLeft) * 0.05, -0.8), 0.8);
    const want = normalize(toGoal.x + lx * (sway * 0.6 + pull), toGoal.y + ly * (sway * 0.6 + pull));
    // 快到终点（汇入点）时直接朝它走，否则惯性会让路径绕圈
    const inertia = stopNear > 0 && target === waypoints.length - 1 && dist < 150 ? 0 : 0.85;
    dir = normalize(dir.x * inertia + want.x * (1 - inertia), dir.y * inertia + want.y * (1 - inertia));
    pos = { x: pos.x + dir.x * PATH_STEP, y: pos.y + dir.y * PATH_STEP };
    points.push(pos);
    if (stopNear <= 0 && (Math.abs(pos.x) >= HALF_MAP - 20 || Math.abs(pos.y) >= HALF_MAP - 20)) break;
  }
  return points;
}

function mainRiver(base: Float32Array, seed: number): River {
  const rnd = (k: number): number => hash01(k, 101, seed);
  const startEdge = Math.floor(rnd(1) * 4);
  const endEdge = startEdge ^ 1;
  let p0 = edgePoint(startEdge, (rnd(2) - 0.5) * 4000);
  let p1 = edgePoint(endEdge, (rnd(3) - 0.5) * 4000);
  // 从较高的一端流向较低的一端
  if (sample(base, p1.x * 0.98, p1.y * 0.98) > sample(base, p0.x * 0.98, p0.y * 0.98)) [p0, p1] = [p1, p0];
  const along = normalize(p1.x - p0.x, p1.y - p0.y);
  // 中间路点离地图中心 300～1200 m，保证河穿过开局平原附近
  const offset = (300 + rnd(4) * 900) * (rnd(5) < 0.5 ? -1 : 1);
  const mid = { x: -along.y * offset, y: along.x * offset };
  const exit = { x: p1.x * 1.05, y: p1.y * 1.05 };
  const points = marchPath(base, p0, [mid, exit], (seed ^ 0x1b873593) >>> 0, 0);

  const baseHalf = 30 + rnd(6) * 30;
  const widthSeed = (seed ^ 0x85ebca6b) >>> 0;
  const halfWidth: number[] = [];
  const level: number[] = [];
  const near = points.map((p) => sample(base, p.x, p.y));
  for (let i = 0; i < points.length; i++) {
    halfWidth.push(baseHalf * (1 + 0.2 * (valueNoise(i / 12 + 20, 0.5, widthSeed) - 0.5) * 2));
    // 水面取沿河 ±3 个采样点的平均地形再压低半米，且不高于上一点（往下游单调降低）
    let sum = 0;
    let n = 0;
    for (let d = -3; d <= 3; d++) {
      const k = i + d;
      if (k < 0 || k >= points.length) continue;
      sum += near[k]!;
      n++;
    }
    const target = sum / n - 0.5;
    level.push(i === 0 ? target : Math.min(level[i - 1]! - MIN_DROP_PER_METER * PATH_STEP, target));
  }
  return { points, halfWidth, level, depth: 4 + rnd(7) * 2 };
}

/** 一条支流汇入主河第 joinIndex 个采样点时的走向；没走到汇入点附近时为 null。 */
function tributaryPath(base: Float32Array, seed: number, main: River, joinIndex: number, side: number, offset: number): River | null {
  const n = main.points.length;
  const join = main.points[joinIndex]!;
  const a = main.points[Math.min(joinIndex + 1, n - 1)]!;
  const b = main.points[Math.max(joinIndex - 1, 0)]!;
  const along = normalize(a.x - b.x, a.y - b.y);
  // 从与主河大致垂直的一侧地图边出发
  const edge = Math.abs(along.x) > Math.abs(along.y) ? (side < 0 ? 2 : 3) : side < 0 ? 0 : 1;
  const points = marchPath(base, edgePoint(edge, offset), [join], (seed ^ 0xcc9e2d51) >>> 0, 45);
  const last = points[points.length - 1]!;
  if (Math.hypot(last.x - join.x, last.y - join.y) > 90) return null;
  points.push(join);
  const total = points.length;
  const rnd = (k: number): number => hash01(k, 202, seed);
  const halfWidth: number[] = [];
  const level: number[] = [];
  for (let i = 0; i < total; i++) {
    halfWidth.push(12 + rnd(5) * 8);
    level.push(main.level[joinIndex]! + TRIBUTARY_RISE_PER_METER * PATH_STEP * (total - 1 - i));
  }
  return { points, halfWidth, level, depth: 2 + rnd(6) };
}

/** 水面高出地面的平均值（米）：越小，支流沿线越不需要把地面垫高。 */
function levelOverTerrain(base: Float32Array, river: River): number {
  let sum = 0;
  for (let i = 0; i < river.points.length; i++) {
    const p = river.points[i]!;
    sum += Math.max(0, river.level[i]! - sample(base, p.x, p.y));
  }
  return sum / river.points.length;
}

function tributary(base: Float32Array, seed: number, main: River): River | null {
  const rnd = (k: number): number => hash01(k, 202, seed);
  if (rnd(1) >= 0.7) return null;
  // 汇入点在主河中间 30%～70%、两侧各试 5 个：取地形最不需要垫高的一条
  const offset = (rnd(4) - 0.5) * 4000;
  let best: River | null = null;
  let bestScore = Infinity;
  for (let side = -1; side <= 1; side += 2) {
    for (let c = 0; c < 5; c++) {
      const joinIndex = Math.floor(main.points.length * (0.3 + 0.1 * c));
      const river = tributaryPath(base, seed, main, joinIndex, side, offset);
      if (!river) continue;
      const score = levelOverTerrain(base, river);
      if (score < bestScore) {
        bestScore = score;
        best = river;
      }
    }
  }
  return best;
}

function lakes(base: Float32Array, seed: number, rivers: River[]): Lake[] {
  const rnd = (k: number): number => hash01(k, 303, seed);
  const count = rnd(1) < 0.4 ? 2 : 1;
  const result: Lake[] = [];
  for (let n = 0; n < count; n++) {
    let best: Lake | null = null;
    let bestScore = Infinity;
    for (let c = 0; c < 16; c++) {
      const k = 10 + n * 100 + c * 8;
      const dir = normalize(rnd(k) * 2 - 1, rnd(k + 1) * 2 - 1);
      const dist = 1000 + rnd(k + 2) * 2200;
      const cx = dir.x * dist;
      const cy = dir.y * dist;
      const a = 220 + rnd(k + 3) * 280;
      const b = a * (0.6 + rnd(k + 4) * 0.3);
      const axis = normalize(rnd(k + 5) * 2 - 1, rnd(k + 6) * 2 - 1);
      if (Math.abs(cx) + a * 1.4 > HALF_MAP - 400 || Math.abs(cy) + a * 1.4 > HALF_MAP - 400) continue;
      // 离河和已有的湖都留出距离，湖周围的缓坡不压到河上
      let clear = true;
      for (const r of rivers) for (const p of r.points) if (Math.hypot(p.x - cx, p.y - cy) < a * 1.4 + 450) clear = false;
      for (const l of result) if (Math.hypot(l.cx - cx, l.cy - cy) < (l.a + a) * 1.4 + 500) clear = false;
      if (!clear) continue;
      // 在岸线上取 8 点：高差最小的候选最平缓，水面取其中最低的高度再压低 0.2 m
      let lo = Infinity;
      let hi = -Infinity;
      for (let r = 0; r < 8; r++) {
        const u = (r / 8) * 2 - 1;
        const v = r % 2 === 0 ? 1 - Math.abs(u) : -(1 - Math.abs(u));
        const e = normalize(u, v);
        const px = cx + e.x * a * axis.x - e.y * b * axis.y;
        const py = cy + e.x * a * axis.y + e.y * b * axis.x;
        const h = sample(base, px, py);
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
      const score = hi - lo;
      if (score < bestScore) {
        bestScore = score;
        best = { cx, cy, ux: axis.x, uy: axis.y, a, b, level: lo - 0.2, depth: 3 + rnd(k + 7) * 5 };
      }
    }
    if (best) result.push(best);
  }
  return result;
}

/**
 * 岸线以外的高度：从岸边缓坡渐变到"原地形抬到水面以上 0.3 m"，所以岸上不会被水淹，
 * 过渡带边缘只在原地形低于水面时才比原地形高（河谷底比水面低的地方筑成缓坡）。
 */
function bankHeight(terrain: number, level: number, x: number, bankWidth: number): number {
  const t = smoothStep(x / bankWidth);
  return (1 - t) * (level + BANK_SLOPE * x) + t * Math.max(terrain, level + 0.3);
}

/** 把候选值写进结果：同一格被多个水体覆盖时取较低的高度对应的那个水面。 */
function put(heights: Float32Array, water: Float32Array, k: number, h: number, level: number, touched: Uint8Array): void {
  if (!touched[k] || h < heights[k]!) {
    heights[k] = h;
    water[k] = level;
    touched[k] = 1;
  }
}

function carveRiver(base: Float32Array, river: River, heights: Float32Array, water: Float32Array, touched: Uint8Array): void {
  const count = TERRAIN_SIZE * TERRAIN_SIZE;
  const nearest = new Float32Array(count).fill(Infinity);
  const along = new Float32Array(count);
  let maxHalf = 0;
  for (const w of river.halfWidth) maxHalf = Math.max(maxHalf, w);
  const reach = maxHalf + RIVER_BANK_WIDTH;
  for (let i = 0; i + 1 < river.points.length; i++) {
    const p = river.points[i]!;
    const q = river.points[i + 1]!;
    const sx = q.x - p.x;
    const sy = q.y - p.y;
    const len2 = sx * sx + sy * sy;
    const i0 = Math.max(0, Math.floor((Math.min(p.x, q.x) - reach - TERRAIN_ORIGIN) / TERRAIN_CELL));
    const i1 = Math.min(TERRAIN_CELLS, Math.ceil((Math.max(p.x, q.x) + reach - TERRAIN_ORIGIN) / TERRAIN_CELL));
    const j0 = Math.max(0, Math.floor((Math.min(p.y, q.y) - reach - TERRAIN_ORIGIN) / TERRAIN_CELL));
    const j1 = Math.min(TERRAIN_CELLS, Math.ceil((Math.max(p.y, q.y) + reach - TERRAIN_ORIGIN) / TERRAIN_CELL));
    for (let j = j0; j <= j1; j++) {
      for (let ii = i0; ii <= i1; ii++) {
        const cx = TERRAIN_ORIGIN + ii * TERRAIN_CELL;
        const cy = TERRAIN_ORIGIN + j * TERRAIN_CELL;
        let t = len2 > 0 ? ((cx - p.x) * sx + (cy - p.y) * sy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const dx = cx - (p.x + sx * t);
        const dy = cy - (p.y + sy * t);
        const d = Math.sqrt(dx * dx + dy * dy);
        const k = j * TERRAIN_SIZE + ii;
        if (d < nearest[k]!) {
          nearest[k] = d;
          along[k] = i + t;
        }
      }
    }
  }
  for (let k = 0; k < count; k++) {
    const d = nearest[k]!;
    if (d === Infinity) continue;
    const s = along[k]!;
    const i = Math.min(Math.floor(s), river.points.length - 2);
    const t = s - i;
    const w = river.halfWidth[i]! + (river.halfWidth[i + 1]! - river.halfWidth[i]!) * t;
    const level = river.level[i]! + (river.level[i + 1]! - river.level[i]!) * t;
    const x = d - w;
    if (x >= RIVER_BANK_WIDTH) continue;
    let h: number;
    if (x < 0) {
      const r = d / w;
      h = level - river.depth * (1 - r * r);
    } else {
      h = bankHeight(base[k]!, level, x, RIVER_BANK_WIDTH);
    }
    put(heights, water, k, h, level, touched);
  }
}

function carveLake(base: Float32Array, lake: Lake, heights: Float32Array, water: Float32Array, touched: Uint8Array): void {
  const reach = (lake.a + LAKE_BANK_WIDTH) * 1.4;
  const i0 = Math.max(0, Math.floor((lake.cx - reach - TERRAIN_ORIGIN) / TERRAIN_CELL));
  const i1 = Math.min(TERRAIN_CELLS, Math.ceil((lake.cx + reach - TERRAIN_ORIGIN) / TERRAIN_CELL));
  const j0 = Math.max(0, Math.floor((lake.cy - reach - TERRAIN_ORIGIN) / TERRAIN_CELL));
  const j1 = Math.min(TERRAIN_CELLS, Math.ceil((lake.cy + reach - TERRAIN_ORIGIN) / TERRAIN_CELL));
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const cx = TERRAIN_ORIGIN + i * TERRAIN_CELL;
      const cy = TERRAIN_ORIGIN + j * TERRAIN_CELL;
      const rx = cx - lake.cx;
      const ry = cy - lake.cy;
      const pu = rx * lake.ux + ry * lake.uy;
      const pv = -rx * lake.uy + ry * lake.ux;
      // 岸线加一层噪声，湖不是规整的椭圆
      const wobble = 1 + 0.25 * (valueNoise((cx + HALF_MAP) / 250, (cy + HALF_MAP) / 250, 0x2f1d9a3b) - 0.5) * 2;
      const q = Math.sqrt((pu / lake.a) * (pu / lake.a) + (pv / lake.b) * (pv / lake.b)) / wobble;
      const x = (q - 1) * lake.b;
      if (x >= LAKE_BANK_WIDTH) continue;
      const k = j * TERRAIN_SIZE + i;
      const h = x < 0 ? lake.level - lake.depth * (1 - q * q) : bankHeight(base[k]!, lake.level, x, LAKE_BANK_WIDTH);
      put(heights, water, k, h, lake.level, touched);
    }
  }
}

/** 在高度图 base 上加水系，返回改写后的高度图和水面高程图（base 不改动）。 */
export function addWater(base: Float32Array, seed: number): WaterResult {
  const s = seed >>> 0;
  const heights = Float32Array.from(base);
  const water = new Float32Array(base.length).fill(NO_WATER);
  const touched = new Uint8Array(base.length);
  const main = mainRiver(base, (s ^ 0x6a09e667) >>> 0);
  const branch = tributary(base, (s ^ 0xbb67ae85) >>> 0, main);
  const rivers = branch ? [main, branch] : [main];
  carveRiver(base, main, heights, water, touched);
  if (branch) carveRiver(base, branch, heights, water, touched);
  for (const lake of lakes(base, (s ^ 0x3c6ef372) >>> 0, rivers)) carveLake(base, lake, heights, water, touched);
  const lines = rivers.map((r) => ({ points: r.points, width: 2 * Math.max(...r.halfWidth) }));
  return { heights, water, rivers: lines };
}
