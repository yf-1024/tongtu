import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { hillyGround, raisedGround } from '../core/testing/grounds';
import { fromThree } from './coords';
import { Ground } from './Ground';

describe('地面', () => {
  it('草地平面是水平的：所有顶点高度相同', () => {
    const g = new Ground();
    const p = g.mesh.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) expect(Math.abs(p.getY(i))).toBeLessThan(1e-6);
    g.dispose();
  });

  it('网格顶点高度取地面高度：抬高的平地、起伏地面', () => {
    const g = new Ground();
    for (const ground of [raisedGround(7), hillyGround(10, 500)]) {
      g.setGround(ground);
      const p = g.mesh.geometry.getAttribute('position');
      const v = new Vector3();
      for (let i = 0; i < p.count; i += 97) {
        const c = fromThree(v.fromBufferAttribute(p, i));
        expect(c.z).toBeCloseTo(ground.heightAt(c.x, c.y), 4);
      }
    }
    g.dispose();
  });
});
