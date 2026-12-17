import type { BlockCache } from '../blocks/BlockCache';
import { boundsContainPoint } from '../blocks/ring';
import type { Block } from '../blocks/types';
import { type Changeset, emptyChangeset, withParcelChanges } from '../commands/Changeset';
import type { Unsubscribe } from '../events';
import { pointInPolygon } from '../math/polygon';
import type { Vec2 } from '../math/types';
import type { RoadNetwork } from '../network/RoadNetwork';
import type { SegmentId } from '../network/types';
import { cloneMarker } from './ParcelStore';
import { type SplitResult, splitRegion } from './splitBlock';
import type { Parcel, ParcelMarker, SplitLine } from './types';

interface Entry {
  readonly block: Block;
  readonly revision: number;
  readonly result: SplitResult;
  readonly parcels: readonly Parcel[];
}

/** 拆路前记下的一条边界路段：两侧街坊里各一个点，和它的中线。 */
interface MergeCandidate {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly points: readonly Vec2[];
}

/**
 * 地块缓存：按街坊和切分线算出地块，按需计算、按街坊缓存（街坊对象或切分线变了才重算）。
 * 也负责路网修改带出的地块修改（execute）：拆路合并街坊时补切分线，地块切开时复制标记点。
 */
export class ParcelCache {
  private readonly entries = new Map<string, Entry>();
  private readonly unsubscribe: Unsubscribe;

  constructor(
    readonly network: RoadNetwork,
    readonly blocks: BlockCache,
  ) {
    this.unsubscribe = blocks.events.on('change', (e) => {
      for (const key of [...e.removed, ...e.changed]) this.entries.delete(key);
    });
  }

  dispose(): void {
    this.unsubscribe();
  }

  /** 街坊里的地块，按包围盒左下角排序。 */
  parcelsOf(block: Block): readonly Parcel[] {
    return this.entry(block).parcels;
  }

  /** 街坊里起作用的切分线段（两侧是不同地块），画地块边界用。 */
  cutsOf(block: Block): readonly (readonly [Vec2, Vec2])[] {
    return this.entry(block).result.cuts;
  }

  /** 全部地块：街坊按 key 升序，街坊内按序号。 */
  all(): Parcel[] {
    const out: Parcel[] = [];
    for (const b of this.blocks.blocks()) out.push(...this.parcelsOf(b));
    return out;
  }

  /** 点所在的地块；在路面上、街坊外时为 undefined。 */
  parcelAt(p: Vec2): Parcel | undefined {
    const block = this.blocks.blockAt(p);
    if (!block) return undefined;
    const list = this.parcelsOf(block);
    if (list.length === 1) return list[0];
    return list.find((x) => boundsContainPoint(x.bounds, p) && pointInPolygon(p, x.polygon) && !x.holes.some((h) => pointInPolygon(p, h)));
  }

  /** 地块里的标记点，按 id 升序；第一个是生效的那个（execute 之后每个地块最多一个）。 */
  markersIn(parcel: Parcel): ParcelMarker[] {
    return this.network.parcelData.markers().filter((m) => this.contains(parcel, m.position));
  }

  /**
   * 执行一个变更集，并在同一个变更集里补上它带出的地块修改，返回实际应用的变更集（撤销栈存它）：
   * - 拆路（删掉或不再参与围合）让两侧街坊合成一个：这条路的中线加为切分线，两边地块不变；
   * - 地块被切开：没有标记点的每一块复制原地块的标记点；
   * - 标记点不在任何地块里（被路压到、街坊没了）删掉；一个地块有几个标记点时只留 id 最小的。
   */
  execute(cs: Changeset): Changeset {
    const store = this.network.parcelData;
    const candidates = this.mergeCandidates(cs);
    // 这次删掉的标记点不算已标记，否则删除后又被复制回来
    const removedMarkers = new Set(cs.parcelMarkers?.removed.map((m) => m.id));
    const marked = store.markerCount > 0 ? this.markedParcels().filter((x) => !removedMarkers.has(x.marker.id)) : [];
    this.network.applyChangeset(cs, 'forward');
    let total = cs;

    const lines: SplitLine[] = [];
    let nextLine = store.peekNextSplitLineId();
    for (const c of candidates) {
      const a = this.blocks.blockAt(c.a);
      if (a && a === this.blocks.blockAt(c.b)) lines.push({ id: nextLine++, points: c.points });
    }
    if (lines.length > 0) {
      const extra = { splitLines: { added: lines, removed: [], modified: [] } };
      this.network.applyChangeset({ ...emptyChangeset(), ...extra }, 'forward');
      total = withParcelChanges(total, extra);
    }

    if (store.markerCount > 0 || marked.length > 0) {
      const fix = this.markerFixes(marked);
      if (fix) {
        const extra = { parcelMarkers: fix };
        this.network.applyChangeset({ ...emptyChangeset(), ...extra }, 'forward');
        total = withParcelChanges(total, extra);
      }
    }
    return total;
  }

  private entry(block: Block): Entry {
    const revision = this.network.parcelData.lineRevision;
    const old = this.entries.get(block.key);
    if (old && old.block === block && old.revision === revision) return old;
    const lines = this.network.parcelData.splitLinesIn(block.bounds).map((l) => l.points);
    const result = splitRegion(block, lines);
    const parcels = result.parcels.map((p, index): Parcel => ({ blockKey: block.key, index, ...p }));
    const e = { block, revision, result, parcels };
    this.entries.set(block.key, e);
    return e;
  }

  private contains(parcel: Parcel, p: Vec2): boolean {
    return boundsContainPoint(parcel.bounds, p) && pointInPolygon(p, parcel.polygon) && !parcel.holes.some((h) => pointInPolygon(p, h));
  }

  /** 变更集删掉或修改的路段里，两侧都是街坊（且不是同一个）的：记下两侧各一个点和中线。 */
  private mergeCandidates(cs: Changeset): MergeCandidate[] {
    const ids = new Set<SegmentId>([...cs.segments.removed.map((s) => s.id), ...cs.segments.modified.map((m) => m.before.id)]);
    if (ids.size === 0) return [];
    const sides = new Map<SegmentId, { left?: Block; right?: Block }>();
    for (const b of this.blocks.blocks()) {
      for (const edges of [b.boundary, ...b.holeBoundaries]) {
        for (const e of edges) {
          if (!ids.has(e.segmentId)) continue;
          let s = sides.get(e.segmentId);
          if (!s) sides.set(e.segmentId, (s = {}));
          s[e.side] = b;
        }
      }
    }
    const out: MergeCandidate[] = [];
    for (const sid of [...sides.keys()].sort((x, y) => x - y)) {
      const { left, right } = sides.get(sid)!;
      if (!left || !right || left === right) continue;
      const curve = this.network.getCurve(sid)!;
      out.push({ a: this.parcelsOf(left)[0]!.point, b: this.parcelsOf(right)[0]!.point, points: simplifyLine(curve.points.map((p) => ({ x: p.x, y: p.y }))) });
    }
    return out;
  }

  /** 每个有标记点的地块和它生效的标记点。 */
  private markedParcels(): { parcel: Parcel; marker: ParcelMarker }[] {
    const out = new Map<Parcel, ParcelMarker>();
    for (const m of this.network.parcelData.markers()) {
      const p = this.parcelAt(m.position);
      if (p && !out.has(p)) out.set(p, m);
    }
    return [...out].map(([parcel, marker]) => ({ parcel, marker }));
  }

  /**
   * 修改后每个地块最多留一个标记点（id 最小的）；从修改前已标记地块切出来的未标记地块复制它的标记点。
   * 不在任何地块里的标记点：原地块还有切出来的地块（已复制过去）时删掉，比如被新路压住；
   * 没有时保留，比如拆路让街坊不再围合，路修回来后标记点重新生效。
   */
  private markerFixes(marked: readonly { parcel: Parcel; marker: ParcelMarker }[]): Changeset['parcelMarkers'] | null {
    const removed: ParcelMarker[] = [];
    const added: ParcelMarker[] = [];
    const markedNow = new Set<Parcel>();
    const outside: ParcelMarker[] = [];
    for (const m of this.network.parcelData.markers()) {
      const p = this.parcelAt(m.position);
      if (!p) outside.push(m);
      else if (markedNow.has(p)) removed.push(m);
      else markedNow.add(p);
    }
    const continued = new Set<ParcelMarker['id']>();
    let next = this.network.parcelData.peekNextMarkerId();
    for (const q of this.all()) {
      const from = marked.filter(({ parcel }) => this.contains(parcel, q.point));
      for (const f of from) continued.add(f.marker.id);
      if (!markedNow.has(q) && from.length > 0) {
        added.push({ ...cloneMarker(from[0]!.marker), id: next++, position: { x: q.point.x, y: q.point.y } });
      }
    }
    for (const m of outside) if (continued.has(m.id)) removed.push(m);
    if (removed.length === 0 && added.length === 0) return null;
    return { added, removed, modified: [] };
  }
}

/** 中线按弧长采样，直线上也密集；去掉偏离不到 LINE_TOLERANCE 的点，存档里的切分线才不会几十个点。 */
const LINE_TOLERANCE = 0.02;

function simplifyLine(points: readonly Vec2[]): Vec2[] {
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [i, j] = stack.pop()!;
    const a = points[i]!;
    const b = points[j]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let far = -1;
    let farDist = LINE_TOLERANCE;
    for (let k = i + 1; k < j; k++) {
      const p = points[k]!;
      const d = len > 0 ? Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len : Math.hypot(p.x - a.x, p.y - a.y);
      if (d > farDist) {
        far = k;
        farDist = d;
      }
    }
    if (far >= 0) {
      keep[far] = true;
      stack.push([i, far], [far, j]);
    }
  }
  return points.filter((_, k) => keep[k]);
}
