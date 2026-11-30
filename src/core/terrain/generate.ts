import { TERRAIN_CELL, TERRAIN_SIZE } from './heightmap';

// 地形生成器。同样的 (preset, seed, generator) 在任何浏览器上得到逐位相同的高度图：
// 只用整数哈希、加减乘除、Math.floor 和 Float32 存储，不用 Math.sin / exp / pow 这类各引擎精度可能不同的函数。
// 改了生成结果就新增版本号、保留旧版本的生成函数：旧存档按自己的版本生成。

export type GeneratedPreset = 'flat' | 'hills' | 'mountains';

export const GENERATED_PRESETS: readonly GeneratedPreset[] = ['flat', 'hills', 'mountains'];

/** 当前生成器版本：新建地图写入这个值。 */
export const CURRENT_GENERATOR = 3;

interface Shape {
  /** 最大高差（米）：高度在 [0, range] 内。 */
  readonly range: number;
  /** 最大一层噪声的波长（米），每往上一层减半。 */
  readonly wavelength: number;
  readonly octaves: number;
  /** 把噪声值拉向两端（山地多平台和陡坡）：次数 0 不处理，1 做一次平滑阶跃。 */
  readonly contrast: number;
}

const SHAPES: Record<Exclude<GeneratedPreset, 'flat'>, Shape> = {
  hills: { range: 30, wavelength: 800, octaves: 4, contrast: 0 },
  mountains: { range: 120, wavelength: 1200, octaves: 4, contrast: 1 },
};

/** 无符号 32 位整数哈希，结果除以 2^32 得 [0, 1)。 */
function hash01(ix: number, iy: number, seed: number): number {
  let z = (Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ seed) >>> 0;
  z = Math.imul(z ^ (z >>> 15), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  z = (z ^ (z >>> 16)) >>> 0;
  return z / 4294967296;
}

/** 一层值噪声，格点值用哈希、格内做平滑插值，结果在 [0, 1)。u、v 非负。 */
function valueNoise(u: number, v: number, seed: number): number {
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  const fu = u - iu;
  const fv = v - iv;
  const su = fu * fu * (3 - 2 * fu);
  const sv = fv * fv * (3 - 2 * fv);
  const a = hash01(iu, iv, seed);
  const b = hash01(iu + 1, iv, seed);
  const c = hash01(iu, iv + 1, seed);
  const d = hash01(iu + 1, iv + 1, seed);
  const top = a + su * (b - a);
  const bottom = c + su * (d - c);
  return top + sv * (bottom - top);
}

/** 多层值噪声，结果在 [0, 1)。 */
function generateNoise(shape: Shape, seed: number): Float64Array {
  const heights = new Float64Array(TERRAIN_SIZE * TERRAIN_SIZE);
  // 每层的振幅依次减半，权重和归一化后噪声在 [0, 1)
  let weightSum = 0;
  for (let o = 0, w = 1; o < shape.octaves; o++, w /= 2) weightSum += w;
  const layerSeeds: number[] = [];
  for (let o = 0; o < shape.octaves; o++) layerSeeds.push((Math.imul(o + 1, 0x9e3779b9) + (seed >>> 0)) >>> 0);
  for (let j = 0; j < TERRAIN_SIZE; j++) {
    for (let i = 0; i < TERRAIN_SIZE; i++) {
      // 点相对西南角的距离（米），非负
      const px = i * TERRAIN_CELL;
      const py = j * TERRAIN_CELL;
      let sum = 0;
      let wavelength = shape.wavelength;
      let w = 1;
      for (let o = 0; o < shape.octaves; o++) {
        sum += w * valueNoise(px / wavelength, py / wavelength, layerSeeds[o]!);
        wavelength /= 2;
        w /= 2;
      }
      heights[j * TERRAIN_SIZE + i] = sum / weightSum;
    }
  }
  return heights;
}

function generateV1(preset: Exclude<GeneratedPreset, 'flat'>, seed: number): Float32Array {
  const shape = SHAPES[preset];
  const noise = generateNoise(shape, seed);
  const heights = new Float32Array(noise.length);
  for (let k = 0; k < heights.length; k++) {
    let n = noise[k]!;
    if (shape.contrast > 0) n = n * n * (3 - 2 * n);
    heights[k] = n * shape.range;
  }
  return heights;
}

// 版本 2：谷地平缓、山体陡峭、高差加大。噪声先拉伸到 [0, 1]（原噪声集中在中间），
// 再过平滑阶跃（两头平、中间陡）：低处成片缓坡，高处有台地，之间是陡坡。
const SHAPES_V2: Record<Exclude<GeneratedPreset, 'flat'>, Shape> = {
  hills: { range: 60, wavelength: 800, octaves: 4, contrast: 1 },
  mountains: { range: 350, wavelength: 2400, octaves: 4, contrast: 2 },
};

/** 噪声拉伸区间：版本 1 的归一化噪声约落在 [0.25, 0.75]。 */
const NOISE_LOW = 0.25;
const NOISE_SPAN = 0.5;

function generateV2(preset: Exclude<GeneratedPreset, 'flat'>, seed: number): Float32Array {
  const shape = SHAPES_V2[preset];
  const noise = generateNoise(shape, seed);
  const heights = new Float32Array(noise.length);
  for (let k = 0; k < heights.length; k++) {
    let t = (noise[k]! - NOISE_LOW) / NOISE_SPAN;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    t = t * t * t * (t * (t * 6 - 15) + 10);
    heights[k] = (shape.contrast > 1 ? t * t : t) * shape.range;
  }
  return heights;
}

// 版本 3：中心平原、外围起伏。外围高度就是版本 2 的结果；以地图中心为原点，
// 有效距离 d' = 到中心距离 − 边界扰动 − 山谷缩短量。d' < 2500 m 是平原，2500～3500 m 过渡，之外是外围。
// 平原只有几米的缓坡；过渡带用 t² 做权重，起伏从零逐渐长出来。
const PLAIN_RADIUS = 2500;
const TRANSITION_WIDTH = 1000;
/** 边界扰动幅度（米）：噪声 [0, 1) 映射到 [0, 这个值)，平原边界只会向外推，核心平原不会变小。 */
const EDGE_JITTER = 700;
/** 山谷中心线处把平原向外推的距离（米）。 */
const VALLEY_REACH = 1400;
/** 山谷半宽：谷噪声离 0.5 在这个值以内算山谷。 */
const VALLEY_HALF_WIDTH = 0.07;
/** 平原缓坡的起伏范围（米）。 */
const PLAIN_RANGE = 6;
const PLAIN_SHAPE: Shape = { range: 0, wavelength: 1600, octaves: 1, contrast: 0 };
const EDGE_SHAPE: Shape = { range: 0, wavelength: 1500, octaves: 2, contrast: 0 };
const VALLEY_SHAPE: Shape = { range: 0, wavelength: 3000, octaves: 2, contrast: 0 };

function smoothStep(t: number): number {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}

function generateV3(preset: Exclude<GeneratedPreset, 'flat'>, seed: number): Float32Array {
  const outer = generateV2(preset, seed);
  const s = seed >>> 0;
  const plain = generateNoise(PLAIN_SHAPE, (s ^ 0x51ed270b) >>> 0);
  const edge = generateNoise(EDGE_SHAPE, (s ^ 0x2545f491) >>> 0);
  const valley = generateNoise(VALLEY_SHAPE, (s ^ 0x7a3c9e15) >>> 0);
  const center = (TERRAIN_SIZE - 1) * TERRAIN_CELL / 2;
  const heights = new Float32Array(outer.length);
  for (let j = 0; j < TERRAIN_SIZE; j++) {
    for (let i = 0; i < TERRAIN_SIZE; i++) {
      const k = j * TERRAIN_SIZE + i;
      const dx = i * TERRAIN_CELL - center;
      const dy = j * TERRAIN_CELL - center;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const jitter = edge[k]! * EDGE_JITTER;
      const reach = smoothStep(1 - Math.abs(valley[k]! - 0.5) / VALLEY_HALF_WIDTH) * VALLEY_REACH;
      const t = smoothStep((dist - jitter - reach - PLAIN_RADIUS) / TRANSITION_WIDTH);
      const flat = 2 + plain[k]! * PLAIN_RANGE;
      const w = t * t;
      heights[k] = flat + (outer[k]! - flat) * w;
    }
  }
  return heights;
}

const GENERATORS: Readonly<Record<number, (preset: Exclude<GeneratedPreset, 'flat'>, seed: number) => Float32Array>> = {
  1: generateV1,
  2: generateV2,
  3: generateV3,
};

export function isKnownGenerator(version: number): boolean {
  return Object.hasOwn(GENERATORS, version);
}

/** 生成高度图；preset 为 flat 时调用方不该来这里（直接用 FLAT_GROUND）。 */
export function generateHeights(preset: Exclude<GeneratedPreset, 'flat'>, seed: number, generator: number): Float32Array {
  const gen = GENERATORS[generator];
  if (!gen) throw new Error(`不认识的地形生成器版本 ${generator}`);
  return gen(preset, seed);
}
