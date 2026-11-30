import type { DataTexture } from 'three';
import { describe, expect, it } from 'vitest';
import { FLAT_GROUND } from '../core/ground';
import { TERRAIN_CELL, TERRAIN_CELLS, TERRAIN_ORIGIN, TERRAIN_SIZE } from '../core/terrain/heightmap';
import { hillyGround } from '../core/testing/grounds';
import type { SegmentTunnel } from '../core/geometry/tunnel';
import { MAX_CAPSULES, XrayView, corridorOf } from './xray';

/** 沿 x 轴从 0 到 len 的一段隧道，路面外缘在 y = ±halfWidth，每 step 米一个采样点。 */
function straightTunnel(len: number, halfWidth: number, step: number): SegmentTunnel {
  const xs = Array.from({ length: Math.floor(len / step) + 1 }, (_, i) => i * step);
  return {
    layers: [],
    pieces: [
      {
        kind: 'covered',
        from: 0,
        to: len,
        left: xs.map((x) => ({ x, y: halfWidth, z: -6 })),
        right: xs.map((x) => ({ x, y: -halfWidth, z: -6 })),
        startPortal: false,
        endPortal: false,
      },
    ],
  };
}

describe('XrayView.maskAt', () => {
  it('关闭时处处为 0', () => {
    const v = new XrayView();
    expect(v.active).toBe(false);
    expect(v.maskAt(0, 0)).toBe(0);
  });

  it('整片透视：处处为 1', () => {
    const v = new XrayView();
    v.configure(true, false, null);
    expect(v.active).toBe(true);
    expect(v.maskAt(1234, -987)).toBe(1);
  });

  it('光标圆：核心区为 1，边缘渐变，圆外为 0；core 的 y 与 Three.js 的 z 符号相反', () => {
    const v = new XrayView();
    v.configure(false, true, null);
    v.setCircle(100, 50, 40);
    expect(v.maskAt(100, 50)).toBe(1);
    expect(v.maskAt(100 + 20, 50)).toBe(1);
    const edge = v.maskAt(100 + 32, 50);
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
    expect(v.maskAt(100 + 40, 50)).toBe(0);
    expect(v.maskAt(100, 50 + 60)).toBe(0);
  });

  it('沿线：路面外缘外扩范围内为 1，往外渐变到 0；沿线不依赖光标圆', () => {
    const c = corridorOf([straightTunnel(100, 5, 10)])!;
    const v = new XrayView();
    v.configure(false, false, c);
    expect(v.active).toBe(true);
    expect(v.maskAt(50, 0)).toBe(1);
    expect(v.maskAt(50, 5 + 5)).toBe(1);
    const edge = v.maskAt(50, 5 + 9);
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
    expect(v.maskAt(50, 5 + 14)).toBe(0);
    // 线段两端之外也按到端点的距离算
    expect(v.maskAt(-30, 0)).toBe(0);
  });
});

describe('corridorOf', () => {
  it('没有隧道部分时为 null', () => {
    expect(corridorOf([])).toBeNull();
    expect(corridorOf([{ layers: [], pieces: [] }])).toBeNull();
  });

  it('采样点很多时抽稀到不超过 MAX_CAPSULES 条线段，首尾位置不变', () => {
    const c = corridorOf([straightTunnel(2000, 5, 2)])!;
    expect(c.capsules.length / 4).toBeLessThanOrEqual(MAX_CAPSULES);
    expect(c.capsules[0]).toBe(0);
    expect(c.capsules[c.capsules.length - 2]).toBe(2000);
  });

  it('隧道部分很多时每段至少保留一条线段，超出预算就整体抽稀，尾部不丢', () => {
    const many = Array.from({ length: 30 }, (_, i) => {
      const t = straightTunnel(40, 5, 10);
      return { ...t, pieces: t.pieces.map((p) => ({ ...p, left: p.left.map((q) => ({ ...q, x: q.x + i * 100 })), right: p.right.map((q) => ({ ...q, x: q.x + i * 100 })) })) };
    });
    const c = corridorOf(many)!;
    expect(c.capsules.length / 4).toBeLessThanOrEqual(MAX_CAPSULES);
    expect(c.capsules[c.capsules.length - 2]).toBe(29 * 100 + 40);
  });
});

describe('XrayView.setGround', () => {
  it('起伏地面：高度图作为纹理，信息里带原点、格距和格数；平地时关闭', () => {
    const v = new XrayView();
    expect(v.uniforms.groundInfo.value.x).toBe(0);
    const ground = hillyGround(10, 500);
    v.setGround(ground);
    const info = v.uniforms.groundInfo.value;
    expect([info.x, info.y, info.z, info.w]).toEqual([1, TERRAIN_ORIGIN, TERRAIN_CELL, TERRAIN_CELLS]);
    const data = (v.uniforms.heights.value as DataTexture).image.data as Float32Array;
    const k = 300 * TERRAIN_SIZE + 200;
    expect(data[k]).toBeCloseTo(ground.heightAt(TERRAIN_ORIGIN + 200 * TERRAIN_CELL, TERRAIN_ORIGIN + 300 * TERRAIN_CELL), 4);
    v.setGround(FLAT_GROUND);
    expect(v.uniforms.groundInfo.value.x).toBe(0);
    v.dispose();
  });
});
