import { type BufferGeometry, Quaternion, Vector3 } from 'three';
import type { Vec2, Vec3 } from '../core/math/types';

// core (x 东, y 北, z 上) ↔ Three.js (x, z, -y)。
// 这是绕 x 轴的真旋转（没有镜像），全项目只允许在这里换算。

export function toThree(p: Vec3, out: Vector3 = new Vector3()): Vector3 {
  return out.set(p.x, p.z, -p.y);
}

export function toThreeXY(p: Vec2, elevation = 0, out: Vector3 = new Vector3()): Vector3 {
  return out.set(p.x, elevation, -p.y);
}

export function fromThree(v: Vector3): Vec3 {
  return { x: v.x, y: -v.z, z: v.y };
}

export function fromThreeXY(v: Vector3): Vec2 {
  return { x: v.x, y: -v.z };
}

/** 与 toThree 相同，分量分开传入：每帧逐车调用时不必为每辆车建 Vec3。 */
export function toThreeComponents(x: number, y: number, z: number, out: Vector3): Vector3 {
  return out.set(x, z, -y);
}

/**
 * core 的方向角（从 +x 起逆时针，弧度）→ Three.js 里绕 +y 轴的转角，用于本地 +x 朝前的模型。
 * 绕 +y 转 φ 把 +x 转到 (cos φ, 0, −sin φ)，正是 core 方向 (cos θ, sin θ) 换算后的方向，所以 φ = θ。
 */
export function headingToThreeYaw(heading: number): number {
  return heading;
}

/** 高程（core z）对应的 Three.js y 值。 */
export function elevationToThreeY(elevation: number): number {
  return elevation;
}

/** core 的三个基向量在 Three.js 中的方向；相机等只用它们，不自己写符号。 */
export const THREE_EAST: Readonly<Vector3> = toThree({ x: 1, y: 0, z: 0 });
export const THREE_NORTH: Readonly<Vector3> = toThree({ x: 0, y: 1, z: 0 });
export const THREE_UP: Readonly<Vector3> = toThree({ x: 0, y: 0, z: 1 });

const FACE_UP = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), THREE_UP as Vector3);

/**
 * 把法向为 Three.js +z 的平面几何（PlaneGeometry、CircleGeometry 等）放平、朝上。
 * 不用 geometry.lookAt(THREE_UP)：目标方向与 Object3D 默认的 up 平行，Three.js 会把方向偏转 1e-4 rad，
 * 8 km 的地面因此南北倾斜 ±0.4 m，北边的草地高出路面、把地面道路盖住。
 */
export function layFlat<T extends BufferGeometry>(geometry: T): T {
  return geometry.applyQuaternion(FACE_UP);
}
