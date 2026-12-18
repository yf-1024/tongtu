import { type BufferGeometry, Color, type Group, InstancedMesh, type Material, Matrix4, Quaternion, Vector3 } from 'three';
import type { Ground } from '../../core/ground';
import type { MassBuilding, MassRoad } from '../../core/parcels/massing';
import { toThreeComponents } from '../coords';
import { allFaces, cuboid, fixed, ModelBuilder, painted } from '../modelParts';

// 楼体细节（docs/modules/parcels-massing.md"画面"）：屋顶女儿墙和电梯机房、按层高的窗带、住宅单元门雨棚。
// 每类细节一个几何体和一个实例化网格，几何体是单位尺寸（箱、窗带）或固定米数（雨棚），
// 实例矩阵按楼的位置、朝向、尺寸和地面高度摆放。颜色用实例颜色（白色顶点色乘实例颜色），
// 雨棚的门、台阶等固定色部位用顶点色（paint = 0）。M7 做楼型时可以沿用这里的摆放方式，或整套换掉。

/** 底层商店台比楼身每边多出的宽度（米），和 BuildingLayer 共用。 */
export const SHOP_GROW = 0.8;
/** 7 层及以上住宅设电梯（GB 50096-2011 第 6.4.1 条），屋顶加电梯机房。 */
const ELEVATOR_MIN_FLOORS = 7;
/** 窗带离墙面的距离（米），避免和墙面闪烁。 */
const WALL_GAP = 0.04;

const GLASS: Readonly<Record<MassBuilding['kind'], number>> = {
  residential: 0x4d667c,
  commercial: 0x6d9ec0,
  office: 0x5e8bb0,
  industrial: 0x506373,
  service: 0x5b8aa8,
};
/** 底层商店和商业一层的通透玻璃色。 */
const STOREFRONT_GLASS = 0x9fd3e0;

/** 窗带样式：每层占层高的起止比例、离墙两端留的宽度、横向分格。 */
interface BandStyle {
  readonly sill: number;
  readonly height: number;
  readonly margin: number;
  /** 每格比较多少米一个窗；0 表示连续玻璃带。 */
  readonly bay: number;
  /** 每格留空的比例，0 表示连续玻璃带；大于 0 时按 bay 分成独立窗。 */
  readonly gap: number;
}

const STYLES: Readonly<Record<MassBuilding['kind'], BandStyle>> = {
  residential: { sill: 0.27, height: 0.44, margin: 1.4, bay: 3.2, gap: 0.42 },
  commercial: { sill: 0.26, height: 0.46, margin: 1.2, bay: 0, gap: 0 },
  office: { sill: 0.22, height: 0.5, margin: 1.2, bay: 0, gap: 0 },
  industrial: { sill: 0.44, height: 0.18, margin: 3, bay: 0, gap: 0 },
  service: { sill: 0.24, height: 0.46, margin: 1.2, bay: 0, gap: 0 },
};

interface Batch {
  readonly cast: boolean;
  readonly matrices: Matrix4[];
  readonly colors: Color[];
  mesh: InstancedMesh | null;
}

export interface Elevation {
  readonly lo: number;
  readonly hi: number;
}

/** 一个面的朝向：长边或短边，法线朝本地 +z、-z、+x、-x。 */
interface Side {
  readonly len: number;
  readonly half: number;
  readonly yaw: number;
}

const UP = new Vector3(0, 1, 0);
const _pos = new Vector3();
const _rot = new Quaternion();
const _scale = new Vector3();
const _mat = new Matrix4();
const WHITE = new Color(1, 1, 1);

export class BuildingDetails {
  private readonly batches = new Map<string, Batch>();
  private readonly geometries = new Map<string, BufferGeometry>();

  constructor(
    private readonly parent: Group,
    private readonly material: Material,
  ) {}

  begin(): void {
    for (const b of this.batches.values()) {
      b.matrices.length = 0;
      b.colors.length = 0;
    }
  }

  /** 一栋楼的全部细节。base 是楼身台基，shopBase 是底商台台基（有底商时）。 */
  addBuilding(
    b: MassBuilding,
    shade: number,
    bodyColor: Color,
    base: Elevation,
    shopBase: Elevation | null,
    ground: Ground,
    roads: readonly MassRoad[],
  ): void {
    const fh = b.height / b.floors;
    const w = b.width;
    const d = b.depth;

    this.addRoof(b, bodyColor, base, w, d);

    const sides = sidesOf(w, d);

    if (b.shop === true && shopBase) {
      // 底商台外圈一圈通透橱窗；楼身一层被底商台挡住，窗带从二层起画
      const pw = w + SHOP_GROW;
      const pd = d + SHOP_GROW;
      const plinthSides = sidesOf(pw, pd);
      const glass = new Color(STOREFRONT_GLASS).multiplyScalar(shade);
      for (const s of plinthSides) this.band(b, s, s.len - 1.0, shopBase.hi, fh * 0.05, fh * 0.68, 1, 0, glass);
      for (let f = 1; f < b.floors; f++) this.floorBands(b, sides, base.hi, f, fh, b.kind, shade);
    } else {
      for (let f = 0; f < b.floors; f++) {
        if (f === 0 && b.kind === 'commercial') this.storefront(b, sides, base.hi, fh, shade);
        else this.floorBands(b, sides, base.hi, f, fh, b.kind, shade);
      }
    }

    if (b.kind === 'residential' && !b.service) this.addEntrances(b, base, ground, roads);
  }

  end(): void {
    for (const [key, batch] of this.batches) {
      const count = batch.matrices.length;
      let mesh = batch.mesh;
      if (count === 0) {
        if (mesh) mesh.visible = false;
        continue;
      }
      if (!mesh || mesh.instanceMatrix.count < count) {
        if (mesh) {
          this.parent.remove(mesh);
          mesh.dispose();
        }
        mesh = new InstancedMesh(this.geometryOf(key), this.material, Math.max(32, count * 2));
        mesh.castShadow = batch.cast;
        mesh.receiveShadow = true;
        // 楼散在全图，包围球按实例算不准：不做视锥剔除
        mesh.frustumCulled = false;
        mesh.setColorAt(0, batch.colors[0]!);
        this.parent.add(mesh);
        batch.mesh = mesh;
      }
      for (let i = 0; i < count; i++) {
        mesh.setMatrixAt(i, batch.matrices[i]!);
        mesh.setColorAt(i, batch.colors[i]!);
      }
      mesh.count = count;
      mesh.visible = true;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const batch of this.batches.values()) {
      if (batch.mesh) {
        this.parent.remove(batch.mesh);
        batch.mesh.dispose();
      }
    }
    for (const g of this.geometries.values()) g.dispose();
    this.batches.clear();
    this.geometries.clear();
  }

  private addRoof(b: MassBuilding, bodyColor: Color, base: Elevation, w: number, d: number): void {
    const trim = bodyColor.clone().multiplyScalar(0.88);
    const t = 0.28;
    const ph = b.kind === 'commercial' ? 0.9 : b.kind === 'industrial' ? 0.55 : 0.75;
    for (const side of [-1, 1]) {
      this.place(b, 'box', base.hi, 0, b.height, side * (d / 2 - t / 2), 0, w, ph, t, trim);
      this.place(b, 'box', base.hi, side * (w / 2 - t / 2), b.height, 0, 0, t, ph, d - 2 * t, trim);
    }
    if (b.kind === 'residential' && !b.service && b.floors >= ELEVATOR_MIN_FLOORS) {
      // 屋顶电梯机房和顶盖，放在屋顶中部
      const mw = clamp(w * 0.26, 4, 8.5);
      const md = clamp(d * 0.38, 3.6, 5.2);
      const mh = 2.9;
      const wall = bodyColor.clone().multiplyScalar(0.92);
      const cap = bodyColor.clone().multiplyScalar(0.72);
      this.place(b, 'box', base.hi, 0, b.height, 0, 0, mw, mh, md, wall);
      this.place(b, 'box', base.hi, 0, b.height + mh, 0, 0, mw + 0.4, 0.22, md + 0.4, cap);
    }
  }

  private storefront(b: MassBuilding, sides: readonly Side[], baseY: number, fh: number, shade: number): void {
    const glass = new Color(STOREFRONT_GLASS).multiplyScalar(shade);
    for (const s of sides) this.band(b, s, s.len - 0.8, baseY, fh * 0.04, fh * 0.68, 1, 0, glass);
  }

  private floorBands(b: MassBuilding, sides: readonly Side[], baseY: number, floor: number, fh: number, kind: MassBuilding['kind'], shade: number): void {
    const style = STYLES[kind];
    const glass = new Color(GLASS[kind]).multiplyScalar(shade);
    const ly = floor * fh + fh * style.sill;
    const sy = fh * style.height;
    for (const s of sides) {
      const len = Math.max(1, s.len - style.margin);
      const k = style.gap > 0 ? clamp(Math.round(len / style.bay), 2, 24) : 1;
      this.band(b, s, len, baseY, ly, sy, k, style.gap, glass);
    }
  }

  /** 在墙外贴一条窗带：沿墙长度 len 拉伸，sill 从 baseY 起算，高 h；k 格独立窗，格间留 gap 比例的墙。 */
  private band(b: MassBuilding, side: Side, len: number, baseY: number, sill: number, h: number, k: number, gap: number, color: Color): void {
    const along = side.half + WALL_GAP;
    let lx = 0;
    let lz = 0;
    if (side.yaw === 0) lz = along;
    else if (Math.abs(side.yaw - Math.PI) < 1e-6) lz = -along;
    else if (Math.abs(side.yaw - Math.PI / 2) < 1e-6) lx = along;
    else lx = -along;
    this.place(b, `band:${k}:${gap}`, baseY, lx, sill, lz, side.yaw, len, h, 1, color);
  }

  private addEntrances(b: MassBuilding, base: Elevation, ground: Ground, roads: readonly MassRoad[]): void {
    const index = entranceSide(b, roads);
    if (index === null) return;
    const pw = b.shop ? b.width + SHOP_GROW : b.width;
    const pd = b.shop ? b.depth + SHOP_GROW : b.depth;
    const side = sidesOf(pw, pd)[index]!;
    const usable = Math.max(2, side.len - 2.2);
    const count = clamp(Math.round(usable / 16), 1, 4);
    const step = usable / count;
    const out = side.half + 0.02;
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    for (let j = 0; j < count; j++) {
      const along = -usable / 2 + step * (j + 0.5);
      let lx = 0;
      let lz = 0;
      if (index === 0) {
        lx = along;
        lz = out;
      } else if (index === 1) {
        lx = along;
        lz = -out;
      } else if (index === 2) {
        lx = out;
        lz = along;
      } else {
        lx = -out;
        lz = along;
      }
      const wx = b.center.x + lx * c + lz * s;
      const wy = b.center.y + lx * s - lz * c;
      const groundY = ground.heightAt(wx, wy);
      this.place(b, 'canopy', base.hi, lx, groundY - base.hi - 0.04, lz, side.yaw, 1, 1, 1, WHITE);
    }
  }

  private place(b: MassBuilding, key: string, baseY: number, lx: number, ly: number, lz: number, yaw: number, sx: number, sy: number, sz: number, color: Color): void {
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const wx = b.center.x + lx * c + lz * s;
    const wy = b.center.y + lx * s - lz * c;
    toThreeComponents(wx, wy, baseY + ly, _pos);
    _rot.setFromAxisAngle(UP, b.angle + yaw);
    _scale.set(sx, sy, sz);
    _mat.compose(_pos, _rot, _scale);
    let batch = this.batches.get(key);
    if (!batch) {
      batch = { cast: key === 'box' || key === 'canopy', matrices: [], colors: [], mesh: null };
      this.batches.set(key, batch);
    }
    batch.matrices.push(new Matrix4().copy(_mat));
    batch.colors.push(color);
  }

  private geometryOf(key: string): BufferGeometry {
    let g = this.geometries.get(key);
    if (!g) {
      g = buildGeometry(key);
      this.geometries.set(key, g);
    }
    return g;
  }
}

/** 四个墙面，顺序 +z、-z、+x、-x。 */
function sidesOf(width: number, depth: number): Side[] {
  return [
    { len: width, half: depth / 2, yaw: 0 },
    { len: width, half: depth / 2, yaw: Math.PI },
    { len: depth, half: width / 2, yaw: Math.PI / 2 },
    { len: depth, half: width / 2, yaw: -Math.PI / 2 },
  ];
}

/**
 * 楼朝哪条长边有单元入口：取与楼长边大致平行（夹角 35° 内）的最近内部路，返回它所在的长边序号
 * （0 +z、1 -z、2 +x、3 -x）；没有平行内部路时返回 null。
 * 围合式的侧楼 width 小于 depth，长边在 ±x 面。
 */
export function entranceSide(b: { center: { x: number; y: number }; angle: number; width: number; depth: number }, roads: readonly MassRoad[]): number | null {
  const c = Math.cos(b.angle);
  const s = Math.sin(b.angle);
  const longAlongX = b.width >= b.depth;
  let best = Infinity;
  let side = -1;
  for (const r of roads) {
    const dx = r.b.x - r.a.x;
    const dy = r.b.y - r.a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) continue;
    const along = longAlongX ? dx * c + dy * s : dx * s - dy * c;
    const across = longAlongX ? dx * s - dy * c : dx * c + dy * s;
    if (Math.abs(across) > Math.abs(along) * 0.7) continue;
    const t = Math.max(0, Math.min(1, ((b.center.x - r.a.x) * dx + (b.center.y - r.a.y) * dy) / len2));
    const ox = r.a.x + dx * t - b.center.x;
    const oy = r.a.y + dy * t - b.center.y;
    const d2 = ox * ox + oy * oy;
    if (d2 < best) {
      best = d2;
      if (longAlongX) side = ox * s - oy * c >= 0 ? 0 : 1;
      else side = ox * c + oy * s >= 0 ? 2 : 3;
    }
  }
  return side === -1 ? null : side;
}

function buildGeometry(key: string): BufferGeometry {
  if (key === 'box') return new ModelBuilder().add(cuboid(-0.5, 0.5, 0, 1, 1), allFaces(painted(1))).build();
  if (key === 'canopy') return canopyModel();
  const [, kText, gapText] = key.split(':');
  return bandGeometry(Number(kText), Number(gapText));
}

/** 单位窗带：x∈[-0.5,0.5]、y∈[0,1]，只有朝 +z 的受光面，k 格独立窗，格间留 gap 比例。 */
function bandGeometry(k: number, gap: number): BufferGeometry {
  const b = new ModelBuilder();
  const period = 1 / k;
  const face = [null, null, null, null, painted(1), null] as const;
  for (let i = 0; i < k; i++) {
    const x0 = -0.5 + i * period + (gap * period) / 2;
    const x1 = -0.5 + (i + 1) * period - (gap * period) / 2;
    b.add(cuboid(x0, x1, 0, 1, 0.02), face);
  }
  return b.build();
}

/** 单元门雨棚（米）：台阶、门、雨棚板、两根立柱。原点在门底、墙面中线，+z 朝外。 */
function canopyModel(): BufferGeometry {
  const DOOR = allFaces(fixed(0x33414e));
  const AWNING = allFaces(fixed(0x4f5c67));
  const STEP = allFaces(fixed(0xd4cec1));
  const b = new ModelBuilder();
  // 台阶和立柱向下多伸 1 m：起伏地形上外沿一侧地面低时不会悬空，平地时埋在地下
  b.add(cuboid(-1.1, 1.1, -1, 0.12, 1.05, 0.525), STEP);
  b.add(cuboid(-0.75, 0.75, 0.12, 2.35, 0.08, 0.04), DOOR);
  b.add(cuboid(-1.65, 1.65, 2.55, 2.78, 1.5, 0.75), AWNING);
  b.add(cuboid(-1.45, -1.25, -1, 2.55, 0.15, 1.325), AWNING);
  b.add(cuboid(1.25, 1.45, -1, 2.55, 0.15, 1.325), AWNING);
  return b.build();
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
