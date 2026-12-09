import {
  AlwaysStencilFunc,
  BufferAttribute,
  BufferGeometry,
  type Camera,
  InstancedMesh,
  Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Raycaster,
  ReplaceStencilOp,
  Vector2,
  Vector3,
} from 'three';
import type { Unsubscribe } from '../../core/events';
import type { GeometryCache, GeometryChangeEvent } from '../../core/geometry/GeometryCache';
import { PIER_COLUMN_RADIUS } from '../../core/geometry/piers';
import { GRADED_SUN_SHADOW, createLowCasterDepthMaterial, parseCurbShadow } from '../sunShadow';
import { FLAT_GROUND, type Ground } from '../../core/ground';
import type { NodeId, SegmentId } from '../../core/network/types';
import {
  CONTACT_SHADOW_RENDER_ORDER,
  SHADOWED_BODY_RENDER_ORDER,
  contactShadowsOn,
  createContactShadowGeometry,
  createContactShadowMaterial,
} from '../contactShadow';
import { GROUND_CUTOUT_STENCIL } from '../Ground';
import { XRAY_ABOVE, XrayView, patchXray } from '../xray';
import type { SceneLayers } from '../SceneRenderer';
import { type MeshData, concatMeshData } from './MeshBuilder';
import type { JunctionGeometry, Pier } from '../../core/geometry/types';
import { sideOpeningArmAt } from '../../core/geometry/sideOpening';
import { fromThreeXY, toThree } from '../coords';
import { patchPavementMaterial, patchPaintMaterial } from './pavementMaterial';
import { type RoadPiece, type SegmentNeighbors, buildJunctionPiece, buildSegmentPiece } from './roadPieces';

/** 分块边长（米），见 docs/modules/render.md。 */
export const CHUNK_SIZE = 256;

/** 桥墩柱子的接触阴影外沿的半长、半宽（米）：柱径 1.4 m，阴影伸出柱脚一圈。 */
const PIER_SHADOW_LENGTH = PIER_COLUMN_RADIUS * 1.7;
const PIER_SHADOW_WIDTH = PIER_COLUMN_RADIUS * 1.4;

/** 顶点属性 objectId 的编码：路段为路段 id，路口为 -(节点 id + 1)。 */
export function segmentObjectId(id: SegmentId): number {
  return id;
}
export function junctionObjectId(id: NodeId): number {
  return -(id + 1);
}

export type RoadPick = { readonly kind: 'segment'; readonly id: SegmentId } | { readonly kind: 'junction'; readonly id: NodeId };

export function decodeObjectId(objectId: number): RoadPick {
  return objectId >= 0 ? { kind: 'segment', id: objectId } : { kind: 'junction', id: -objectId - 1 };
}

export interface RoadRenderStats {
  readonly chunks: number;
  readonly triangles: number;
  /** 最近一次 flush（有工作时）的耗时（毫秒）、重建的片段数和块数。 */
  readonly lastFlushMs: number;
  readonly lastPieces: number;
  readonly lastChunks: number;
}

type ChunkLayer = 'surface' | 'structure' | 'markings' | 'cutout' | 'curbShadow';
/** curbShadow 默认有，?curbshadow=off 时没有：路面层里竖直墙面的副本，只往太阳阴影图里画。 */
const BASE_LAYERS: readonly ChunkLayer[] = ['surface', 'structure', 'markings', 'cutout'];
const CURB_LAYERS: readonly ChunkLayer[] = [...BASE_LAYERS, 'curbShadow'];
/** 法向竖直分量小于它的三角形算墙面（路缘、分隔带、人行道侧面）。 */
const WALL_MAX_NORMAL_Y = 0.5;

/** 从拼好的路面数据里挑出墙面三角形，返回只含位置的几何；没有墙面时返回 null。 */
function wallShadowGeometry(m: { position: Float32Array; normal: Float32Array; count: number }): BufferGeometry | null {
  const kept: number[] = [];
  for (let v = 0; v + 2 < m.count; v += 3) {
    if (Math.abs(m.normal[v * 3 + 1]!) >= WALL_MAX_NORMAL_Y) continue;
    for (let k = 0; k < 9; k++) kept.push(m.position[v * 3 + k]!);
  }
  if (kept.length === 0) return null;
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(kept), 3));
  geom.computeBoundingSphere();
  return geom;
}

interface CachedPiece {
  readonly chunk: string;
  readonly piece: RoadPiece;
}

interface Chunk {
  readonly key: string;
  readonly objects: Set<number>;
  readonly meshes: Record<ChunkLayer, Mesh | null>;
}

/**
 * 道路网格：按 256 m 分块合并（决策记录"道路网格按空间分块合并"）。
 * 每块：地面路面网格 + 标线网格；有高架时再加一个投射阴影的结构网格。
 * 几何变更只标脏，flush（每帧一次）时重建脏对象的片段并重新拼接脏块。
 */
export class RoadRenderer {
  private cache: GeometryCache | null = null;
  private ground: Ground = FLAT_GROUND;
  private unsubscribe: Unsubscribe | null = null;
  private readonly pieces = new Map<number, CachedPiece>();
  private readonly chunks = new Map<string, Chunk>();
  private readonly dirtyObjects = new Set<number>();
  private readonly dirtyChunks = new Set<string>();
  /** 桥墩的接触阴影要重建。 */
  private piersDirty = false;
  /** 桥墩的接触阴影：整张地图一个实例化网格（?look=off 时不建）。 */
  private readonly pierShadowGeometry: BufferGeometry | null = contactShadowsOn()
    ? createContactShadowGeometry(PIER_SHADOW_LENGTH, PIER_SHADOW_WIDTH)
    : null;
  private readonly pierShadowMaterial: Material | null = contactShadowsOn() ? createContactShadowMaterial() : null;
  private pierShadows: InstancedMesh | null = null;
  /** 路段两端的节点，取自路口几何的臂（GeometryCache 不提供路段到节点的查询）。 */
  private readonly segmentEnds = new Map<SegmentId, { start?: NodeId; end?: NodeId }>();
  private readonly raycaster = new Raycaster();
  private stats: RoadRenderStats = { chunks: 0, triangles: 0, lastFlushMs: 0, lastPieces: 0, lastChunks: 0 };

  readonly materials: Record<ChunkLayer, Material>;
  private readonly layerList: readonly ChunkLayer[];
  private curbDepthMaterial: Material | null = null;

  constructor(
    private readonly layers: SceneLayers,
    private readonly xray: XrayView,
    /** 开启调色（?look=off 时为 false）：同一次开关，关掉时路面和标线不加程序生成的细节。 */
    detailed: boolean,
    /** 路缘等墙面投太阳阴影；?curbshadow=off 关闭。 */
    curbShadow = parseCurbShadow(typeof window === 'undefined' ? '' : window.location.search),
  ) {
    this.layerList = curbShadow ? CURB_LAYERS : BASE_LAYERS;
    // 地面道路的路面在地面高度上（草地网格下移了 5 cm，见 Ground.ts），再靠 polygonOffset 让路面赢得深度测试；标线再往前拉一档
    const surface = new MeshLambertMaterial({
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4,
    });
    // 结构层（挡墙、洞门、隧道顶板、桥面）不加 polygonOffset：它大多在地面以下，竖直的隧道挡墙贴着草地时
    // 掠射角度下按深度斜率放大的偏移会把墙顶边拉到草地前面，草地上出现一条从洞口连到洞口的细线；
    // 桥面、挡墙顶都在地面以上或远低于地面，不需要和草地抢深度
    const structure = new MeshLambertMaterial({ vertexColors: true });
    const markings = new MeshLambertMaterial({
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -8,
    });
    // 隧道敞开段挖开地面：先于草地画（renderOrder），只往模板缓冲写 GROUND_CUTOUT_STENCIL，不写颜色和深度；
    // 不做深度测试，草地之前没有东西要比。只有草地看模板，地面道路、人行横道照常画
    const cutout = new MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
      depthTest: false,
      stencilWrite: true,
      stencilRef: GROUND_CUTOUT_STENCIL,
      stencilFunc: AlwaysStencilFunc,
      stencilZPass: ReplaceStencilOp,
    });
    if (detailed) {
      patchPavementMaterial(surface);
      patchPavementMaterial(structure);
      patchPaintMaterial(markings);
    }
    patchXray(surface, xray);
    patchXray(structure, xray);
    patchXray(markings, xray);
    // 只进阴影通道：主通道里不写颜色和深度
    const curbShadowMaterial = new MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false });
    this.materials = { surface, structure, markings, cutout, curbShadow: curbShadowMaterial };
  }

  /** 绑定几何缓存并全量构建；之前绑定的缓存先解绑。ground 是这个路网的地面（桥面、桥墩按离地高度画）。 */
  attach(cache: GeometryCache, ground: Ground): void {
    this.detach();
    this.cache = cache;
    this.ground = ground;
    this.unsubscribe = cache.events.on('change', (e) => this.onGeometryChange(e));
    for (const id of cache.segmentIds()) this.dirtyObjects.add(segmentObjectId(id));
    for (const id of cache.nodeIds()) this.dirtyObjects.add(junctionObjectId(id));
    this.piersDirty = true;
  }

  /** 解绑并清空全部网格。 */
  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.cache = null;
    for (const chunk of this.chunks.values()) for (const l of this.layerList) this.setChunkMesh(chunk, l, null);
    this.chunks.clear();
    this.pieces.clear();
    this.dirtyObjects.clear();
    this.dirtyChunks.clear();
    this.segmentEnds.clear();
    this.dropPierShadows();
    this.piersDirty = false;
    this.stats = { ...this.stats, chunks: 0, triangles: 0 };
  }

  getStats(): RoadRenderStats {
    return this.stats;
  }

  /** 同一帧内的多次变更合并到这里一次处理。返回是否做了工作。 */
  flush(): boolean {
    if (this.dirtyObjects.size === 0 && this.dirtyChunks.size === 0 && !this.piersDirty) return false;
    const t0 = performance.now();
    this.expandDirty();
    const pieceCount = this.dirtyObjects.size;
    for (const oid of this.dirtyObjects) this.rebuildPiece(oid);
    this.dirtyObjects.clear();
    const chunkCount = this.dirtyChunks.size;
    for (const key of this.dirtyChunks) this.rebuildChunk(key);
    this.dirtyChunks.clear();
    if (this.piersDirty) {
      this.rebuildPierShadows();
      this.piersDirty = false;
    }
    let triangles = 0;
    for (const c of this.chunks.values()) {
      for (const l of this.layerList) if (l !== 'curbShadow') triangles += (c.meshes[l]?.geometry.getAttribute('position').count ?? 0) / 3;
    }
    this.stats = {
      chunks: this.chunks.size,
      triangles,
      lastFlushMs: performance.now() - t0,
      lastPieces: pieceCount,
      lastChunks: chunkCount,
    };
    return true;
  }

  /**
   * 射线拾取路面（含高架结构，不含标线）。ndc 为归一化设备坐标。
   * 返回最近命中三角形所属的对象。
   */
  pick(ndcX: number, ndcY: number, camera: Camera): RoadPick | null {
    this.raycaster.setFromCamera(new Vector2(ndcX, ndcY), camera);
    const targets: Mesh[] = [];
    for (const c of this.chunks.values()) {
      if (c.meshes.surface) targets.push(c.meshes.surface);
      if (c.meshes.structure) targets.push(c.meshes.structure);
    }
    const hits = this.raycaster.intersectObjects(targets, false).filter((h) => h.face);
    const objectOf = (h: (typeof hits)[number]): RoadPick => {
      const pick = decodeObjectId((h.object as Mesh).geometry.getAttribute('objectId').getX(h.face!.a));
      if (pick.kind !== 'junction') return pick;
      // 主辅路进出口的节点范围覆盖整个路面：开口以外的部分点中的是主路、辅路
      const j = this.cache?.getJunction(pick.id);
      const seg = j ? sideOpeningArmAt(j, fromThreeXY(h.point)) : null;
      return seg === null ? pick : { kind: 'segment', id: seg };
    };
    if (this.xray.active) {
      // 透视范围里被网点丢掉的是地面以上的东西：优先点中下面的隧道（离地低于 XRAY_ABOVE 的路面和结构）
      for (const h of hits) {
        const { x, z } = h.point;
        if (h.point.y - this.ground.heightAt(x, -z) < XRAY_ABOVE && this.xray.maskAt(x, -z) > 0.5) return objectOf(h);
      }
    }
    return hits[0] ? objectOf(hits[0]) : null;
  }

  dispose(): void {
    this.detach();
    this.materials.surface.dispose();
    this.materials.structure.dispose();
    this.materials.markings.dispose();
    this.materials.cutout.dispose();
    this.pierShadowGeometry?.dispose();
    this.pierShadowMaterial?.dispose();
  }

  // ---------- 内部 ----------

  private onGeometryChange(e: GeometryChangeEvent): void {
    for (const id of e.segments.updated) this.dirtyObjects.add(segmentObjectId(id));
    for (const id of e.nodes.updated) this.dirtyObjects.add(junctionObjectId(id));
    // 桥墩画在所属路段、路口的片段里：桥下的路变了、桥墩挪了的高架也要重建
    for (const id of e.piers.segments) this.dirtyObjects.add(segmentObjectId(id));
    for (const id of e.piers.nodes) this.dirtyObjects.add(junctionObjectId(id));
    if (e.piers.segments.length + e.piers.nodes.length > 0) this.piersDirty = true;
    for (const id of e.segments.removed) {
      this.segmentEnds.delete(id);
      this.removePiece(segmentObjectId(id));
    }
    for (const id of e.nodes.removed) this.removePiece(junctionObjectId(id));
  }

  /**
   * 分幅点上路段的网格还取决于同一节点上的其他路段（收口端面），
   * 2 条臂的路口上取决于它是不是按弯道画（端面画不画；一条臂换了横断面时另一条的退让可能不变）：
   * 这类节点或它的任一路段变了，节点上的所有路段都重建。
   */
  private expandDirty(): void {
    const cache = this.cache;
    if (!cache) return;
    const special: JunctionGeometry[] = [];
    const addSpecial = (nid: NodeId | undefined) => {
      if (nid === undefined) return;
      const j = cache.getJunction(nid);
      if (j && linksNeighbors(j)) special.push(j);
    };
    for (const oid of this.dirtyObjects) {
      const ref = decodeObjectId(oid);
      if (ref.kind !== 'junction') continue;
      const j = cache.getJunction(ref.id);
      if (!j) continue;
      for (const arm of j.arms) {
        const ends = this.segmentEnds.get(arm.segmentId) ?? {};
        ends[arm.end] = ref.id;
        this.segmentEnds.set(arm.segmentId, ends);
      }
      if (linksNeighbors(j)) special.push(j);
    }
    for (const oid of this.dirtyObjects) {
      const ref = decodeObjectId(oid);
      if (ref.kind !== 'segment') continue;
      const ends = this.segmentEnds.get(ref.id);
      addSpecial(ends?.start);
      addSpecial(ends?.end);
    }
    for (const j of special) for (const arm of j.arms) this.dirtyObjects.add(segmentObjectId(arm.segmentId));
  }

  /** 路段一端的路口几何；记录过期（节点已不再关联这条路段的这一端）时为 undefined。 */
  private junctionAtEnd(sid: SegmentId, end: 'start' | 'end'): JunctionGeometry | undefined {
    const nid = this.segmentEnds.get(sid)?.[end];
    if (nid === undefined) return undefined;
    const j = this.cache?.getJunction(nid);
    return j && j.arms.some((a) => a.segmentId === sid && a.end === end) ? j : undefined;
  }

  private removePiece(oid: number): void {
    this.dirtyObjects.delete(oid);
    const old = this.pieces.get(oid);
    if (!old) return;
    this.pieces.delete(oid);
    this.chunks.get(old.chunk)?.objects.delete(oid);
    this.dirtyChunks.add(old.chunk);
  }

  private rebuildPiece(oid: number): void {
    const cache = this.cache;
    if (!cache) return;
    const ref = decodeObjectId(oid);
    let piece: RoadPiece;
    let key: string;
    if (ref.kind === 'segment') {
      const g = cache.getSegment(ref.id);
      if (!g) return this.removePiece(oid);
      const neighbors: SegmentNeighbors = {
        start: this.junctionAtEnd(ref.id, 'start'),
        end: this.junctionAtEnd(ref.id, 'end'),
        segment: (id) => cache.getSegment(id),
      };
      piece = buildSegmentPiece(g, this.ground, neighbors, cache.getSegmentPiers(ref.id)?.piers ?? []);
      // 路段归属于中点（按弧长）所在的块
      const pts = g.centerline.points;
      const lens = g.centerline.lengths;
      const half = (lens[lens.length - 1] ?? 0) / 2;
      let i = 0;
      while (i + 1 < pts.length && lens[i + 1]! < half) i++;
      const p = pts[i]!;
      const q = pts[Math.min(i + 1, pts.length - 1)]!;
      key = chunkKey((p.x + q.x) / 2, (p.y + q.y) / 2);
    } else {
      const g = cache.getJunction(ref.id);
      if (!g) return this.removePiece(oid);
      piece = buildJunctionPiece(g, this.ground, cache.getJunctionPiers(ref.id)?.piers ?? []);
      key = chunkKey(g.position.x, g.position.y);
    }
    const old = this.pieces.get(oid);
    if (old && old.chunk !== key) {
      this.chunks.get(old.chunk)?.objects.delete(oid);
      this.dirtyChunks.add(old.chunk);
    }
    this.pieces.set(oid, { chunk: key, piece });
    let chunk = this.chunks.get(key);
    if (!chunk) {
      chunk = { key, objects: new Set(), meshes: { surface: null, structure: null, markings: null, cutout: null, curbShadow: null } };
      this.chunks.set(key, chunk);
    }
    chunk.objects.add(oid);
    this.dirtyChunks.add(key);
  }

  private rebuildChunk(key: string): void {
    const chunk = this.chunks.get(key);
    if (!chunk) return;
    if (chunk.objects.size === 0) {
      for (const l of this.layerList) this.setChunkMesh(chunk, l, null);
      this.chunks.delete(key);
      return;
    }
    // 按 id 排序拼接：同样的路网总是得到同样的顶点顺序
    const ids = [...chunk.objects].sort((a, b) => a - b);
    for (const l of this.layerList) {
      const parts: MeshData[] = [];
      const partIds: number[] = [];
      const source = l === 'curbShadow' ? 'surface' : l;
      for (const oid of ids) {
        const d = this.pieces.get(oid)!.piece[source];
        if (d.count === 0) continue;
        parts.push(d);
        partIds.push(oid);
      }
      if (parts.length === 0) {
        this.setChunkMesh(chunk, l, null);
        continue;
      }
      const m = concatMeshData(parts, partIds);
      if (l === 'curbShadow') {
        this.setChunkMesh(chunk, l, wallShadowGeometry(m));
        continue;
      }
      const geom = new BufferGeometry();
      geom.setAttribute('position', new BufferAttribute(m.position, 3));
      geom.setAttribute('normal', new BufferAttribute(m.normal, 3));
      geom.setAttribute('color', new BufferAttribute(m.color, 3));
      geom.setAttribute('objectId', new BufferAttribute(m.objectId, 1));
      // 路面材质按这份坐标画细节；标线材质不用
      if (l === 'surface' || l === 'structure') geom.setAttribute('aRoad', new BufferAttribute(m.road, 3));
      geom.computeBoundingSphere();
      geom.computeBoundingBox();
      this.setChunkMesh(chunk, l, geom);
    }
  }

  /**
   * 桥墩柱脚的接触阴影：桥墩层给出的每根柱子底部一块，整张地图一个实例化网格。
   * 柱子画在结构网格里（renderOrder 排在阴影之后），柱脚盖住阴影压过来的部分。
   */
  private rebuildPierShadows(): void {
    this.dropPierShadows();
    const cache = this.cache;
    const geometry = this.pierShadowGeometry;
    const material = this.pierShadowMaterial;
    if (!cache || !geometry || !material) return;
    const owners = cache.pierOwners();
    const piers: Pier[] = [];
    for (const id of owners.segments) piers.push(...(cache.getSegmentPiers(id)?.piers ?? []));
    for (const id of owners.nodes) piers.push(...(cache.getJunctionPiers(id)?.piers ?? []));
    if (piers.length === 0) return;
    const mesh = new InstancedMesh(geometry, material, piers.length);
    const matrix = new Matrix4();
    const position = new Vector3();
    let i = 0;
    for (const p of piers) {
      // 柱位：沿桥墩方向的右法向（Pier.columns 的正方向），见 roadPieces.ts 的 addPier
      const perp = { x: p.direction.y, y: -p.direction.x };
      for (const u of p.columns) {
        const x = p.position.x + perp.x * u;
        const y = p.position.y + perp.y * u;
        toThree({ x, y, z: this.ground.heightAt(x, y) }, position);
        mesh.setMatrixAt(i++, matrix.makeTranslation(position.x, position.y, position.z));
      }
    }
    mesh.count = i;
    mesh.name = 'pier-shadows';
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = CONTACT_SHADOW_RENDER_ORDER;
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    this.layers.segments.add(mesh);
    this.pierShadows = mesh;
  }

  private dropPierShadows(): void {
    this.pierShadows?.removeFromParent();
    this.pierShadows?.dispose();
    this.pierShadows = null;
  }

  /** 替换块的某层网格，释放旧 geometry；geom 为 null 时移除。 */
  private setChunkMesh(chunk: Chunk, layer: ChunkLayer, geom: BufferGeometry | null): void {
    const mesh = chunk.meshes[layer];
    if (!geom) {
      if (mesh) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        chunk.meshes[layer] = null;
      }
      return;
    }
    if (mesh) {
      mesh.geometry.dispose();
      mesh.geometry = geom;
      return;
    }
    const m = new Mesh(geom, this.materials[layer]);
    m.name = `roads-${layer}-${chunk.key}`;
    m.matrixAutoUpdate = false;
    m.receiveShadow = true;
    // 只有高架结构投射阴影：地面路面投影到地面上看不见，还会让阴影通道的绘制调用翻倍
    m.castShadow = layer === 'structure' || layer === 'curbShadow';
    if (layer === 'curbShadow') {
      m.receiveShadow = false;
      m.raycast = () => {};
      m.customDepthMaterial = this.curbDepthMaterial ??= createLowCasterDepthMaterial(GRADED_SUN_SHADOW.bias);
    }
    if (layer === 'cutout') {
      m.receiveShadow = false;
      m.renderOrder = -1;
    }
    // 桥墩的接触阴影画在结构之前，柱脚才不会被阴影压过来
    if (layer === 'structure' && this.pierShadowMaterial) m.renderOrder = SHADOWED_BODY_RENDER_ORDER;
    (layer === 'markings' ? this.layers.markings : this.layers.segments).add(m);
    chunk.meshes[layer] = m;
  }
}

/** 路段网格取决于同一节点上其他对象的节点类型。 */
function linksNeighbors(j: JunctionGeometry): boolean {
  return j.kind === 'dual-split' || (j.kind === 'junction' && j.arms.length === 2);
}

function chunkKey(x: number, y: number): string {
  return `${Math.floor(x / CHUNK_SIZE)},${Math.floor(y / CHUNK_SIZE)}`;
}
