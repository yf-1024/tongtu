import {
  BoxGeometry,
  type BufferGeometry,
  Color,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  type Material,
  Matrix4,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
} from 'three';
import type { GeometryCache } from '../../core/geometry/GeometryCache';
import { straightZoneBoardLit } from '../../core/geometry/signalState';
import type { JunctionGeometry } from '../../core/geometry/types';
import type { NodeId, SegmentId, SignalPlan } from '../../core/network/types';
import {
  CONTACT_SHADOW_RENDER_ORDER,
  SHADOWED_BODY_RENDER_ORDER,
  SMALL_OBJECT_SHADOW_LEAN,
  contactShadowsOn,
  createContactShadowGeometry,
  createContactShadowMaterial,
} from '../contactShadow';
import { THREE_EAST, THREE_UP, headingToThreeYaw, layFlat, toThreeComponents } from '../coords';
import { signalLampSize } from '../signs/signScale';
import { signalLampTexture } from '../signs/signTextures';
import { type SignalStateSource, displayedControl } from './displayControl';
import {
  BOARD_DROP_ON_POLE,
  BOARD_DROP_ON_POST,
  BOARD_POST_HEIGHT,
  type InfoBoardPlacement,
  boardFaceGeometry,
  boardHousingGeometry,
  infoBoardPlacements,
  infoBoardTexture,
} from './infoBoards';
import {
  type GroupLight,
  type LampGroup,
  type LampKind,
  type SignalHeadPlacement,
  UNIT_RATIO,
  circleLampTexture,
  groupLights,
  groupOffset,
  housingGeometry,
  lampGeometry,
  signalHeadPlacements,
  slotVector,
} from './signalHeads';

// 信号灯（GB 14886-2016，位置见 signalPoles.ts，灯组见 signalHeads.ts）：每个受控进口道一根灯杆（停止线离灯头远时两根），
// 悬臂或杆顶挂一个灯头，灯头上一到三组红黄绿灯。
// 大地图上有几千个灯头：灯杆、悬臂、灯箱、三种发光单元各一个 InstancedMesh；只在路口的相位或阶段变了时改那个路口的灯色。
// 灯头大小随镜头距离变：灯头几何建在挂点的局部坐标里，缩放和灯组的横向位置都在着色器里算，不用改几千个实例矩阵。
// 设了直行待行区的进口道在出口一侧的灯杆上（没有时单独立柱）挂一块可变信息牌（infoBoards.ts），按同样的规则放大，
// 横向左转绿灯时亮"直行进入待行区"（signalState.ts 的 straightZoneBoardLit）。

const POLE_WIDTH = 0.22;
const ARM_WIDTH = 0.16;
/** 灯杆的接触阴影外沿的半长、半宽（米）。灯杆截面 0.22 m 见方，阴影伸出去一点才看得出是根部暗部。 */
const POLE_SHADOW_LENGTH = 0.63;
const POLE_SHADOW_WIDTH = 0.38;
/** 悬臂式灯杆的高度（米），悬臂在杆顶以下 0.2 m。 */
const CANTILEVER_POLE = 6.5;
/** 柱式灯杆的高度（米），灯头挂在杆顶前方。 */
const COLUMN_POLE = 5;
const LAMP_KINDS: readonly LampKind[] = ['left', 'circle', 'right'];

/** 三个单元从左到右是红、黄、绿；亮的单元用 LIT，不亮的用 UNLIT（暗色，仍看得出是哪种颜色的灯）。 */
const UNIT_COLORS = ['red', 'yellow', 'green'] as const;
/** 预先换算好的颜色（setHex 每次都要做 sRGB 到线性的换算，几千个单元同时变色时省下这部分）。 */
const LIT: Readonly<Record<(typeof UNIT_COLORS)[number], Color>> = {
  red: new Color(0xff3b30),
  yellow: new Color(0xffc531),
  green: new Color(0x3cf07a),
};
const UNLIT: Readonly<Record<(typeof UNIT_COLORS)[number], Color>> = {
  red: new Color(0x4a2422),
  yellow: new Color(0x4a3f1e),
  green: new Color(0x1f4a2c),
};
const STAGE_CODE = { green: 0, yellow: 1, allRed: 2 } as const;

/** 一个灯头的实例矩阵和灯组。 */
interface HeadData {
  readonly pole: Matrix4;
  readonly arm: Matrix4 | null;
  readonly head: Matrix4;
  readonly groups: readonly LampGroup[];
}

/** 一块信息牌的实例矩阵：挂点（杆顶）、往下挂的距离（按单元间距计）、单独立柱时的立柱。 */
interface BoardData {
  readonly approach: SegmentId;
  readonly anchor: Matrix4;
  readonly drop: number;
  readonly post: Matrix4 | null;
}

/** 一个路口的灯头和信息牌（按几何对象缓存）。 */
interface JunctionData {
  readonly heads: readonly HeadData[];
  readonly boards: readonly BoardData[];
}

/** 信息牌亮、暗时牌面的颜色（乘在贴图上）。 */
const BOARD_LIT = new Color(0xffffff);
const BOARD_UNLIT = new Color(0x262626);

/** 一个灯头的一组灯：三个单元在 kind 那种发光单元的 InstancedMesh 里的序号从 first 起连续。 */
interface GroupRef {
  readonly kind: LampKind;
  readonly first: number;
}

interface HeadRef {
  readonly groups: readonly LampGroup[];
  readonly refs: readonly GroupRef[];
}

interface JunctionLamps {
  readonly nodeId: NodeId;
  readonly junction: JunctionGeometry;
  readonly plan: SignalPlan;
  readonly heads: readonly HeadRef[];
  /** 信息牌：进口道和牌面在 boardFaces 里的序号。 */
  readonly boards: readonly { readonly approach: SegmentId; readonly index: number }[];
  /** 上次上色时的相位和阶段；-1 表示还没有上色或没有状态。 */
  key: number;
}

/** 让材质按 uniform 缩放局部顶点（在实例矩阵之前），并加上按实例的横向位置 aSlot（缩放之前）。 */
function scaledByUniform<T extends Material>(material: T, scale: { value: number }): T {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSignalScale = scale;
    shader.vertexShader = `uniform float uSignalScale;\nattribute vec3 aSlot;\n${shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n\ttransformed = (transformed + aSlot) * uSignalScale;',
    )}`;
  };
  return material;
}

/** 一种实例网格的数据：矩阵和（灯头上的网格才有的）横向位置（数字是灯组的横向位置，向量是局部坐标里的偏移）。 */
interface Batch {
  readonly matrices: Matrix4[];
  readonly slots: (number | Vector3)[];
}

const newBatch = (): Batch => ({ matrices: [], slots: [] });

export class SignalLights {
  private readonly group = new Group();
  private readonly scale = { value: signalLampSize(400) * UNIT_RATIO };
  private readonly poleGeometry = layFlat(new BoxGeometry(POLE_WIDTH, POLE_WIDTH, 1).translate(0, 0, 0.5));
  private readonly armGeometry = layFlat(new BoxGeometry(1, ARM_WIDTH, ARM_WIDTH).translate(0.5, 0, 0));
  private readonly housingGeometry = housingGeometry();
  private readonly lampGeometry = lampGeometry();
  private readonly boardHousingGeometry = boardHousingGeometry();
  private readonly boardFaceGeometry = boardFaceGeometry();
  private readonly boardFaceMaterial = scaledByUniform(new MeshBasicMaterial({ map: infoBoardTexture() }), this.scale);
  private boardFaces: InstancedMesh | null = null;
  private readonly poleMaterial = new MeshLambertMaterial({ color: 0x7d838a });
  private readonly housingMaterial = scaledByUniform(new MeshLambertMaterial({ color: 0x23272c }), this.scale);
  private readonly lampMaterials = new Map<LampKind, MeshBasicMaterial>(
    LAMP_KINDS.map((k) => [
      k,
      scaledByUniform(
        new MeshBasicMaterial({ map: k === 'circle' ? circleLampTexture() : signalLampTexture(k), alphaTest: 0.5 }),
        this.scale,
      ),
    ]),
  );
  private meshes: InstancedMesh[] = [];
  /** 本次重建复制出来、带 aSlot 属性的几何，清理时释放。 */
  private slotted: BufferGeometry[] = [];
  private lampMeshes = new Map<LampKind, InstancedMesh>();
  /** 灯杆的接触阴影（?look=off 时不建）。 */
  private readonly poleShadowGeometry: BufferGeometry | null = contactShadowsOn()
    ? createContactShadowGeometry(POLE_SHADOW_LENGTH, POLE_SHADOW_WIDTH, SMALL_OBJECT_SHADOW_LEAN)
    : null;
  private readonly poleShadowMaterial: MeshBasicMaterial | null = contactShadowsOn() ? createContactShadowMaterial() : null;
  private junctions: JunctionLamps[] = [];
  /**
   * 每个路口灯头的实例矩阵，按几何对象缓存：GeometryCache 只替换变了的路口（关联路段变了时两端路口都替换），
   * 其余路口的几何对象不变，修一段路时重建全部实例只需要拷贝矩阵，不用重新算几千个灯头的位置。
   */
  private readonly cache = new WeakMap<JunctionGeometry, JunctionData>();
  /** 灯头总数（性能记录用）。 */
  heads = 0;
  /** 发光单元总数（性能记录用）。 */
  units = 0;

  constructor(parent: Group) {
    this.group.name = 'signal-lights';
    parent.add(this.group);
  }

  /** 每帧调用。 */
  setCameraDistance(distance: number): void {
    this.scale.value = signalLampSize(distance) * UNIT_RATIO;
  }

  /** 整体重建；路网每变一次调一次。autoSignals 为假（?signals=off）时自动装的灯不画。 */
  update(geometry: GeometryCache, autoSignals: boolean): void {
    this.clear();
    const poles: Matrix4[] = [];
    const arms: Matrix4[] = [];
    const housings = newBatch();
    const lamps = new Map<LampKind, Batch>(LAMP_KINDS.map((k) => [k, newBatch()]));
    const boardHousings = newBatch();
    const boardFaces = newBatch();
    const segmentOf = (id: number) => geometry.getSegment(id);
    for (const id of geometry.nodeIds()) {
      const j = geometry.getJunction(id);
      if (!j) continue;
      const c = displayedControl(j, autoSignals);
      if (c?.kind !== 'signal') continue;
      let data = this.cache.get(j);
      if (!data) {
        const placements = signalHeadPlacements(j, c.plan, segmentOf);
        data = { heads: placements.map(headData), boards: infoBoardPlacements(j, placements, segmentOf).map(boardData) };
        this.cache.set(j, data);
      }
      const heads: HeadRef[] = [];
      const boards: { approach: SegmentId; index: number }[] = [];
      for (const b of data.boards) {
        if (b.post) poles.push(b.post);
        const drop = new Vector3().copy(THREE_UP).multiplyScalar(-b.drop);
        boardHousings.matrices.push(b.anchor);
        boardHousings.slots.push(drop);
        boards.push({ approach: b.approach, index: boardFaces.matrices.length });
        boardFaces.matrices.push(b.anchor);
        boardFaces.slots.push(drop);
      }
      for (const h of data.heads) {
        poles.push(h.pole);
        if (h.arm) arms.push(h.arm);
        const refs: GroupRef[] = [];
        h.groups.forEach((g, i) => {
          const x = groupOffset(i, h.groups.length);
          housings.matrices.push(h.head);
          housings.slots.push(x);
          const batch = lamps.get(g.kind)!;
          refs.push({ kind: g.kind, first: batch.matrices.length });
          for (let u = 0; u < 3; u++) {
            batch.matrices.push(h.head);
            batch.slots.push(x + u - 1);
          }
        });
        heads.push({ groups: h.groups, refs });
      }
      if (heads.length > 0 || boards.length > 0) this.junctions.push({ nodeId: id, junction: j, plan: c.plan, heads, boards, key: -1 });
    }
    this.heads = poles.length;
    this.units = 0;
    const poleMesh = this.add(this.poleGeometry, this.poleMaterial, poles, null);
    this.addPoleShadows(poleMesh);
    this.add(this.armGeometry, this.poleMaterial, arms, null);
    this.add(this.housingGeometry, this.housingMaterial, housings.matrices, housings.slots);
    this.add(this.boardHousingGeometry, this.housingMaterial, boardHousings.matrices, boardHousings.slots);
    this.boardFaces = this.add(this.boardFaceGeometry, this.boardFaceMaterial, boardFaces.matrices, boardFaces.slots);
    if (this.boardFaces) for (let i = 0; i < this.boardFaces.count; i++) this.boardFaces.setColorAt(i, BOARD_UNLIT);
    for (const k of LAMP_KINDS) {
      const batch = lamps.get(k)!;
      const mesh = this.add(this.lampGeometry, this.lampMaterials.get(k)!, batch.matrices, batch.slots);
      if (!mesh) continue;
      for (let i = 0; i < mesh.count; i++) mesh.setColorAt(i, UNLIT[UNIT_COLORS[i % 3]!]);
      this.lampMeshes.set(k, mesh);
      this.units += mesh.count;
    }
  }

  /** 每帧调用：相位或阶段变了的路口重新上色。 */
  refresh(stateOf: SignalStateSource): void {
    const dirty = new Set<InstancedMesh>();
    for (const r of this.junctions) {
      const state = stateOf(r.nodeId);
      const key = state ? state.phase * 4 + STAGE_CODE[state.stage] : -1;
      if (key === r.key) continue;
      r.key = key;
      for (const h of r.heads) {
        const lights = groupLights(r.junction, r.plan, state, h.groups);
        h.refs.forEach((ref, i) => {
          const mesh = this.lampMeshes.get(ref.kind)!;
          paintGroup(mesh, ref.first, lights[i]!);
          dirty.add(mesh);
        });
      }
      const faces = this.boardFaces;
      if (!faces) continue;
      for (const b of r.boards) {
        const lit = state !== null && straightZoneBoardLit(r.junction.movements, r.plan, state, b.approach);
        faces.setColorAt(b.index, lit ? BOARD_LIT : BOARD_UNLIT);
        dirty.add(faces);
      }
    }
    for (const m of dirty) m.instanceColor!.needsUpdate = true;
  }

  /** 灯杆落地处的接触阴影：直接和灯杆网格共用实例矩阵（灯杆矩阵只有平移和竖直缩放，绕竖直轴不转）。 */
  private addPoleShadows(body: InstancedMesh | null): void {
    const geometry = this.poleShadowGeometry;
    const material = this.poleShadowMaterial;
    if (!body || !geometry || !material) return;
    // 灯杆画在接触阴影之后：杆脚盖住阴影压过来的部分
    body.renderOrder = SHADOWED_BODY_RENDER_ORDER;
    const mesh = new InstancedMesh(geometry, material, body.count);
    mesh.name = 'signal-pole-shadows';
    mesh.instanceMatrix = body.instanceMatrix;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = CONTACT_SHADOW_RENDER_ORDER;
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    this.group.add(mesh);
    this.meshes.push(mesh);
  }

  private add(
    geometry: BufferGeometry,
    material: Material,
    matrices: readonly Matrix4[],
    slots: readonly (number | Vector3)[] | null,
  ): InstancedMesh | null {
    if (matrices.length === 0) return null;
    let g = geometry;
    if (slots) {
      g = geometry.clone();
      const data = new Float32Array(slots.length * 3);
      slots.forEach((x, i) => (typeof x === 'number' ? slotVector(x, _slot) : x).toArray(data, i * 3));
      g.setAttribute('aSlot', new InstancedBufferAttribute(data, 3));
      this.slotted.push(g);
    }
    const mesh = new InstancedMesh(g, material, matrices.length);
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.instanceMatrix.needsUpdate = true;
    // 灯头在着色器里缩放，按实例矩阵算出的包围球不准；灯遍布全图，剔除也省不了多少
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.meshes.push(mesh);
    return mesh;
  }

  private clear(): void {
    for (const m of this.meshes) {
      m.removeFromParent();
      m.dispose();
    }
    for (const g of this.slotted) g.dispose();
    this.meshes = [];
    this.slotted = [];
    this.lampMeshes.clear();
    this.boardFaces = null;
    this.junctions = [];
    this.heads = 0;
    this.units = 0;
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
    for (const g of [this.poleGeometry, this.armGeometry, this.housingGeometry, this.lampGeometry, this.boardHousingGeometry, this.boardFaceGeometry]) {
      g.dispose();
    }
    this.poleShadowGeometry?.dispose();
    this.poleShadowMaterial?.dispose();
    this.boardFaceMaterial.map?.dispose();
    this.boardFaceMaterial.dispose();
    this.poleMaterial.dispose();
    this.housingMaterial.dispose();
    for (const m of this.lampMaterials.values()) {
      m.map?.dispose();
      m.dispose();
    }
  }
}

/** 一组灯的三个单元上色：亮的那个用亮色，其余用暗色；off 时三个都暗。 */
function paintGroup(mesh: InstancedMesh, first: number, light: GroupLight): void {
  for (let u = 0; u < 3; u++) {
    const c = UNIT_COLORS[u]!;
    mesh.setColorAt(first + u, c === light ? LIT[c] : UNLIT[c]);
  }
}

const _pos = new Vector3();
const _rot = new Quaternion();
const _scale = new Vector3();
const _slot = new Vector3();
const _one = new Vector3(1, 1, 1);

function boardData(b: InfoBoardPlacement): BoardData {
  const { base, same } = b;
  let post: Matrix4 | null = null;
  let top: number;
  if (same) {
    top = base.z + (same.armEnd ? CANTILEVER_POLE : COLUMN_POLE);
  } else {
    top = base.z + BOARD_POST_HEIGHT;
    toThreeComponents(base.x, base.y, base.z, _pos);
    _scale.set(1, 1, 1).addScaledVector(THREE_UP, BOARD_POST_HEIGHT - 1);
    post = new Matrix4().compose(_pos, _rot.identity(), _scale);
  }
  toThreeComponents(base.x, base.y, top, _pos);
  _rot.setFromAxisAngle(THREE_UP, headingToThreeYaw(b.heading));
  return { approach: b.approach, anchor: new Matrix4().compose(_pos, _rot, _one), drop: same ? BOARD_DROP_ON_POLE : BOARD_DROP_ON_POST, post };
}

function headData(h: SignalHeadPlacement): HeadData {
  const { base, armEnd, heading } = h;
  const height = armEnd ? CANTILEVER_POLE : COLUMN_POLE;
  toThreeComponents(base.x, base.y, base.z, _pos);
  _scale.set(1, 1, 1).addScaledVector(THREE_UP, height - 1);
  const pole = new Matrix4().compose(_pos, _rot.identity(), _scale);
  let arm: Matrix4 | null = null;
  let anchor: { x: number; y: number; z: number };
  if (armEnd) {
    const z = base.z + CANTILEVER_POLE - 0.2;
    const len = Math.hypot(armEnd.x - base.x, armEnd.y - base.y);
    toThreeComponents(base.x, base.y, z, _pos);
    _rot.setFromAxisAngle(THREE_UP, headingToThreeYaw(Math.atan2(armEnd.y - base.y, armEnd.x - base.x)));
    _scale.set(1, 1, 1).addScaledVector(THREE_EAST, len - 1);
    arm = new Matrix4().compose(_pos, _rot, _scale);
    anchor = { x: armEnd.x, y: armEnd.y, z };
  } else {
    anchor = { x: base.x, y: base.y, z: base.z + COLUMN_POLE };
  }
  toThreeComponents(anchor.x, anchor.y, anchor.z, _pos);
  _rot.setFromAxisAngle(THREE_UP, headingToThreeYaw(heading));
  return { pole, arm, head: new Matrix4().compose(_pos, _rot, _one), groups: h.groups };
}
