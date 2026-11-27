import {
  DynamicDrawUsage,
  type Group,
  InstancedBufferAttribute,
  InstancedMesh,
  type Raycaster,
  Vector3,
} from 'three';
import type { GeometryCache } from '../../core/geometry/GeometryCache';
import type { JunctionGeometry, SegmentEnd } from '../../core/geometry/types';
import { headingToThreeYaw, toThreeComponents } from '../coords';
import { SIDEWALK_HEIGHT } from '../roads/palette';
import { type CrosswalkFrame, PERSON_POSE_FLOATS, type PeopleSource, type WalkerSource, crosswalkFrames, placePeople, placeWalkers } from './peoplePlacement';
import { createPaintMaterial } from '../instancePaint';
import { PERSON_HEIGHT, createPersonGeometry, writeShirt } from './personModel';

const INITIAL_CAPACITY = 256;
/** 与车身同一个绘制顺序（不透明，在车辆阴影之后）。 */
const RENDER_ORDER = 2;
/** 点选：瞄准点在人身中部的高度（米）；光标射线离瞄准点不超过 max(PICK_MIN_METERS, PICK_TOLERANCE_PX 个像素) 算点中。 */
const PICK_HEIGHT = 0.9;
const PICK_MIN_METERS = 0.6;
const PICK_TOLERANCE_PX = 10;
/**
 * 远看时的最小显示高度（像素）和最大放大倍数：拉远后人仍是看得见的小人，不至于只剩一两个像素；
 * 封顶 3 倍，再远就让它变小，免得一群放大的人盖住车道。
 */
const MIN_PIXELS = 9;
const MAX_SCALE = 3;

/** 快照里画人要读的两部分：横道上过街的人和人行道上走的人（SnapshotView 满足）。 */
export type PersonSource = PeopleSource & WalkerSource;

/**
 * 横道上过街的人（docs/modules/pedestrians.md"画面"）和人行道上走的人（docs/modules/walk-trips.md"画面"）：一个 InstancedMesh，容量不够时按两倍重建。
 * 每帧由 app 传入最近一份快照和显示时间，位置由 placePeople 算；实例矩阵直接写进数组。
 */
export class PedestrianRenderer {
  private readonly geometry = createPersonGeometry();
  private readonly material = createPaintMaterial({ height: PERSON_HEIGHT, minPixels: MIN_PIXELS, maxScale: MAX_SCALE });
  private mesh: InstancedMesh;
  private poses = new Float32Array(INITIAL_CAPACITY * PERSON_POSE_FLOATS);
  private looks = new Uint32Array(INITIAL_CAPACITY);
  /** 画出来的每个人的步行出行编号（泊松到达的人为 -1），与 poses 同序。 */
  private ids = new Int32Array(INITIAL_CAPACITY);
  /** 每个路口几何对象的横道几何，按"路段 id:端"查；路口重建后是新对象，旧的随之回收。 */
  private readonly frames = new WeakMap<JunctionGeometry, Map<string, CrosswalkFrame>>();
  private lastSource: PersonSource | null = null;
  private lastTime = NaN;
  /** 上一帧画的人数。 */
  count = 0;

  constructor(
    private readonly layer: Group,
    private readonly world: () => GeometryCache | null,
  ) {
    this.mesh = this.createMesh(INITIAL_CAPACITY);
  }

  /** 画快照 s 里的人在模拟时刻 t 的位置；s 为 null 时不画。输入与上一次相同（暂停）时不重算。 */
  update(s: PersonSource | null, t: number): void {
    if (s === this.lastSource && t === this.lastTime) return;
    this.lastSource = s;
    this.lastTime = t;
    const cache = this.world();
    if (!s || !cache || s.personCount + s.walkerCount === 0) {
      this.setCount(0);
      return;
    }
    this.ensureCapacity(s.personCount + s.walkerCount);
    const crossing = placePeople(s, t, (node, segment, end, leg) => this.frameOf(cache, node, segment, end, leg), SIDEWALK_HEIGHT, this.poses, this.looks, this.ids);
    const n = placeWalkers(s, t, SIDEWALK_HEIGHT, crossing, this.poses, this.looks, this.ids);
    const m = this.mesh.instanceMatrix.array as Float32Array;
    const colors = this.mesh.instanceColor!.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const p = i * PERSON_POSE_FLOATS;
      toThreeComponents(this.poses[p]!, this.poses[p + 1]!, this.poses[p + 2]!, _pos);
      const yaw = headingToThreeYaw(this.poses[p + 3]!);
      const c = Math.cos(yaw);
      const sn = Math.sin(yaw);
      // 绕 +y 轴转 yaw 再平移，按列存放
      const o = i * 16;
      m[o] = c;
      m[o + 1] = 0;
      m[o + 2] = -sn;
      m[o + 3] = 0;
      m[o + 4] = 0;
      m[o + 5] = 1;
      m[o + 6] = 0;
      m[o + 7] = 0;
      m[o + 8] = sn;
      m[o + 9] = 0;
      m[o + 10] = c;
      m[o + 11] = 0;
      m[o + 12] = _pos.x;
      m[o + 13] = _pos.y;
      m[o + 14] = _pos.z;
      m[o + 15] = 1;
      writeShirt(this.looks[i]!, colors, i * 3);
    }
    this.setCount(n);
    markRange(this.mesh.instanceMatrix, n * 16);
    markRange(this.mesh.instanceColor!, n * 3);
  }

  /** 光标射线点中的步行出行的人的编号（离射线最近、在容差内的）；没有为 null。泊松到达的人不能选。 */
  pick(raycaster: Raycaster, metersPerPixel: (distance: number) => number): number | null {
    const ray = raycaster.ray;
    let bestId: number | null = null;
    let bestScore = Infinity;
    for (let i = 0; i < this.count; i++) {
      if (this.ids[i]! < 0) continue;
      const p = i * PERSON_POSE_FLOATS;
      toThreeComponents(this.poses[p]!, this.poses[p + 1]!, this.poses[p + 2]! + PICK_HEIGHT, _pos);
      const along =
        (_pos.x - ray.origin.x) * ray.direction.x + (_pos.y - ray.origin.y) * ray.direction.y + (_pos.z - ray.origin.z) * ray.direction.z;
      if (along <= 0) continue;
      const d = Math.sqrt(ray.distanceSqToPoint(_pos));
      const tolerance = Math.max(PICK_MIN_METERS, PICK_TOLERANCE_PX * metersPerPixel(along));
      if (d <= tolerance && d / tolerance < bestScore) {
        bestScore = d / tolerance;
        bestId = this.ids[i]!;
      }
    }
    return bestId;
  }

  /** 编号为 id 的人这一帧画出来的位置（core 坐标），写进 out；这一帧没画他时返回 false。 */
  poseOf(id: number, out: { x: number; y: number; z: number }): boolean {
    for (let i = 0; i < this.count; i++) {
      if (this.ids[i] !== id) continue;
      const p = i * PERSON_POSE_FLOATS;
      out.x = this.poses[p]!;
      out.y = this.poses[p + 1]!;
      out.z = this.poses[p + 2]!;
      return true;
    }
    return false;
  }

  /** 横道几何变了（路网修改）：下一次 update 即使输入不变也重新摆位。 */
  invalidate(): void {
    this.lastSource = null;
  }

  dispose(): void {
    this.layer.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }

  private frameOf(cache: GeometryCache, node: number, segment: number, end: SegmentEnd, leg: 0 | 1 | 2): CrosswalkFrame | undefined {
    const j = cache.getJunction(node);
    if (!j) return undefined;
    let byKey = this.frames.get(j);
    if (!byKey) {
      byKey = new Map();
      const bands = cache.getCrossingBands(node);
      const walks = cache.getCrosswalks(node);
      crosswalkFrames(bands, walks.map((c) => c.length), j.position.z, j.sidewalkCorners, walks.map((c) => c.refuge)).forEach((f, i) => byKey!.set(`${bands[i]!.segmentId}:${bands[i]!.end}`, f));
      this.frames.set(j, byKey);
    }
    const whole = byKey.get(`${segment}:${end}`);
    return leg === 0 || !whole?.legs ? whole : whole.legs[leg - 1];
  }

  private setCount(n: number): void {
    this.count = n;
    this.mesh.count = n;
  }

  private ensureCapacity(need: number): void {
    let cap = this.mesh.instanceMatrix.count;
    if (need <= cap) return;
    while (cap < need) cap *= 2;
    this.layer.remove(this.mesh);
    this.mesh.dispose();
    this.mesh = this.createMesh(cap);
    this.poses = new Float32Array(cap * PERSON_POSE_FLOATS);
    this.looks = new Uint32Array(cap);
    this.ids = new Int32Array(cap);
  }

  private createMesh(capacity: number): InstancedMesh {
    const mesh = new InstancedMesh(this.geometry, this.material, capacity);
    mesh.name = 'pedestrians';
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    mesh.instanceColor.setUsage(DynamicDrawUsage);
    // 人一直在动，整体包围球不会跟着更新；不参与拾取
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = RENDER_ORDER;
    mesh.raycast = () => {};
    mesh.count = 0;
    this.layer.add(mesh);
    return mesh;
  }
}

const _pos = new Vector3();

/** 只上传前 count 个数。 */
function markRange(attr: InstancedBufferAttribute, count: number): void {
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, count);
  attr.needsUpdate = true;
}
