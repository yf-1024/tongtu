import { TERRAIN_CELL, TERRAIN_SIZE } from './heightmap';
import { valueNoise } from './noise';
import { type RiverLine, addWater } from './water';

// 地形生成器。同样的 (preset, seed, generator) 在任何浏览器上得到逐位相同的高度图：
// 只用整数哈希、加减乘除、Math.floor 和 Float32 存储，不用 Math.sin / exp / pow 这类各引擎精度可能不同的函数。
// 改了生成结果就新增版本号、保留旧版本的生成函数：旧存档按自己的版本生成。

export type GeneratedPreset = 'flat' | 'hills' | 'mountains' | 'riverside';

export const GENERATED_PRESETS: readonly GeneratedPreset[] = ['flat', 'hills', 'mountains', 'riverside'];

/** 有起伏、需要生成高度图的类型（riverside 水乡平原从版本 4 起有）。 */
type HeightPreset = Exclude<GeneratedPreset, 'flat'>;
/** 版本 1～3 的类型：没有水乡平原。 */
type ClassicPreset = Exclude<HeightPreset, 'riverside'>;

/** 当前生成器版本：新建地图写入这个值。 */
export const CURRENT_GENERATOR = 4;

interface Shape {
  /** 最大高差（米）：高度在 [0, range] 内。 */
  readonly range: number;
  /** 最大一层噪声的波长（米），每往上一层减半。 */
  readonly wavelength: number;
  readonly octaves: number;
  /** 把噪声值拉向两端（山地多平台和陡坡）：次数 0 不处理，1 做一次平滑阶跃。 */
  readonly contrast: number;
}

const SHAPES: Record<ClassicPreset, Shape> = {
  hills: { range: 30, wavelength: 800, octaves: 4, contrast: 0 },
  mountains: { range: 120, wavelength: 1200, octaves: 4, contrast: 1 },
};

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

function generateV1(preset: ClassicPreset, seed: number): Float32Array {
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
const SHAPES_V2: Record<ClassicPreset, Shape> = {
  hills: { range: 60, wavelength: 800, octaves: 4, contrast: 1 },
  mountains: { range: 350, wavelength: 2400, octaves: 4, contrast: 2 },
};

/** 噪声拉伸区间：版本 1 的归一化噪声约落在 [0.25, 0.75]。 */
const NOISE_LOW = 0.25;
const NOISE_SPAN = 0.5;

function generateV2(preset: ClassicPreset, seed: number): Float32Array {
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

function generateV3(preset: ClassicPreset, seed: number): Float32Array {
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

// 版本 4：在版本 3 的地形上加河湖（water.ts），河湖之外的高度与版本 3 逐位相同；
// 新增水乡平原：整张图是缓坡平原（6～14 m），再加河湖。水面高程图随高度图一起生成。
const RIVERSIDE_BASE = 10;
const RIVERSIDE_RANGE = 6;
const RIVERSIDE_SHAPE: Shape = { range: 0, wavelength: 1200, octaves: 2, contrast: 0 };

function riversideBase(seed: number): Float32Array {
  const noise = generateNoise(RIVERSIDE_SHAPE, ((seed >>> 0) ^ 0x51ed270b) >>> 0);
  const heights = new Float32Array(noise.length);
  for (let k = 0; k < heights.length; k++) heights[k] = RIVERSIDE_BASE + (noise[k]! - 0.5) * RIVERSIDE_RANGE;
  return heights;
}

export interface GeneratedTerrainData {
  readonly heights: Float32Array;
  /** 水面高程图（与高度图同尺寸），没有水的格子是 NO_WATER；版本 1～3 没有水，为 null。 */
  readonly water: Float32Array | null;
  /** 河的中心线；版本 1～3 没有水，为空。 */
  readonly rivers: readonly RiverLine[];
}

function generateV4(preset: HeightPreset, seed: number): GeneratedTerrainData {
  const base = preset === 'riverside' ? riversideBase(seed) : generateV3(preset, seed);
  return addWater(base, seed);
}

const CLASSIC_GENERATORS: Readonly<Record<number, (preset: ClassicPreset, seed: number) => Float32Array>> = {
  1: generateV1,
  2: generateV2,
  3: generateV3,
};

export function isKnownGenerator(version: number): boolean {
  return Object.hasOwn(CLASSIC_GENERATORS, version) || version === 4;
}

/** 这个类型在这个生成器版本里存在：水乡平原从版本 4 起才有。 */
export function presetExistsIn(preset: GeneratedPreset, generator: number): boolean {
  return preset !== 'riverside' || generator >= 4;
}

/** 生成高度图和水面；preset 为 flat 时调用方不该来这里（直接用 FLAT_GROUND）。 */
export function generateTerrain(preset: HeightPreset, seed: number, generator: number): GeneratedTerrainData {
  if (generator === 4) return generateV4(preset, seed);
  const gen = CLASSIC_GENERATORS[generator];
  if (!gen) throw new Error(`不认识的地形生成器版本 ${generator}`);
  return { heights: gen(preset as ClassicPreset, seed), water: null, rivers: [] };
}

/** 只要高度图的调用方（版本 4 的高度图已含河床）。 */
export function generateHeights(preset: HeightPreset, seed: number, generator: number): Float32Array {
  return generateTerrain(preset, seed, generator).heights;
}
