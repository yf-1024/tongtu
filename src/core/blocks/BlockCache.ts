import { Emitter, type Unsubscribe } from '../events';
import { nodeHeightAboveGround } from '../ground';
import type { GeometryCache, GeometryChangeEvent } from '../geometry/GeometryCache';
import { pointInPolygon } from '../math/polygon';
import type { Vec2 } from '../math/types';
import type { NodeId, SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';
import { type BlockSource, type Face, faceBoundary, faceCenterPoly, faceRing, heCode, heSegment, traceFace } from './faces';
import { boundsContainPoint, ringInsideRing } from './ring';
import { type Block, type BlockBoundaryEdge, type BlockChangeEvent, type BlockEvents, GROUND_MAX_HEIGHT, MIN_BLOCK_AREA, MIN_BLOCK_WIDTH } from './types';

/**
 * 街坊缓存：订阅几何缓存的变更事件，维护地面道路平面图的全部面，并由此得到街坊。
 *
 * 增量更新：一个面的拓扑只取决于它经过的节点处的臂（下一条半边），红线只取决于它经过的路段和节点的几何。
 * 所以只有经过"几何变了的路段 / 节点"的面需要重新追踪，其余面原样保留。
 * 孤岛归属（哪个面是哪个街坊的洞）每次全局重算：它只需遍历各连通分量的外侧面，代价很小。
 * 面和街坊都是追踪结果的纯函数，所以增量结果与全量重算逐字段相同。
 */
export class BlockCache {
  readonly events = new Emitter<BlockEvents>();

  /** 参与围合的路段 → 两端节点（路段被删除后靠它找到受影响的节点）。 */
  private readonly ground = new Map<SegmentId, readonly [NodeId, NodeId]>();
  private readonly heFace = new Map<number, Face>();
  private readonly nodeFaces = new Map<NodeId, Set<Face>>();
  private readonly faceByKey = new Map<string, Face>();
  /** 有界面的 key → 属于它的洞（孤岛分量的外侧面），按 key 排序。 */
  private holes = new Map<string, Face[]>();
  private readonly blockMap = new Map<string, Block>();
  private sorted: Block[] | null = null;
  private readonly src: BlockSource;
  private readonly unsubscribe: Unsubscribe;

  constructor(
    private readonly network: NetworkView,
    private readonly geometry: GeometryCache,
  ) {
    this.src = {
      network,
      getSegmentGeometry: (id) => geometry.getSegment(id),
      getJunction: (id) => geometry.getJunction(id),
      isGround: (id) => this.ground.has(id),
    };
    this.unsubscribe = geometry.events.on('change', (e) => this.onGeometryChange(e));
    this.rebuildAll(false);
  }

  dispose(): void {
    this.unsubscribe();
    this.events.clear();
  }

  /** 全部街坊，按 key 升序。 */
  blocks(): readonly Block[] {
    if (!this.sorted) this.sorted = [...this.blockMap.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return this.sorted;
  }

  getBlock(key: string): Block | undefined {
    return this.blockMap.get(key);
  }

  get size(): number {
    return this.blockMap.size;
  }

  /** 点所在的街坊（在外轮廓内、不在洞内）；点在道路上或街坊外时返回 undefined。 */
  blockAt(p: Vec2): Block | undefined {
    for (const b of this.blocks()) {
      if (!boundsContainPoint(b.bounds, p)) continue;
      if (!pointInPolygon(p, b.polygon)) continue;
      if (b.holes.some((h) => pointInPolygon(p, h))) continue;
      return b;
    }
    return undefined;
  }

  /** 丢弃全部缓存重新计算；emit = true 时按与旧结果的差异发出变更事件。 */
  rebuildAll(emit = true): void {
    const before = new Map(this.blockMap);
    this.ground.clear();
    this.heFace.clear();
    this.nodeFaces.clear();
    this.faceByKey.clear();
    this.holes = new Map();
    this.blockMap.clear();
    this.sorted = null;
    for (const sid of this.geometry.segmentIds()) this.updateMembership(sid);
    const seeds: number[] = [];
    for (const sid of [...this.ground.keys()].sort((a, b) => a - b)) seeds.push(heCode(sid, false), heCode(sid, true));
    this.traceFrom(seeds);
    this.holes = this.assignHoles();
    for (const f of this.faceByKey.values()) {
      if (!f.bounded) continue;
      const b = this.makeBlock(f);
      if (b) this.blockMap.set(f.key, b);
    }
    if (emit) {
      const keys = new Set([...before.keys(), ...this.blockMap.keys()]);
      const event = this.diff(keys, before);
      if (event) this.events.emit('change', event);
    }
  }

  // ---------- 增量更新 ----------

  private onGeometryChange(e: GeometryChangeEvent): void {
    const dirtySegs = new Set<SegmentId>([...e.segments.updated, ...e.segments.removed]);
    const dirtyNodes = new Set<NodeId>([...e.nodes.updated, ...e.nodes.removed]);

    // 1. 经过脏路段的面（按旧的归属查）
    const invalid = new Set<Face>();
    for (const sid of dirtySegs) {
      for (const code of [heCode(sid, false), heCode(sid, true)]) {
        const f = this.heFace.get(code);
        if (f) invalid.add(f);
      }
    }
    // 2. 更新路段归属；归属变化影响两端节点处的"下一条半边"，新旧端点都算脏节点
    for (const sid of dirtySegs) {
      const old = this.ground.get(sid);
      if (old) dirtyNodes.add(old[0]).add(old[1]);
      this.updateMembership(sid);
      const now = this.ground.get(sid);
      if (now) dirtyNodes.add(now[0]).add(now[1]);
    }
    // 3. 经过脏节点的面
    for (const nid of dirtyNodes) {
      const fs = this.nodeFaces.get(nid);
      if (fs) for (const f of fs) invalid.add(f);
    }
    if (invalid.size === 0 && dirtySegs.size === 0) return;

    for (const f of invalid) this.removeFace(f);

    // 4. 重新追踪：失效面上的半边、脏路段、脏节点上的全部地面路段
    const seeds = new Set<number>();
    for (const f of invalid) for (const c of f.codes) seeds.add(c);
    for (const sid of dirtySegs) seeds.add(heCode(sid, false)).add(heCode(sid, true));
    for (const nid of dirtyNodes) {
      const j = this.geometry.getJunction(nid);
      if (!j) continue;
      for (const a of j.arms) seeds.add(heCode(a.segmentId, false)).add(heCode(a.segmentId, true));
    }
    const added = this.traceFrom([...seeds].sort((a, b) => a - b));

    // 5. 孤岛归属全局重算，找出洞列表变了的有界面
    const oldHoles = this.holes;
    this.holes = this.assignHoles();
    const affected = new Set<string>();
    for (const f of invalid) if (f.bounded) affected.add(f.key);
    for (const f of added) if (f.bounded) affected.add(f.key);
    for (const key of new Set([...oldHoles.keys(), ...this.holes.keys()])) {
      if (!sameFaces(oldHoles.get(key), this.holes.get(key))) affected.add(key);
    }

    // 6. 重建受影响的街坊并比较
    const before = new Map<string, Block>();
    for (const key of affected) {
      const old = this.blockMap.get(key);
      if (old) before.set(key, old);
      this.blockMap.delete(key);
      const f = this.faceByKey.get(key);
      const b = f && f.bounded ? this.makeBlock(f) : undefined;
      // 内容没变时沿用旧对象，持有引用的一方看到的对象保持不变
      if (b) this.blockMap.set(key, old && sameBlock(old, b) ? old : b);
    }
    const event = this.diff(affected, before);
    if (event) this.events.emit('change', event);
  }

  private updateMembership(sid: SegmentId): void {
    const seg = this.network.getSegment(sid);
    const ok =
      seg !== undefined &&
      this.geometry.getSegment(sid) !== undefined &&
      this.isGroundNode(seg.start) &&
      this.isGroundNode(seg.end);
    if (ok) this.ground.set(sid, [seg.start, seg.end]);
    else this.ground.delete(sid);
  }

  private isGroundNode(nid: NodeId): boolean {
    const n = this.network.getNode(nid);
    return n !== undefined && Math.abs(nodeHeightAboveGround(this.network, n)) <= GROUND_MAX_HEIGHT && this.geometry.getJunction(nid) !== undefined;
  }

  private traceFrom(seeds: readonly number[]): Face[] {
    const out: Face[] = [];
    const maxSteps = 2 * this.ground.size + 1;
    for (const code of seeds) {
      if (!this.ground.has(heSegment(code)) || this.heFace.has(code)) continue;
      const f = traceFace(this.src, code, maxSteps);
      this.addFace(f);
      out.push(f);
    }
    return out;
  }

  private addFace(f: Face): void {
    for (const c of f.codes) this.heFace.set(c, f);
    for (const n of f.nodes) {
      let s = this.nodeFaces.get(n);
      if (!s) {
        s = new Set();
        this.nodeFaces.set(n, s);
      }
      s.add(f);
    }
    this.faceByKey.set(f.key, f);
  }

  private removeFace(f: Face): void {
    for (const c of f.codes) if (this.heFace.get(c) === f) this.heFace.delete(c);
    for (const n of f.nodes) {
      const s = this.nodeFaces.get(n);
      if (!s) continue;
      s.delete(f);
      if (s.size === 0) this.nodeFaces.delete(n);
    }
    if (this.faceByKey.get(f.key) === f) this.faceByKey.delete(f.key);
  }

  // ---------- 孤岛 ----------

  /**
   * 每个连通分量的外侧面属于包含它的最小有界面（中心线多边形）。
   * 用分量的一个节点做代表点：同一分量的有界面不可能把自己的节点包在内部（会经过它），
   * 所以排除经过该节点的面后，包含代表点的面都来自别的分量，彼此嵌套，取面积最小的就是直接的父面。
   */
  private assignHoles(): Map<string, Face[]> {
    const bounded: Face[] = [];
    const outer: Face[] = [];
    for (const f of this.faceByKey.values()) (f.bounded ? bounded : outer).push(f);
    const out = new Map<string, Face[]>();
    if (bounded.length === 0) return out;
    for (const o of outer) {
      const rep = o.nodes[0]!;
      const p = this.network.getNode(rep)!.position;
      let best: Face | null = null;
      for (const f of bounded) {
        if (!boundsContainPoint(f.centerBounds!, p)) continue;
        if (best && (f.centerArea > best.centerArea || (f.centerArea === best.centerArea && f.key > best.key))) continue;
        if (f.nodes.includes(rep) || !pointInPolygon(p, faceCenterPoly(this.src, f))) continue;
        best = f;
      }
      if (!best) continue;
      let list = out.get(best.key);
      if (!list) {
        list = [];
        out.set(best.key, list);
      }
      list.push(o);
    }
    for (const list of out.values()) list.sort((a, b) => (a.key < b.key ? -1 : 1));
    return out;
  }

  // ---------- 街坊 ----------

  private makeBlock(face: Face): Block | undefined {
    const ring = faceRing(this.src, face);
    if (!ring) return undefined;
    const holes: Vec2[][] = [];
    const holeBoundaries: BlockBoundaryEdge[][] = [];
    const holeKeys: string[] = [];
    let area = ring.area;
    // 平均宽度把与外轮廓相接的孤岛也扣掉：双幅路自成环时，内侧一幅的外缘与外侧一幅的内缘贴合，两幅之间的面只剩一条细环
    let thinArea = ring.area;
    let perimeter = ringPerimeter(ring.points);
    for (const h of this.holes.get(face.key) ?? []) {
      const hr = faceRing(this.src, h);
      if (!hr) continue;
      thinArea += hr.area;
      perimeter += ringPerimeter(hr.points);
      // 孤岛的红线与街坊红线相交（删路留下的退化路口附近、双幅路两幅贴合处）时不当作洞，保证洞总在外轮廓之内
      if (!ringInsideRing(hr.points, hr.bounds, ring.points, ring.bounds)) continue;
      holes.push(hr.points);
      holeBoundaries.push(faceBoundary(h));
      holeKeys.push(h.key);
      area += hr.area;
    }
    if (2 * thinArea < MIN_BLOCK_WIDTH * perimeter) return undefined;
    if (area < MIN_BLOCK_AREA) return undefined;
    const n = face.nodes.length;
    const corners: NodeId[] = [];
    const seen = new Set<NodeId>();
    for (let i = 0; i < n; i++) {
      const nid = face.nodes[(i - 1 + n) % n]!;
      if (seen.has(nid)) continue;
      seen.add(nid);
      if (this.geometry.getJunction(nid)?.kind === 'junction') corners.push(nid);
    }
    return {
      key: face.key,
      polygon: ring.points,
      holes,
      holeBoundaries,
      holeKeys,
      area,
      boundary: faceBoundary(face),
      corners,
      bounds: ring.bounds,
    };
  }

  /** 比较 keys 中每个街坊的新旧状态，生成事件；没有任何变化时返回 null。 */
  private diff(keys: Iterable<string>, before: ReadonlyMap<string, Block>): BlockChangeEvent | null {
    const added: string[] = [];
    const removed: string[] = [];
    const changed: string[] = [];
    for (const key of keys) {
      const a = before.get(key);
      const b = this.blockMap.get(key);
      if (a && !b) removed.push(key);
      else if (!a && b) added.push(key);
      else if (a && b && !sameBlock(a, b)) changed.push(key);
    }
    if (added.length + removed.length + changed.length === 0) return null;
    this.sorted = null;
    const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
    return { added: added.sort(cmp), removed: removed.sort(cmp), changed: changed.sort(cmp) };
  }
}

/** 全量识别（不订阅事件）：测试和一次性计算用。 */
export function computeBlocks(network: NetworkView, geometry: GeometryCache): readonly Block[] {
  const cache = new BlockCache(network, geometry);
  const out = cache.blocks();
  cache.dispose();
  return out;
}

function ringPerimeter(pts: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    sum += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return sum;
}

function sameFaces(a: readonly Face[] | undefined, b: readonly Face[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((f, i) => f === y[i]);
}

function sameRing(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i]!.x !== b[i]!.x || a[i]!.y !== b[i]!.y) return false;
  return true;
}

function sameBlock(a: Block, b: Block): boolean {
  if (a.area !== b.area || !sameRing(a.polygon, b.polygon) || a.holes.length !== b.holes.length) return false;
  if (a.holes.some((h, i) => !sameRing(h, b.holes[i]!))) return false;
  if (a.holeKeys.join('|') !== b.holeKeys.join('|')) return false;
  if (a.corners.join(',') !== b.corners.join(',')) return false;
  if (!sameEdges(a.boundary, b.boundary)) return false;
  return a.holeBoundaries.every((h, i) => sameEdges(h, b.holeBoundaries[i]!));
}

function sameEdges(a: readonly BlockBoundaryEdge[], b: readonly BlockBoundaryEdge[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.segmentId !== y.segmentId || x.side !== y.side || x.from !== y.from || x.to !== y.to) return false;
  }
  return true;
}
