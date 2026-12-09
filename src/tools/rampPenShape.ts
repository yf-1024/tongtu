import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import type { Vec3 } from '../core/math/types';
import { normalize, rightNormal, sub } from '../core/math/vec';
import type { RampLaneStrip, RampSite } from '../core/network/rampSite';
import type { RampSide } from '../core/network/rampTypes';
import { toThree } from '../render/coords';
import { STRIP_LIFT } from './rampPenState';

/** 附加车道范围条带的网格：inner、outer 两两连成三角形，略高出路面。 */
export function stripGeometry(strip: Pick<RampLaneStrip, 'inner' | 'outer'>): BufferGeometry {
  const n = strip.inner.length;
  const pos = new Float32Array(n * 2 * 3);
  const v = new Vector3();
  for (let i = 0; i < n; i++) {
    for (const [k, p] of [
      [0, strip.inner[i]!],
      [1, strip.outer[i]!],
    ] as const) {
      toThree({ x: p.x, y: p.y, z: p.z + STRIP_LIFT }, v);
      pos.set([v.x, v.y, v.z], (i * 2 + k) * 3);
    }
  }
  const index: number[] = [];
  for (let i = 0; i + 1 < n; i++) {
    const a = i * 2;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setIndex(index);
  g.computeBoundingSphere();
  return g;
}

/** 沿折线两侧各偏 half 的条带边线（每点的法向取前后两点连线的方向）。 */
export function ribbon(points: readonly Vec3[], half: number): { inner: Vec3[]; outer: Vec3[] } {
  const inner: Vec3[] = [];
  const outer: Vec3[] = [];
  points.forEach((p, i) => {
    const a = points[Math.max(0, i - 1)]!;
    const b = points[Math.min(points.length - 1, i + 1)]!;
    const n = rightNormal(normalize(sub(b, a)));
    inner.push({ x: p.x - n.x * half, y: p.y - n.y * half, z: p.z });
    outer.push({ x: p.x + n.x * half, y: p.y + n.y * half, z: p.z });
  });
  return { inner, outer };
}

/** 分合流点在主线哪一侧：光标在中心线左边是左侧出入口。 */
export function sideOf(site: RampSite): RampSide {
  return site.rightSide ? 'right' : 'left';
}
