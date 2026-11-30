import { type Mesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { FLAT_GROUND } from '../core/ground';
import { HeightmapGround, TERRAIN_CELL, TERRAIN_ORIGIN } from '../core/terrain/heightmap';
import { hillyGround, raisedGround } from '../core/testing/grounds';
import { fromThree } from './coords';
import { Ground, contourStep } from './Ground';
import { CHUNK_CELLS, CHUNK_COUNT, SKIRT_DEPTH, terrainGeometry, terrainHeights } from './terrainMesh';

describe('地面', () => {
  it('平地草地是水平的：所有顶点高度相同', () => {
    const g = new Ground();
    const p = (g.root.children[0] as Mesh).geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) expect(Math.abs(p.getY(i))).toBeLessThan(1e-6);
    g.dispose();
  });

  it('抬高的平地：顶点高度取地面高度', () => {
    const g = new Ground(raisedGround(7));
    const p = (g.root.children[0] as Mesh).geometry.getAttribute('position');
    expect(p.getY(0)).toBeCloseTo(7, 6);
    g.dispose();
  });

  it('起伏地面：分块覆盖整个高度图，换回平地后只剩一块平面', () => {
    const g = new Ground(FLAT_GROUND);
    g.setGround(hillyGround(10, 500));
    expect(g.root.children).toHaveLength(CHUNK_COUNT * CHUNK_COUNT);
    g.setGround(FLAT_GROUND);
    expect(g.root.children).toHaveLength(1);
    g.dispose();
  });

  it('相机附近的块用最细精度，远处的块顶点更少', () => {
    const g = new Ground(hillyGround(10, 500));
    g.syncToCamera(new Vector3(0, 100, 0), 200);
    const counts = g.root.children.map((m) => (m as Mesh).geometry.getAttribute('position').count);
    const fine = 33 * 33 + 4 * 33;
    expect(Math.max(...counts)).toBe(fine);
    expect(Math.min(...counts)).toBeLessThan(fine / 4);
    g.dispose();
  });
});

describe('起伏着色', () => {
  it('平地不开起伏着色，起伏地面开启并取高度范围', () => {
    const g = new Ground();
    const u = (g as unknown as { uniforms: Record<string, { value: number }> }).uniforms;
    expect(u.uRelief!.value).toBe(0);
    g.setGround(hillyGround(10, 500));
    expect(u.uRelief!.value).toBe(1);
    expect(u.uHeightMax!.value).toBeGreaterThan(u.uHeightMin!.value);
    g.setGround(FLAT_GROUND);
    expect(u.uRelief!.value).toBe(0);
    g.dispose();
  });

  it('等高线间距随高度范围变大，线数不超过 25', () => {
    expect(contourStep(30)).toBe(2);
    expect(contourStep(120)).toBe(5);
    expect(contourStep(400)).toBe(20);
  });
});

describe('地形网格', () => {
  const ground = hillyGround(10, 500);
  const heights = terrainHeights(ground);

  it('最细精度的顶点高度等于 heightAt，裙边在其下 SKIRT_DEPTH', () => {
    const geometry = terrainGeometry(heights, { i0: 64, j0: 96, cells: CHUNK_CELLS, stride: 1, skirt: true, normals: true });
    const p = geometry.getAttribute('position');
    const v = new Vector3();
    const side = CHUNK_CELLS + 1;
    for (let k = 0; k < side * side; k += 7) {
      const c = fromThree(v.fromBufferAttribute(p, k));
      expect(c.z).toBeCloseTo(ground.heightAt(c.x, c.y), 3);
    }
    const first = fromThree(v.fromBufferAttribute(p, side * side));
    expect(first.z).toBeCloseTo(ground.heightAt(first.x, first.y) - SKIRT_DEPTH, 3);
  });

  it('格子对角线是左下—右上：格子中心的高度等于两个对角顶点的平均，也等于 HeightmapGround.heightAt', () => {
    const i0 = 100;
    const j0 = 100;
    const geometry = terrainGeometry(heights, { i0, j0, cells: 1, stride: 1, skirt: false, normals: false });
    const p = geometry.getAttribute('position');
    // 顶点 0 是左下（i0, j0），顶点 3 是右上（i0 + 1, j0 + 1）
    const center = (p.getY(0) + p.getY(3)) / 2;
    const x = TERRAIN_ORIGIN + (i0 + 0.5) * TERRAIN_CELL;
    const y = TERRAIN_ORIGIN + (j0 + 0.5) * TERRAIN_CELL;
    expect(center).toBeCloseTo(new HeightmapGround(heights).heightAt(x, y), 4);
  });

  it('法线朝上，且在起伏处倾斜；相邻块边界上的法线相同', () => {
    const a = terrainGeometry(heights, { i0: 0, j0: 0, cells: CHUNK_CELLS, stride: 1, skirt: false, normals: true });
    const b = terrainGeometry(heights, { i0: CHUNK_CELLS, j0: 0, cells: CHUNK_CELLS, stride: 1, skirt: false, normals: true });
    const na = a.getAttribute('normal');
    const nb = b.getAttribute('normal');
    const side = CHUNK_CELLS + 1;
    for (let r = 0; r < side; r += 8) {
      const ka = r * side + CHUNK_CELLS;
      const kb = r * side;
      expect(na.getX(ka)).toBeCloseTo(nb.getX(kb), 6);
      expect(na.getZ(ka)).toBeCloseTo(nb.getZ(kb), 6);
      expect(na.getY(ka)).toBeGreaterThan(0.9);
    }
    expect(a.getAttribute('position').getX(0)).toBe(TERRAIN_ORIGIN);
    expect(b.getAttribute('position').getX(0)).toBe(TERRAIN_ORIGIN + CHUNK_CELLS * TERRAIN_CELL);
  });
});
