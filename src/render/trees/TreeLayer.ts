import { type BufferGeometry, Group, InstancedMesh, MeshLambertMaterial, Matrix4, Quaternion, Vector3, Color } from 'three';
import type { GeometryCache } from '../../core/geometry/GeometryCache';
import type { Ground } from '../../core/ground';
import { MAP_HALF_SIZE } from '../../core/mapBounds';
import type { NodeId, SegmentId } from '../../core/network/types';
import type { XrayView } from '../xray';
import { elevationToThreeY, toThreeXY } from '../coords';
import { treeFar, treeMid, treeNear } from './treeModel';
import { RoadClearance, addJunctionFootprint, addSegmentFootprint, treesIn } from './treePlan';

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

interface Tile {
  readonly tx: number;
  readonly ty: number;
  readonly center: Vector3;
  mesh: InstancedMesh | null;
  keepCount: number;
  total: number;
  dirty: boolean;
  lod: number;
}

const segmentOwner = (id: SegmentId): number => id;
const junctionOwner = (id: NodeId): number => -(id + 1);

/**
 * 树木：按 512 m 分块，每块一个 InstancedMesh，按到相机的距离换模型。
 * 位置只由哈希和路网占地决定，不进存档；道路变化时只重建被影响的块。
 */
export class TreeLayer {
  readonly root = new Group();
  private readonly clearance = new RoadClearance();
  private readonly tiles = new Map<string, Tile>();
  private readonly geometries: BufferGeometry[] = [treeNear(), treeMid(), treeFar()];
  private readonly material = new MeshLambertMaterial({ vertexColors: true, flatShading: true });
  private readonly ownerBounds = new Map<number, [number, number, number, number]>();
  private cache: GeometryCache | null = null;
  private ground: Ground | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    parent: Group,
    private readonly xray: XrayView,
    private readonly enabled: boolean,
  ) {
    this.root.name = 'trees';
    parent.add(this.root);
  }

  attach(cache: GeometryCache, ground: Ground): void {
    if (!this.enabled) return;
    this.unsubscribe?.();
    this.clearTiles();
    this.clearance.clear();
    this.ownerBounds.clear();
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
          if (tile.mesh) tile.mesh.visible = false;
          continue;
        }
        if (tile.dirty) candidates.push({ tile, d });
        else this.setLod(tile, d);
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    for (const { tile, d } of candidates.slice(0, BUILD_PER_FRAME)) {
      this.build(tile);
      this.setLod(tile, d);
    }
  }

  dispose(): void {
    this.unsubscribe?.();
    this.clearTiles();
    for (const g of this.geometries) g.dispose();
    this.material.dispose();
    this.root.removeFromParent();
  }

  private tile(tx: number, ty: number): Tile {
    const key = `${tx},${ty}`;
    let t = this.tiles.get(key);
    if (!t) {
      // 块中心（Three.js 坐标）：只用来算到相机的距离
      const center = new Vector3();
      toThreeXY({ x: (tx + 0.5) * TILE, y: (ty + 0.5) * TILE }, 0, center);
      t = { tx, ty, center, mesh: null, keepCount: 0, total: 0, dirty: true, lod: -1 };
      this.tiles.set(key, t);
    }
    return t;
  }

  private setLod(tile: Tile, d: number): void {
    const mesh = tile.mesh;
    if (!mesh) return;
    mesh.visible = true;
    const lod = d <= NEAR_RANGE ? 0 : d <= MID_RANGE ? 1 : 2;
    if (lod === tile.lod) return;
    tile.lod = lod;
    mesh.geometry = this.geometries[lod]!;
    mesh.count = lod === 2 ? tile.keepCount : tile.total;
    mesh.castShadow = lod === 0;
  }

  private release(tile: Tile): void {
    if (!tile.mesh) return;
    tile.mesh.removeFromParent();
    tile.mesh.dispose();
    tile.mesh = null;
    tile.dirty = true;
  }

  private build(tile: Tile): void {
    const ground = this.ground!;
    const trees = treesIn(tile.tx * TILE, tile.ty * TILE, (tile.tx + 1) * TILE, (tile.ty + 1) * TILE, ground, this.clearance);
    tile.dirty = false;
    tile.lod = -1;
    tile.total = trees.length;
    tile.keepCount = trees.filter((t) => t.keepFar).length;
    tile.mesh?.removeFromParent();
    tile.mesh?.dispose();
    tile.mesh = null;
    if (trees.length === 0) return;
    const mesh = new InstancedMesh(this.geometries[0], this.material, trees.length);
    const matrix = new Matrix4();
    const position = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    const up = new Vector3(0, 1, 0);
    const color = new Color();
    trees.forEach((t, i) => {
      toThreeXY({ x: t.x, y: t.y }, elevationToThreeY(t.z), position);
      rotation.setFromAxisAngle(up, t.yaw);
      scale.set(t.scale, t.scale, t.scale);
      mesh.setMatrixAt(i, matrix.compose(position, rotation, scale));
      mesh.setColorAt(i, color.setScalar(t.tint));
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    this.root.add(mesh);
    tile.mesh = mesh;
  }

  private markDirty(b: [number, number, number, number]): void {
    const r = 35;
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
  }

  private refreshJunction(id: NodeId): void {
    const g = this.cache!.getJunction(id);
    this.replace(junctionOwner(id), (add) => {
      if (g) addJunctionFootprint(g, this.ground!, add);
    });
  }

  private clearTiles(): void {
    for (const t of this.tiles.values()) {
      t.mesh?.removeFromParent();
      t.mesh?.dispose();
    }
    this.tiles.clear();
  }
}
