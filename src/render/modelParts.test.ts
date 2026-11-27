import { describe, expect, it } from 'vitest';
import { ModelBuilder, allFaces, fixed } from './modelParts';

describe('低多边形六面体', () => {
  it('倾斜的六面体每个面的法线朝外，三角形从外面看是逆时针（不被背面剔除）', () => {
    const g = new ModelBuilder()
      .add({ bottom: [-1, 1], top: [-0.5, 0.3], y: [0, 1], width: [1, 0.6] }, [...allFaces(fixed(0xffffff)).slice(0, 3), fixed(0), ...allFaces(fixed(0xffffff)).slice(4)])
      .build();
    const pos = g.getAttribute('position');
    const nor = g.getAttribute('normal');
    const index = g.getIndex()!;
    const center = [0, 0.5, 0];
    for (let t = 0; t < index.count; t += 3) {
      const [a, b, c] = [index.getX(t), index.getX(t + 1), index.getX(t + 2)];
      const p = (i: number) => [pos.getX(i), pos.getY(i), pos.getZ(i)];
      const [pa, pb, pc] = [p(a), p(b), p(c)];
      const u = pb.map((v, k) => v - pa[k]!);
      const v = pc.map((x, k) => x - pa[k]!);
      const cross = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
      const n = [nor.getX(a), nor.getY(a), nor.getZ(a)];
      const out = pa.map((x, k) => x - center[k]!);
      expect(cross[0]! * n[0]! + cross[1]! * n[1]! + cross[2]! * n[2]!).toBeGreaterThan(0);
      expect(out[0]! * n[0]! + out[1]! * n[1]! + out[2]! * n[2]!).toBeGreaterThan(0);
    }
    expect(pos.count).toBe(24);
  });
});
