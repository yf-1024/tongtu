import { pointInPolygon } from '../math/polygon';
import type { Vec2 } from '../math/types';
import { emptyChangeset } from '../commands/Changeset';
import { facilityName, facilityScale } from './facilities';
import { facilityZoning } from './landUse';
import { closestOnSegment, type ParcelPlan, planAddSplitLine, planZoneParcels } from './operations';
import type { ParcelCache } from './ParcelCache';
import { splitRegion } from './splitBlock';
import type { Parcel, ParcelFacility } from './types';

// 放设施：沿地块临街边切出一块符合用地面积的子地块，写成公共服务地块；其余部分保持原性质。

/** 地块面积不超过设施用地面积的这个倍数时，整块地块直接变成设施，不再切。 */
const WHOLE_RATIO = 1.15;
/** 地块面积小于设施用地面积的这个比例时放不下。 */
const MIN_RATIO = 0.9;
/** 切出的子地块面积与设施用地面积相差不超过这个比例。 */
const AREA_TOLERANCE = 0.03;
/** 子地块离临街边两端至少这么远（米）：两端是路口转角或别的切分线。 */
const END_MARGIN = 3;
/** 子地块沿街宽度与进深之比，按顺序试。 */
const RATIOS = [1.6, 1.2, 2.2, 0.9, 3];
const MIN_FRONT = 8;
/** 判断地块边是不是临路（在街坊红线上）：边的中点离红线不超过这么远（米）。 */
const ON_RED_LINE = 0.05;

/** 在 p 所在地块放设施 facility；规则见文件头。 */
export function planPlaceFacility(parcels: ParcelCache, p: Vec2, facility: ParcelFacility): ParcelPlan {
  const scale = facilityScale(facility);
  if (!scale) return fail(`设施规模 ${facility.scale} 不存在`);
  const parcel = parcels.parcelAt(p);
  if (!parcel) return fail('这里不是地块');
  const area = scale.landArea;
  const name = facilityName(facility);
  if (parcel.area < area * MIN_RATIO) return fail(`地块面积 ${Math.round(parcel.area)} m² 不够，${name}要约 ${area} m²`);
  const zoning = facilityZoning(facility, scale);
  if (parcel.area <= area * WHOLE_RATIO) return planZoneParcels(parcels, [p], zoning);

  const block = parcels.blocks.getBlock(parcel.blockKey)!;
  const store = parcels.network.parcelData;
  const lines = store.splitLinesIn(block.bounds).map((l) => l.points);
  const before = parcels.parcelsOf(block).length;
  const red = [block.polygon, ...block.holes];
  for (const edge of frontEdges(parcel, red, p)) {
    for (const ratio of RATIOS) {
      const line = cutLine(edge, p, area, ratio);
      if (!line) continue;
      if (!planAddSplitLine(parcels, line.points).ok) continue;
      const pieces = splitRegion(block, [...lines, line.points]).parcels;
      if (pieces.length !== before + 1) continue;
      const facilityPiece = pieces.find((s) => pointInPolygon(line.center, s.polygon) && !s.holes.some((h) => pointInPolygon(line.center, h)));
      if (!facilityPiece || Math.abs(facilityPiece.area - area) > area * AREA_TOLERANCE) continue;
      // 原标记点落进了设施地块时，挪到剩下的部分里，否则设施地块有两个标记点、只留 id 小的
      const marker = parcels.markersIn(parcel)[0];
      const modified: { before: NonNullable<typeof marker>; after: NonNullable<typeof marker> }[] = [];
      if (marker && pointInPolygon(marker.position, facilityPiece.polygon)) {
        const rest = pieces.find((s) => s !== facilityPiece && pointInPolygon(s.point, parcel.polygon));
        if (!rest) continue;
        modified.push({ before: marker, after: { ...marker, position: { x: rest.point.x, y: rest.point.y } } });
      }
      return {
        ok: true,
        changeset: {
          ...emptyChangeset(),
          splitLines: { added: [{ id: store.peekNextSplitLineId(), points: line.points }], removed: [], modified: [] },
          parcelMarkers: { added: [{ id: store.peekNextMarkerId(), position: { x: facilityPiece.point.x, y: facilityPiece.point.y }, ...zoning }], removed: [], modified },
        },
      };
    }
  }
  return fail(`这个位置放不下${name}（要约 ${area} m²）：点靠近红线、够宽的位置，或先切分地块`);
}

interface Edge {
  readonly a: Vec2;
  /** 沿边方向的单位向量。 */
  readonly d: Vec2;
  /** 指向地块里面的单位向量（外轮廓逆时针，在边的左侧）。 */
  readonly n: Vec2;
  readonly length: number;
}

/** 地块外轮廓上临路的边，离 p 近的在前。 */
function frontEdges(parcel: Parcel, red: readonly (readonly Vec2[])[], p: Vec2): Edge[] {
  const ring = parcel.polygon;
  const out: { edge: Edge; dist: number }[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < MIN_FRONT) continue;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (!onRings(mid, red)) continue;
    const d = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    const q = closestOnSegment(p, a, b);
    out.push({ edge: { a, d, n: { x: -d.y, y: d.x }, length }, dist: Math.hypot(q.x - p.x, q.y - p.y) });
  }
  return out.sort((x, y) => x.dist - y.dist).map((x) => x.edge);
}

/** U 形切分线：沿临街边取宽 w，向里进深 depth，两端落在临街边上；面积 = area。 */
function cutLine(e: Edge, p: Vec2, area: number, ratio: number): { points: Vec2[]; center: Vec2 } | null {
  const room = e.length - 2 * END_MARGIN;
  const w = Math.min(Math.sqrt(area * ratio), room);
  if (w < MIN_FRONT) return null;
  const depth = area / w;
  const u = (p.x - e.a.x) * e.d.x + (p.y - e.a.y) * e.d.y;
  const u0 = Math.min(Math.max(u - w / 2, END_MARGIN), e.length - END_MARGIN - w);
  const at = (s: number, t: number): Vec2 => ({ x: e.a.x + e.d.x * s + e.n.x * t, y: e.a.y + e.d.y * s + e.n.y * t });
  return { points: [at(u0, 0), at(u0, depth), at(u0 + w, depth), at(u0 + w, 0)], center: at(u0 + w / 2, depth / 2) };
}

function onRings(p: Vec2, rings: readonly (readonly Vec2[])[]): boolean {
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const q = closestOnSegment(p, ring[i]!, ring[(i + 1) % ring.length]!);
      if (Math.hypot(q.x - p.x, q.y - p.y) <= ON_RED_LINE) return true;
    }
  }
  return false;
}

function fail(message: string): ParcelPlan {
  return { ok: false, errors: [message] };
}
