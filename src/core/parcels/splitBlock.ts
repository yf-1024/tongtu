import { cleanRing, ringBounds } from '../blocks/ring';
import type { Bounds } from '../math/curve';
import { pointInPolygon, signedArea } from '../math/polygon';
import type { Vec2 } from '../math/types';

// 用切分线把一个街坊切成地块：红线和切分线构成平面图，追踪出各个面。

/** 切分线两端各向外延长这么多（米）：端点吸附在红线、别的切分线上时有浮点误差，延长后保证与之相交，伸出去的一截悬空、被去掉。 */
const EXTEND = 0.05;
/** 两点距离小于此值视为同一个顶点（米）。 */
const SAME_POINT = 1e-6;
/** 面积小于此值（米²）的面是浮点误差留下的碎片，不算地块。 */
const MIN_FACE_AREA = 0.01;

/** 要切的区域：外轮廓逆时针，洞顺时针（与 Block 相同）。 */
export interface Region {
  readonly polygon: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly area: number;
  readonly bounds: Bounds;
}

export interface ParcelShape {
  readonly polygon: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  readonly area: number;
  readonly bounds: Bounds;
  readonly point: Vec2;
}

/** 起作用的切分线段：两侧是不同地块的那些边，画地块边界用。 */
export interface SplitResult {
  readonly parcels: readonly ParcelShape[];
  readonly cuts: readonly (readonly [Vec2, Vec2])[];
}

/**
 * 切分区域。切分线按折线给出，可以伸出区域、悬空、互相交叉：只有两侧是不同面的部分起作用。
 * 地块按包围盒左下角（minX，再 minY）排序；没有起作用的切分线时返回整个区域。
 */
export function splitRegion(region: Region, lines: readonly (readonly Vec2[])[]): SplitResult {
  const whole = (): SplitResult => ({
    parcels: [{ polygon: region.polygon, holes: region.holes, area: region.area, bounds: region.bounds, point: interiorPoint(region.polygon, region.holes, region.bounds) }],
    cuts: [],
  });
  if (lines.length === 0) return whole();
  const g = buildGraph(region, lines);
  // 两侧是同一个面的切分线边（悬空、连接洞与外轮廓）不分隔任何东西：去掉后重新追踪，直到没有这样的边
  let faces = traceFaces(g);
  for (;;) {
    let removed = false;
    for (let k = 0; k < g.edges.length; k++) {
      const e = g.edges[k]!;
      if (e.ring >= 0 || e.dead) continue;
      if (faces.faceOf[2 * k] === faces.faceOf[2 * k + 1]) {
        e.dead = true;
        removed = true;
      }
    }
    if (!removed) break;
    faces = traceFaces(g);
  }
  const alive = g.edges.filter((e) => !e.dead && e.ring < 0);
  if (alive.length === 0) return whole();

  const parcels: { polygon: Vec2[]; holes: Vec2[][]; area: number }[] = [];
  const inner: Vec2[][] = [];
  for (const f of faces.list) {
    const pts = f.verts.map((v) => g.points[v]!);
    const a = signedArea(pts);
    if (a > 0) {
      if (a < MIN_FACE_AREA) continue;
      // 只由同一个洞的边围成：洞的内部
      const r = f.rings[0]!;
      if (r >= 1 && f.rings.every((x) => x === r)) continue;
      parcels.push({ polygon: cleanRing(pts), holes: [], area: a });
    } else {
      // 含外轮廓的边：区域外侧；否则是孤立分量（洞）的外侧，挂到包含它的最小地块上
      if (f.rings.includes(0)) continue;
      inner.push(cleanRing(pts));
    }
  }
  for (const h of inner) {
    let best: (typeof parcels)[number] | null = null;
    for (const p of parcels) {
      if (best && p.area >= best.area) continue;
      if (pointInPolygon(h[0]!, p.polygon)) best = p;
    }
    if (!best) continue;
    best.holes.push(h);
  }
  const out = parcels.map((p): ParcelShape => {
    const area = p.area + p.holes.reduce((s, h) => s + signedArea(h), 0);
    const bounds = ringBounds(p.polygon);
    return { polygon: p.polygon, holes: p.holes, area, bounds, point: interiorPoint(p.polygon, p.holes, bounds) };
  });
  out.sort((a, b) => a.bounds.minX - b.bounds.minX || a.bounds.minY - b.bounds.minY);
  return { parcels: out, cuts: alive.map((e) => [g.points[e.a]!, g.points[e.b]!] as const) };
}

interface GraphEdge {
  readonly a: number;
  readonly b: number;
  /** 0 外轮廓，1.. 洞，-1 切分线。 */
  readonly ring: number;
  dead: boolean;
}

interface Graph {
  readonly points: Vec2[];
  readonly edges: GraphEdge[];
}

interface RawEdge {
  readonly p: Vec2;
  readonly q: Vec2;
  readonly pa: number;
  readonly pb: number;
  readonly ring: number;
  readonly cuts: { t: number; v: number }[];
}

function buildGraph(region: Region, lines: readonly (readonly Vec2[])[]): Graph {
  const pool = new PointPool();
  const raw: RawEdge[] = [];
  const rings = [region.polygon, ...region.holes];
  rings.forEach((ring, r) => {
    const ids = ring.map((p) => pool.add(p));
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      raw.push({ p: ring[i]!, q: ring[j]!, pa: ids[i]!, pb: ids[j]!, ring: r, cuts: [] });
    }
  });
  const firstLine = raw.length;
  for (const line of lines) {
    const pts = extendEnds(line);
    const ids = pts.map((p) => pool.add(p));
    for (let i = 0; i + 1 < pts.length; i++) raw.push({ p: pts[i]!, q: pts[i + 1]!, pa: ids[i]!, pb: ids[i + 1]!, ring: -1, cuts: [] });
  }
  for (let i = firstLine; i < raw.length; i++) {
    const e = raw[i]!;
    const ex0 = Math.min(e.p.x, e.q.x);
    const ex1 = Math.max(e.p.x, e.q.x);
    const ey0 = Math.min(e.p.y, e.q.y);
    const ey1 = Math.max(e.p.y, e.q.y);
    for (let j = 0; j < raw.length; j++) {
      if (j === i || (j >= firstLine && j < i)) continue;
      const f = raw[j]!;
      if (Math.max(f.p.x, f.q.x) < ex0 || Math.min(f.p.x, f.q.x) > ex1 || Math.max(f.p.y, f.q.y) < ey0 || Math.min(f.p.y, f.q.y) > ey1) continue;
      const hit = intersect(e.p, e.q, f.p, f.q);
      if (!hit) continue;
      const v = pool.add({ x: e.p.x + (e.q.x - e.p.x) * hit.t, y: e.p.y + (e.q.y - e.p.y) * hit.t });
      e.cuts.push({ t: hit.t, v });
      f.cuts.push({ t: hit.u, v });
    }
  }
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  const inside = (p: Vec2) => pointInPolygon(p, region.polygon) && !region.holes.some((h) => pointInPolygon(p, h));
  for (const e of raw) {
    e.cuts.sort((x, y) => x.t - y.t);
    const seq = [e.pa, ...e.cuts.map((c) => c.v), e.pb];
    for (let k = 0; k + 1 < seq.length; k++) {
      const a = seq[k]!;
      const b = seq[k + 1]!;
      if (a === b) continue;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (seen.has(key)) continue;
      // 切分线在区域外（路面上、洞里）的部分去掉
      if (e.ring < 0) {
        const pa = pool.points[a]!;
        const pb = pool.points[b]!;
        if (!inside({ x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 })) continue;
      }
      seen.add(key);
      edges.push({ a, b, ring: e.ring, dead: false });
    }
  }
  return { points: pool.points, edges };
}

interface Face {
  readonly verts: number[];
  readonly rings: number[];
}

/** 追踪全部面：面在半边前进方向的左侧；有界面逆时针，各连通分量的外侧面顺时针。 */
function traceFaces(g: Graph): { list: Face[]; faceOf: Int32Array } {
  const n = g.points.length;
  const out: number[][] = Array.from({ length: n }, () => []);
  g.edges.forEach((e, k) => {
    if (e.dead) return;
    out[e.a]!.push(2 * k);
    out[e.b]!.push(2 * k + 1);
  });
  const origin = (h: number) => (h & 1 ? g.edges[h >> 1]!.b : g.edges[h >> 1]!.a);
  const target = (h: number) => (h & 1 ? g.edges[h >> 1]!.a : g.edges[h >> 1]!.b);
  const angle = (h: number) => {
    const p = g.points[origin(h)]!;
    const q = g.points[target(h)]!;
    return Math.atan2(q.y - p.y, q.x - p.x);
  };
  const pos = new Int32Array(2 * g.edges.length);
  for (const list of out) {
    list.sort((x, y) => angle(x) - angle(y));
    list.forEach((h, i) => (pos[h] = i));
  }
  const faceOf = new Int32Array(2 * g.edges.length).fill(-1);
  const list: Face[] = [];
  for (let k = 0; k < g.edges.length; k++) {
    if (g.edges[k]!.dead) continue;
    for (const start of [2 * k, 2 * k + 1]) {
      if (faceOf[start] !== -1) continue;
      const verts: number[] = [];
      const rings: number[] = [];
      let h = start;
      do {
        faceOf[h] = list.length;
        verts.push(origin(h));
        rings.push(g.edges[h >> 1]!.ring);
        // 到达 v 后，下一条半边是回头半边在 v 处按角度排序的前一条（顺时针方向的下一条）
        const v = target(h);
        const around = out[v]!;
        h = around[(pos[h ^ 1]! - 1 + around.length) % around.length]!;
      } while (h !== start);
      list.push({ verts, rings });
    }
  }
  return { list, faceOf };
}

/** 线段 p→q 与 a→b 的交点参数（含端点接触）；平行时为 null。 */
function intersect(p: Vec2, q: Vec2, a: Vec2, b: Vec2): { t: number; u: number } | null {
  const rx = q.x - p.x;
  const ry = q.y - p.y;
  const sx = b.x - a.x;
  const sy = b.y - a.y;
  const d = rx * sy - ry * sx;
  if (Math.abs(d) < 1e-12) return null;
  const wx = a.x - p.x;
  const wy = a.y - p.y;
  const t = (wx * sy - wy * sx) / d;
  const u = (wx * ry - wy * rx) / d;
  const eps = 1e-12;
  if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) return null;
  return { t: Math.min(1, Math.max(0, t)), u: Math.min(1, Math.max(0, u)) };
}

function extendEnds(line: readonly Vec2[]): Vec2[] {
  const out = [...line];
  const push = (end: Vec2, next: Vec2): Vec2 => {
    const dx = end.x - next.x;
    const dy = end.y - next.y;
    const len = Math.hypot(dx, dy);
    return { x: end.x + (dx / len) * EXTEND, y: end.y + (dy / len) * EXTEND };
  };
  out[0] = push(line[0]!, line[1]!);
  out[out.length - 1] = push(line[line.length - 1]!, line[line.length - 2]!);
  return out;
}

/** 顶点池：距离小于 SAME_POINT 的点合成同一个顶点。 */
class PointPool {
  readonly points: Vec2[] = [];
  private readonly grid = new Map<string, number[]>();

  add(p: Vec2): number {
    const cx = Math.floor(p.x / (SAME_POINT * 4));
    const cy = Math.floor(p.y / (SAME_POINT * 4));
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const id of this.grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          const q = this.points[id]!;
          if (Math.abs(q.x - p.x) <= SAME_POINT && Math.abs(q.y - p.y) <= SAME_POINT) return id;
        }
      }
    }
    const id = this.points.length;
    this.points.push(p);
    const key = `${cx},${cy}`;
    const cell = this.grid.get(key);
    if (cell) cell.push(id);
    else this.grid.set(key, [id]);
    return id;
  }
}

/**
 * 区域内部的一个点：在几条水平线上找区域内最宽的一段，取它的中点。
 * 用来放新标记点、判断新地块来自哪个旧地块，所以要离边界尽量远。
 */
export function interiorPoint(polygon: readonly Vec2[], holes: readonly (readonly Vec2[])[], bounds: Bounds): Vec2 {
  const rings = [polygon, ...holes];
  let best: Vec2 | null = null;
  let bestWidth = -1;
  for (const f of [0.5, 0.3, 0.7, 0.15, 0.85]) {
    const y = bounds.minY + (bounds.maxY - bounds.minY) * f;
    const xs: number[] = [];
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i]!;
        const b = ring[j]!;
        if (a.y > y !== b.y > y) xs.push(a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const w = xs[k + 1]! - xs[k]!;
      if (w > bestWidth) {
        bestWidth = w;
        best = { x: (xs[k]! + xs[k + 1]!) / 2, y };
      }
    }
  }
  return best ?? polygon[0]!;
}
