import { type BufferGeometry, Color } from 'three';
import { VEHICLE_BIKE, VEHICLE_BUS, VEHICLE_CAR, VEHICLE_SMALL_TRUCK, VEHICLE_SPECS, VEHICLE_TRUCK, VEHICLE_TYPE_COUNT } from '../../core/vehicleTypes';
import { type FaceColor, type FaceColors, ModelBuilder, allFaces, cuboid, fixed, painted, tinted } from '../modelParts';

// 低多边形车辆模型（docs/modules/vehicle-render.md"车身和颜色"，车型见决策记录"基础车型"）。
// 模型坐标是 Three.js 本地坐标：原点在车底中心，车头朝 +x，+y 向上；长、宽、高取车型表（core/vehicleTypes.ts）。
// 车身（自行车是骑车人的上衣）乘实例颜色；车窗、车灯、轮胎、货箱是固定色，在任何车身色上都看得清。
// 车头一条浅黄前灯带、车尾一条红色尾灯带，远看也分得出车头车尾。看不见的底面不画。

/** 车窗：偏亮的蓝灰，黑色车身上也分得出车窗。 */
const GLASS = fixed(0x4a6178);
const TIRE = fixed(0x1a1a1a);
const HEADLIGHT = fixed(0xfff2c0);
const TAILLIGHT = fixed(0xd0201c);
const CHASSIS = fixed(0x3a3c40);
/** 货箱：浅灰，带一点车身色，同型号的货车不至于全是一个颜色。 */
const CARGO = tinted(0xe4e4e0, 0.2);
const BODY = painted();
/** 车灯凸出车身的厚度（米）：车身两端各缩进这么多，灯带不与车身表面重合。 */
const LAMP = 0.04;

/** 指定几个面的颜色，其余面用 rest；底面不画。 */
function faces(rest: FaceColor, over: Partial<Record<'px' | 'nx' | 'py' | 'pz', FaceColor>>): FaceColors {
  return [over.px ?? rest, over.nx ?? rest, over.py ?? rest, null, over.pz ?? rest, over.pz ?? rest];
}

/** 一根车轴：横跨车宽的一块当两只车轮，比四只轮子少一半顶点。 */
function axle(b: ModelBuilder, x: number, size: number, width: number): void {
  b.add(cuboid(x - size / 2, x + size / 2, 0, size, width - 0.12), allFaces(TIRE));
}

/** 车头前灯带和车尾尾灯带，各凸出车身 LAMP。 */
function lamps(b: ModelBuilder, front: number, rear: number, y0: number, y1: number, width: number): void {
  b.add(cuboid(front - LAMP, front, y0, y1, width), allFaces(HEADLIGHT));
  b.add(cuboid(rear, rear + LAMP, y0, y1, width), allFaces(TAILLIGHT));
}

/**
 * 小客车：低矮车身加偏后的车厢。车厢前后倾斜，从上往下看能看到深色的前挡风和后窗，车顶是车身色；
 * 车头（发动机舱）比车尾长。轴距、车厢按车长与 4.5 m 原型的比例缩放。
 */
function carGeometry(length: number, width: number): BufferGeometry {
  const k = length / 4.5;
  const half = length / 2;
  const b = new ModelBuilder();
  axle(b, 1.35 * k, 0.64, width);
  axle(b, -1.35 * k, 0.64, width);
  b.add(cuboid(-half + LAMP, half - LAMP, 0.3, 0.95, width), allFaces(BODY));
  b.add(
    { bottom: [-1.45 * k, 0.8 * k], top: [-1.1 * k, 0.1 * k], y: [0.95, 1.5], width: [width - 0.1, width - 0.4] },
    faces(GLASS, { py: BODY }),
  );
  lamps(b, half, -half, 0.66, 0.84, width - 0.3);
  return b.build();
}

/** 货车（小货车、大货车）的尺寸参数。 */
interface TruckShape {
  readonly cabLength: number;
  readonly cabTop: number;
  readonly chassisTop: number;
  readonly wheel: number;
  /** 各车轴到车头的距离。 */
  readonly axles: readonly number[];
}

/** 货车：车身色的驾驶室在前（前挡风、侧窗是深色），浅色货箱在后；货箱比驾驶室高，侧面看得出是货车。 */
function truckGeometry(length: number, width: number, height: number, s: TruckShape): BufferGeometry {
  const front = length / 2;
  const rear = -front;
  const cabRear = front - s.cabLength;
  const b = new ModelBuilder();
  for (const d of s.axles) axle(b, front - d, s.wheel, width);
  b.add(cuboid(rear + LAMP, front - LAMP, s.wheel * 0.45, s.chassisTop, width - 0.1), allFaces(CHASSIS));
  // 驾驶室：前脸上部略向后倾，前挡风朝前上方
  const cabH = s.cabTop - s.chassisTop;
  b.add(
    { bottom: [cabRear, front - LAMP], top: [cabRear, front - LAMP - 0.25], y: [s.chassisTop, s.cabTop], width: [width - 0.06, width - 0.16] },
    faces(BODY, { px: GLASS }),
  );
  // 驾驶室下半截的车身色前脸，挡住前挡风的下半部分；比驾驶室前脸凸出 2 cm，两面不重合
  b.add(cuboid(cabRear, front - LAMP + 0.02, s.chassisTop, s.chassisTop + cabH * 0.4, width - 0.04), allFaces(BODY));
  // 侧窗：每块横跨车宽，两侧各凸出驾驶室 3 cm，只画两个侧面
  b.add(cuboid(cabRear + 0.25, front - 0.45, s.chassisTop + cabH * 0.5, s.cabTop - 0.15, width), [null, null, null, null, GLASS, GLASS]);
  b.add(cuboid(rear + LAMP, cabRear - 0.08, s.chassisTop, height, width), faces(CARGO, { py: tinted(0xf0f0ec, 0.2) }));
  lamps(b, front, rear, s.chassisTop + 0.05, s.chassisTop + 0.25, width - 0.3);
  return b.build();
}

/** 大客车：车身色车身、浅色车顶、深色前挡风，两侧一排分开的侧窗；车尾只有尾灯带。 */
function busGeometry(length: number, width: number, height: number): BufferGeometry {
  const front = length / 2;
  const rear = -front;
  const roof = height - 0.15;
  const b = new ModelBuilder();
  axle(b, front - 2.6, 1.0, width);
  axle(b, rear + 3.0, 1.0, width);
  b.add(cuboid(rear + LAMP, front - LAMP, 0.4, roof, width - 0.06), allFaces(BODY));
  b.add(cuboid(rear + 0.5, front - 0.7, roof, height, width - 0.5), allFaces(fixed(0xe8e8e6)));
  b.add(cuboid(front - LAMP, front, 1.15, roof - 0.25, width - 0.2), allFaces(GLASS));
  // 侧窗：每块横跨车宽，两侧各凸出车身 3 cm，顶面和底面藏在车身里
  const winFront = front - 1.0;
  const winRear = rear + 0.6;
  const n = 6;
  const gap = 0.3;
  const w = (winFront - winRear - gap * (n - 1)) / n;
  for (let i = 0; i < n; i++) {
    const x0 = winRear + i * (w + gap);
    b.add(cuboid(x0, x0 + w, 1.5, roof - 0.35, width), [null, null, null, null, GLASS, GLASS]);
  }
  lamps(b, front, rear, 0.6, 0.85, width - 0.3);
  return b.build();
}

/** 自行车的固定色。 */
const FRAME = fixed(0xd8dadc);
const PANTS = fixed(0x26324a);
const SKIN = fixed(0xe0b48c);
const HELMET = fixed(0xf4f4f0);

/**
 * 自行车：两个深色车轮、浅色车架，骑车人身体前倾、双手扶车把；上衣是实例颜色，戴浅色头盔。
 * 包围盒的长、宽等于车型表，高不超过车型表（车型表的高含骑车人）。
 */
function bikeGeometry(length: number, width: number): BufferGeometry {
  const r = 0.33;
  const axleX = length / 2 - r;
  const b = new ModelBuilder();
  b.add(cuboid(axleX - r, axleX + r, 0, 2 * r, 0.08), allFaces(TIRE));
  b.add(cuboid(-axleX - r, -axleX + r, 0, 2 * r, 0.08), allFaces(TIRE));
  b.add(cuboid(-axleX, axleX - 0.05, 0.55, 0.66, 0.07), allFaces(FRAME));
  b.add(cuboid(axleX - 0.2, axleX - 0.12, 1.0, 1.06, width), allFaces(FRAME));
  // 腿：从坐垫到脚踏
  b.add({ bottom: [-0.1, 0.18], top: [-0.32, 0.0], y: [0.3, 0.98], width: [0.3, 0.34] }, allFaces(PANTS));
  // 上身前倾
  b.add({ bottom: [-0.36, -0.04], top: [-0.12, 0.16], y: [0.98, 1.5], width: [0.36, 0.44] }, allFaces(BODY));
  // 两只手臂：从肩膀斜伸到车把
  for (const z of [-0.2, 0.2]) {
    b.add({ bottom: [axleX - 0.3, axleX - 0.18], top: [0.0, 0.14], y: [1.04, 1.44], width: [0.08, 0.08], cz: z }, allFaces(BODY));
  }
  b.add(cuboid(-0.04, 0.18, 1.5, 1.68, 0.18), allFaces(SKIN));
  b.add(cuboid(-0.08, 0.2, 1.64, 1.8, 0.24), allFaces(HELMET));
  return b.build();
}

/** 车型 type 的模型，尺寸取车型表。 */
export function createVehicleGeometry(type: number): BufferGeometry {
  const { length, width, height } = VEHICLE_SPECS[type]!;
  switch (type) {
    case VEHICLE_CAR:
      return carGeometry(length, width);
    case VEHICLE_SMALL_TRUCK:
      return truckGeometry(length, width, height, { cabLength: 1.8, cabTop: 2.15, chassisTop: 0.85, wheel: 0.8, axles: [1.0, length - 1.3] });
    case VEHICLE_TRUCK:
      return truckGeometry(length, width, height, { cabLength: 2.3, cabTop: 3.2, chassisTop: 1.1, wheel: 1.0, axles: [1.6, length - 2.0, length - 3.3] });
    case VEHICLE_BUS:
      return busGeometry(length, width, height);
    case VEHICLE_BIKE:
      return bikeGeometry(length, width);
    default:
      throw new Error(`未知车型 ${type}`);
  }
}

/** 每种车型的车身颜色和出现比例（十六进制色、权重）。 */
const PAINTS: readonly (readonly (readonly [number, number])[])[] = [
  // 小客车：白、黑、银、灰、蓝、红、深绿、香槟，约 30 : 20 : 15 : 10 : 10 : 8 : 4 : 3
  [
    [0xf2f2ef, 30],
    [0x1d1f22, 20],
    [0xb9bdc2, 15],
    [0x6c7076, 10],
    [0x2f5d9e, 10],
    [0xb3262b, 8],
    [0x284d36, 4],
    [0xcdb88f, 3],
  ],
  // 小货车：白、银、蓝、红
  [
    [0xe8e8e4, 40],
    [0xb9bdc2, 20],
    [0x2f5d9e, 25],
    [0xb3262b, 15],
  ],
  // 大货车：白、灰、蓝、红、橙
  [
    [0xdcdcd8, 30],
    [0x8d9298, 25],
    [0x2a4f87, 20],
    [0xa32a2e, 15],
    [0xc9741f, 10],
  ],
  // 大客车：白、蓝、红、黄
  [
    [0xf0f0ec, 40],
    [0x2f5d9e, 25],
    [0xb3262b, 20],
    [0xd9a82c, 15],
  ],
  // 自行车（颜色是骑车人的上衣）：黄、亮蓝、白、绿、橙、青。不用红色和黑色，在红色非机动车道上看不清
  [
    [0xe8b82c, 25],
    [0x2f6fd0, 20],
    [0xf0f0ec, 20],
    [0x3aa860, 15],
    [0xe07a22, 10],
    [0x2fb5c8, 10],
  ],
];
if (PAINTS.length !== VEHICLE_TYPE_COUNT) throw new Error('车身颜色表与车型表个数不一致');

const WEIGHT_TOTALS = PAINTS.map((p) => p.reduce((s, c) => s + c[1], 0));

/** 按权重展开的颜色表（线性 RGB，每种 3 个数），每种车型一张，按散列值取一格。 */
const PAINT_TABLES: readonly Float32Array[] = PAINTS.map((paints, type) => {
  const t = new Float32Array(WEIGHT_TOTALS[type]! * 3);
  const c = new Color();
  let k = 0;
  for (const [hex, weight] of paints) {
    c.setHex(hex);
    for (let i = 0; i < weight; i++, k++) t.set([c.r, c.g, c.b], k * 3);
  }
  return t;
});

/** 按车辆编号取颜色在 PAINT_TABLES[type] 里的偏移；同一辆车始终相同。 */
export function paintOffset(id: number, type: number): number {
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) % WEIGHT_TOTALS[type]!) * 3;
}

/** 把编号 id、车型 type 的车身颜色写进 out[o .. o + 2]。 */
export function writePaint(id: number, type: number, out: Float32Array, o: number): void {
  const table = PAINT_TABLES[type]!;
  const p = paintOffset(id, type);
  out[o] = table[p]!;
  out[o + 1] = table[p + 1]!;
  out[o + 2] = table[p + 2]!;
}

/** 测试用：车型 type 的各颜色在编号 0 … n−1 里出现的次数，按 PAINTS 的顺序。 */
export function paintHistogram(n: number, type: number): number[] {
  const paints = PAINTS[type]!;
  const counts = paints.map(() => 0);
  const starts: number[] = [];
  let acc = 0;
  for (const [, w] of paints) {
    starts.push(acc);
    acc += w;
  }
  for (let id = 0; id < n; id++) {
    const slot = paintOffset(id, type) / 3;
    let i = starts.length - 1;
    while (starts[i]! > slot) i--;
    counts[i]!++;
  }
  return counts;
}

export const PAINT_WEIGHTS: readonly (readonly number[])[] = PAINTS.map((p) => p.map((c) => c[1]));
