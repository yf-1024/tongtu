import {
  type BufferGeometry,
  Color,
  type Intersection,
  type Raycaster,
  DynamicDrawUsage,
  type Group,
  InstancedBufferAttribute,
  InstancedMesh,
  type MeshLambertMaterial,
  Vector3,
} from 'three';
import { VEHICLE_BIKE, VEHICLE_SPECS, VEHICLE_TYPE_COUNT } from '../../core/vehicleTypes';
import { headingToThreeYaw, toThreeComponents } from '../coords';
import { createPaintMaterial } from '../instancePaint';
import { POSE_FLOATS, VehicleInterpolator } from './interpolate';
import { parseCarShadow } from '../sunShadow';
import { createShadowGeometry, createShadowMaterial } from './shadowModel';
import { createVehicleGeometry, writePaint } from './vehicleModel';
import type { VehicleSnapshot } from './VehicleSnapshot';

const INITIAL_CAPACITY = 256;
/** 选中的车的颜色。 */
const SELECTED_COLOR = new Color(0xffd21f);
/** 射线没有正好打到车身时，按离射线最近的车拾取：容差是这么多像素对应的地面距离，但至少 PICK_MIN_METERS 米。 */
const PICK_TOLERANCE_PX = 8;
const PICK_MIN_METERS = 2.5;
/**
 * 不透明队列里的绘制顺序：路面、标线（0）→ 车辆阴影 → 车身。阴影不写深度、按透明度混合，必须在路面之后、车身之前画；
 * 路口控制、路线等叠加层在透明队列里，总在阴影之后画。
 */
const SHADOW_RENDER_ORDER = 1;
const BODY_RENDER_ORDER = 2;
/**
 * 自行车远看时的最小显示高度（像素）和最大放大倍数：在红色非机动车道上仍是看得见的骑车人；封顶 3 倍，
 * 再远就让它变小，免得放大的车流盖住车道。骑车人模型高约 1.8 m。
 */
const BIKE_MIN_SIZE = { height: 1.8, minPixels: 11, maxScale: 3 };
/** 自行车阴影按这个宽度（米）算。 */
const BIKE_SHADOW_WIDTH = 0.2;

/** 一种车型的车身网格、阴影网格和实例序号表。 */
interface TypeBody {
  readonly geometry: BufferGeometry;
  readonly shadowGeometry: BufferGeometry;
  mesh: InstancedMesh;
  shadowMesh: InstancedMesh;
  /** 本帧该车型的第 i 个实例在插值器输出里的序号。 */
  source: Int32Array;
}

/**
 * 每种车型一个 InstancedMesh（docs/modules/vehicle-render.md"车身和颜色"），容量不够时按两倍重建。
 * 每帧由 app 传入两份快照和插值比例；实例矩阵直接写进数组，不经过 Object3D，每帧不分配。
 * 车下的贴地阴影是另一个 InstancedMesh，和车身共用同一份实例矩阵（同一个缓冲区，每帧只上传一次）；
 * 车身不投射太阳阴影（决策记录"车辆贴地阴影"）。
 */
export class VehicleRenderer {
  private readonly material = createPaintMaterial();
  private readonly bikeMaterial = createPaintMaterial(BIKE_MIN_SIZE);
  private readonly shadowMaterial = createShadowMaterial();
  private readonly bodies: TypeBody[] = [];
  private readonly counts = new Int32Array(VEHICLE_TYPE_COUNT);
  private readonly interpolator = new VehicleInterpolator();
  private lastPrevious: VehicleSnapshot | null = null;
  private lastLatest: VehicleSnapshot | null = null;
  private lastAlpha = NaN;
  private shadows = true;
  private selectedId = -1;
  /** 选中的车上一帧在实例里的序号，下一帧先看这个位置，多数时候不用逐个查找。 */
  private selectedIndex = 0;

  constructor(private readonly layer: Group) {
    for (let t = 0; t < VEHICLE_TYPE_COUNT; t++) {
      const spec = VEHICLE_SPECS[t]!;
      const geometry = createVehicleGeometry(t);
      // 自行车的阴影按车架和骑车人的宽度算，按车把宽会是车下一大块黑影，盖住自行车的轮廓
      const shadowGeometry = createShadowGeometry(spec.length, t === VEHICLE_BIKE ? BIKE_SHADOW_WIDTH : spec.width);
      const mesh = this.createMesh(geometry, INITIAL_CAPACITY, t);
      this.bodies.push({
        geometry,
        shadowGeometry,
        mesh,
        shadowMesh: this.createShadowMesh(shadowGeometry, mesh, t),
        source: new Int32Array(INITIAL_CAPACITY),
      });
    }
  }

  /** 开关车下的贴地阴影。 */
  setShadows(on: boolean): void {
    this.shadows = on;
    for (const b of this.bodies) b.shadowMesh.visible = on;
  }

  /**
   * 画出 previous 和 latest 之间比例 alpha 处的车辆；latest 为 null 时不画。
   * 输入与上一次完全相同（暂停并且快照没变）时不重算。
   */
  update(previous: VehicleSnapshot | null, latest: VehicleSnapshot | null, alpha: number): void {
    if (previous === this.lastPrevious && latest === this.lastLatest && alpha === this.lastAlpha) return;
    this.lastPrevious = previous;
    this.lastLatest = latest;
    this.lastAlpha = alpha;
    if (!latest) {
      for (const b of this.bodies) {
        b.mesh.count = 0;
        b.shadowMesh.count = 0;
      }
      return;
    }
    const it = this.interpolator;
    it.update(previous, latest, alpha);
    const n = it.count;
    const counts = this.counts;
    counts.fill(0);
    for (let k = 0; k < n; k++) counts[it.types[k]!]!++;
    for (let t = 0; t < VEHICLE_TYPE_COUNT; t++) this.ensureCapacity(t, counts[t]!);
    counts.fill(0);
    const poses = it.poses;
    const ids = it.ids;
    for (let k = 0; k < n; k++) {
      const type = it.types[k]!;
      const body = this.bodies[type]!;
      const i = counts[type]!++;
      body.source[i] = k;
      const m = body.mesh.instanceMatrix.array as Float32Array;
      const colors = body.mesh.instanceColor!.array as Float32Array;
      const p = k * POSE_FLOATS;
      toThreeComponents(poses[p]!, poses[p + 1]!, poses[p + 2]!, _pos);
      const yaw = headingToThreeYaw(poses[p + 3]!);
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      // 绕 +y 轴转 yaw 再平移，按列存放
      const o = i * 16;
      m[o] = c;
      m[o + 1] = 0;
      m[o + 2] = -s;
      m[o + 3] = 0;
      m[o + 4] = 0;
      m[o + 5] = 1;
      m[o + 6] = 0;
      m[o + 7] = 0;
      m[o + 8] = s;
      m[o + 9] = 0;
      m[o + 10] = c;
      m[o + 11] = 0;
      m[o + 12] = _pos.x;
      m[o + 13] = _pos.y;
      m[o + 14] = _pos.z;
      m[o + 15] = 1;
      // 实例顺序跟着快照变，颜色也要逐帧按编号写
      writePaint(ids[k]!, type, colors, i * 3);
      if (ids[k] === this.selectedId) {
        colors[i * 3] = SELECTED_COLOR.r;
        colors[i * 3 + 1] = SELECTED_COLOR.g;
        colors[i * 3 + 2] = SELECTED_COLOR.b;
      }
    }
    for (let t = 0; t < VEHICLE_TYPE_COUNT; t++) {
      const body = this.bodies[t]!;
      body.mesh.count = counts[t]!;
      body.shadowMesh.count = counts[t]!;
      markRange(body.mesh.instanceMatrix, counts[t]! * 16);
      markRange(body.mesh.instanceColor!, counts[t]! * 3);
    }
  }

  /** 选中的车画成黄色；null 取消。 */
  setSelected(id: number | null): void {
    this.selectedId = id ?? -1;
    // 暂停时输入不变，update 会跳过重算，颜色就不会更新
    this.lastAlpha = NaN;
  }

  /**
   * 射线拾取车辆，返回编号；没有拾取到时为 null。先对 InstancedMesh 做射线检测，按实例序号查编号；
   * 没打到车身时取离射线最近、且在容差内的车，远看时车很小，正好点中车身很难。
   */
  pick(raycaster: Raycaster, metersPerPixel: (distance: number) => number): number | null {
    const it = this.interpolator;
    if (it.count === 0) return null;
    let best: Intersection | null = null;
    let bestType = -1;
    for (let t = 0; t < VEHICLE_TYPE_COUNT; t++) {
      const mesh = this.bodies[t]!.mesh;
      if (mesh.count === 0) continue;
      // 车辆一直在动，整体包围球要按当前位置重算，否则射线检测会提前判为不相交
      mesh.computeBoundingSphere();
      _hits.length = 0;
      mesh.raycast(raycaster, _hits);
      for (const h of _hits) {
        if (h.instanceId !== undefined && h.instanceId < mesh.count && (!best || h.distance < best.distance)) {
          best = h;
          bestType = t;
        }
      }
    }
    if (best) return it.ids[this.bodies[bestType]!.source[best.instanceId!]!]!;

    const ray = raycaster.ray;
    let bestId: number | null = null;
    let bestScore = Infinity;
    for (let k = 0; k < it.count; k++) {
      const p = k * POSE_FLOATS;
      toThreeComponents(it.poses[p]!, it.poses[p + 1]!, it.poses[p + 2]!, _pos);
      const along =
        (_pos.x - ray.origin.x) * ray.direction.x + (_pos.y - ray.origin.y) * ray.direction.y + (_pos.z - ray.origin.z) * ray.direction.z;
      if (along <= 0) continue;
      const d = Math.sqrt(ray.distanceSqToPoint(_pos));
      const tolerance = Math.max(PICK_MIN_METERS, PICK_TOLERANCE_PX * metersPerPixel(along));
      if (d <= tolerance && d / tolerance < bestScore) {
        bestScore = d / tolerance;
        bestId = it.ids[k]!;
      }
    }
    return bestId;
  }

  /** 编号为 id 的车当前画出来的位置（core 坐标的 x、y、z），写进 out；这一帧没有这辆车时返回 false。 */
  poseOf(id: number, out: { x: number; y: number; z: number }): boolean {
    const it = this.interpolator;
    if (it.count === 0) return false;
    let k = this.selectedIndex;
    if (k >= it.count || it.ids[k] !== id) {
      k = this.indexOf(id);
      if (k < 0) return false;
      this.selectedIndex = k;
    }
    return this.readPose(k, out);
  }

  /** 同 poseOf，但不动选中车的下标缓存：查别的车（选中车在等的那辆）用，免得每帧把缓存换来换去。 */
  poseOfOther(id: number, out: { x: number; y: number; z: number }): boolean {
    const k = this.indexOf(id);
    return k >= 0 && this.readPose(k, out);
  }

  private indexOf(id: number): number {
    const it = this.interpolator;
    for (let j = 0; j < it.count; j++) if (it.ids[j] === id) return j;
    return -1;
  }

  private readPose(k: number, out: { x: number; y: number; z: number }): boolean {
    const it = this.interpolator;
    const p = k * POSE_FLOATS;
    out.x = it.poses[p]!;
    out.y = it.poses[p + 1]!;
    out.z = it.poses[p + 2]!;
    return true;
  }

  dispose(): void {
    for (const b of this.bodies) {
      this.layer.remove(b.mesh);
      this.layer.remove(b.shadowMesh);
      b.mesh.dispose();
      b.shadowMesh.dispose();
      b.geometry.dispose();
      b.shadowGeometry.dispose();
    }
    this.material.dispose();
    this.bikeMaterial.dispose();
    this.shadowMaterial.dispose();
  }

  /** 车型 type 的实例容量不够 need 时按两倍重建车身和阴影网格。 */
  private ensureCapacity(type: number, need: number): void {
    const body = this.bodies[type]!;
    let cap = body.mesh.instanceMatrix.count;
    if (need <= cap) return;
    while (cap < need) cap *= 2;
    this.layer.remove(body.mesh);
    this.layer.remove(body.shadowMesh);
    body.mesh.dispose();
    body.shadowMesh.dispose();
    body.mesh = this.createMesh(body.geometry, cap, type);
    body.shadowMesh = this.createShadowMesh(body.shadowGeometry, body.mesh, type);
    body.source = new Int32Array(cap);
  }

  private createMesh(geometry: BufferGeometry, capacity: number, type: number): InstancedMesh {
    const material: MeshLambertMaterial = type === VEHICLE_BIKE ? this.bikeMaterial : this.material;
    const mesh = new InstancedMesh(geometry, material, capacity);
    mesh.name = `vehicles-${type}`;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    mesh.instanceColor.setUsage(DynamicDrawUsage);
    // 车辆一直在动，整体的包围球不会跟着更新
    mesh.frustumCulled = false;
    mesh.castShadow = CAR_SUN_SHADOW;
    mesh.receiveShadow = false;
    mesh.renderOrder = BODY_RENDER_ORDER;
    mesh.count = 0;
    this.layer.add(mesh);
    return mesh;
  }

  /** 阴影网格直接拿车身网格的实例矩阵属性：同一个缓冲区，车身写好、上传一次，阴影跟着车的位置和朝向。 */
  private createShadowMesh(geometry: BufferGeometry, body: InstancedMesh, type: number): InstancedMesh {
    const mesh = new InstancedMesh(geometry, this.shadowMaterial, body.instanceMatrix.count);
    mesh.name = `vehicle-shadows-${type}`;
    mesh.instanceMatrix = body.instanceMatrix;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = SHADOW_RENDER_ORDER;
    mesh.visible = this.shadows;
    // 阴影不参与任何拾取
    mesh.raycast = () => {};
    mesh.count = 0;
    this.layer.add(mesh);
    return mesh;
  }
}

/** 车身投太阳阴影；?carshadow=off 关闭。 */
const CAR_SUN_SHADOW = typeof window !== 'undefined' && parseCarShadow(window.location.search);

/** 只上传前 count 个数，车辆少于容量时不传整块数组。 */
function markRange(attr: InstancedBufferAttribute, count: number): void {
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, count);
  attr.needsUpdate = true;
}

const _pos = new Vector3();
const _hits: Intersection[] = [];
