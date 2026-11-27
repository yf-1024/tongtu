import type { BufferGeometry } from 'three';
import { type FaceColors, ModelBuilder, allFaces, cuboid, fixed, painted } from '../modelParts';

// 低多边形行人模型（docs/modules/pedestrians.md"画面"）。Three.js 本地坐标：原点在脚底中心，面朝 +x，+y 向上。
// 尺寸取中国成年人的中位数附近（GB/T 10000）：身高约 1.68 m、肩宽约 0.44 m、胸厚约 0.24 m；头高约身高的 1/7，腿长约身高的一半。
// 一个网格：上衣乘实例颜色，裤子、皮肤、头发是固定色（paint 属性，见 instancePaint.ts）。

export const PERSON_HEIGHT = 1.68;
const LEG_TOP = 0.82;
const TORSO_TOP = 1.44;
const PANTS = fixed(0x2a3040);
const SKIN = fixed(0xe0b48c);
const HAIR = fixed(0x2a2420);

/** 腿、上衣、头三块；头顶和后脑是头发，从上往下看也分得出朝向。不画底面。 */
export function createPersonGeometry(): BufferGeometry {
  // 面的顺序 +x（脸）、−x（后脑）、+y（头顶）、−y、+z、−z
  const head: FaceColors = [SKIN, HAIR, HAIR, null, SKIN, SKIN];
  return new ModelBuilder()
    .add(cuboid(-0.09, 0.09, 0, LEG_TOP, 0.3), allFaces(PANTS))
    .add(cuboid(-0.12, 0.12, LEG_TOP, TORSO_TOP, 0.44), allFaces(painted()))
    .add(cuboid(-0.1, 0.11, TORSO_TOP, PERSON_HEIGHT, 0.19), head)
    .build();
}

/** 上衣颜色（线性 0～1 的 rgb），按外观编号取。 */
const SHIRTS: readonly (readonly [number, number, number])[] = [
  [0.92, 0.92, 0.9],
  [0.55, 0.56, 0.58],
  [0.12, 0.12, 0.14],
  [0.12, 0.2, 0.42],
  [0.72, 0.16, 0.14],
  [0.25, 0.45, 0.75],
  [0.22, 0.45, 0.3],
  [0.9, 0.72, 0.2],
  [0.62, 0.78, 0.88],
  [0.85, 0.5, 0.6],
];

/** 把外观编号对应的上衣颜色写进 out[o..o+2]。 */
export function writeShirt(look: number, out: Float32Array, o: number): void {
  const c = SHIRTS[(look >>> 8) % SHIRTS.length]!;
  out[o] = c[0];
  out[o + 1] = c[1];
  out[o + 2] = c[2];
}
