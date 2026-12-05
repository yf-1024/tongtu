import { BufferAttribute, BufferGeometry } from 'three';
import { type FaceColors, ModelBuilder, allFaces, cuboid, fixed, painted } from '../modelParts';

// 低多边形行人模型（docs/modules/pedestrians.md"画面"）。Three.js 本地坐标：原点在脚底中心，面朝 +x，+y 向上。
// 尺寸取中国成年人的中位数附近（GB/T 10000）：身高约 1.68 m、肩宽约 0.44 m、胸厚约 0.24 m；头高约身高的 1/7，腿长约身高的一半。
// 一个网格：上衣乘实例颜色，裤子、皮肤、头发是固定色（paint 属性，见 instancePaint.ts）。
// 两条腿的顶点带 legSide（±1 是左右腿，0 不是腿），两条手臂和手的顶点带 armSide（±1，0 不是手臂），
// 顶点着色器绕髋部、绕肩部前后摆（personMaterial.ts）。

export const PERSON_HEIGHT = 1.68;
/** 髋部高度（米）：腿绕这里前后摆，也是裤腰的高度。 */
export const HIP_HEIGHT = 0.82;
/** 肩关节高度（米）：手臂绕这里前后摆。 */
export const SHOULDER_HEIGHT = 1.38;
/** 上衣的半宽（米）：肩宽的一半；手臂贴在这一侧之外，内沿再压进来一点。 */
export const TORSO_HALF = 0.22;
const TORSO_TOP = 1.44;
/** 上衣下沿（米）：略低于髋部，腿摆开时髋部不露缝。 */
const JACKET_BOTTOM = 0.78;
/** 两条腿的中心各离中线（米）。 */
const LEG_HALF = 0.075;
/** 一条腿的横向宽（米）。 */
const LEG_WIDTH = 0.13;
/** 一条腿的前后厚（米）。 */
const LEG_DEPTH = 0.16;
/** 两条手臂的中心各离中线（米）：贴在上衣侧面，内沿压进上衣一点，摆开时不露缝。 */
const ARM_HALF = 0.24;
/** 袖子的顶端（米）：略低于上衣顶端，肩头不戳出轮廓。 */
const ARM_TOP = 1.4;
/** 袖口（腕）的高度（米）：手从腕下垂到髋部以下。 */
const WRIST_HEIGHT = 0.84;
/** 手底的高度（米）。 */
const HAND_BOTTOM = 0.74;
const PANTS = fixed(0x2a3040);
const SKIN = fixed(0xe0b48c);
const HAIR = fixed(0x2a2420);

/** 上衣、头、两条腿、两条手臂和手一个网格；腿的顶点写 legSide，手臂和手的写 armSide。不画底面。 */
export function createPersonGeometry(): BufferGeometry {
  return mergePersonParts([
    { geometry: personBody().build(), legSide: 0, armSide: 0 },
    { geometry: leg(1), legSide: 1, armSide: 0 },
    { geometry: leg(-1), legSide: -1, armSide: 0 },
    { geometry: arm(1), legSide: 0, armSide: 1 },
    { geometry: arm(-1), legSide: 0, armSide: -1 },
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
    .add(cuboid(-0.12, 0.12, bottom, TORSO_TOP, TORSO_HALF * 2), allFaces(painted()))
    .add(cuboid(-0.1, 0.11, TORSO_TOP, PERSON_HEIGHT, 0.19), head);
}

/** 一条腿：脚底在 y = 0，裤腰在髋部；side 是两条腿的一侧（+1、−1），中线各在 z = ±LEG_HALF。 */
function leg(side: 1 | -1): BufferGeometry {
  return new ModelBuilder()
    .add(cuboid(-LEG_DEPTH / 2, LEG_DEPTH / 2, 0, HIP_HEIGHT, LEG_WIDTH, side * LEG_HALF), allFaces(PANTS))
    .build();
}

/**
 * 一条手臂：袖子从肩到腕，腕下一小块皮肤色的手（不画手指）；side 是两条手臂的一侧（+1、−1），中线各在 z = ±ARM_HALF。
 * 袖子向上略宽，靠近肩头。
 */
function arm(side: 1 | -1): BufferGeometry {
  const cz = side * ARM_HALF;
  return new ModelBuilder()
    .add({ bottom: [-0.05, 0.05], top: [-0.06, 0.06], y: [WRIST_HEIGHT, ARM_TOP], width: [0.075, 0.095], cz }, allFaces(painted()))
    .add(cuboid(-0.04, 0.04, HAND_BOTTOM, WRIST_HEIGHT + 0.01, 0.07, cz), allFaces(SKIN))
    .build();
}

/** 拼进一个网格的一块：geometry，以及顶点属于哪条腿、哪条手臂（+1、−1，0 表示不是）。 */
interface PersonPart {
  readonly geometry: BufferGeometry;
  readonly legSide: number;
  readonly armSide: number;
}

/** 把上身、腿和手臂拼成一个网格：位置、法线、颜色、paint 接起来，索引加偏移，顶点标 legSide、armSide。 */
function mergePersonParts(parts: readonly PersonPart[]): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const paints: number[] = [];
  const legSides: number[] = [];
  const armSides: number[] = [];
  const indices: number[] = [];
  let base = 0;
  for (const { geometry, legSide, armSide } of parts) {
    for (const [name, out] of [
      ['position', positions],
      ['normal', normals],
      ['color', colors],
      ['paint', paints],
    ] as const) {
      for (const v of geometry.getAttribute(name).array) out.push(v);
    }
    const count = geometry.getAttribute('position').count;
    for (let i = 0; i < count; i++) {
      legSides.push(legSide);
      armSides.push(armSide);
    }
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
  g.setAttribute('legSide', new BufferAttribute(new Float32Array(legSides), 1));
  g.setAttribute('armSide', new BufferAttribute(new Float32Array(armSides), 1));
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
