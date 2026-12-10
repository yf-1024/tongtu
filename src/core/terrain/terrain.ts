import { FLAT_GROUND, type Ground } from '../ground';
import { CURRENT_GENERATOR, GENERATED_PRESETS, type GeneratedPreset, generateTerrain, isKnownGenerator, presetExistsIn } from './generate';
import { HeightmapGround } from './heightmap';

// 存档里的 terrain 字段（docs/design/terrain.md）。按 source 区分来源：现在只有 generated（由参数生成），
// 以后的导入高度图加新的 source；读入时不认识的来源报错。

export interface GeneratedTerrainJSON {
  readonly source: 'generated';
  readonly preset: GeneratedPreset;
  /** 32 位无符号整数。 */
  readonly seed: number;
  /** 生成器版本号。 */
  readonly generator: number;
}

export type TerrainJSON = GeneratedTerrainJSON;

/** 新建地图用：当前生成器版本的生成地形参数。 */
export function newTerrain(preset: GeneratedPreset, seed: number): GeneratedTerrainJSON {
  return { source: 'generated', preset, seed, generator: CURRENT_GENERATOR };
}

/** 读入存档里的 terrain 字段，不合法时抛中文错误。 */
export function parseTerrain(data: unknown): TerrainJSON {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('地形存档格式错误：terrain 不是对象');
  const t = data as Record<string, unknown>;
  const source = t['source'];
  if (source !== 'generated') throw new Error(`地形存档格式错误：不认识的地形来源 ${String(source)}`);
  const preset = t['preset'];
  if (!GENERATED_PRESETS.includes(preset as GeneratedPreset)) throw new Error(`地形存档格式错误：不认识的地形类型 ${String(preset)}`);
  const seed = t['seed'];
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('地形存档格式错误：seed 不是 32 位无符号整数');
  const generator = t['generator'];
  if (typeof generator !== 'number' || !isKnownGenerator(generator)) throw new Error(`地形存档格式错误：不认识的生成器版本 ${String(generator)}`);
  if (!presetExistsIn(preset as GeneratedPreset, generator)) throw new Error(`地形存档格式错误：地形类型 ${String(preset)} 需要生成器版本 4 以上`);
  return { source, preset: preset as GeneratedPreset, seed, generator };
}

/** 地形是不可变的，同样的参数只生成一次（立交 Worker、读档、撤销重建都会反复建）。 */
const cache = new Map<string, Ground>();
const CACHE_LIMIT = 4;

/** 按参数得到地面：平地用 FLAT_GROUND，其余生成高度图。 */
export function groundFromTerrain(terrain: TerrainJSON): Ground {
  if (terrain.preset === 'flat') return FLAT_GROUND;
  const key = `${terrain.preset}:${terrain.seed}:${terrain.generator}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const { heights, water, rivers } = generateTerrain(terrain.preset, terrain.seed, terrain.generator);
  const ground = new HeightmapGround(heights, water, rivers);
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(key, ground);
  return ground;
}
