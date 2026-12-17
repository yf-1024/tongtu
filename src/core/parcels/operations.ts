import { boundsContainPoint } from '../blocks/ring';
import type { Block } from '../blocks/types';
import { type Changeset, emptyChangeset } from '../commands/Changeset';
import { pointInPolygon } from '../math/polygon';
import type { Vec2 } from '../math/types';
import type { ParcelCache } from './ParcelCache';
import { splitRegion } from './splitBlock';
import type { ParcelMarkerId, SplitLineId } from './types';

// 切分线和标记点的规划：只出变更集，不修改；提交走撤销栈（ParcelCache.execute 补上标记点的复制）。

/** 切分线端点离红线、别的切分线不超过这么远（米）时吸附上去；再远就不算落在上面。 */
export const SPLIT_SNAP = 1;
/** 切分线两端这么长（米）以内不检查是否在街坊里：端点就在红线上。 */
const SPLIT_CLEARANCE = 0.2;
/** 切分线沿线检查的步长（米）。 */
const CHECK_STEP = 0.5;

export type ParcelPlan = { readonly ok: true; readonly changeset: Changeset } | { readonly ok: false; readonly errors: readonly string[] };

/** 街坊边界上离 p 最近的点：红线（含洞）和起作用的切分线。 */
export interface BoundarySnap {
  readonly point: Vec2;
  readonly block: Block;
  readonly distance: number;
}

/** p 附近 maxDistance 以内最近的街坊边界点；没有时为 null。 */
export function snapToBoundary(parcels: ParcelCache, p: Vec2, maxDistance: number = SPLIT_SNAP): BoundarySnap | null {
  let best: BoundarySnap | null = null;
  for (const block of parcels.blocks.blocks()) {
    const b = block.bounds;
    if (p.x < b.minX - maxDistance || p.x > b.maxX + maxDistance || p.y < b.minY - maxDistance || p.y > b.maxY + maxDistance) continue;
    const consider = (a: Vec2, c: Vec2) => {
      const q = closestOnSegment(p, a, c);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d <= maxDistance && (!best || d < best.distance)) best = { point: q, block, distance: d };
    };
    for (const ring of [block.polygon, ...block.holes]) for (let i = 0; i < ring.length; i++) consider(ring[i]!, ring[(i + 1) % ring.length]!);
    for (const [a, c] of parcels.cutsOf(block)) consider(a, c);
  }
  return best;
}

/**
 * 画一条切分线：两端要落在同一个街坊的红线或起作用的切分线上（离得不超过 SPLIT_SNAP 时吸附上去），中间不出街坊，
 * 并且要切出新地块。
 */
export function planAddSplitLine(parcels: ParcelCache, points: readonly Vec2[]): ParcelPlan {
  if (points.length < 2) return fail('切分线至少要两个点');
  for (let i = 0; i + 1 < points.length; i++) {
    if (Math.hypot(points[i + 1]!.x - points[i]!.x, points[i + 1]!.y - points[i]!.y) < CHECK_STEP) return fail('切分线相邻两点太近');
  }
  const start = snapToBoundary(parcels, points[0]!);
  const end = snapToBoundary(parcels, points[points.length - 1]!);
  if (!start || !end) return fail('切分线两端要落在街坊红线或别的切分线上');
  if (start.block !== end.block) return fail('切分线两端要在同一个街坊里');
  const block = start.block;
  const line = [start.point, ...points.slice(1, -1), end.point];
  if (!staysInside(block, line)) return fail('切分线不能跨出街坊');
  const store = parcels.network.parcelData;
  const before = parcels.parcelsOf(block).length;
  const lines = store.splitLinesIn(block.bounds).map((l) => l.points);
  if (splitRegion(block, [...lines, line]).parcels.length <= before) return fail('切分线没有切出新地块');
  return {
    ok: true,
    changeset: { ...emptyChangeset(), splitLines: { added: [{ id: store.peekNextSplitLineId(), points: line }], removed: [], modified: [] } },
  };
}

export function planRemoveSplitLine(parcels: ParcelCache, id: SplitLineId): ParcelPlan {
  const line = parcels.network.parcelData.getSplitLine(id);
  if (!line) return fail(`切分线 ${id} 不存在`);
  return { ok: true, changeset: { ...emptyChangeset(), splitLines: { added: [], removed: [line], modified: [] } } };
}

/** 给 p 所在的地块加一个标记点（规划数据由后续任务的操作写入）。 */
export function planAddMarker(parcels: ParcelCache, p: Vec2): ParcelPlan {
  const parcel = parcels.parcelAt(p);
  if (!parcel) return fail('这里不是地块');
  if (parcels.markersIn(parcel).length > 0) return fail('这个地块已有标记点');
  const id = parcels.network.parcelData.peekNextMarkerId();
  return { ok: true, changeset: { ...emptyChangeset(), parcelMarkers: { added: [{ id, position: { x: p.x, y: p.y } }], removed: [], modified: [] } } };
}

export function planRemoveMarker(parcels: ParcelCache, id: ParcelMarkerId): ParcelPlan {
  const m = parcels.network.parcelData.getMarker(id);
  if (!m) return fail(`标记点 ${id} 不存在`);
  return { ok: true, changeset: { ...emptyChangeset(), parcelMarkers: { added: [], removed: [m], modified: [] } } };
}

/** p 附近 maxDistance 以内、落在街坊里的切分线（取最近的一条）。 */
export function splitLineNear(parcels: ParcelCache, p: Vec2, maxDistance: number = SPLIT_SNAP): SplitLineId | null {
  let best: { id: SplitLineId; d: number } | null = null;
  const box = { minX: p.x - maxDistance, minY: p.y - maxDistance, maxX: p.x + maxDistance, maxY: p.y + maxDistance };
  for (const l of parcels.network.parcelData.splitLinesIn(box)) {
    for (let i = 0; i + 1 < l.points.length; i++) {
      const q = closestOnSegment(p, l.points[i]!, l.points[i + 1]!);
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d <= maxDistance && (!best || d < best.d) && parcels.blocks.blockAt(q)) best = { id: l.id, d };
    }
  }
  return best?.id ?? null;
}

/** 折线除两端 SPLIT_CLEARANCE 以内外，沿线每 CHECK_STEP 取一点，都在街坊里（不在洞里）。 */
function staysInside(block: Block, line: readonly Vec2[]): boolean {
  let total = 0;
  for (let i = 0; i + 1 < line.length; i++) total += Math.hypot(line[i + 1]!.x - line[i]!.x, line[i + 1]!.y - line[i]!.y);
  let s = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    for (let d = 0; d <= len; d += CHECK_STEP) {
      const along = s + d;
      if (along < SPLIT_CLEARANCE || along > total - SPLIT_CLEARANCE) continue;
      const p = { x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len };
      if (!boundsContainPoint(block.bounds, p) || !pointInPolygon(p, block.polygon) || block.holes.some((h) => pointInPolygon(p, h))) return false;
    }
    s += len;
  }
  return true;
}

function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return { x: a.x + dx * t, y: a.y + dy * t };
}

function fail(message: string): ParcelPlan {
  return { ok: false, errors: [message] };
}
