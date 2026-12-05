import { BufferAttribute, BufferGeometry } from 'three';
import { type FaceColors, ModelBuilder, allFaces, cuboid, fixed, painted } from '../modelParts';

// 低多边形行人模型（docs/modules/pedestrians.md"画面"）。Three.js 本地坐标：原点在脚底中心，面朝 +x，+y 向上。
// 尺寸取中国成年人的中位数附近（GB/T 10000）：身高约 1.68 m、肩宽约 0.44 m、胸厚约 0.24 m；头高约身高的 1/7，腿长约身高的一半。
// 一个网格：上衣乘实例颜色，裤子、皮肤、头发是固定色（paint 属性，见 instancePaint.ts）。
// 两条腿的顶点带 legSide（+1 左、−1 右、0 是上身），顶点着色器绕髋部前后摆（personMaterial.ts）。

export const PERSON_HEIGHT = 1.68;
/** 髋部高度（米）：腿绕这里前后摆，也是裤腰的高度。 */
export const HIP_HEIGHT = 0.82;
const TORSO_TOP = 1.44;
/** 上衣下沿（米）：略低于髋部，腿摆开时髋部不露缝。 */
const JACKET_BOTTOM = 0.78;
/** 两条腿的中心各离中线（米）。 */
const LEG_HALF = 0.075;
/** 一条腿的横向宽（米）。 */
const LEG_WIDTH = 0.13;
/** 一条腿的前后厚（米）。 */
const LEG_DEPTH = 0.16;
const PANTS = fixed(0x2a3040);
const SKIN = fixed(0xe0b48c);
const HAIR = fixed(0x2a2420);

/** 上衣、头、两条腿一个网格；腿的顶点写 legSide。不画底面。 */
export function createPersonGeometry(): BufferGeometry {
  return mergePersonParts([
    { geometry: personBody().build(), legSide: 0 },
    { geometry: leg(1), legSide: 1 },
    { geometry: leg(-1), legSide: -1 },
  ]);
}

/** 调色关闭（?look=off）时的旧模型：腿是一整块，不做摆动，顶点顺序也与改动前相同。 */
export function createLegacyPersonGeometry(): BufferGeometry {
  const legs = new ModelBuilder().add(cuboid(-0.09, 0.09, 0, HIP_HEIGHT, 0.3), allFaces(PANTS));
  return personBody(HIP_HEIGHT, legs).build();
}

/** 上衣和头；bottom 是上衣下沿，builder 是已经加过东西的（旧模型先加腿，顶点顺序和改动前一样）。 */
function personBody(bottom = JACKET_BOTTOM, builder = new ModelBuilder()): ModelBuilder {
  // 面的顺序 +x（脸）、−x（后脑）、+y（头顶）、−y、+z、−z
  const head: FaceColors = [SKIN, HAIR, HAIR, null, SKIN, SKIN];
  return builder
    .add(cuboid(-0.12, 0.12, bottom, TORSO_TOP, 0.44), allFaces(painted()))
    .add(cuboid(-0.1, 0.11, TORSO_TOP, PERSON_HEIGHT, 0.19), head);
}

/** 一条腿：脚底在 y = 0，裤腰在髋部；side 是左（+1）、右（−1）腿，中线各在 z = ±LEG_HALF。 */
function leg(side: 1 | -1): BufferGeometry {
  return new ModelBuilder()
    .add(cuboid(-LEG_DEPTH / 2, LEG_DEPTH / 2, 0, HIP_HEIGHT, LEG_WIDTH, side * LEG_HALF), allFaces(PANTS))
    .build();
}

/** 把上身和两条腿拼成一个网格：位置、法线、颜色、paint 接起来，索引加偏移，腿的顶点标 legSide。 */
function mergePersonParts(parts: readonly { readonly geometry: BufferGeometry; readonly legSide: number }[]): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const paints: number[] = [];
  const sides: number[] = [];
  const indices: number[] = [];
  let base = 0;
  for (const { geometry, legSide } of parts) {
    for (const [name, out] of [
      ['position', positions],
      ['normal', normals],
      ['color', colors],
      ['paint', paints],
    ] as const) {
      for (const v of geometry.getAttribute(name).array) out.push(v);
    }
    const count = geometry.getAttribute('position').count;
    for (let i = 0; i < count; i++) sides.push(legSide);
    const index = geometry.getIndex()!;
    for (let i = 0; i < index.count; i++) indices.push(index.getX(i) + base);
    base += count;
    geometry.dispose();
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
  g.setAttribute('paint', new BufferAttribute(new Float32Array(paints), 1));
  g.setAttribute('legSide', new BufferAttribute(new Float32Array(sides), 1));
  g.setIndex(new BufferAttribute(new Uint16Array(indices), 1));
  return g;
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
