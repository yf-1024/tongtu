import { BoxGeometry, DoubleSide, Group, InstancedMesh, MeshBasicMaterial, MeshLambertMaterial, PlaneGeometry, type Texture, Vector3 } from 'three';
import type { GeometryCache } from '../../core/geometry/GeometryCache';
import type { JunctionArm, JunctionGeometry, LaneConnection, SegmentGeometry } from '../../core/geometry/types';
import type { Vec3 } from '../../core/math/types';
import { MAP_SIDES, MAP_SIDE_TEXT, type MapSide } from '../../core/mapBounds';
import type { RampSign } from '../../core/geometry/rampSigns';
import type { SideOpeningSign } from '../../core/geometry/sideOpeningSigns';
import { BUILTIN_CROSS_SECTIONS, isMotorUse } from '../../core/network/crossSections';
import type { ApproachSignKind, CrossSectionElement, SegmentId } from '../../core/network/types';
import {
  CONTACT_SHADOW_RENDER_ORDER,
  SHADOWED_BODY_RENDER_ORDER,
  SMALL_OBJECT_SHADOW_LEAN,
  createContactShadowGeometry,
  createContactShadowMaterial,
} from '../contactShadow';
import { layFlat, toThreeComponents } from '../coords';
import { elementLook } from '../roads/palette';
import { approachPostBase } from './approachPost';
import { laneReductionSignPlacements, roadsidePoint } from './laneReductionSigns';
import { TURN_BAN_SIGN_SIZE, turnBanSignSize } from './signScale';
import { rampSignPlacement } from './rampSignPlacements';
import { sideOpeningSignBase } from './sideOpeningSignPlacements';
import {
  borderSignTexture,
  exitSignTexture,
  guideArrowTexture,
  laneReductionTexture,
  mergeWarningTexture,
  noLeftTurnTexture,
  noUturnTexture,
  pedestrianAuxTexture,
  stopSignTexture,
  yieldSignTexture,
} from './signTextures';

// 进口道的让行、禁行标志（docs/modules/junction-signs.md"进口道标志"），任何模式下都显示：
// - 让行标志（减速让行、停车让行）单独一根立柱，立在停止线右侧路边（GB 51038-2015 第 4.3.4 条第 3 款）；
// - 让行人：无信号路口有人行横道的进口、信号路口右转不受灯控且右转驶出处有人行横道的进口，在减速让行（已有让行标志时用原标志）
//   下面挂辅助标志"让行人"（CJJ 152-2010 第 4.5.4 条第 6 款的"让行人先行"，GB 5768.2-2022 没有这块标志，取舍见决策记录）；
// - "禁止左转"在让行立柱上游的路边另立一根；没有让行标志时立在让行立柱的位置；
// - "禁止掉头"：已有禁止左转时不再设；有中央分隔带时立在端口处分隔带半圆端面的底边上，没有时立在路边（GB 51038-2015 第 6.9.2 条）。
// 变宽点收掉车道时的"注意车道数变少"标志（位置见 laneReductionSigns.ts）也由这里立，单独一根立柱。

/** 最上面一块标志牌顶部的离地高度（米），不随镜头距离变；标志牌大小随镜头距离变，见 signScale.ts。 */
export const SIGN_TOP = 5;
const POST_WIDTH = 0.15;
/** 标志立柱的接触阴影外沿的半长、半宽（米）。 */
const POST_SHADOW_LENGTH = 0.58;
const POST_SHADOW_WIDTH = 0.32;
/** 同一立柱上并列的标志牌最多 2 块（GB 51038-2015 第 4.3.4 条第 3 款）。 */
const MAX_FACES = 2;
/** 有让行立柱时，禁行立柱沿路往上游挪的距离（米）。 */
const BAN_POST_UPSTREAM = 4;
/** 分隔带在端口处没有端面（路段太短放不下半圆）时，立柱离端口的距离（米）。 */
const MEDIAN_POST_BACK = 1;

export type ApproachFace =
  | 'yield'
  | 'stop'
  /** 辅助标志"让行人"：挂在让行标志下面，高度是正方形牌的一半。 */
  | 'pedestrianAux'
  | 'noLeft'
  | 'noUturn'
  /** 注意车道数变少：右侧、左侧车道收掉；带 Expressway 的是快速路的绿底版本（GB 51038-2015 第 8.18.3 条）。 */
  | 'reduceRight'
  | 'reduceLeft'
  | 'reduceRightExpressway'
  | 'reduceLeftExpressway'
  /** 出口预告（离减速车道渐变段起点 2000、1000、500、0 m），宽高比 2:1。 */
  | 'exit2000'
  | 'exit1000'
  | 'exit500'
  | 'exit0'
  /** 左侧出口的 0 m 出口标志：箭头斜向左下。 */
  | 'exit0Left'
  /** 注意合流；Left 是左侧入口的镜像版本。 */
  | 'merge'
  | 'mergeLeft'
  /** 主辅路地点方向标志"辅路"（箭头斜向右下；Left 斜向左下），宽高比 2:1。 */
  | 'sideRoad'
  | 'sideRoadLeft'
  /** 主辅路出口标志"出口"（箭头斜向右上；Left 斜向左上），宽高比 2:1。 */
  | 'sideExit'
  | 'sideExitLeft'
  /** 对外出入口的指路牌（"往北"等），宽高比 2:1；green 是高速公路、快速路的绿底版本。 */
  | `border-${MapSide}`
  | `border-${MapSide}-green`;

const BORDER_FACES: readonly (readonly [ApproachFace, MapSide, boolean])[] = MAP_SIDES.flatMap((side) => [
  [`border-${side}`, side, false] as const,
  [`border-${side}-green`, side, true] as const,
]);

const _pos = new Vector3();

interface FaceItem {
  readonly base: Vec3;
  readonly top: number;
  readonly height: number;
  readonly aspect: number;
}

/**
 * 公告牌材质：与 three 的 Sprite 画法相同（位置取实例矩阵的平移，大小取矩阵 x、y 轴的长度，加在相机空间里，
 * 牌面始终正对镜头，随距离近大远小），但可以用实例化网格一次画完同一种牌面的全部标志。
 */
function billboardMaterial(map: Texture): MeshBasicMaterial {
  const material = new MeshBasicMaterial({ map, alphaTest: 0.5, transparent: true, side: DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `vec4 mvPosition = modelViewMatrix * vec4( instanceMatrix[ 3 ].xyz, 1.0 );
       mvPosition.xy += position.xy * vec2( length( instanceMatrix[ 0 ].xyz ), length( instanceMatrix[ 1 ].xyz ) );
       gl_Position = projectionMatrix * mvPosition;`,
    );
  };
  material.customProgramCacheKey = () => 'sign-billboard';
  return material;
}

/** 标志牌高度（以正方形牌的边长为 1）：辅助标志是一半，其余是 1。 */
const FACE_HEIGHT: Partial<Record<ApproachFace, number>> = { pedestrianAux: 0.5 };

/** 标志牌宽高比：出口预告、对外出入口指路牌是 2:1 的方牌，辅助标志也是 2:1（宽与正方形牌相同），其余是正方形。 */
const FACE_ASPECT: Partial<Record<ApproachFace, number>> = {
  pedestrianAux: 2,
  exit2000: 2,
  exit1000: 2,
  exit500: 2,
  exit0: 2,
  exit0Left: 2,
  sideRoad: 2,
  sideRoadLeft: 2,
  sideExit: 2,
  sideExitLeft: 2,
  ...Object.fromEntries(BORDER_FACES.map(([face]) => [face, 2])),
};

export interface ApproachSignPlacement {
  /** 立柱底部。 */
  readonly base: Vec3;
  /** 从上到下的标志牌，不超过 MAX_FACES 块。 */
  readonly faces: readonly ApproachFace[];
}

/**
 * 路口里每个有让行标志或禁行的进口道的立柱。segmentOf 取进口所在路段的几何，用来找中央分隔带；
 * 拿不到时禁止掉头立在路边。
 */
export function approachSignPlacements(
  j: JunctionGeometry,
  segmentOf: (id: SegmentId) => SegmentGeometry | undefined,
  crosswalkArms: ReadonlySet<SegmentId>,
): ApproachSignPlacement[] {
  const signs = new Map<number, ApproachSignKind>();
  if (j.control?.kind === 'unsignalized') for (const s of j.control.signs) signs.set(s.approach, s.sign);
  const out: ApproachSignPlacement[] = [];
  const seen = new Set<number>();
  const motor = (c: LaneConnection) => {
    const lane = segmentOf(c.from.segment)?.lanes.find((l) => l.laneIndex === c.from.laneIndex);
    return lane !== undefined && isMotorUse(lane.use);
  };
  for (const arm of j.arms) {
    if (seen.has(arm.segmentId)) continue;
    seen.add(arm.segmentId);
    const ban = j.approachBans.find((b) => b.segmentId === arm.segmentId);
    const sign = signs.get(arm.segmentId);
    const curbBase = approachPostBase(arm);
    const pedestrians = yieldsToPedestrians(j, arm.segmentId, crosswalkArms, motor);
    if (sign || pedestrians) out.push({ base: curbBase, faces: pedestrians ? [sign ?? 'yield', 'pedestrianAux'] : [sign!] });

    const banFaces: ApproachFace[] = [];
    if (ban?.noLeft) banFaces.push('noLeft');
    if (ban?.noUturn && !ban.noLeft) {
      const median = medianEndBase(arm, segmentOf(arm.segmentId));
      if (median) out.push({ base: median, faces: ['noUturn'] });
      else banFaces.push('noUturn');
    }
    if (banFaces.length > 0) {
      const back = sign || pedestrians ? BAN_POST_UPSTREAM : 0;
      const base = { x: curbBase.x + arm.direction.x * back, y: curbBase.y + arm.direction.y * back, z: curbBase.z };
      out.push({ base, faces: banFaces });
    }
  }
  return out;
}

/**
 * 进口道 sid 的机动车要不要让行人（挂"让行人"）：无信号路口里这条臂上有人行横道、有机动车从这里驶入路口；
 * 信号路口里右转不受灯控、有机动车右转连接驶向有人行横道的臂。crosswalkArms 是这个路口有人行横道的臂；
 * motor 判断连接是不是机动车道的（j.connections 里也有非机动车道的连接）。
 */
export function yieldsToPedestrians(
  j: JunctionGeometry,
  sid: SegmentId,
  crosswalkArms: ReadonlySet<SegmentId>,
  motor: (c: LaneConnection) => boolean,
): boolean {
  if (j.control?.kind === 'unsignalized') return crosswalkArms.has(sid) && j.connections.some((c) => c.from.segment === sid && motor(c));
  if (j.control?.kind !== 'signal' || j.control.plan.controlledRight?.includes(sid)) return false;
  return j.connections.some((c) => c.from.segment === sid && c.turn === 'right' && crosswalkArms.has(c.to.segment) && motor(c));
}

/**
 * 中央分隔带（两侧最近的车道方向相反、有高度的分隔带）末端的立柱底部：端口处有半圆端面时立在端面底边（整宽处），
 * 免得立在半圆上；没有端面时离端口 MEDIAN_POST_BACK。没有中央分隔带时返回 null。
 */
function medianEndBase(arm: JunctionArm, seg: SegmentGeometry | undefined): Vec3 | null {
  if (!seg) return null;
  const elements = seg.surfaces.map((s) => s.element);
  const index = seg.surfaces.findIndex((s, i) => s.element.kind === 'median' && elementLook(s.element).height > 0 && isCentral(elements, i));
  const strip = seg.surfaces[index];
  if (!strip) return null;
  const k = arm.end === 'start' ? 0 : strip.left.length - 1;
  const end = seg.stripEnds.find((e) => e.strip === index && e.tip === k);
  const at = end ? end.base : k;
  // 暗埋段顶上的分隔带按路面画，没有台面可立：退回路边（#329）
  if ((seg.coveredStrips ?? []).some((c) => c.strip === index && at >= c.from && at <= c.to)) return null;
  const back = end ? 0 : MEDIAN_POST_BACK;
  const l = strip.left[at];
  const r = strip.right[at];
  if (!l || !r) return null;
  return {
    x: (l.x + r.x) / 2 + arm.direction.x * back,
    y: (l.y + r.y) / 2 + arm.direction.y * back,
    z: (l.z + r.z) / 2 + elementLook(strip.element).height,
  };
}

/** 第 i 个元素左右两侧最近的车道方向相反。 */
function isCentral(elements: readonly CrossSectionElement[], i: number): boolean {
  const nearest = (step: number) => {
    for (let k = i + step; k >= 0 && k < elements.length; k += step) {
      const e = elements[k]!;
      if (e.kind === 'lane') return e.direction;
    }
    return null;
  };
  const left = nearest(-1);
  const right = nearest(1);
  return left !== null && right !== null && left !== right;
}

/** 路段里"注意车道数变少"标志的立柱：快速路、高速公路用绿底版本。 */
export function laneReductionPosts(seg: SegmentGeometry): ApproachSignPlacement[] {
  const cls = BUILTIN_CROSS_SECTIONS.find((c) => c.id === seg.crossSectionId)?.roadClass;
  const expressway = cls === 'expressway' || cls === 'highway';
  return laneReductionSignPlacements(seg).map((p) => {
    const face: ApproachFace = p.side === 'right' ? 'reduceRight' : 'reduceLeft';
    return { base: p.base, faces: [expressway ? (`${face}Expressway` as ApproachFace) : face] };
  });
}

/**
 * 挂 n 块大小为 size 的标志牌时立柱的高度：到最下面一块的底边。
 * 标志牌是始终朝向镜头的平面，立柱伸进牌面的部分会从牌面前面露出来。
 */
function postHeight(size: number, n: number): number {
  return SIGN_TOP - size * n;
}

/**
 * 全部路口的让行和禁行标志。路网每变一次由 app 调一次 update，整体重建（这些标志只在玩家设过的路口，很少）；
 * 镜头距离变了只改标志牌的缩放、位置和立柱的高度（setCameraDistance）。
 */
export class ApproachSigns {
  private readonly group = new Group();
  /** 立柱几何按挂一块正方形牌、默认大小建，按牌面总高度沿竖直方向缩放；先按 core 坐标（z 向上）建好再放平。 */
  private readonly postGeometry = (() => {
    const h = postHeight(TURN_BAN_SIGN_SIZE, 1);
    return layFlat(new BoxGeometry(POST_WIDTH, POST_WIDTH, h).translate(0, 0, h / 2));
  })();
  /** span：牌面总高度（以正方形牌的边长为 1）。全部立柱是一个实例化网格，一次绘制调用。 */
  private readonly posts: { base: Vec3; span: number }[] = [];
  private postMesh: InstancedMesh | null = null;
  /** 每根立柱的落地位置，重建时给接触阴影用。 */
  private readonly shadowBases: Vec3[] = [];
  private shadowMesh: InstancedMesh | null = null;
  /** 立柱的接触阴影。 */
  private readonly shadowGeometry = createContactShadowGeometry(POST_SHADOW_LENGTH, POST_SHADOW_WIDTH, SMALL_OBJECT_SHADOW_LEAN);
  private readonly shadowMaterial = createContactShadowMaterial();
  /** top、height：这块牌上边离最上面的距离和牌高（以正方形牌的边长为 1）。 */
  private readonly faces: Partial<Record<ApproachFace, FaceItem[]>> = {};
  /** 每种牌面一个实例化网格（始终朝向镜头的公告牌），一次绘制调用。 */
  private readonly faceMeshes = new Map<ApproachFace, InstancedMesh>();
  private readonly faceGeometry = new PlaneGeometry(1, 1);
  /** 当前的标志牌大小。 */
  private size = TURN_BAN_SIGN_SIZE;
  private readonly postMaterial = new MeshLambertMaterial({ color: 0x9aa0a6 });
  // 标志牌以外的角是透明的；用 alphaTest 裁掉而不是半透明混合，免得和其他透明物体排序出错
  private readonly materials: Readonly<Record<ApproachFace, MeshBasicMaterial>> = {
    yield: billboardMaterial(yieldSignTexture()),
    pedestrianAux: billboardMaterial(pedestrianAuxTexture()),
    stop: billboardMaterial(stopSignTexture()),
    noLeft: billboardMaterial(noLeftTurnTexture()),
    noUturn: billboardMaterial(noUturnTexture()),
    reduceRight: billboardMaterial(laneReductionTexture('right', false)),
    reduceLeft: billboardMaterial(laneReductionTexture('left', false)),
    reduceRightExpressway: billboardMaterial(laneReductionTexture('right', true)),
    reduceLeftExpressway: billboardMaterial(laneReductionTexture('left', true)),
    exit2000: billboardMaterial(exitSignTexture(2000)),
    exit1000: billboardMaterial(exitSignTexture(1000)),
    exit500: billboardMaterial(exitSignTexture(500)),
    exit0: billboardMaterial(exitSignTexture(0)),
    exit0Left: billboardMaterial(exitSignTexture(0, true)),
    merge: billboardMaterial(mergeWarningTexture()),
    mergeLeft: billboardMaterial(mergeWarningTexture(true)),
    sideRoad: billboardMaterial(guideArrowTexture('辅路', false, false, false)),
    sideRoadLeft: billboardMaterial(guideArrowTexture('辅路', false, false, true)),
    sideExit: billboardMaterial(guideArrowTexture('出口', true, true, false)),
    sideExitLeft: billboardMaterial(guideArrowTexture('出口', true, true, true)),
    ...(Object.fromEntries(
      BORDER_FACES.map(([face, side, green]) => [face, billboardMaterial(borderSignTexture(MAP_SIDE_TEXT[side], green))]),
    ) as Record<`border-${MapSide}` | `border-${MapSide}-green`, MeshBasicMaterial>),
  };

  constructor(parent: Group) {
    this.group.name = 'approach-signs';
    parent.add(this.group);
  }

  /** 每帧调用；大小变化不到 1% 时什么也不做。 */
  setCameraDistance(distance: number): void {
    const size = turnBanSignSize(distance);
    if (Math.abs(size - this.size) < this.size * 0.01) return;
    this.size = size;
    this.layoutAll();
  }

  update(geometry: GeometryCache): void {
    this.clear();
    for (const id of geometry.nodeIds()) {
      const j = geometry.getJunction(id);
      if (!j || j.approachBans.length === 0) continue;
      const crosswalkArms = new Set(geometry.getCrosswalks(id).map((c) => c.segmentId));
      for (const p of approachSignPlacements(j, (sid) => geometry.getSegment(sid), crosswalkArms)) this.addPost(p);
    }
    for (const id of geometry.segmentIds()) {
      const seg = geometry.getSegment(id);
      // 下游变宽点的标志可能落在没有渐变段的上游路段上（laneReductionSigns）
      if (!seg || (seg.tapers.length === 0 && !seg.laneReductionSigns)) continue;
      for (const p of laneReductionPosts(seg)) this.addPost(p);
    }
    for (const sign of geometry.rampSigns()) {
      const p = rampSignPlacement(sign, geometry.getSegment(sign.segmentId));
      if (!p) continue;
      const face = rampSignFace(sign);
      this.addPost({ base: p.base, faces: [face] });
    }
    for (const sign of geometry.sideOpeningSigns()) {
      const base = sideOpeningSignBase(sign, geometry.getSegment(sign.segmentId));
      if (base) this.addPost({ base, faces: [sideOpeningSignFace(sign)] });
    }
    for (const sign of geometry.borderSigns()) {
      const seg = geometry.getSegment(sign.segmentId);
      const base = seg && roadsidePoint(seg, sign.station, sign.direction);
      if (!base) continue;
      const green = sign.roadClass === 'highway' || sign.roadClass === 'expressway';
      this.addPost({ base, faces: [green ? `border-${sign.side}-green` : `border-${sign.side}`] });
    }
    this.buildMeshes();
    this.buildShadows();
  }

  /** 全部立柱的接触阴影合成一个实例化网格：每根立柱底部一块，只平移，方向烘在几何里。 */
  private buildShadows(): void {
    const geometry = this.shadowGeometry;
    const material = this.shadowMaterial;
    if (this.shadowBases.length === 0) return;
    const mesh = new InstancedMesh(geometry, material, this.shadowBases.length);
    mesh.name = 'sign-post-shadows';
    const matrices = mesh.instanceMatrix.array as Float32Array;
    this.shadowBases.forEach((b, i) => {
      toThreeComponents(b.x, b.y, b.z, _pos);
      const o = i * 16;
      matrices.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, _pos.x, _pos.y, _pos.z, 1], o);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = CONTACT_SHADOW_RENDER_ORDER;
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    this.group.add(mesh);
    this.shadowMesh = mesh;
  }

  private addPost(p: ApproachSignPlacement): void {
    const faces = p.faces.slice(0, MAX_FACES);
    let top = 0;
    for (const face of faces) {
      const height = FACE_HEIGHT[face] ?? 1;
      const aspect = FACE_ASPECT[face] ?? 1;
      (this.faces[face] ??= []).push({ base: p.base, top, height, aspect });
      top += height;
    }
    this.posts.push({ base: p.base, span: top });
    this.shadowBases.push(p.base);
  }

  /** 按当前收集到的立柱和牌面建实例化网格：立柱一个，每种牌面一个。 */
  private buildMeshes(): void {
    if (this.posts.length > 0) {
      const mesh = new InstancedMesh(this.postGeometry, this.postMaterial, this.posts.length);
      mesh.name = 'sign-posts';
      // 立柱画在接触阴影之后：柱脚盖住阴影压过来的部分
      mesh.renderOrder = SHADOWED_BODY_RENDER_ORDER;
      mesh.frustumCulled = false;
      mesh.raycast = () => {};
      this.group.add(mesh);
      this.postMesh = mesh;
    }
    for (const [face, items] of Object.entries(this.faces) as [ApproachFace, FaceItem[]][]) {
      const mesh = new InstancedMesh(this.faceGeometry, this.materials[face], items.length);
      mesh.name = `sign-faces-${face}`;
      mesh.frustumCulled = false;
      mesh.raycast = () => {};
      this.group.add(mesh);
      this.faceMeshes.set(face, mesh);
    }
    this.layoutAll();
  }

  /** 按当前牌面大小写全部实例矩阵。 */
  private layoutAll(): void {
    const base = postHeight(TURN_BAN_SIGN_SIZE, 1);
    if (this.postMesh) {
      const m = this.postMesh.instanceMatrix.array as Float32Array;
      this.posts.forEach((p, i) => {
        toThreeComponents(p.base.x, p.base.y, p.base.z, _pos);
        m.set([1, 0, 0, 0, 0, postHeight(this.size, p.span) / base, 0, 0, 0, 0, 1, 0, _pos.x, _pos.y, _pos.z, 1], i * 16);
      });
      this.postMesh.instanceMatrix.needsUpdate = true;
    }
    for (const [face, mesh] of this.faceMeshes) {
      const m = mesh.instanceMatrix.array as Float32Array;
      this.faces[face]!.forEach((f, i) => {
        // 牌面宽 = 正方形牌边长 × 高度 × 宽高比
        const h = this.size * f.height;
        toThreeComponents(f.base.x, f.base.y, f.base.z + SIGN_TOP - this.size * f.top - h / 2, _pos);
        m.set([h * f.aspect, 0, 0, 0, 0, h, 0, 0, 0, 0, 1, 0, _pos.x, _pos.y, _pos.z, 1], i * 16);
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private clear(): void {
    this.group.clear();
    this.postMesh?.dispose();
    this.postMesh = null;
    for (const m of this.faceMeshes.values()) m.dispose();
    this.faceMeshes.clear();
    this.posts.length = 0;
    for (const k of Object.keys(this.faces) as ApproachFace[]) delete this.faces[k];
    this.shadowBases.length = 0;
    this.shadowMesh?.dispose();
    this.shadowMesh = null;
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
    this.postGeometry.dispose();
    this.postMaterial.dispose();
    this.faceGeometry.dispose();
    this.shadowGeometry.dispose();
    this.shadowMaterial.dispose();
    for (const m of Object.values(this.materials)) {
      m.map?.dispose();
      m.dispose();
    }
  }
}

/** 出入口标志的牌面：只有 0 m 出口标志和注意合流带方向，左侧出入口用镜像版本。 */
function rampSignFace(sign: RampSign): ApproachFace {
  if (sign.kind === 'merge') return sign.left ? 'mergeLeft' : 'merge';
  if (sign.distance === 0) return sign.left ? 'exit0Left' : 'exit0';
  return `exit${sign.distance}` as ApproachFace;
}

/** 主辅路进出口标志的牌面：箭头和合流图形朝辅幅一侧。 */
function sideOpeningSignFace(sign: SideOpeningSign): ApproachFace {
  const left = sign.sideOnLeft;
  switch (sign.kind) {
    case 'exitAdvance':
      return sign.distance === 0 ? (left ? 'exit0Left' : 'exit0') : (`exit${sign.distance}` as ApproachFace);
    case 'exit':
      return left ? 'sideExitLeft' : 'sideExit';
    case 'sideRoad':
      return left ? 'sideRoadLeft' : 'sideRoad';
    case 'merge':
      // 匝道的注意合流立在匝道上、面对汇入车，默认牌面（从左下并入）对应右侧匝道；这里立在主路上、面对主路车，
      // 汇入车从辅幅一侧来，辅幅在右侧时用从右下并入的镜像牌面
      return left ? 'merge' : 'mergeLeft';
  }
}
