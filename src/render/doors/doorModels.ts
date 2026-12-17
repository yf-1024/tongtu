import type { BufferGeometry } from 'three';
import { ModelBuilder, allFaces, cuboid, fixed } from '../modelParts';

// 地块门的低多边形模型（docs/design/zoning.md"门""停车"）。本地坐标：原点在红线上，+x 指向道路，地块在 −x 一侧，+y 向上，z 横向。

const CONCRETE = allFaces(fixed(0xc9c4ba));
const RAMP = allFaces(fixed(0x45464b));
const OPENING = allFaces(fixed(0x18181b));
const ROOF = allFaces(fixed(0x6f8f8a));
const POST = allFaces(fixed(0x8a8d93));
const SIGN_BLUE = allFaces(fixed(0x1d5bbf));
const WHITE = allFaces(fixed(0xf2f2f2));
const PILLAR = allFaces(fixed(0xb8ae9c));
const BOOTH = allFaces(fixed(0xdcd5c6));
const BOOTH_ROOF = allFaces(fixed(0x5b5f66));
const BARRIER = allFaces(fixed(0xd9482b));
const PAVING = allFaces(fixed(0xd6cfc0));
const GATE_FRAME = allFaces(fixed(0x8c7355));

/** 地下车库出入口：向地块里延伸的坡道、两侧挡墙、雨棚，入口旁立蓝底的出入口标识。宽约 6 m，深约 14 m。 */
export function garageModel(): BufferGeometry {
  const b = new ModelBuilder();
  b.add(cuboid(-14, -0.5, 0, 0.06, 6), RAMP);
  for (const cz of [-3.15, 3.15]) {
    b.add(cuboid(-14, -1.5, 0, 1.1, 0.3, cz), CONCRETE);
    b.add(cuboid(-14, -7, 1.1, 3.2, 0.3, cz), CONCRETE);
  }
  // 雨棚盖住坡道下沉的一段，尽头是黑色洞口
  b.add(cuboid(-14.4, -6.6, 3.2, 3.45, 7.2), ROOF);
  b.add(cuboid(-14.3, -13.9, 0.06, 3.2, 6), OPENING);
  b.add(cuboid(-1.3, -1.1, 0, 2.2, 0.14, 4.3), POST);
  b.add(cuboid(-1.35, -1.05, 1.9, 2.9, 1.0, 4.3), SIGN_BLUE);
  b.add(cuboid(-1.05, -1.0, 2.15, 2.65, 0.4, 4.3), WHITE);
  return b.build();
}

/** 普通大门：两根门柱、横杆道闸、一侧门卫室。宽约 8 m。 */
export function gateModel(): BufferGeometry {
  const b = new ModelBuilder();
  for (const cz of [-4, 4]) b.add(cuboid(-0.7, -0.1, 0, 2.4, 0.6, cz), PILLAR);
  b.add(cuboid(-0.5, -0.3, 0.95, 1.1, 7.2, -0.1), BARRIER);
  b.add(cuboid(-3.4, -1.0, 0, 2.6, 2.2, 5.6), BOOTH);
  b.add(cuboid(-3.6, -0.8, 2.6, 2.8, 2.6, 5.6), BOOTH_ROOF);
  return b.build();
}

/** 人行门：门框和一段铺装小路。宽约 3 m。 */
export function pedestrianModel(): BufferGeometry {
  const b = new ModelBuilder();
  b.add(cuboid(-6, -0.1, 0, 0.04, 2.4), PAVING);
  for (const cz of [-1.5, 1.5]) b.add(cuboid(-0.45, -0.15, 0, 2.3, 0.3, cz), GATE_FRAME);
  b.add(cuboid(-0.5, -0.1, 2.3, 2.6, 3.6), GATE_FRAME);
  return b.build();
}
