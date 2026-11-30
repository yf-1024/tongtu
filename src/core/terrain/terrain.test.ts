import { describe, expect, it } from 'vitest';
import { FLAT_GROUND } from '../ground';
import { RoadNetwork } from '../network/RoadNetwork';
import { buildScenario } from '../testing/scenarios';
import { generateHeights } from './generate';
import { HeightmapGround, TERRAIN_CELL, TERRAIN_ORIGIN, TERRAIN_SIZE } from './heightmap';
import { type TerrainJSON, groundFromTerrain, parseTerrain } from './terrain';

// 锁定的格点：下标 = j * 626 + i。生成结果变了，旧存档的地形就变了：改生成器必须新增版本号，不能改这些值。
const POINTS = [0, 313 * 626 + 313, 100 * 626 + 500, 625 * 626 + 625, 200 * 626 + 17];
const LOCKED = {
  'hills:1': [8.32129955291748, 21.869857788085938, 18.809511184692383, 13.708295822143555, 20.146377563476562],
  'hills:2': [20.79005241394043, 8.427957534790039, 13.989864349365234, 13.927128791809082, 11.572272300720215],
  'mountains:1': [22.575828552246094, 89.1567153930664, 57.71171188354492, 42.29934310913086, 65.05965423583984],
  'mountains:2': [93.014892578125, 14.069238662719727, 86.13481903076172, 65.64808654785156, 50.550228118896484],
} as const;

const HILLS_V2 = [0.09057600051164627, 59.958274841308594, 54.0374641418457, 20.50208854675293, 58.19343566894531];
const MOUNTAINS_V2 = [0.0007976123015396297, 205.1314697265625, 331.6107482910156, 331.0812072753906, 1.8476451635360718];

describe('生成器 v1', () => {
  it.each(Object.entries(LOCKED))('%s 的锁定格点高度', (key, expected) => {
    const [preset, seed] = key.split(':') as ['hills' | 'mountains', string];
    const h = generateHeights(preset, Number(seed), 1);
    expect(h.length).toBe(TERRAIN_SIZE * TERRAIN_SIZE);
    expect(POINTS.map((i) => h[i]!)).toEqual([...expected]);
  });

  it('同样的参数逐位相同，不同的种子不同', () => {
    expect(generateHeights('hills', 7, 1)).toEqual(generateHeights('hills', 7, 1));
    expect(generateHeights('hills', 7, 1)).not.toEqual(generateHeights('hills', 8, 1));
  });

  it('不认识的生成器版本报错', () => {
    expect(() => generateHeights('hills', 1, 99)).toThrow(/生成器版本/);
  });

  it.each([
    ['hills', 30, 0.08],
    ['mountains', 120, 0.12],
  ] as const)('%s：高度在 0～%i m，坡度分布', (preset, range, steep) => {
    const h = generateHeights(preset, 1, 1);
    let max = -Infinity;
    let min = Infinity;
    for (const v of h) {
      max = Math.max(max, v);
      min = Math.min(min, v);
    }
    expect(min).toBeGreaterThanOrEqual(0);
    expect(max).toBeLessThanOrEqual(range);
    expect(max - min).toBeGreaterThan(range * 0.6);
    let over = 0;
    let n = 0;
    for (let j = 0; j < TERRAIN_SIZE - 1; j++) {
      for (let i = 0; i < TERRAIN_SIZE - 1; i++) {
        const k = j * TERRAIN_SIZE + i;
        for (const d of [1, TERRAIN_SIZE]) {
          n++;
          if (Math.abs(h[k + d]! - h[k]!) / TERRAIN_CELL > steep) over++;
        }
      }
    }
    // 丘陵没有超过 8% 的坡；山地有成片的超过 12% 的陡坡（占比 1%～15%），多数地方仍可修路
    if (preset === 'hills') expect(over).toBe(0);
    else expect(over / n).toBeGreaterThan(0.01);
    if (preset === 'mountains') expect(over / n).toBeLessThan(0.15);
  });
});

describe('生成器 v3', () => {
  // 守的问题：开局必须有一块平地（离中心 2.5 km 内坡度 < 2%、只有几米起伏），外围起伏与版本 2 相同
  it.each(['hills', 'mountains'] as const)('%s：核心平原平缓，外围等于版本 2', (preset) => {
    const h = generateHeights(preset, 2, 3);
    const v2 = generateHeights(preset, 2, 2);
    const c = ((TERRAIN_SIZE - 1) * TERRAIN_CELL) / 2;
    let maxSlope = 0;
    let min = Infinity;
    let max = -Infinity;
    let outerSame = 0;
    for (let j = 1; j < TERRAIN_SIZE; j++) {
      for (let i = 1; i < TERRAIN_SIZE; i++) {
        const k = j * TERRAIN_SIZE + i;
        const dist = Math.hypot(i * TERRAIN_CELL - c, j * TERRAIN_CELL - c);
        if (dist < 2500) {
          maxSlope = Math.max(maxSlope, Math.abs(h[k]! - h[k - 1]!) / TERRAIN_CELL, Math.abs(h[k]! - h[k - TERRAIN_SIZE]!) / TERRAIN_CELL);
          min = Math.min(min, h[k]!);
          max = Math.max(max, h[k]!);
        } else if (dist > 4700 && h[k] === v2[k]) outerSame++;
      }
    }
    expect(maxSlope).toBeLessThan(0.02);
    expect(max - min).toBeLessThan(10);
    expect(outerSame).toBeGreaterThan(0);
  });
});

describe('HeightmapGround', () => {
  it('格点处等于格点值，格内在三角形上线性插值', () => {
    const heights = new Float32Array(TERRAIN_SIZE * TERRAIN_SIZE);
    // 第 0 个格子：h00 = 0, h10 = 16, h01 = 32, h11 = 48（x 方向 1 m 升 1 m，y 方向 2 m）
    heights[0] = 0;
    heights[1] = 16;
    heights[TERRAIN_SIZE] = 32;
    heights[TERRAIN_SIZE + 1] = 48;
    const g = new HeightmapGround(heights);
    const x0 = TERRAIN_ORIGIN;
    expect(g.flat).toBe(false);
    expect(g.heightAt(x0, x0)).toBe(0);
    expect(g.heightAt(x0 + 16, x0)).toBe(16);
    expect(g.heightAt(x0, x0 + 16)).toBe(32);
    expect(g.heightAt(x0 + 16, x0 + 16)).toBe(48);
    // 对角线上的点：两个三角形给出相同的值
    expect(g.heightAt(x0 + 8, x0 + 8)).toBe(24);
    // 右下三角形（fx ≥ fy）：fx = 0.75、fy = 0.25
    expect(g.heightAt(x0 + 12, x0 + 4)).toBeCloseTo(0.75 * 16 + 0.25 * 32, 9);
    // 左上三角形（fx < fy）：fx = 0.25、fy = 0.75
    expect(g.heightAt(x0 + 4, x0 + 12)).toBeCloseTo(0.25 * 16 + 0.75 * 32, 9);
  });

  it('网格之外取最近边缘的高度', () => {
    const g = groundFromTerrain({ source: 'generated', preset: 'hills', seed: 1, generator: 1 });
    expect(g.heightAt(-1e6, -1e6)).toBe(g.heightAt(TERRAIN_ORIGIN, TERRAIN_ORIGIN));
    expect(g.heightAt(1e6, 1e6)).toBe(g.heightAt(-TERRAIN_ORIGIN, -TERRAIN_ORIGIN));
  });
});

describe('terrain 存档字段', () => {
  const hills: TerrainJSON = { source: 'generated', preset: 'hills', seed: 5, generator: 1 };

  it('往返：路网存档带 terrain，读回后地面相同', () => {
    const net = new RoadNetwork(groundFromTerrain(hills), hills);
    const json = JSON.parse(JSON.stringify(net.toJSON()));
    expect(json.terrain).toEqual(hills);
    const back = RoadNetwork.fromJSON(json);
    expect(back.terrain).toEqual(hills);
    expect(back.ground.heightAt(100, 200)).toBe(net.ground.heightAt(100, 200));
    expect(back.ground.flat).toBe(false);
  });

  it('没有 terrain 字段的存档读成平地，再存也不写这个字段', () => {
    const json = JSON.parse(JSON.stringify(new RoadNetwork().toJSON()));
    expect('terrain' in json).toBe(false);
    const back = RoadNetwork.fromJSON(json);
    expect(back.ground).toBe(FLAT_GROUND);
    expect('terrain' in back.toJSON()).toBe(false);
  });

  it('平地类型用 FLAT_GROUND，存档保留类型', () => {
    const flat: TerrainJSON = { source: 'generated', preset: 'flat', seed: 3, generator: 1 };
    const back = RoadNetwork.fromJSON(new RoadNetwork(FLAT_GROUND, flat).toJSON());
    expect(back.ground).toBe(FLAT_GROUND);
    expect(back.terrain).toEqual(flat);
  });

  it('不合法的字段报错', () => {
    expect(() => parseTerrain({ source: 'heightmap', data: '' })).toThrow(/来源/);
    expect(() => parseTerrain({ ...hills, preset: 'ocean' })).toThrow(/类型/);
    expect(() => parseTerrain({ ...hills, seed: -1 })).toThrow(/seed/);
    expect(() => parseTerrain({ ...hills, seed: 1.5 })).toThrow(/seed/);
    expect(() => parseTerrain({ ...hills, generator: 99 })).toThrow(/生成器版本/);
    expect(() => parseTerrain('x')).toThrow(/terrain/);
    const bad = { ...new RoadNetwork().toJSON(), terrain: { ...hills, source: 'heightmap' } };
    expect(() => RoadNetwork.fromJSON(bad)).toThrow(/来源/);
  });

  it('同样的参数得到同一份地面（不重复生成）', () => {
    expect(groundFromTerrain(hills)).toBe(groundFromTerrain({ ...hills }));
  });

  it('hills 场景带地形，往返后一致', () => {
    const net = buildScenario('hills');
    expect(net.terrain?.preset).toBe('hills');
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(JSON.stringify(back.toJSON())).toBe(JSON.stringify(net.toJSON()));
    expect(back.ground.heightAt(0, 0)).toBe(net.ground.heightAt(0, 0));
  });
});

describe('生成器 v2', () => {
  const pointsOf = (preset: 'hills' | 'mountains', seed: number) => {
    const h = generateHeights(preset, seed, 2);
    return POINTS.map((i) => h[i]!);
  };

  it('锁定格点高度', () => {
    expect(pointsOf('hills', 1)).toEqual(HILLS_V2);
    expect(pointsOf('mountains', 1)).toEqual(MOUNTAINS_V2);
  });

  it('同样的参数逐位相同', () => {
    expect(generateHeights('mountains', 7, 2)).toEqual(generateHeights('mountains', 7, 2));
  });

  it.each([
    ['hills', 60, 0.6],
    ['mountains', 350, 0.4],
  ] as const)('%s：高度在 0～%i m，坡度不超过 12%% 的面积占比至少 %f', (preset, range, minFlat) => {
    const h = generateHeights(preset, 1, 2);
    let max = -Infinity;
    let min = Infinity;
    for (const v of h) {
      max = Math.max(max, v);
      min = Math.min(min, v);
    }
    expect(min).toBeGreaterThanOrEqual(0);
    expect(max).toBeLessThanOrEqual(range);
    expect(max - min).toBeGreaterThan(range * 0.9);
    let flat = 0;
    let n = 0;
    for (let j = 0; j < TERRAIN_SIZE - 1; j++) {
      for (let i = 0; i < TERRAIN_SIZE - 1; i++) {
        const k = j * TERRAIN_SIZE + i;
        n++;
        const gx = (h[k + 1]! - h[k]!) / TERRAIN_CELL;
        const gy = (h[k + TERRAIN_SIZE]! - h[k]!) / TERRAIN_CELL;
        if (Math.hypot(gx, gy) <= 0.12) flat++;
      }
    }
    expect(flat / n).toBeGreaterThan(minFlat);
    expect(flat / n).toBeLessThan(0.9);
  });
});
