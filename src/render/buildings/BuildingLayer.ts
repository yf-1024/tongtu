import { type BufferGeometry, Color, type Group, InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, Quaternion, Vector3 } from 'three';
import type { Ground } from '../../core/ground';
import type { ParcelDoors } from '../../core/parcels/doors';
import { type BuildingKind, type FrontageEdge, type MassDoor, type Massing, planMassing } from '../../core/parcels/massing';
import type { RoadKeepOut } from '../../core/parcels/roadKeepOut';
import type { Parcel } from '../../core/parcels/types';
import type { Vec2 } from '../../core/math/types';
import { toThreeComponents } from '../coords';
import { createPaintMaterial } from '../instancePaint';
import { cuboid, ModelBuilder, painted } from '../modelParts';
import { BuildingDetails, type Elevation, SHOP_GROW } from './BuildingDetails';
import { GroundPatch } from './GroundPatch';

// 地块里的体块建筑（docs/design/zoning.md"指标和建筑"）：每个已规划地块按排法生成楼栋、内部路、花园，在所有工具下都显示。
// 楼身是一个实例化长方体网格，颜色按性质；体块细节（女儿墙、电梯机房、窗带、单元门雨棚）在 BuildingDetails.ts。
// 草坪、花园、内部路各一个贴地网格。排法结果按地块缓存，
// 只有地块形状、规划或门变了才重排；路网或标记点改过（World.revision 变了）重摆实例和贴地网格。

const COLORS: Readonly<Record<BuildingKind, number>> = {
  residential: 0xe8d6a0,
  commercial: 0xdf7c72,
  office: 0x9db3d8,
  industrial: 0xaa9d8a,
  service: 0x74c2b4,
};
const LAWN = 0x86b85f;
const GARDEN = 0x5f9e4f;
const ROAD = 0x8d9097;

/** 楼的台基埋进地面的深度（米）：起伏地形上低的一侧露出台基，高的一侧齐平。 */
const BURY = 0.6;
const LIFT_LAWN = 0.06;
const LIFT_GARDEN = 0.1;
const LIFT_ROAD = 0.14;

interface Cached {
  readonly signature: string;
  readonly massing: Massing;
}

export class BuildingLayer {
  private readonly material = createPaintMaterial();
  private readonly geometry: BufferGeometry = boxModel();
  private readonly details: BuildingDetails;
  private mesh: InstancedMesh | null = null;
  private readonly patchMaterials = [patchMaterial(LAWN, 1), patchMaterial(GARDEN, 2), patchMaterial(ROAD, 3)];
  private readonly patches: Mesh[] = [];
  private readonly cache = new Map<number, Cached>();
  private revision = -1;
  /** 最近一次重摆的楼数，测试和性能记录用。 */
  buildingCount = 0;

  constructor(private readonly parent: Group) {
    this.details = new BuildingDetails(parent, this.material);
  }

  needsUpdate(revision: number): boolean {
    return revision !== this.revision;
  }

  update(revision: number, parcels: () => readonly ParcelDoors[], ground: Ground, keepOuts: (parcel: Parcel) => readonly RoadKeepOut[]): void {
    if (revision === this.revision) return;
    this.revision = revision;
    const list = parcels();
    const seen = new Set<number>();
    const lawn = new GroundPatch(ground, LIFT_LAWN);
    const garden = new GroundPatch(ground, LIFT_GARDEN);
    const road = new GroundPatch(ground, LIFT_ROAD);
    const matrices: Matrix4[] = [];
    const colors: Color[] = [];
    this.details.begin();
    for (const { parcel, marker, doors, shopEdges, frontage } of list) {
      seen.add(marker.id);
      const massDoors: MassDoor[] = doors.map((d) => ({ kind: d.kind, point: d.point, outward: d.outward }));
      const roads = keepOuts(parcel);
      const signature = signatureOf(parcel.polygon, parcel.holes, marker, massDoors, shopEdges, frontage, roads);
      let entry = this.cache.get(marker.id);
      if (!entry || entry.signature !== signature) {
        entry = { signature, massing: planMassing(parcel, marker, massDoors, shopEdges, roads, frontage) };
        this.cache.set(marker.id, entry);
      }
      lawn.fill(parcel.polygon, parcel.holes);
      for (const g of entry.massing.gardens) garden.fill(g);
      for (const r of entry.massing.roads) road.bar(r.a, r.b, r.width, r.ring === true);
      entry.massing.buildings.forEach((b, i) => {
        const shade = shadeOf(i, b.floors);
        const color = new Color(COLORS[b.kind]).multiplyScalar(shade);
        const base = baseOf(b, ground);
        matrices.push(placeBuilding(b, ground, base));
        colors.push(color);
        let shopBase: Elevation | null = null;
        if (b.shop) {
          // 底层商店：比楼身略大一圈、一层高的商业色台
          const shop = { ...b, width: b.width + SHOP_GROW, depth: b.depth + SHOP_GROW, height: b.height / b.floors };
          shopBase = baseOf(shop, ground);
          matrices.push(placeBuilding(shop, ground, shopBase));
          colors.push(new Color(COLORS.commercial));
        }
        this.details.addBuilding(b, shade, color, base, shopBase, ground, entry.massing.roads);
      });
    }
    for (const id of this.cache.keys()) if (!seen.has(id)) this.cache.delete(id);
    this.buildingCount = matrices.length;
    this.fillMesh(matrices, colors);
    this.details.end();
    this.setPatches([lawn, garden, road]);
  }

  /** 缓存里某个标记点的排法结果（测试和接口查询用）。 */
  massingOf(markerId: number): Massing | undefined {
    return this.cache.get(markerId)?.massing;
  }

  dispose(): void {
    if (this.mesh) {
      this.parent.remove(this.mesh);
      this.mesh.dispose();
    }
    for (const m of this.patches) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    for (const m of this.patchMaterials) m.dispose();
    this.details.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }

  private setPatches(shapes: GroundPatch[]): void {
    for (const m of this.patches) {
      m.removeFromParent();
      m.geometry.dispose();
    }
    this.patches.length = 0;
    shapes.forEach((s, i) => {
      const g = s.build();
      if (!g) return;
      const mesh = new Mesh(g, this.patchMaterials[i]!);
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.parent.add(mesh);
      this.patches.push(mesh);
    });
  }

  private fillMesh(matrices: readonly Matrix4[], colors: readonly Color[]): void {
    if (!this.mesh || this.mesh.instanceMatrix.count < matrices.length) {
      if (this.mesh) {
        this.parent.remove(this.mesh);
        this.mesh.dispose();
      }
      this.mesh = new InstancedMesh(this.geometry, this.material, Math.max(64, matrices.length * 2));
      this.mesh.castShadow = true;
      this.mesh.receiveShadow = true;
      // 楼散在全图，包围球按实例算不准：不做视锥剔除
      this.mesh.frustumCulled = false;
      this.mesh.setColorAt(0, colors[0] ?? new Color(1, 1, 1));
      this.parent.add(this.mesh);
    }
    matrices.forEach((m, i) => {
      this.mesh!.setMatrixAt(i, m);
      this.mesh!.setColorAt(i, colors[i]!);
    });
    this.mesh.count = matrices.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

function patchMaterial(color: number, order: number): MeshLambertMaterial {
  return new MeshLambertMaterial({ color, polygonOffset: true, polygonOffsetFactor: -order, polygonOffsetUnits: -order });
}

/** 单位长方体：x 沿楼的长边、z 沿进深、y 从 0 到 1；屋顶略深。 */
function boxModel(): BufferGeometry {
  const side = painted(1);
  const roof = painted(0.82);
  return new ModelBuilder().add(cuboid(-0.5, 0.5, 0, 1, 1), [side, side, roof, null, side, side]).build();
}

const UP = new Vector3(0, 1, 0);
const _pos = new Vector3();
const _rot = new Quaternion();
const _scale = new Vector3();

/** 楼下 9 个采样点的最低和最高地面高度。 */
function baseOf(b: { center: Vec2; angle: number; width: number; depth: number }, ground: Ground): Elevation {
  const c = Math.cos(b.angle);
  const s = Math.sin(b.angle);
  let lo = Infinity;
  let hi = -Infinity;
  for (const [u, v] of SAMPLES) {
    const x = b.center.x + (u * b.width * c) / 2 - (v * b.depth * s) / 2;
    const y = b.center.y + (u * b.width * s) / 2 + (v * b.depth * c) / 2;
    const h = ground.heightAt(x, y);
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  return { lo, hi };
}

/** 台基：底取楼下地面最低点再往下埋 BURY，顶从最高点起算楼高，起伏地形上不悬空。 */
function placeBuilding(b: { center: Vec2; angle: number; width: number; depth: number; height: number }, ground: Ground, base: Elevation = baseOf(b, ground)): Matrix4 {
  toThreeComponents(b.center.x, b.center.y, base.lo - BURY, _pos);
  _rot.setFromAxisAngle(UP, b.angle);
  _scale.set(b.width, base.hi - base.lo + BURY + b.height, b.depth);
  return new Matrix4().compose(_pos, _rot, _scale);
}

const SAMPLES: readonly (readonly [number, number])[] = [
  [-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1],
];

/** 同一种性质里按序号和层数让颜色有一点明暗变化（±6%），固定不随机。 */
function shadeOf(index: number, floors: number): number {
  return 0.94 + (((index * 7 + floors * 3) % 5) / 4) * 0.12;
}

function signatureOf(polygon: readonly Vec2[], holes: readonly (readonly Vec2[])[], marker: { use: string; intensity: string; far: number; height: number; commercialShare?: number; layout?: string; shops?: boolean }, doors: readonly MassDoor[], shopEdges: readonly (readonly [Vec2, Vec2])[], frontage: readonly FrontageEdge[], keepOuts: readonly RoadKeepOut[]): string {
  const pt = (p: Vec2) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
  let roadHash = 2166136261;
  for (const poly of keepOuts) {
    for (const p of poly) {
      roadHash = Math.imul(roadHash ^ Math.round(p.x * 10), 16777619);
      roadHash = Math.imul(roadHash ^ Math.round(p.y * 10), 16777619);
    }
    roadHash = Math.imul(roadHash ^ 127, 16777619);
  }
  return [
    polygon.map(pt).join(' '),
    holes.map((h) => h.map(pt).join(' ')).join('|'),
    `${marker.use}/${marker.intensity}/${marker.far}/${marker.height}/${marker.commercialShare ?? ''}/${marker.layout ?? ''}`,
    marker.shops ? `shops:${shopEdges.map(([a, c]) => `${pt(a)}-${pt(c)}`).join(' ')}` : '',
    frontage.map((f) => `${f.roadClass}@${pt(f.a)}-${pt(f.b)}`).join(' '),
    doors.map((d) => `${d.kind}@${pt(d.point)}>${d.outward.x.toFixed(2)},${d.outward.y.toFixed(2)}`).join(' '),
    `${keepOuts.length}:${roadHash >>> 0}`,
  ].join('#');
}
