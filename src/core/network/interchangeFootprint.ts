import type { Vec2 } from '../math/types';
import { bezierDerivative, bezierPoint, tAtLength } from '../math/bezier';
import { convexHull, distanceToPolygonBoundary, pointInPolygon, signedArea } from '../math/polygon';
import { addScaled, normalize, rightNormal } from '../math/vec';
import type { Changeset } from '../commands/Changeset';
import { segmentProfile, sideExtentsAt } from './segmentProfile';
import type { NodeId, RoadClass, SegmentId } from './types';
import type { NetworkView } from './view';

// 立交占地（M5-P190）：把匝道分成一座座立交，量出占地，对照 GB/T 51328-2018 第 12.4.8 条。
// 分组、占地和类型的取法及理由见 docs/modules/ramp-data.md"立交占地"。

/** 两组匝道路面边缘的最近距离不超过它（米）就算同一座立交。 */
export const INTERCHANGE_GAP = 120;

/**
 * 两组匝道的端点经地面道路（匝道、快速路、高速公路以外的道路）的最短路程不超过它（米）也算同一座立交：
 * 单点菱形、部分苜蓿叶的两半各自接被交路，相距超过 INTERCHANGE_GAP。
 */
export const INTERCHANGE_ROAD_GAP = 600;

/** 枢纽立交（hub）、一般立交（general），CJJ 152-2010 第 2.0.1、2.0.2 条。 */
export type InterchangeKind = 'hub' | 'general';

/** GB/T 51328-2018 第 12.4.8 条：立体交叉用地宜控制的范围（hm²）。 */
export const INTERCHANGE_LAND: Readonly<Record<InterchangeKind, { readonly min: number; readonly max: number }>> = {
  hub: { min: 8, max: 12 },
  general: { min: 6, max: 8 },
};

/** 只接这两类道路的立交是枢纽立交；接到其他等级（有平面交叉）的是一般立交。 */
const HUB_ROADS: ReadonlySet<RoadClass> = new Set<RoadClass>(['expressway', 'highway']);

/** 匝道采样间距（米）：决定组间距离和凸包的精度。 */
const SAMPLE_STEP = 10;

export interface Interchange {
  /** 组内的匝道路段，按 id 升序。 */
  readonly segments: readonly SegmentId[];
  /** 各匝道路段路面两侧边缘的采样点：凸包和组间距离都按它算。 */
  readonly pieces: readonly RampPiece[];
  /** edges 的凸包（逆时针）。 */
  readonly outline: readonly Vec2[];
  /** 凸包面积（m²）。 */
  readonly area: number;
  readonly kind: InterchangeKind;
}

export interface RampPiece {
  readonly id: SegmentId;
  readonly edges: readonly Vec2[];
  /** 端点接到快速路、高速公路以外的道路。 */
  readonly general: boolean;
}

/** 把 segmentIds 里的匝道分成一座座立交（非匝道路段忽略）。 */
export function findInterchanges(view: NetworkView, segmentIds: Iterable<SegmentId>): Interchange[] {
  const pieces = rampPieces(view, segmentIds);
  const parent = pieces.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };

  // 共用节点：分岔、集散车道、匝道之间的分合流
  const byNode = new Map<number, number>();
  pieces.forEach((piece, i) => {
    const seg = view.getSegment(piece.id)!;
    for (const n of [seg.start, seg.end]) {
      const other = byNode.get(n);
      if (other === undefined) byNode.set(n, i);
      else union(other, i);
    }
  });

  // 端点经地面道路相距不超过 INTERCHANGE_ROAD_GAP
  pieces.forEach((piece, i) => {
    for (const n of roadReach(view, pieceNodes(view, piece))) {
      const other = byNode.get(n);
      if (other !== undefined) union(i, other);
    }
  });

  // 路面边缘相距不超过 INTERCHANGE_GAP：按格子找邻近的采样点
  const cell = (v: number) => Math.floor(v / INTERCHANGE_GAP);
  const grid = new Map<string, { p: Vec2; piece: number }[]>();
  pieces.forEach((piece, i) => {
    for (const p of piece.edges) {
      const cx = cell(p.x);
      const cy = cell(p.y);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const q of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
            if (find(q.piece) !== find(i) && Math.hypot(p.x - q.p.x, p.y - q.p.y) <= INTERCHANGE_GAP) union(i, q.piece);
          }
        }
      }
    }
    for (const p of piece.edges) {
      const key = `${cell(p.x)},${cell(p.y)}`;
      const list = grid.get(key);
      if (list) list.push({ p, piece: i });
      else grid.set(key, [{ p, piece: i }]);
    }
  });

  const groups = new Map<number, RampPiece[]>();
  pieces.forEach((piece, i) => {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(piece);
    else groups.set(r, [piece]);
  });
  return [...groups.values()].map((members) => makeInterchange(members));
}

/**
 * 应用变更集 cs 后新增、改动的匝道所在的那座立交（修路笔预览用）：这些匝道与 list 中路面边缘相距不超过 INTERCHANGE_GAP、
 * 或端点经地面道路相距不超过 INTERCHANGE_ROAD_GAP 的立交合成一座，list 里被 cs 删除、改动的路段换成 view 里的新样子。view 是"路网 + cs"，list 按应用前的路网算；
 * cs 没有新增、改动匝道时 null。
 */
export function interchangeWith(view: NetworkView, list: readonly Interchange[], cs: Changeset): Interchange | null {
  const pieces = rampPieces(view, [...cs.segments.added, ...cs.segments.modified.map((m) => m.after)].map((seg) => seg.id));
  if (pieces.length === 0) return null;
  const stale = new Set<SegmentId>([...cs.segments.removed, ...cs.segments.modified.map((m) => m.before)].map((seg) => seg.id));
  const points = pieces.flatMap((p) => p.edges);
  const box = bounds(points);
  const reach = roadReach(view, pieces.flatMap((p) => pieceNodes(view, p)));
  const near = list.filter((ic) => {
    if (ic.pieces.some((piece) => !stale.has(piece.id) && pieceNodes(view, piece).some((n) => reach.has(n)))) return true;
    const b = bounds(ic.outline);
    if (b.minX > box.maxX + INTERCHANGE_GAP || b.maxX < box.minX - INTERCHANGE_GAP || b.minY > box.maxY + INTERCHANGE_GAP || b.maxY < box.minY - INTERCHANGE_GAP) {
      return false;
    }
    return ic.pieces.some((piece) => !stale.has(piece.id) && piece.edges.some((q) => points.some((p) => Math.hypot(p.x - q.x, p.y - q.y) <= INTERCHANGE_GAP)));
  });
  const kept = near.flatMap((ic) => ic.pieces.filter((piece) => !stale.has(piece.id)));
  return makeInterchange([...kept, ...pieces]);
}

/** 点在占地范围内或离它不超过 INTERCHANGE_GAP 的立交里最近的一座；没有时 null。 */
export function interchangeNear(list: readonly Interchange[], p: Vec2): Interchange | null {
  let best: Interchange | null = null;
  let bestD = INTERCHANGE_GAP;
  for (const ic of list) {
    const d = ic.outline.length >= 3 && pointInPolygon(p, ic.outline) ? 0 : distanceToPolygonBoundary(p, ic.outline);
    if (d <= bestD) {
      best = ic;
      bestD = d;
    }
  }
  return best;
}

/** 把 segmentIds 里的匝道算作一座立交（不分组，立交模板用：模板知道哪些匝道属于这一座）；没有匝道时 null。 */
export function interchangeOf(view: NetworkView, segmentIds: Iterable<SegmentId>): Interchange | null {
  const pieces = rampPieces(view, segmentIds);
  return pieces.length > 0 ? makeInterchange(pieces) : null;
}

function makeInterchange(pieces: readonly RampPiece[]): Interchange {
  const sorted = [...pieces].sort((a, b) => a.id - b.id);
  const outline = convexHull(sorted.flatMap((p) => p.edges));
  const general = sorted.some((p) => p.general);
  return {
    segments: sorted.map((p) => p.id),
    pieces: sorted,
    outline,
    area: Math.abs(signedArea(outline)),
    kind: general ? 'general' : 'hub',
  };
}

/** 匝道路段的两端节点。 */
function pieceNodes(view: NetworkView, piece: RampPiece): NodeId[] {
  const seg = view.getSegment(piece.id)!;
  return [seg.start, seg.end];
}

/** 从 from 出发只走地面道路、路程不超过 INTERCHANGE_ROAD_GAP 能到的节点（含 from）。 */
function roadReach(view: NetworkView, from: readonly NodeId[]): Set<NodeId> {
  const dist = new Map<NodeId, number>(from.map((n) => [n, 0]));
  const open = [...dist.keys()];
  while (open.length > 0) {
    let k = 0;
    for (let i = 1; i < open.length; i++) if (dist.get(open[i]!)! < dist.get(open[k]!)!) k = i;
    const n = open[k]!;
    open[k] = open[open.length - 1]!;
    open.pop();
    const d = dist.get(n)!;
    for (const sid of view.getNode(n)!.segments) {
      const seg = view.getSegment(sid)!;
      const cls = view.getCrossSection(seg.crossSectionId)!.roadClass;
      if (cls === 'ramp' || HUB_ROADS.has(cls)) continue;
      const other = seg.start === n ? seg.end : seg.start;
      const nd = d + view.getCurve(sid)!.length;
      if (nd > INTERCHANGE_ROAD_GAP || nd >= (dist.get(other) ?? Infinity)) continue;
      if (!dist.has(other)) open.push(other);
      dist.set(other, nd);
    }
  }
  return new Set(dist.keys());
}

/** ids 里的匝道路段（按 id 升序）及其边缘采样点、是否接到快速路和高速公路以外的道路。 */
function rampPieces(view: NetworkView, segmentIds: Iterable<SegmentId>): RampPiece[] {
  const out: RampPiece[] = [];
  for (const id of segmentIds) {
    const seg = view.getSegment(id)!;
    const cs = view.getCrossSection(seg.crossSectionId)!;
    if (cs.roadClass !== 'ramp') continue;
    let general = false;
    for (const n of [seg.start, seg.end]) {
      for (const other of view.getNode(n)!.segments) {
        const cls = view.getCrossSection(view.getSegment(other)!.crossSectionId)!.roadClass;
        if (cls !== 'ramp' && !HUB_ROADS.has(cls)) general = true;
      }
    }
    out.push({ id, edges: edgeSamples(view, id), general });
  }
  return out.sort((a, b) => a.id - b.id);
}

/** 沿弧长约每 SAMPLE_STEP 取一点（含首尾），每点取左右两侧路面外缘（含父匝道上的附加车道）。 */
function edgeSamples(view: NetworkView, id: SegmentId): Vec2[] {
  const seg = view.getSegment(id)!;
  const curve = view.getCurve(id)!;
  const profile = segmentProfile(view, seg);
  const n = Math.max(1, Math.ceil(curve.length / SAMPLE_STEP));
  const out: Vec2[] = [];
  for (let k = 0; k <= n; k++) {
    const s = (curve.length * k) / n;
    const t = tAtLength(curve.table, s);
    const p = bezierPoint(curve.bezier, t);
    const right = rightNormal(normalize(bezierDerivative(curve.bezier, t)));
    const ext = sideExtentsAt(profile, seg, s, curve.length);
    out.push(addScaled(p, right, ext.right), addScaled(p, right, -ext.left));
  }
  return out;
}

function bounds(points: readonly Vec2[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, maxX, minY, maxY };
}
