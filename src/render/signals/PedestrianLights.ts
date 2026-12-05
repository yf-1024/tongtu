import { BoxGeometry, type BufferGeometry, Color, DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedMesh, type Material, MeshBasicMaterial, MeshLambertMaterial, Vector3 } from 'three';
import type { GeometryCache } from '../../core/geometry/GeometryCache';
import { pedestrianLight } from '../../core/geometry/pedestrianSignal';
import type { JunctionGeometry } from '../../core/geometry/types';
import type { SignalPlan } from '../../core/network/types';
import {
  CONTACT_SHADOW_RENDER_ORDER,
  SHADOWED_BODY_RENDER_ORDER,
  SMALL_OBJECT_SHADOW_LEAN,
  contactShadowsOn,
  createContactShadowGeometry,
  createContactShadowMaterial,
} from '../contactShadow';
import { headingToThreeYaw, toThreeComponents } from '../coords';
import { SIDEWALK_HEIGHT } from '../roads/palette';
import { type SignalStateSource, displayedControl } from './displayControl';
import { type PedestrianHeadPlacement, pedestrianHeadPlacements } from './pedestrianHeads';

// 人行横道信号灯（GB 14886-2016）：位置见 pedestrianHeads.ts；竖向两格，上红下绿（第 6.1.1 条），下沿离人行道 2.0 m（第 7.5.3 条 2～2.5 m）。
// 灯色取 core 的 pedestrianLight（与配时、模拟同一套规则）；绿闪 1 次/s、亮暗 1 : 1（第 4.3.5 条），按模拟时间闪。
// 按实物尺寸画，不像机动车灯头那样随镜头放大：它挂在人眼高度，放大后会压住横道上的人。
// 灯杆、灯箱、红灯、绿灯各一个 InstancedMesh，共用一份实例矩阵（每个灯头一个）。

/** 灯格边长（米）。 */
const CELL = 0.3;
/** 灯箱下沿离人行道的高度（米）。 */
const HEAD_BOTTOM = 2.0;
const HOUSING_HEIGHT = 2 * CELL + 0.06;
const HOUSING_DEPTH = 0.2;
const POLE_WIDTH = 0.1;
/** 行人灯杆的接触阴影外沿的半长、半宽（米）。 */
const POLE_SHADOW_LENGTH = 0.46;
const POLE_SHADOW_WIDTH = 0.29;

const LIT_RED = new Color(0xff3b30);
const LIT_GREEN = new Color(0x3cf07a);
const UNLIT_RED = new Color(0x4a2422);
const UNLIT_GREEN = new Color(0x1f4a2c);

/** 一个信号路口的行人灯头：在实例里的起点和个数，上一次上色时的状态。 */
interface JunctionHeads {
  readonly junction: JunctionGeometry;
  readonly plan: SignalPlan;
  readonly first: number;
  readonly heads: readonly PedestrianHeadPlacement[];
  /** 上次上色时的相位 × 4 + 阶段 × 2 + 绿闪的亮暗；−1 表示还没上过色。 */
  key: number;
}

export class PedestrianLights {
  private readonly group = new Group();
  private readonly poleGeometry = new BoxGeometry(POLE_WIDTH, HEAD_BOTTOM + HOUSING_HEIGHT, POLE_WIDTH).translate(0, (HEAD_BOTTOM + HOUSING_HEIGHT) / 2, 0);
  private readonly housingGeometry = new BoxGeometry(HOUSING_DEPTH, HOUSING_HEIGHT, CELL + 0.06).translate(
    POLE_WIDTH / 2 + HOUSING_DEPTH / 2,
    HEAD_BOTTOM + HOUSING_HEIGHT / 2,
    0,
  );
  private readonly redGeometry = lampCell(HEAD_BOTTOM + 0.03 + CELL * 1.5);
  private readonly greenGeometry = lampCell(HEAD_BOTTOM + 0.03 + CELL * 0.5);
  private readonly poleMaterial = new MeshLambertMaterial({ color: 0x7d838a });
  private readonly housingMaterial = new MeshLambertMaterial({ color: 0x23272c });
  private readonly lampMaterial = new MeshBasicMaterial();
  private meshes: InstancedMesh[] = [];
  private red: InstancedMesh | null = null;
  private green: InstancedMesh | null = null;
  /** 灯杆的接触阴影（?look=off 时不建）。 */
  private readonly shadowGeometry: BufferGeometry | null = contactShadowsOn()
    ? createContactShadowGeometry(POLE_SHADOW_LENGTH, POLE_SHADOW_WIDTH, SMALL_OBJECT_SHADOW_LEAN)
    : null;
  private readonly shadowMaterial: Material | null = contactShadowsOn() ? createContactShadowMaterial() : null;
  private junctions: JunctionHeads[] = [];
  /** 灯头总数（性能记录用）。 */
  heads = 0;

  constructor(parent: Group) {
    this.group.name = 'pedestrian-lights';
    parent.add(this.group);
  }

  /** 路网变了：按显示为信号控制的路口重建全部行人灯头。enabled 为假（?pedestrians=off）时不画。 */
  update(world: GeometryCache, autoSignals: boolean, enabled: boolean): void {
    this.clear();
    if (!enabled) return;
    const all: PedestrianHeadPlacement[] = [];
    for (const nodeId of world.nodeIds()) {
      const j = world.getJunction(nodeId);
      if (!j) continue;
      const c = displayedControl(j, autoSignals);
      if (c?.kind !== 'signal') continue;
      const heads = pedestrianHeadPlacements(world.getCrossingBands(nodeId), world.getCrosswalks(nodeId), j.position.z);
      if (heads.length === 0) continue;
      this.junctions.push({ junction: j, plan: c.plan, first: all.length, heads, key: -1 });
      all.push(...heads);
    }
    this.heads = all.length;
    if (all.length === 0) return;
    const pole = this.add(this.poleGeometry, this.poleMaterial, all.length, 'pedestrian-light-poles');
    const matrices = pole.instanceMatrix.array as Float32Array;
    all.forEach((h, i) => writeMatrix(matrices, i, h));
    pole.instanceMatrix.needsUpdate = true;
    for (const [g, m, name] of [
      [this.housingGeometry, this.housingMaterial, 'pedestrian-light-housings'],
      [this.redGeometry, this.lampMaterial, 'pedestrian-light-red'],
      [this.greenGeometry, this.lampMaterial, 'pedestrian-light-green'],
    ] as const) {
      const mesh = this.add(g, m, all.length, name);
      mesh.instanceMatrix = pole.instanceMatrix;
    }
    this.red = this.meshes[2]!;
    this.green = this.meshes[3]!;
    for (const mesh of [this.red, this.green]) mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(all.length * 3), 3).setUsage(DynamicDrawUsage);
    this.addShadows(all);
  }

  /** 按信号状态和模拟时间 time（绿闪的亮暗）给灯上色；只重画状态变了的路口。 */
  refresh(stateOf: SignalStateSource, time: number): void {
    const red = this.red;
    const green = this.green;
    if (!red || !green) return;
    const flashOn = Math.floor(time * 2) % 2 === 0;
    let changed = false;
    for (const h of this.junctions) {
      const state = stateOf(h.junction.nodeId);
      if (!state) continue;
      const stageCode = state.stage === 'green' ? 0 : state.stage === 'yellow' ? 1 : 2;
      // 黄灯阶段可能有绿闪，亮暗也算进状态
      const key = (state.phase * 4 + stageCode) * 2 + (stageCode === 1 && flashOn ? 1 : 0);
      if (key === h.key) continue;
      h.key = key;
      changed = true;
      h.heads.forEach((head, k) => {
        const light = pedestrianLight(h.junction.movements, h.plan, state, head.segmentId);
        const i = h.first + k;
        const greenOn = light === 'green' || (light === 'flash' && flashOn);
        red.setColorAt(i, light === 'red' ? LIT_RED : UNLIT_RED);
        green.setColorAt(i, greenOn ? LIT_GREEN : UNLIT_GREEN);
      });
    }
    if (changed) {
      red.instanceColor!.needsUpdate = true;
      green.instanceColor!.needsUpdate = true;
    }
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
    for (const g of [this.poleGeometry, this.housingGeometry, this.redGeometry, this.greenGeometry]) g.dispose();
    for (const m of [this.poleMaterial, this.housingMaterial, this.lampMaterial]) m.dispose();
    this.shadowGeometry?.dispose();
    this.shadowMaterial?.dispose();
  }

  /** 灯杆落地处的接触阴影：单独一份只平移的实例矩阵（灯杆矩阵带朝向，会把烘在几何里的阴影方向转歪）。 */
  private addShadows(heads: readonly PedestrianHeadPlacement[]): void {
    const geometry = this.shadowGeometry;
    const material = this.shadowMaterial;
    if (!geometry || !material) return;
    const pole = this.meshes[0]!;
    // 灯杆画在接触阴影之后：杆脚盖住阴影压过来的部分
    pole.renderOrder = SHADOWED_BODY_RENDER_ORDER;
    const mesh = this.add(geometry, material, heads.length, 'pedestrian-light-shadows');
    mesh.renderOrder = CONTACT_SHADOW_RENDER_ORDER;
    const matrices = mesh.instanceMatrix.array as Float32Array;
    heads.forEach((h, i) => writeShadowMatrix(matrices, i, h));
    mesh.instanceMatrix.needsUpdate = true;
  }

  private clear(): void {
    for (const mesh of this.meshes) {
      this.group.remove(mesh);
      mesh.dispose();
    }
    this.meshes = [];
    this.red = null;
    this.green = null;
    this.junctions = [];
    this.heads = 0;
  }

  private add(geometry: BufferGeometry, material: Material, count: number, name: string): InstancedMesh {
    const mesh = new InstancedMesh(geometry, material, count);
    mesh.name = name;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    // 灯头分散在整张地图上，整体包围球按第一次的矩阵算会偏，不做视锥剔除
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    this.group.add(mesh);
    this.meshes.push(mesh);
    return mesh;
  }
}

/** 灯箱正面（+x）上的一格灯，中心高 y。 */
function lampCell(y: number): BufferGeometry {
  return new BoxGeometry(0.02, CELL * 0.85, CELL * 0.85).translate(POLE_WIDTH / 2 + HOUSING_DEPTH + 0.01, y, 0);
}

const _pos = new Vector3();

/** 第 i 个实例：绕竖直轴转到灯面朝向，立在人行道上。 */
function writeMatrix(m: Float32Array, i: number, h: PedestrianHeadPlacement): void {
  toThreeComponents(h.x, h.y, h.z + SIDEWALK_HEIGHT, _pos);
  const yaw = headingToThreeYaw(h.heading);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const o = i * 16;
  m.set([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, _pos.x, _pos.y, _pos.z, 1], o);
}

/** 接触阴影的实例矩阵：只平移，不转向，阴影始终朝太阳反方向。 */
function writeShadowMatrix(m: Float32Array, i: number, h: PedestrianHeadPlacement): void {
  toThreeComponents(h.x, h.y, h.z + SIDEWALK_HEIGHT, _pos);
  const o = i * 16;
  m.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, _pos.x, _pos.y, _pos.z, 1], o);
}
