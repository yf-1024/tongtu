import { type BufferGeometry, Group, InstancedMesh, type MeshLambertMaterial, type MeshBasicMaterial, Matrix4, Quaternion, Vector3, Color } from 'three';
import type { GeometryCache } from '../../core/geometry/GeometryCache';
import type { Ground } from '../../core/ground';
import { MAP_HALF_SIZE } from '../../core/mapBounds';
import type { NodeId, SegmentId } from '../../core/network/types';
import type { XrayView } from '../xray';
import {
  CONTACT_SHADOW_FADE_END,
  CONTACT_SHADOW_RENDER_ORDER,
  SHADOWED_BODY_RENDER_ORDER,
  contactShadowsOn,
  createContactShadowGeometry,
  createContactShadowMaterial,
} from '../contactShadow';
import { elevationToThreeY, toThreeXY } from '../coords';
import { instanceColorOf } from './treeColor';
import { createTreeMaterial } from './treeMaterial';
import { shrubModel, streetFar, streetMid, streetNear, treeFar, treeMid, treeNear } from './treeModel';
import { streetPlantingFor } from './streetTreePlan';
import { type Tree, RoadClearance, addJunctionFootprint, addSegmentFootprint, treesIn } from './treePlan';

/** URL 参数 ?trees=off 关闭树木；默认开启。 */
export function parseTreesOn(search: string): boolean {
  return new URLSearchParams(search).get('trees') !== 'off';
}

const TILE = 512;
/** 树铺到地图边界外这么远（米），相机目标点可以超出边界。 */
const OUTSIDE = 500;
const TILE_RANGE = Math.ceil((MAP_HALF_SIZE + OUTSIDE) / TILE);
/** 到相机超过这个距离（米）的块不建、不画。 */
const DRAW_RANGE = 4200;
/** 精度分界：到块中心的距离（米）。 */
/** 超过这个距离（米）的块释放网格，回到相机附近时再建。 */
const FREE_RANGE = DRAW_RANGE * 1.25;
const NEAR_RANGE = 800;
const MID_RANGE = 2000;
/** 每帧最多建几块。 */
const BUILD_PER_FRAME = 3;
/** 灌木层在 layers / geometries 里的下标。 */
const SHRUB_LAYER = 2;
/** 树的接触阴影外沿的半长、半宽（米，按树实例缩放放大）。树干根部只有半米，阴影伸出去一点才看得见。 */
const TREE_SHADOW_LENGTH = 1.15;
const TREE_SHADOW_WIDTH = 0.8;
/** 灌木的接触阴影相对树实例缩放的系数：灌木只有一米上下，阴影跟着小。 */
const SHRUB_SHADOW_SCALE = 0.62;

/** 灌木只有一档模型，三档共用同一份几何体。 */
function shrubGeometries(): BufferGeometry[] {
  const g = shrubModel();
  return [g, g, g];
}

interface TileMesh {
  mesh: InstancedMesh | null;
  keepCount: number;
  total: number;
}

interface Tile {
  readonly tx: number;
  readonly ty: number;
  readonly center: Vector3;
  /** 散布的树、行道树、灌木各一个网格。 */
  readonly layers: [TileMesh, TileMesh, TileMesh];
  /** 这一块里所有树、灌木的接触阴影（一个实例化网格），只在近处精度画。 */
  shadowMesh: InstancedMesh | null;
  dirty: boolean;
  lod: number;
}

const segmentOwner = (id: SegmentId): number => id;
const junctionOwner = (id: NodeId): number => -(id + 1);
/** 接触阴影的实例只平移、缩放，不旋转。 */
const IDENTITY = new Quaternion();

/**
 * 树木：按 512 m 分块，每块一个 InstancedMesh，按到相机的距离换模型。
 * 位置只由哈希和路网占地决定，不进存档；道路变化时只重建被影响的块。
 */
export class TreeLayer {
  readonly root = new Group();
  private readonly clearance = new RoadClearance();
  private readonly tiles = new Map<string, Tile>();
  private readonly geometries: BufferGeometry[][] = [
    [treeNear(), treeMid(), treeFar()],
    [streetNear(), streetMid(), streetFar()],
    shrubGeometries(),
  ];
  /** 每条路段的行道树、灌木及其范围（minX, minY, maxX, maxY）。 */
  private readonly street = new Map<number, { trees: Tree[]; shrubs: Tree[]; bounds: [number, number, number, number] }>();
  private readonly material: MeshLambertMaterial;
  /** 每帧推进风动的时间；?look=off 时是空操作。 */
  private readonly setWindTime: (seconds: number) => void;
  /** 接触阴影的几何、材质（?look=off 时为 null，不建）。 */
  private readonly shadowGeometry: BufferGeometry | null = contactShadowsOn()
    ? createContactShadowGeometry(TREE_SHADOW_LENGTH, TREE_SHADOW_WIDTH)
    : null;
  private readonly shadowMaterial: MeshBasicMaterial | null = contactShadowsOn() ? createContactShadowMaterial() : null;
  private readonly ownerBounds = new Map<number, [number, number, number, number]>();
  private cache: GeometryCache | null = null;
  private ground: Ground | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    parent: Group,
    private readonly xray: XrayView,
    private readonly enabled: boolean,
    graded: boolean,
  ) {
    // 字段初始化时还读不到构造参数的属性，材质在构造函数体里建
    const { material, setTime } = createTreeMaterial(graded);
    this.material = material;
    this.setWindTime = setTime;
    this.root.name = 'trees';
    parent.add(this.root);
  }

  attach(cache: GeometryCache, ground: Ground): void {
    if (!this.enabled) return;
    this.unsubscribe?.();
    this.clearTiles();
    this.clearance.clear();
    this.ownerBounds.clear();
    this.street.clear();
    this.cache = cache;
    this.ground = ground;
    this.unsubscribe = cache.events.on('change', (e) => {
      for (const id of [...e.segments.updated, ...e.segments.removed]) this.refreshSegment(id);
      for (const id of [...e.nodes.updated, ...e.nodes.removed]) this.refreshJunction(id);
    });
    for (const id of cache.segmentIds()) this.refreshSegment(id);
    for (const id of cache.nodeIds()) this.refreshJunction(id);
  }

  /** 每帧在相机更新后调用：建块（有预算）、换精度、隐藏过远的块。 */
  update(cameraPosition: Vector3): void {
    if (!this.enabled || !this.ground) return;
    this.setWindTime(performance.now() * 0.001);
    this.root.visible = !this.xray.active;
    if (!this.root.visible) return;
    const candidates: { tile: Tile; d: number }[] = [];
    for (let ty = -TILE_RANGE; ty < TILE_RANGE; ty++) {
      for (let tx = -TILE_RANGE; tx < TILE_RANGE; tx++) {
        const tile = this.tile(tx, ty);
        const d = Math.hypot(tile.center.x - cameraPosition.x, tile.center.z - cameraPosition.z);
        if (d > FREE_RANGE) {
          this.release(tile);
          continue;
        }
        if (d > DRAW_RANGE) {
          for (const layer of tile.layers) if (layer.mesh) layer.mesh.visible = false;
          continue;
        }
        if (tile.dirty) candidates.push({ tile, d });
        else this.setLod(tile, d, cameraPosition);
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    for (const { tile, d } of candidates.slice(0, BUILD_PER_FRAME)) {
      this.build(tile);
      this.setLod(tile, d, cameraPosition);
    }
  }

  dispose(): void {
    this.unsubscribe?.();
    this.clearTiles();
    for (const set of this.geometries) for (const g of set) g.dispose();
    this.material.dispose();
    this.shadowGeometry?.dispose();
    this.shadowMaterial?.dispose();
    this.root.removeFromParent();
  }

  private tile(tx: number, ty: number): Tile {
    const key = `${tx},${ty}`;
    let t = this.tiles.get(key);
    if (!t) {
      // 块中心（Three.js 坐标）：只用来算到相机的距离
      const center = new Vector3();
      toThreeXY({ x: (tx + 0.5) * TILE, y: (ty + 0.5) * TILE }, 0, center);
      t = { tx, ty, center, layers: [{ mesh: null, keepCount: 0, total: 0 }, { mesh: null, keepCount: 0, total: 0 }, { mesh: null, keepCount: 0, total: 0 }], shadowMesh: null, dirty: true, lod: -1 };
      this.tiles.set(key, t);
    }
    return t;
  }

  private setLod(tile: Tile, d: number, cameraPosition: Vector3): void {
    const lod = d <= NEAR_RANGE ? 0 : d <= MID_RANGE ? 1 : 2;
    const shadow = tile.shadowMesh;
    if (shadow?.boundingSphere) {
      // 整块的阴影都在淡出距离以外时整块不画：包围球外的阴影一定完全透明，隐藏的那一帧看不到跳变
      const sphere = shadow.boundingSphere;
      shadow.visible = lod === 0 && cameraPosition.distanceTo(sphere.center) - sphere.radius <= CONTACT_SHADOW_FADE_END;
    }
    tile.layers.forEach((layer, kind) => {
      const mesh = layer.mesh;
      if (!mesh) return;
      // 灌木太小，只在近处画
      mesh.visible = kind !== SHRUB_LAYER || lod === 0;
      if (lod === tile.lod) return;
      mesh.geometry = this.geometries[kind]![lod]!;
      mesh.count = lod === 2 ? layer.keepCount : layer.total;
      mesh.castShadow = kind !== SHRUB_LAYER && lod === 0;
    });
    tile.lod = lod;
  }

  private release(tile: Tile): void {
    for (const layer of tile.layers) this.dropMesh(layer);
    this.dropShadow(tile);
    tile.dirty = true;
  }

  private dropShadow(tile: Tile): void {
    tile.shadowMesh?.removeFromParent();
    tile.shadowMesh?.dispose();
    tile.shadowMesh = null;
  }

  private dropMesh(layer: TileMesh): void {
    layer.mesh?.removeFromParent();
    layer.mesh?.dispose();
    layer.mesh = null;
  }

  private build(tile: Tile): void {
    const ground = this.ground!;
    const x0 = tile.tx * TILE;
    const y0 = tile.ty * TILE;
    const x1 = x0 + TILE;
    const y1 = y0 + TILE;
    const scatter = treesIn(x0, y0, x1, y1, ground, this.clearance);
    const street: Tree[] = [];
    const shrubs: Tree[] = [];
    const inTile = (t: Tree): boolean => t.x >= x0 && t.x < x1 && t.y >= y0 && t.y < y1;
    for (const { trees, shrubs: low, bounds } of this.street.values()) {
      if (bounds[0] >= x1 || bounds[2] < x0 || bounds[1] >= y1 || bounds[3] < y0) continue;
      for (const t of trees) if (inTile(t)) street.push(t);
      for (const t of low) if (inTile(t)) shrubs.push(t);
    }
    // 保留的树排在前面：远处精度只画前 keepCount 棵
    street.sort((a, b) => Number(b.keepFar) - Number(a.keepFar));
    tile.dirty = false;
    tile.lod = -1;
    this.fill(tile.layers[0], scatter, 0);
    this.fill(tile.layers[1], street, 1);
    this.fill(tile.layers[2], shrubs, 2);
    this.fillShadows(tile, scatter, street, shrubs);
  }

  /** 一块里所有树、灌木的接触阴影，合成一个实例化网格：实例矩阵只平移、按树的缩放放大，不旋转（阴影方向烘在几何里）。 */
  private fillShadows(tile: Tile, scatter: readonly Tree[], street: readonly Tree[], shrubs: readonly Tree[]): void {
    this.dropShadow(tile);
    const geometry = this.shadowGeometry;
    const material = this.shadowMaterial;
    const total = scatter.length + street.length + shrubs.length;
    if (!geometry || !material || total === 0) return;
    const mesh = new InstancedMesh(geometry, material, total);
    const matrix = new Matrix4();
    const position = new Vector3();
    const scale = new Vector3();
    let i = 0;
    for (const [trees, factor] of [
      [scatter, 1],
      [street, 1],
      [shrubs, SHRUB_SHADOW_SCALE],
    ] as const) {
      for (const t of trees) {
        toThreeXY({ x: t.x, y: t.y }, elevationToThreeY(t.z), position);
        const s = t.scale * factor;
        scale.set(s, s, s);
        mesh.setMatrixAt(i++, matrix.compose(position, IDENTITY, scale));
      }
    }
    mesh.name = 'tree-shadows';
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = CONTACT_SHADOW_RENDER_ORDER;
    mesh.frustumCulled = false;
    mesh.raycast = () => {};
    mesh.visible = tile.lod === 0;
    mesh.computeBoundingSphere();
    this.root.add(mesh);
    tile.shadowMesh = mesh;
  }

  private fill(layer: TileMesh, trees: readonly Tree[], kind: number): void {
    layer.total = trees.length;
    layer.keepCount = trees.filter((t) => t.keepFar).length;
    this.dropMesh(layer);
    if (trees.length === 0) return;
    const mesh = new InstancedMesh(this.geometries[kind]![0], this.material, trees.length);
    const matrix = new Matrix4();
    const position = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    const up = new Vector3(0, 1, 0);
    const color = new Color();
    trees.forEach((t, i) => {
      toThreeXY({ x: t.x, y: t.y }, elevationToThreeY(t.z), position);
      rotation.setFromAxisAngle(up, t.yaw);
      // 高矮和胖瘦分开：同一个模型靠实例缩放也能长成不同的树
      scale.set(t.scale * t.stretch, t.scale, t.scale * t.stretch);
      mesh.setMatrixAt(i, matrix.compose(position, rotation, scale));
      const [r, g, b] = instanceColorOf(t.tint, t.hue);
      mesh.setColorAt(i, color.setRGB(r, g, b));
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.receiveShadow = true;
    // 画在接触阴影之后：树干底部的形状盖住阴影压过来的部分
    if (this.shadowGeometry) mesh.renderOrder = SHADOWED_BODY_RENDER_ORDER;
    mesh.computeBoundingSphere();
    this.root.add(mesh);
    layer.mesh = mesh;
  }

  private markDirty(b: [number, number, number, number]): void {
    this.markBox(b, 35);
  }

  private markBox(b: [number, number, number, number], r: number): void {
    const tx0 = Math.floor((b[0] - r) / TILE);
    const tx1 = Math.floor((b[2] + r) / TILE);
    const ty0 = Math.floor((b[1] - r) / TILE);
    const ty1 = Math.floor((b[3] + r) / TILE);
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) this.tile(tx, ty).dirty = true;
  }

  private replace(owner: number, fill: (add: (x: number, y: number, r: number) => void) => void): void {
    const old = this.ownerBounds.get(owner);
    if (old) this.markDirty(old);
    this.clearance.remove(owner);
    this.ownerBounds.delete(owner);
    const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    fill((x, y, r) => {
      this.clearance.add(owner, x, y, r);
      b[0] = Math.min(b[0], x - r);
      b[1] = Math.min(b[1], y - r);
      b[2] = Math.max(b[2], x + r);
      b[3] = Math.max(b[3], y + r);
    });
    if (b[0] <= b[2]) {
      this.ownerBounds.set(owner, b);
      this.markDirty(b);
    }
  }

  private refreshSegment(id: SegmentId): void {
    const g = this.cache!.getSegment(id);
    this.replace(segmentOwner(id), (add) => {
      if (g) addSegmentFootprint(g, this.ground!, add);
    });
    const old = this.street.get(id);
    if (old) this.markBox(old.bounds, 1);
    const { trees, shrubs } = g ? streetPlantingFor(g, this.ground!) : { trees: [], shrubs: [] };
    if (trees.length + shrubs.length === 0) {
      this.street.delete(id);
      return;
    }
    const bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const t of [...trees, ...shrubs]) {
      bounds[0] = Math.min(bounds[0], t.x);
      bounds[1] = Math.min(bounds[1], t.y);
      bounds[2] = Math.max(bounds[2], t.x);
      bounds[3] = Math.max(bounds[3], t.y);
    }
    this.street.set(id, { trees, shrubs, bounds });
    this.markBox(bounds, 1);
  }

  private refreshJunction(id: NodeId): void {
    const g = this.cache!.getJunction(id);
    this.replace(junctionOwner(id), (add) => {
      if (g) addJunctionFootprint(g, this.ground!, add);
    });
  }

  private clearTiles(): void {
    for (const t of this.tiles.values()) {
      for (const layer of t.layers) this.dropMesh(layer);
      this.dropShadow(t);
    }
    this.tiles.clear();
  }
}
