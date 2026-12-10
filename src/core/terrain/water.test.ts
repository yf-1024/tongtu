import { describe, expect, it } from 'vitest';
import { waterDepthAt } from '../ground';
import { buildScenario } from '../testing/scenarios';
import { generateHeights, generateTerrain } from './generate';
import { TERRAIN_CELL, TERRAIN_ORIGIN, TERRAIN_SIZE } from './heightmap';
import { groundFromTerrain, newTerrain, parseTerrain } from './terrain';
import { NO_WATER } from './water';

// 水系（生成器版本 4）：玩家看得到的是"河穿过开局平原附近、湖在平原外缘、河湖之外的地形和旧版本一样"。

describe('水系生成', () => {
  it.each(['riverside', 'hills', 'mountains'] as const)('%s：开局平原里有河，水面积合理，水深不超过 10 m', (preset) => {
    const { heights, water } = generateTerrain(preset, 1, 4);
    let wet = 0;
    let wetNearCenter = 0;
    let deepest = 0;
    for (let j = 0; j < TERRAIN_SIZE; j++) {
      for (let i = 0; i < TERRAIN_SIZE; i++) {
        const k = j * TERRAIN_SIZE + i;
        const depth = water![k]! - heights[k]!;
        if (depth <= 0) continue;
        wet++;
        deepest = Math.max(deepest, depth);
        if (Math.hypot(TERRAIN_ORIGIN + i * TERRAIN_CELL, TERRAIN_ORIGIN + j * TERRAIN_CELL) < 2500) wetNearCenter++;
      }
    }
    const areaKm2 = (wet * TERRAIN_CELL * TERRAIN_CELL) / 1e6;
    expect(areaKm2).toBeGreaterThan(0.3);
    expect(areaKm2).toBeLessThan(3);
    expect(wetNearCenter).toBeGreaterThan(0);
    expect(deepest).toBeLessThan(10);
  });

  it('主河从地图一侧进、另一侧出：至少两条边上有水', () => {
    const { heights, water } = generateTerrain('riverside', 1, 4);
    const last = TERRAIN_SIZE - 1;
    const wetAt = (i: number, j: number): boolean => water![j * TERRAIN_SIZE + i]! > heights[j * TERRAIN_SIZE + i]!;
    let edges = 0;
    for (const side of [(t: number) => wetAt(0, t), (t: number) => wetAt(last, t), (t: number) => wetAt(t, 0), (t: number) => wetAt(t, last)]) {
      let any = false;
      for (let t = 0; t <= last; t++) any ||= side(t);
      if (any) edges++;
    }
    expect(edges).toBeGreaterThanOrEqual(2);
  });

  it('河湖之外的格子与版本 3 逐位相同（种子不变）', () => {
    const v3 = generateHeights('hills', 2, 3);
    const { heights, water } = generateTerrain('hills', 2, 4);
    let changed = 0;
    for (let k = 0; k < heights.length; k++) {
      if (water![k] === NO_WATER) expect(heights[k]).toBe(v3[k]);
      else changed++;
    }
    expect(changed).toBeGreaterThan(0);
  });

  it('同一个种子结果逐位相同，换种子结果不同', () => {
    expect(generateTerrain('riverside', 5, 4).water).toEqual(generateTerrain('riverside', 5, 4).water);
    expect(generateTerrain('riverside', 5, 4).water).not.toEqual(generateTerrain('riverside', 6, 4).water);
  });

  it('版本 1～3 没有水', () => {
    expect(generateTerrain('hills', 1, 3).water).toBeNull();
    expect(groundFromTerrain({ source: 'generated', preset: 'hills', seed: 1, generator: 3 }).waterLevelAt).toBeUndefined();
  });
});

describe('Ground 的水面查询', () => {
  // 水乡平原种子 1：沿 y = 0，x 在 230～305 m 之间是主河
  const ground = groundFromTerrain(newTerrain('riverside', 1));

  it('河里水面高于河床，heightAt 是河床；岸上没有水', () => {
    const level = ground.waterLevelAt!(268, 0);
    expect(level).toBeGreaterThan(ground.heightAt(268, 0) + 1);
    expect(waterDepthAt(ground, 268, 0)).toBeCloseTo(level - ground.heightAt(268, 0), 9);
    expect(ground.waterLevelAt!(0, 0)).toBe(-Infinity);
    expect(waterDepthAt(ground, 0, 0)).toBe(0);
  });

  it('河岸在两侧：横过河的剖面是"岸 → 水 → 岸"，且水面沿横剖面处处相同', () => {
    const levels: number[] = [];
    let state = 'dry';
    const sequence: string[] = [];
    for (let x = 100; x <= 450; x += 2) {
      const level = ground.waterLevelAt!(x, 0);
      const now = level === -Infinity ? 'dry' : 'wet';
      if (now !== state) sequence.push(now);
      state = now;
      if (now === 'wet') levels.push(level);
    }
    expect(sequence).toEqual(['wet', 'dry']);
    // 河面平：横剖面上水面高程变化小于 0.5 m
    expect(Math.max(...levels) - Math.min(...levels)).toBeLessThan(0.5);
  });
});

describe('存档里的水乡平原', () => {
  it('版本 4 可读，版本 3 没有这个类型，读入时报错', () => {
    expect(parseTerrain({ source: 'generated', preset: 'riverside', seed: 1, generator: 4 }).preset).toBe('riverside');
    expect(() => parseTerrain({ source: 'generated', preset: 'riverside', seed: 1, generator: 3 })).toThrow(/需要生成器版本 4/);
  });
});

describe('river 场景', () => {
  it('两条贴地的路停在河两岸，路上没有水', () => {
    const net = buildScenario('river');
    expect(net.segmentCount).toBe(2);
    for (const id of net.nodeIds()) {
      const p = net.getNode(id)!.position;
      expect(waterDepthAt(net.ground, p.x, p.y)).toBe(0);
    }
  });
});
