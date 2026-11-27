import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { THREE_EAST, THREE_NORTH, THREE_UP, fromThree, headingToThreeYaw, toThree, toThreeComponents, toThreeXY } from './coords';

describe('coords', () => {
  it('core (x, y, z) → Three.js (x, z, -y)', () => {
    expect(toThree({ x: 1, y: 2, z: 3 }).toArray()).toEqual([1, 3, -2]);
    expect(toThreeXY({ x: 1, y: 2 }, 3).toArray()).toEqual([1, 3, -2]);
  });

  it('往返一致', () => {
    const p = { x: 12.5, y: -7, z: 4 };
    expect(fromThree(toThree(p))).toEqual(p);
  });

  it('是真旋转：东 × 北 = 上（右手系，无镜像）', () => {
    const cross = new Vector3().crossVectors(THREE_EAST as Vector3, THREE_NORTH as Vector3);
    expect(cross.distanceTo(THREE_UP as Vector3)).toBeLessThan(1e-12);
  });

  it('分量形式与 toThree 相同', () => {
    expect(toThreeComponents(1, 2, 3, new Vector3()).toArray()).toEqual([1, 3, -2]);
  });

  it('方向角 0 和 90° 的车，车头分别朝 Three.js 的 +x 和 −z', () => {
    const front = (heading: number) => new Vector3(1, 0, 0).applyAxisAngle(new Vector3(0, 1, 0), headingToThreeYaw(heading));
    expect(front(0).distanceTo(new Vector3(1, 0, 0))).toBeLessThan(1e-12);
    expect(front(Math.PI / 2).distanceTo(new Vector3(0, 0, -1))).toBeLessThan(1e-12);
    // 与位置换算一致：core 方向 (cos θ, sin θ) 换算后就是车头方向
    const t = 2.3;
    expect(front(t).distanceTo(toThree({ x: Math.cos(t), y: Math.sin(t), z: 0 }))).toBeLessThan(1e-12);
  });
});
